import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as process from 'node:process';
import { z } from 'zod';
import { Storage } from '../config/storage.js';
import { loadConversationRecord } from './chatRecordingService.js';

export interface SessionIndexDocument {
  sessionId: string;
  projectRoot: string;
  summary: string;
  content: string;
  /** Author-specific text keeps FTS attribution accurate. */
  userContent?: string;
  assistantContent?: string;
  updatedAt: string;
  filePath?: string;
  mtimeMs?: number;
}

export interface SessionSearchHit {
  sessionId: string;
  projectRoot: string;
  summary: string;
  snippet: string;
  role: 'user' | 'assistant' | 'mixed' | 'summary';
  updatedAt: string;
  score: number;
}

interface SqliteStatementLike {
  run: (...params: Array<string | number | null>) => unknown;
  get: (...params: Array<string | number | null>) => unknown;
  all: (...params: Array<string | number | null>) => unknown[];
}

interface SqliteDatabaseLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
  close: () => void;
}

type DatabaseSyncConstructor = new (location: string) => SqliteDatabaseLike;

const SqliteModuleSchema = z.object({
  DatabaseSync: z.custom<DatabaseSyncConstructor>(
    (v) => typeof v === 'function',
  ),
});

const MetaRowSchema = z.object({
  mtime_ms: z.number(),
});

const SessionIdRowSchema = z.object({
  session_id: z.string(),
});

const IndexedFileRowSchema = z.object({
  session_id: z.string(),
  mtime_ms: z.number(),
});

const TableInfoRowSchema = z.object({
  pk: z.number(),
  name: z.string(),
});

const FtsTableInfoRowSchema = z.object({
  name: z.string(),
});

const SearchRowSchema = z.object({
  session_id: z.string(),
  project_root: z.string(),
  summary: z.string(),
  snippet: z.string(),
  role: z.enum(['user', 'assistant', 'mixed', 'summary']),
  updated_at: z.string(),
  score: z.number(),
});

const StoredSessionRecordSchema = z.object({
  sessionId: z.string().optional(),
  summary: z.string().optional(),
  lastUpdated: z.string().optional(),
  startTime: z.string().optional(),
  messages: z
    .array(
      z.object({
        type: z.string().optional(),
        content: z.unknown().optional(),
      }),
    )
    .optional(),
});

const MessagePartTextSchema = z.object({
  text: z.string(),
});

/** `node:sqlite` is only available on Node 22+; M31A still supports Node 20. */
export function isFtsAvailable(): boolean {
  return (
    typeof process.getBuiltinModule === 'function' &&
    process.getBuiltinModule('node:sqlite') !== undefined
  );
}

function loadDatabaseSync(): DatabaseSyncConstructor {
  const rawModule: unknown = process.getBuiltinModule('node:sqlite');
  return SqliteModuleSchema.parse(rawModule).DatabaseSync;
}

function buildFtsQuery(rawQuery: string): string {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["'()*^:]/g, '').trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return '';
  }
  return tokens.map((t) => `"${t}"`).join(' ');
}

function extractTextFromMessageContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else {
        const parsedPart = MessagePartTextSchema.safeParse(part);
        if (parsedPart.success) {
          parts.push(parsedPart.data.text);
        }
      }
    }
    return parts.join(' ');
  }
  return '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getStringProp(
  obj: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = obj[key];
  return typeof val === 'string' ? val : undefined;
}

async function parseSessionFileForIndex(
  fullPath: string,
  fileName: string,
  fallbackId: string,
): Promise<{
  sessionId: string;
  summary: string;
  content: string;
  userContent: string;
  assistantContent: string;
  updatedAt?: string;
} | null> {
  if (fileName.endsWith('.jsonl')) {
    const loaded = await loadConversationRecord(fullPath);
    if (loaded) {
      const messageTexts = loaded.messages
        .map((message) => extractTextFromMessageContent(message.content))
        .filter((text) => text.trim().length > 0);
      const userTexts = loaded.messages
        .filter((message) => message.type === 'user')
        .map((message) => extractTextFromMessageContent(message.content))
        .filter((text) => text.trim().length > 0);
      const assistantTexts = loaded.messages
        .filter((message) => message.type !== 'user')
        .map((message) => extractTextFromMessageContent(message.content))
        .filter((text) => text.trim().length > 0);
      const sessionId = loaded.sessionId || fallbackId;
      const summary =
        loaded.summary?.trim() || messageTexts[0]?.slice(0, 120) || sessionId;
      return {
        sessionId,
        summary,
        content: messageTexts.join('\n'),
        userContent: userTexts.join('\n'),
        assistantContent: assistantTexts.join('\n'),
        updatedAt: loaded.lastUpdated ?? loaded.startTime,
      };
    }

    // Fallback for lightweight JSONL session files lacking projectHash.
    const raw = await fs.readFile(fullPath, 'utf-8');
    let sessionId = fallbackId;
    let summary: string | undefined;
    let updatedAt: string | undefined;
    const messageTexts: string[] = [];
    const userTexts: string[] = [];
    const assistantTexts: string[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsedLine: unknown;
      try {
        parsedLine = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!isRecord(parsedLine)) {
        continue;
      }
      const lineSessionId = getStringProp(parsedLine, 'sessionId');
      if (lineSessionId !== undefined) sessionId = lineSessionId;
      const lineSummary = getStringProp(parsedLine, 'summary');
      if (lineSummary !== undefined) summary = lineSummary;
      const lineLastUpdated = getStringProp(parsedLine, 'lastUpdated');
      if (lineLastUpdated !== undefined) {
        updatedAt = lineLastUpdated;
      } else if (!updatedAt) {
        const lineStartTime = getStringProp(parsedLine, 'startTime');
        if (lineStartTime !== undefined) updatedAt = lineStartTime;
      }
      const setObj = parsedLine['$set'];
      if (isRecord(setObj)) {
        const setSummary = getStringProp(setObj, 'summary');
        if (setSummary !== undefined) summary = setSummary;
        const setUpdated = getStringProp(setObj, 'lastUpdated');
        if (setUpdated !== undefined) updatedAt = setUpdated;
      }
      if (
        'content' in parsedLine &&
        getStringProp(parsedLine, 'id') !== undefined
      ) {
        const text = extractTextFromMessageContent(parsedLine['content']);
        if (text.trim().length > 0) {
          messageTexts.push(text);
          if (getStringProp(parsedLine, 'type') === 'user') {
            userTexts.push(text);
          } else {
            assistantTexts.push(text);
          }
        }
      }
    }
    if (messageTexts.length === 0 && !summary) {
      return null;
    }
    return {
      sessionId,
      summary: summary?.trim() || messageTexts[0]?.slice(0, 120) || sessionId,
      content: messageTexts.join('\n'),
      userContent: userTexts.join('\n'),
      assistantContent: assistantTexts.join('\n'),
      updatedAt,
    };
  }

  const raw = await fs.readFile(fullPath, 'utf-8');
  const parsedJson: unknown = JSON.parse(raw);
  const parsed = StoredSessionRecordSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return null;
  }
  const record = parsed.data;
  const sessionId = record.sessionId ?? fallbackId;
  const messageTexts = (record.messages ?? [])
    .map((message) => extractTextFromMessageContent(message.content))
    .filter((text) => text.trim().length > 0);
  const userTexts = (record.messages ?? [])
    .filter((message) => message.type === 'user')
    .map((message) => extractTextFromMessageContent(message.content))
    .filter((text) => text.trim().length > 0);
  const assistantTexts = (record.messages ?? [])
    .filter((message) => message.type !== 'user')
    .map((message) => extractTextFromMessageContent(message.content))
    .filter((text) => text.trim().length > 0);
  const summary =
    record.summary?.trim() || messageTexts[0]?.slice(0, 120) || sessionId;
  return {
    sessionId,
    summary,
    content: messageTexts.join('\n'),
    userContent: userTexts.join('\n'),
    assistantContent: assistantTexts.join('\n'),
    updatedAt: record.lastUpdated ?? record.startTime,
  };
}

/**
 * SQLite + FTS5 persistent cross-session full-text search index backed by
 * Node's built-in `node:sqlite` (zero native dependencies).
 */
export class SessionSearchIndex {
  private readonly db: SqliteDatabaseLike;

  constructor(
    dbPath: string = path.join(
      Storage.getGlobalM31aDir(),
      'sessions-fts.sqlite',
    ),
  ) {
    const DatabaseSync = loadDatabaseSync();
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      try {
        this.db.exec('PRAGMA journal_mode = WAL;');
      } catch {
        // Ignore WAL errors on constrained filesystems.
      }
    }
    this.db.exec(`
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS sessions_meta (
        session_id TEXT NOT NULL,
        project_root TEXT NOT NULL,
        summary TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        file_path TEXT NOT NULL DEFAULT '',
        mtime_ms REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, project_root)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(
        session_id UNINDEXED,
        project_root,
        summary,
        content,
        user_content,
        assistant_content,
        tokenize='porter unicode61'
      );
    `);

    // Existing databases used session_id as the sole primary key. The same
    // caller-supplied session ID is valid in different projects, so migrate
    // the metadata table to a composite project-scoped key in-place.
    const tableInfo = this.db.prepare('PRAGMA table_info(sessions_meta)').all();
    const primaryKeyColumns = tableInfo
      .flatMap((row) => {
        const parsed = TableInfoRowSchema.safeParse(row);
        return parsed.success && parsed.data.pk > 0
          ? [{ position: parsed.data.pk, name: parsed.data.name }]
          : [];
      })
      .sort((a, b) => a.position - b.position)
      .map((column) => column.name);

    if (primaryKeyColumns.join(',') !== 'session_id,project_root') {
      this.db.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE sessions_meta RENAME TO sessions_meta_legacy;
        CREATE TABLE sessions_meta (
          session_id TEXT NOT NULL,
          project_root TEXT NOT NULL,
          summary TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          file_path TEXT NOT NULL DEFAULT '',
          mtime_ms REAL NOT NULL DEFAULT 0,
          PRIMARY KEY (session_id, project_root)
        );
        INSERT INTO sessions_meta (
          session_id, project_root, summary, updated_at, file_path, mtime_ms
        )
        SELECT
          session_id, project_root, summary, updated_at, file_path, mtime_ms
        FROM sessions_meta_legacy;
        DROP TABLE sessions_meta_legacy;
        COMMIT;
      `);
    }

    // Upgrade the old combined-content FTS table. It is a rebuildable
    // projection, so invalidate cached mtimes and repopulate from session files.
    const ftsTableInfo = this.db
      .prepare('PRAGMA table_info(sessions_fts)')
      .all();
    const ftsColumnNames = ftsTableInfo.flatMap((row) => {
      const parsed = FtsTableInfoRowSchema.safeParse(row);
      return parsed.success ? [parsed.data.name] : [];
    });
    if (
      !ftsColumnNames.includes('content') ||
      !ftsColumnNames.includes('user_content') ||
      !ftsColumnNames.includes('assistant_content')
    ) {
      this.db.exec(`
        BEGIN IMMEDIATE;
        DROP TABLE sessions_fts;
        CREATE VIRTUAL TABLE sessions_fts USING fts5(
          session_id UNINDEXED,
          project_root,
          summary,
          content,
          user_content,
          assistant_content,
          tokenize='porter unicode61'
        );
        UPDATE sessions_meta SET mtime_ms = 0;
        COMMIT;
      `);
    }
  }

  static async create(
    dbPath: string = path.join(
      Storage.getGlobalM31aDir(),
      'sessions-fts.sqlite',
    ),
  ): Promise<SessionSearchIndex | undefined> {
    if (!isFtsAvailable()) {
      return undefined;
    }
    if (dbPath !== ':memory:') {
      await fs.mkdir(path.dirname(dbPath), { recursive: true });
    }
    return new SessionSearchIndex(dbPath);
  }

  getIndexedMtime(sessionId: string, projectRoot?: string): number | undefined {
    const row = projectRoot
      ? this.db
          .prepare(
            'SELECT mtime_ms FROM sessions_meta WHERE session_id = ? AND project_root = ?',
          )
          .get(sessionId, projectRoot)
      : this.db
          .prepare('SELECT mtime_ms FROM sessions_meta WHERE session_id = ?')
          .get(sessionId);
    const parsed = MetaRowSchema.safeParse(row);
    return parsed.success ? parsed.data.mtime_ms : undefined;
  }

  getIndexedFileEntry(
    filePath: string,
    projectRoot: string,
  ): { sessionId: string; mtimeMs: number } | undefined {
    const row = this.db
      .prepare(
        'SELECT session_id, mtime_ms FROM sessions_meta WHERE file_path = ? AND project_root = ?',
      )
      .get(filePath, projectRoot);
    const parsed = IndexedFileRowSchema.safeParse(row);
    return parsed.success
      ? {
          sessionId: parsed.data.session_id,
          mtimeMs: parsed.data.mtime_ms,
        }
      : undefined;
  }

  upsertSession(doc: SessionIndexDocument): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          'DELETE FROM sessions_fts WHERE session_id = ? AND project_root = ?',
        )
        .run(doc.sessionId, doc.projectRoot);
      this.db
        .prepare(
          `INSERT INTO sessions_meta (session_id, project_root, summary, updated_at, file_path, mtime_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id, project_root) DO UPDATE SET
             summary = excluded.summary,
             updated_at = excluded.updated_at,
             file_path = excluded.file_path,
             mtime_ms = excluded.mtime_ms`,
        )
        .run(
          doc.sessionId,
          doc.projectRoot,
          doc.summary,
          doc.updatedAt,
          doc.filePath ?? '',
          doc.mtimeMs ?? 0,
        );
      this.db
        .prepare(
          `INSERT INTO sessions_fts (
             session_id, project_root, summary, content, user_content, assistant_content
           ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          doc.sessionId,
          doc.projectRoot,
          doc.summary,
          doc.content,
          doc.userContent ?? '',
          doc.assistantContent ?? doc.content,
        );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  removeSession(sessionId: string, projectRoot?: string): void {
    this.db.exec('BEGIN');
    try {
      if (projectRoot !== undefined) {
        this.db
          .prepare(
            'DELETE FROM sessions_fts WHERE session_id = ? AND project_root = ?',
          )
          .run(sessionId, projectRoot);
        this.db
          .prepare(
            'DELETE FROM sessions_meta WHERE session_id = ? AND project_root = ?',
          )
          .run(sessionId, projectRoot);
      } else {
        this.db
          .prepare('DELETE FROM sessions_fts WHERE session_id = ?')
          .run(sessionId);
        this.db
          .prepare('DELETE FROM sessions_meta WHERE session_id = ?')
          .run(sessionId);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async indexDirectory(chatsDir: string, projectRoot = ''): Promise<number> {
    // A missing/inaccessible chats directory is not evidence that previously
    // indexed sessions were deleted. Only prune after the root can be read.
    try {
      await fs.readdir(chatsDir);
    } catch {
      return 0;
    }

    const state: {
      retainedSessionIds: Set<string>;
      complete: boolean;
    } = {
      retainedSessionIds: new Set<string>(),
      complete: true,
    };
    const indexedCount = await this.indexDirectoryRecursive(
      chatsDir,
      projectRoot,
      state,
    );
    // Do not prune when any file or nested directory could not be read. A
    // temporary permission or parse failure must never erase valid index rows.
    if (state.complete) {
      this.removeStaleProjectEntries(projectRoot, state.retainedSessionIds);
    }
    return indexedCount;
  }

  private async indexDirectoryRecursive(
    chatsDir: string,
    projectRoot: string,
    state: {
      retainedSessionIds: Set<string>;
      complete: boolean;
    },
  ): Promise<number> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(chatsDir, { withFileTypes: true });
    } catch {
      state.complete = false;
      return 0;
    }

    let indexedCount = 0;
    for (const entry of entries) {
      const fileName = entry.name;
      const fullPath = path.join(chatsDir, fileName);
      if (entry.isDirectory()) {
        indexedCount += await this.indexDirectoryRecursive(
          fullPath,
          projectRoot,
          state,
        );
        continue;
      }

      const isJson = fileName.endsWith('.json');
      const isJsonl = fileName.endsWith('.jsonl');
      if (!fileName.startsWith('session-') || (!isJson && !isJsonl)) {
        continue;
      }

      try {
        const stat = await fs.stat(fullPath);
        const fallbackId = fileName.slice(
          0,
          -(isJsonl ? '.jsonl'.length : '.json'.length),
        );
        // Use the indexed file path for the fast path. Both legacy JSON
        // and JSONL sessions can store an ID that differs from the filename.
        // Comparing by file path avoids reparsing unchanged transcripts merely
        // to recover the persisted session ID.
        const existingFile = this.getIndexedFileEntry(fullPath, projectRoot);
        if (existingFile && Math.abs(existingFile.mtimeMs - stat.mtimeMs) < 1) {
          state.retainedSessionIds.add(existingFile.sessionId);
          continue;
        }

        const parsed = await parseSessionFileForIndex(
          fullPath,
          fileName,
          fallbackId,
        );
        if (!parsed) {
          // The session ID cannot be recovered safely from this file. Keep
          // the existing index intact until a later complete scan succeeds.
          state.complete = false;
          continue;
        }

        state.retainedSessionIds.add(parsed.sessionId);
        this.upsertSession({
          sessionId: parsed.sessionId,
          projectRoot,
          summary: parsed.summary,
          content: parsed.content,
          userContent: parsed.userContent,
          assistantContent: parsed.assistantContent,
          updatedAt: parsed.updatedAt ?? stat.mtime.toISOString(),
          filePath: fullPath,
          mtimeMs: stat.mtimeMs,
        });
        indexedCount++;
      } catch {
        // A partial scan is not safe grounds for pruning any indexed row.
        state.complete = false;
      }
    }
    return indexedCount;
  }

  private removeStaleProjectEntries(
    projectRoot: string,
    retainedSessionIds: ReadonlySet<string>,
  ): void {
    const rows = this.db
      .prepare('SELECT session_id FROM sessions_meta WHERE project_root = ?')
      .all(projectRoot);

    for (const row of rows) {
      const parsed = SessionIdRowSchema.safeParse(row);
      if (parsed.success && !retainedSessionIds.has(parsed.data.session_id)) {
        this.removeSession(parsed.data.session_id, projectRoot);
      }
    }
  }

  search(
    rawQuery: string,
    options?: { limit?: number; projectRoot?: string },
  ): SessionSearchHit[] {
    const ftsQuery = buildFtsQuery(rawQuery);
    if (!ftsQuery) {
      return [];
    }
    const limit = Math.max(1, Math.min(50, options?.limit ?? 15));
    const hasProjectFilter = Boolean(options?.projectRoot?.trim());
    const userMatch = `instr(highlight(sessions_fts, 4, '[', ']'), '[') > 0`;
    const assistantMatch = `instr(highlight(sessions_fts, 5, '[', ']'), '[') > 0`;
    const selectFields = `
      f.session_id AS session_id,
      m.project_root AS project_root,
      m.summary AS summary,
      CASE
        WHEN ${userMatch} AND ${assistantMatch}
          THEN snippet(sessions_fts, 3, '[', ']', '...', 18)
        WHEN ${userMatch}
          THEN snippet(sessions_fts, 4, '[', ']', '...', 18)
        WHEN ${assistantMatch}
          THEN snippet(sessions_fts, 5, '[', ']', '...', 18)
        ELSE snippet(sessions_fts, 2, '[', ']', '...', 18)
      END AS snippet,
      CASE
        WHEN ${userMatch} AND ${assistantMatch} THEN 'mixed'
        WHEN ${userMatch} THEN 'user'
        WHEN ${assistantMatch} THEN 'assistant'
        ELSE 'summary'
      END AS role,
      m.updated_at AS updated_at,
      bm25(sessions_fts) AS score
    `;
    const sql = hasProjectFilter
      ? `SELECT ${selectFields}
         FROM sessions_fts f
         JOIN sessions_meta m ON m.session_id = f.session_id AND m.project_root = f.project_root
         WHERE sessions_fts MATCH ? AND m.project_root = ?
         ORDER BY bm25(sessions_fts) ASC
         LIMIT ?`
      : `SELECT ${selectFields}
         FROM sessions_fts f
         JOIN sessions_meta m ON m.session_id = f.session_id AND m.project_root = f.project_root
         WHERE sessions_fts MATCH ?
         ORDER BY bm25(sessions_fts) ASC
         LIMIT ?`;

    const stmt = this.db.prepare(sql);
    const rows =
      hasProjectFilter && options?.projectRoot
        ? stmt.all(ftsQuery, options.projectRoot.trim(), limit)
        : stmt.all(ftsQuery, limit);

    const hits: SessionSearchHit[] = [];
    for (const row of rows) {
      const parsed = SearchRowSchema.safeParse(row);
      if (parsed.success) {
        hits.push({
          sessionId: parsed.data.session_id,
          projectRoot: parsed.data.project_root,
          summary: parsed.data.summary,
          snippet: parsed.data.snippet,
          role: parsed.data.role,
          updatedAt: parsed.data.updated_at,
          score: parsed.data.score,
        });
      }
    }
    return hits;
  }

  close(): void {
    this.db.close();
  }
}
