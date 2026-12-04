import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as process from 'node:process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isFtsAvailable, SessionSearchIndex } from './sessionSearchIndex.js';

const itFts = isFtsAvailable() ? it : it.skip;

describe('SessionSearchIndex (node:sqlite FTS5)', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-session-fts-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  itFts(
    'indexes sessions into FTS5 and ranks matching snippets safely',
    async () => {
      const dbPath = path.join(tempDir, 'sessions-fts.sqlite');
      const index = (await SessionSearchIndex.create(dbPath))!;

      try {
        index.upsertSession({
          sessionId: 'session-1',
          projectRoot: '/repo/a',
          summary: 'Refactor auth token rotation',
          content: 'Updated JWT refresh rotation and fixed middleware error.',
          updatedAt: '2026-11-28T01:00:00Z',
        });
        index.upsertSession({
          sessionId: 'session-2',
          projectRoot: '/repo/b',
          summary: 'Add mermaid diagram renderer',
          content: 'Rendered ASCII flowchart diagrams in terminal Markdown.',
          updatedAt: '2026-11-28T02:00:00Z',
        });

        const hits = index.search('mermaid flowchart');
        expect(hits).toHaveLength(1);
        expect(hits[0]?.sessionId).toBe('session-2');
        expect(hits[0]?.snippet).toContain('[flowchart]');

        // Punctuation should be sanitized cleanly without FTS syntax errors.
        expect(index.search('middleware: ("error")')).toHaveLength(1);

        const scoped = index.search('rotation', { projectRoot: '/repo/b' });
        expect(scoped).toHaveLength(0);

        index.removeSession('session-2');
        expect(index.search('mermaid')).toHaveLength(0);
      } finally {
        index.close();
      }
    },
  );

  itFts(
    'keeps identical custom session IDs isolated across projects',
    async () => {
      const index = (await SessionSearchIndex.create(':memory:'))!;
      try {
        index.upsertSession({
          sessionId: 'shared-custom-session',
          projectRoot: '/repo/a',
          summary: 'Alpha project history',
          content: 'needle from alpha project',
          updatedAt: '2026-11-28T01:00:00Z',
        });
        index.upsertSession({
          sessionId: 'shared-custom-session',
          projectRoot: '/repo/b',
          summary: 'Beta project history',
          content: 'needle from beta project',
          updatedAt: '2026-11-28T02:00:00Z',
        });

        expect(
          index
            .search('needle', { projectRoot: '/repo/a' })
            .map((hit) => hit.snippet),
        ).toEqual([expect.stringContaining('alpha')]);
        expect(
          index
            .search('needle', { projectRoot: '/repo/b' })
            .map((hit) => hit.snippet),
        ).toEqual([expect.stringContaining('beta')]);
        expect(index.search('needle')).toHaveLength(2);

        index.removeSession('shared-custom-session', '/repo/a');
        expect(index.search('needle', { projectRoot: '/repo/a' })).toHaveLength(
          0,
        );
        expect(index.search('needle', { projectRoot: '/repo/b' })).toHaveLength(
          1,
        );
      } finally {
        index.close();
      }
    },
  );

  itFts(
    'preserves indexed sessions when the chats directory is temporarily unavailable',
    async () => {
      const index = (await SessionSearchIndex.create(':memory:'))!;
      try {
        index.upsertSession({
          sessionId: 'offline-session',
          projectRoot: '/repo/m31a',
          summary: 'Previously indexed conversation',
          content: 'preserve this searchable history',
          updatedAt: '2026-12-04T10:00:00Z',
        });

        const indexedCount = await index.indexDirectory(
          path.join(tempDir, 'missing-chats-directory'),
          '/repo/m31a',
        );

        expect(indexedCount).toBe(0);
        expect(
          index.search('searchable history', { projectRoot: '/repo/m31a' }),
        ).toHaveLength(1);
      } finally {
        index.close();
      }
    },
  );

  itFts(
    'incrementally indexes session JSON files from a chats directory and skips unchanged files',
    async () => {
      const chatsDir = path.join(tempDir, 'chats');
      await fs.mkdir(chatsDir, { recursive: true });
      await fs.writeFile(
        path.join(chatsDir, 'session-abc.json'),
        JSON.stringify({
          sessionId: 'persisted-session-uuid-abc',
          summary: 'NVIDIA NIM streaming fix',
          lastUpdated: '2026-11-28T03:00:00Z',
          messages: [
            { type: 'user', content: 'Fix tool call delta buffering' },
            {
              type: 'm31a',
              content: [{ text: 'Updated adapter buffering for SSE streams.' }],
            },
          ],
        }),
        'utf-8',
      );
      await fs.writeFile(
        path.join(chatsDir, 'session-corrupt.json'),
        '{not-json',
        'utf-8',
      );

      const index = (await SessionSearchIndex.create(':memory:'))!;
      try {
        const firstCount = await index.indexDirectory(chatsDir, '/repo/m31a');
        expect(firstCount).toBe(1);

        // Remove the deliberately corrupt fixture so subsequent complete scans
        // can test stale-entry pruning deterministically.
        await fs.unlink(path.join(chatsDir, 'session-corrupt.json'));

        const secondCount = await index.indexDirectory(chatsDir, '/repo/m31a');
        expect(secondCount).toBe(0);

        const hits = index.search('buffering');
        expect(hits).toHaveLength(1);
        expect(hits[0]?.sessionId).toBe('persisted-session-uuid-abc');

        // An unreadable file makes the scan incomplete; do not prune its last
        // known-good index entry until a complete scan can establish deletion.
        const sessionPath = path.join(chatsDir, 'session-abc.json');
        await fs.writeFile(sessionPath, '{broken', 'utf8');
        await index.indexDirectory(chatsDir, '/repo/m31a');
        expect(index.search('buffering')).toHaveLength(1);

        await fs.unlink(sessionPath);
        await index.indexDirectory(chatsDir, '/repo/m31a');
        expect(index.search('buffering')).toHaveLength(0);
      } finally {
        index.close();
      }
    },
  );

  itFts(
    'indexes JSONL sessions and nested subagent subdirectories',
    async () => {
      const chatsDir = path.join(tempDir, 'chats');
      const subagentDir = path.join(chatsDir, 'session-parent');
      await fs.mkdir(subagentDir, { recursive: true });

      await fs.writeFile(
        path.join(chatsDir, 'session-jsonl-1.jsonl'),
        [
          JSON.stringify({
            sessionId: 'session-jsonl-1',
            projectHash: 'hash1',
            startTime: '2026-11-29T01:00:00Z',
            lastUpdated: '2026-11-29T01:05:00Z',
            summary: 'Refactor scheduler timeout handling',
          }),
          JSON.stringify({
            id: 'm1',
            type: 'user',
            timestamp: '2026-11-29T01:00:00Z',
            content: 'Investigate deadlock in scheduler backoff',
          }),
          JSON.stringify({
            id: 'm2',
            type: 'm31a',
            timestamp: '2026-11-29T01:01:00Z',
            content: 'Fixed abort propagation in tool queue.',
          }),
        ].join('\n') + '\n',
        'utf-8',
      );

      await fs.writeFile(
        path.join(subagentDir, 'session-sub-1.jsonl'),
        [
          JSON.stringify({
            sessionId: 'session-sub-1',
            summary: 'Subagent investigation',
          }),
          JSON.stringify({
            id: 'sm1',
            type: 'user',
            content: 'Checked sandbox bwrap seccomp profile',
          }),
        ].join('\n') + '\n',
        'utf-8',
      );

      const index = (await SessionSearchIndex.create(':memory:'))!;
      try {
        const count = await index.indexDirectory(chatsDir, '/repo/m31a');
        expect(count).toBe(2);

        const mainHits = index.search('deadlock backoff');
        expect(mainHits).toHaveLength(1);
        expect(mainHits[0]?.sessionId).toBe('session-jsonl-1');
        expect(mainHits[0]?.role).toBe('user');

        const subHits = index.search('seccomp bwrap');
        expect(subHits).toHaveLength(1);
        expect(subHits[0]?.sessionId).toBe('session-sub-1');
      } finally {
        index.close();
      }
    },
  );

  itFts(
    'migrates the old combined FTS table and rebuilds author-specific text',
    async () => {
      const dbPath = path.join(tempDir, 'legacy-sessions-fts.sqlite');
      const sqliteModule = process.getBuiltinModule('node:sqlite') as {
        DatabaseSync: new (location: string) => {
          exec(sql: string): void;
          close(): void;
        };
      };
      const legacyDb = new sqliteModule.DatabaseSync(dbPath);
      legacyDb.exec(
        [
          "CREATE TABLE sessions_meta (session_id TEXT PRIMARY KEY, project_root TEXT NOT NULL, summary TEXT NOT NULL, updated_at TEXT NOT NULL, file_path TEXT NOT NULL DEFAULT '', mtime_ms REAL NOT NULL DEFAULT 0);",
          "CREATE VIRTUAL TABLE sessions_fts USING fts5(session_id UNINDEXED, project_root, summary, content, tokenize='porter unicode61');",
          "INSERT INTO sessions_meta (session_id, project_root, summary, updated_at, file_path, mtime_ms) VALUES ('legacy-session', '/repo/migrate', 'Legacy search session', '2026-12-04T10:00:00.000Z', '/old/session.jsonl', 1);",
          "INSERT INTO sessions_fts (session_id, project_root, summary, content) VALUES ('legacy-session', '/repo/migrate', 'Legacy search session', 'old combined content');",
        ].join(' '),
      );
      legacyDb.close();

      const chatsDir = path.join(tempDir, 'chats');
      await fs.mkdir(chatsDir, { recursive: true });
      await fs.writeFile(
        path.join(chatsDir, 'session-legacy-session.jsonl'),
        [
          JSON.stringify({
            sessionId: 'legacy-session',
            projectHash: 'legacy-hash',
            summary: 'Legacy search session',
            startTime: '2026-12-04T10:00:00.000Z',
            lastUpdated: '2026-12-04T10:00:00.000Z',
          }),
          JSON.stringify({
            id: 'legacy-user',
            type: 'user',
            content: 'userneedle',
          }),
          JSON.stringify({
            id: 'legacy-assistant',
            type: 'm31a',
            content: 'assistantneedle',
          }),
        ].join('\n') + '\n',
        'utf8',
      );

      const index = (await SessionSearchIndex.create(dbPath))!;
      try {
        expect(await index.indexDirectory(chatsDir, '/repo/migrate')).toBe(1);
        const userHit = index.search('userneedle', {
          projectRoot: '/repo/migrate',
        })[0];
        const assistantHit = index.search('assistantneedle', {
          projectRoot: '/repo/migrate',
        })[0];
        expect(userHit?.role).toBe('user');
        expect(userHit?.snippet).toContain('[userneedle]');
        expect(assistantHit?.role).toBe('assistant');
        expect(assistantHit?.snippet).toContain('[assistantneedle]');

        const mixedHit = index.search('userneedle assistantneedle', {
          projectRoot: '/repo/migrate',
        })[0];
        expect(mixedHit?.role).toBe('mixed');
      } finally {
        index.close();
      }
    },
  );

  itFts(
    'does not misattribute role when non-matching message text contains literal brackets',
    async () => {
      const index = (await SessionSearchIndex.create(':memory:'))!;
      try {
        index.upsertSession({
          sessionId: 'bracket-session',
          projectRoot: '/repo/brackets',
          summary: 'Investigate summaryneedle issue',
          content: 'Check array[0] in user input\nFixed deadlock in worker',
          userContent: 'Check array[0] in user input',
          assistantContent: 'Fixed deadlock in worker',
          updatedAt: '2026-12-04T12:00:00.000Z',
        });

        const assistantHit = index.search('deadlock', {
          projectRoot: '/repo/brackets',
        })[0];
        expect(assistantHit?.role).toBe('assistant');
        expect(assistantHit?.snippet).toContain('[deadlock]');

        const summaryHit = index.search('summaryneedle', {
          projectRoot: '/repo/brackets',
        })[0];
        expect(summaryHit?.role).toBe('summary');
        expect(summaryHit?.snippet).toContain('[summaryneedle]');
      } finally {
        index.close();
      }
    },
  );
});
