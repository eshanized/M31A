/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { z } from 'zod';
import type {
  ContinuationAssessment,
  ExternalImportRecord,
  ExternalInboxState,
  ExternalMessage,
  ExternalNormalizedTranscript,
  ExternalToolActivity,
  ExternalTranscriptCompleteness,
} from './types.js';
import { OPENCODE_PARSER_VERSION } from './opencode/parser.js';
import { buildContinuationAssessment } from './continuationAssessment.js';
import { redactTranscriptSecrets } from './secretRedaction.js';
import { Storage } from '../config/storage.js';
import { getProjectHash } from '../utils/paths.js';
import { sanitizeFilenamePart } from '../utils/fileUtils.js';
import {
  SESSION_FILE_PREFIX,
  loadConversationRecord,
  type ConversationRecord,
  type ExternalSessionProvenance,
  type MessageRecord,
  type ResumedSessionData,
} from '../services/chatRecordingService.js';
import type { HistoryTurn } from '../core/agentChatHistory.js';
import { deriveStableId } from '../utils/cryptoUtils.js';

const IMPORTS_INDEX_FILENAME = 'external-imports.json';
const DEFAULT_ACTIVE_HISTORY_CHAR_BUDGET = 40_000;

export type ExternalImportErrorCode =
  | 'PROJECT_DIRECTORY_MISSING'
  | 'PROJECT_DIRECTORY_INACCESSIBLE'
  | 'TRANSCRIPT_TOO_LARGE'
  | 'SESSION_INIT_FAILED'
  | 'SOURCE_CHANGED_DURING_IMPORT';

export class ExternalImportError extends Error {
  constructor(
    readonly code: ExternalImportErrorCode,
    message: string,
    readonly causeError?: unknown,
  ) {
    super(message);
    this.name = 'ExternalImportError';
  }
}

export interface ImportOpenCodeSessionOptions {
  /** Explicit project directory override (e.g. chosen by user if original is missing). */
  targetProjectDirectory?: string;
  /** Optional index storage directory (defaults to Storage.getGlobalRuntimeDir()). */
  registryDir?: string;
  /** Optional Storage factory/override for testing. */
  createStorage?: (projectDir: string) => Storage;
  /** Optional read-only git runner for assessment tests. */
  readOnlyGitRunner?: (
    cwd: string,
    args: string[],
  ) => Promise<{ stdout: string; stderr: string }>;
  /** Maximum serialized transcript size allowed in bytes (default 25 MiB). */
  maxTranscriptBytes?: number;
  /** Optional assessment builder override (used in tests). */
  buildAssessmentFn?: typeof buildContinuationAssessment;
  /** Optional session ID generator (defaults to crypto.randomUUID). */
  generateSessionId?: () => string;
}

/**
 * Single centralized handoff decision for imported external sessions.
 * - `ready`: complete transcript + verified inbox + successful assessment.
 * - `incomplete`: transcript and/or inbox completeness not established
 *   (import preserved for inspection; no automatic continuation).
 * - `awaiting_review`: complete/verified inputs but assessment unavailable.
 * - `failed`: import itself failed (no session was produced).
 */
export type ExternalContinuationStatus =
  | 'ready'
  | 'incomplete'
  | 'awaiting_review'
  | 'failed';

export interface ExternalContinuationReadiness {
  ready: boolean;
  status: ExternalContinuationStatus;
  reasons: string[];
  transcriptCompleteness?: ExternalTranscriptCompleteness;
  inboxState?: ExternalInboxState;
  inboxError?: string;
}

/**
 * The one readiness decision used by every import path (created / reused /
 * refreshed / branched) and surfaced to the UI. Automatic continuation is
 * allowed only when the transcript is complete, the inbox state was
 * successfully verified (complete or empty), and assessment succeeded.
 * Missing metadata (legacy transcripts) fails safe: not ready.
 */
export function evaluateContinuationReadiness(
  transcript: ExternalNormalizedTranscript,
  assessment: ContinuationAssessment | undefined,
  assessmentError: string | undefined,
): ExternalContinuationReadiness {
  const reasons: string[] = [];
  const transcriptCompleteness = transcript.transcriptCompleteness;
  const inboxState = transcript.inboxState;

  if (transcriptCompleteness === undefined) {
    reasons.push('Transcript completeness was not verified for this import.');
  } else if (transcriptCompleteness !== 'complete') {
    reasons.push(
      `Transcript is ${transcriptCompleteness}; recovered history is incomplete.`,
    );
  }

  if (inboxState === undefined) {
    reasons.push('Pending inbox state was not verified for this import.');
  } else if (inboxState !== 'complete' && inboxState !== 'empty') {
    reasons.push(
      `Pending inbox is ${inboxState}${transcript.inboxError ? `: ${transcript.inboxError}` : '; undelivered user requests may be missing.'}`,
    );
  }

  const inputsIncomplete = reasons.length > 0;

  if (!assessment || assessmentError) {
    reasons.push(
      assessmentError
        ? `Continuation assessment failed: ${assessmentError}`
        : 'Continuation assessment is unavailable.',
    );
  }

  const ready = !inputsIncomplete && Boolean(assessment) && !assessmentError;
  return {
    ready,
    status: ready
      ? 'ready'
      : inputsIncomplete
        ? 'incomplete'
        : 'awaiting_review',
    reasons,
    ...(transcriptCompleteness ? { transcriptCompleteness } : {}),
    ...(inboxState ? { inboxState } : {}),
    ...(transcript.inboxError ? { inboxError: transcript.inboxError } : {}),
  };
}

export interface ImportOpenCodeSessionResult {
  action: 'created' | 'reused' | 'refreshed' | 'branched_new_import';
  resumedSessionData: ResumedSessionData;
  assessment?: ContinuationAssessment;
  assessmentError?: string;
  /** True only when `readiness.status === 'ready'`. */
  readyForContinuation: boolean;
  readiness: ExternalContinuationReadiness;
  activeClientHistory: HistoryTurn[];
  continuationPrompt: string;
  projectDirectory: string;
}

interface PersistedImportIndex {
  version: 1;
  records: Record<string, ExternalImportRecord>;
}

function makeLookupKey(
  provider: string,
  sourceInstance: string,
  externalSessionId: string,
): string {
  return `${provider}::${sourceInstance}::${externalSessionId}`;
}

export class ExternalImportRegistry {
  private readonly indexPath: string;
  private readonly registryDir: string;

  constructor(registryDir?: string) {
    this.registryDir = registryDir ?? Storage.getGlobalRuntimeDir();
    this.indexPath = path.join(this.registryDir, IMPORTS_INDEX_FILENAME);
  }

  /**
   * Cross-process directory lock with heartbeat and abandoned-lock recovery.
   */
  private async withLock<T>(
    lockTarget: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    await fs.promises.mkdir(lockTarget, { recursive: true });
    const release = await lockfile.lock(lockTarget, {
      retries: { retries: 40, factor: 1.2, minTimeout: 25, maxTimeout: 500 },
      stale: 30_000,
      update: 10_000,
      realpath: false,
    });
    try {
      return await operation();
    } finally {
      await release().catch(() => undefined);
    }
  }

  private withIndexLock<T>(operation: () => Promise<T>): Promise<T> {
    return this.withLock(this.registryDir, operation);
  }

  /** Serialize the entire idempotency decision for one external session. */
  async withImportLock<T>(
    provider: 'opencode',
    sourceInstance: string,
    externalSessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const lookupKey = makeLookupKey(
      provider,
      sourceInstance,
      externalSessionId,
    );
    const lockName = createHash('sha256').update(lookupKey).digest('hex');
    const lockTarget = path.join(
      this.registryDir,
      '.external-import-locks',
      lockName,
    );
    return this.withLock(lockTarget, operation);
  }

  private async loadIndex(): Promise<PersistedImportIndex> {
    let raw: string;
    try {
      raw = await fs.promises.readFile(this.indexPath, 'utf8');
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return { version: 1, records: {} };
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(
        'External import registry index contains malformed JSON; the existing file was preserved.',
        { cause: error },
      );
    }

    const IndexSchema = z.object({
      version: z.literal(1),
      records: z.record(
        z.string(),
        z.custom<ExternalImportRecord>(
          (v) => typeof v === 'object' && v !== null,
        ),
      ),
    });
    const validated = IndexSchema.safeParse(parsed);
    if (!validated.success) {
      throw new Error(
        `External import registry index has an unsupported or invalid schema: ${validated.error.message}`,
      );
    }
    return validated.data;
  }

  private async saveIndex(index: PersistedImportIndex): Promise<void> {
    await fs.promises.mkdir(this.registryDir, { recursive: true });
    const tmp = `${this.indexPath}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await fs.promises.writeFile(
        tmp,
        JSON.stringify(index, null, 2),
        { encoding: 'utf8', flag: 'wx' },
      );
      await fs.promises.rename(tmp, this.indexPath);
    } catch (error) {
      await fs.promises.unlink(tmp).catch(() => undefined);
      throw error;
    }
  }

  async find(
    provider: 'opencode',
    sourceInstance: string,
    externalSessionId: string,
  ): Promise<ExternalImportRecord | null> {
    const index = await this.loadIndex();
    return (
      index.records[
        makeLookupKey(provider, sourceInstance, externalSessionId)
      ] ?? null
    );
  }

  async listAll(): Promise<ExternalImportRecord[]> {
    const index = await this.loadIndex();
    return Object.values(index.records);
  }

  async upsert(record: ExternalImportRecord): Promise<void> {
    await this.withIndexLock(async () => {
      const index = await this.loadIndex();
      const key = makeLookupKey(
        record.provider,
        record.sourceInstance,
        record.externalSessionId,
      );
      const existing = index.records[key];
      index.records[key] = {
        ...record,
        // Preserve continuation only for updates to the same native session.
        // A branched import is a new session and must start uncontinued.
        continuedInM31a:
          record.nativeSessionId === existing?.nativeSessionId
            ? record.continuedInM31a || existing?.continuedInM31a === true
            : record.continuedInM31a,
      };
      await this.saveIndex(index);
    });
  }

  async markContinued(
    provider: 'opencode',
    sourceInstance: string,
    externalSessionId: string,
  ): Promise<void> {
    await this.withImportLock(
      provider,
      sourceInstance,
      externalSessionId,
      async () => {
        await this.withIndexLock(async () => {
          const index = await this.loadIndex();
          const key = makeLookupKey(
            provider,
            sourceInstance,
            externalSessionId,
          );
          const existing = index.records[key];
          if (existing && !existing.continuedInM31a) {
            existing.continuedInM31a = true;
            existing.updatedAt = new Date().toISOString();
            await this.saveIndex(index);
          }
        });
      },
    );
  }
}
function formatToolActivitySummary(activity: ExternalToolActivity): string {
  const parts: string[] = [
    `[Historical OpenCode tool (${activity.state})] ${activity.name}`,
  ];
  if (activity.command) {
    parts.push(`Command: \`${activity.command}\``);
  } else if (activity.args && Object.keys(activity.args).length > 0) {
    const serialized = JSON.stringify(activity.args);
    parts.push(
      `Args: ${serialized.length > 400 ? `${serialized.slice(0, 397)}...` : serialized}`,
    );
  }
  if (activity.exitCode !== undefined) {
    parts.push(`Exit code: ${activity.exitCode}`);
  }
  if (activity.fileReferences && activity.fileReferences.length > 0) {
    parts.push(
      `Files: ${activity.fileReferences.map((f) => `${f.path}${f.status ? ` (${f.status})` : ''}`).join(', ')}`,
    );
  }
  if (activity.error) {
    parts.push(`Error: ${activity.error}`);
  }
  if (activity.output) {
    const preview =
      activity.output.length > 1200
        ? `${activity.output.slice(0, 1197)}...`
        : activity.output;
    parts.push(`Output:\n${preview}`);
  }
  return redactTranscriptSecrets(parts.join('\n'));
}

function convertExternalMessageToRecords(
  msg: ExternalMessage,
  index: number,
): MessageRecord[] {
  const records: MessageRecord[] = [];
  const baseId = `oc-${sanitizeFilenamePart(msg.id) || index}`;

  if (msg.kind === 'user') {
    const textParts: string[] = [];
    if (msg.text.trim()) {
      textParts.push(msg.text.trim());
    }
    if (msg.fileReferences.length > 0) {
      textParts.push(`[Referenced files: ${msg.fileReferences.join(', ')}]`);
    }
    const content = redactTranscriptSecrets(textParts.join('\n\n'));
    if (content) {
      records.push({
        id: `${baseId}-user`,
        type: 'user',
        timestamp: msg.timestamp,
        content: [{ text: content }],
      });
    }
    return records;
  }

  if (msg.kind === 'assistant') {
    // Only record visible assistant text as `m31a` (never hidden reasoning, never fake completions).
    if (msg.text.trim()) {
      const modelLabel = msg.model?.modelId
        ? msg.model.providerId
          ? `${msg.model.providerId}/${msg.model.modelId}`
          : msg.model.modelId
        : undefined;
      records.push({
        id: `${baseId}-assistant`,
        type: 'm31a',
        timestamp: msg.timestamp,
        content: [{ text: redactTranscriptSecrets(msg.text.trim()) }],
        ...(modelLabel ? { model: `opencode:${modelLabel}` } : {}),
      });
    }

    // Preserve external tool invocations strictly as read-only `info` records so
    // `convertSessionToClientHistory` NEVER turns them into executable toolCalls.
    if (msg.toolActivities.length > 0) {
      const activityText = msg.toolActivities
        .map((activity) => formatToolActivitySummary(activity))
        .join('\n\n---\n\n');
      records.push({
        id: `${baseId}-tools`,
        type: 'info',
        timestamp: msg.timestamp,
        content: activityText,
      });
    }

    if (msg.isIncomplete || msg.error) {
      const notice = msg.error
        ? `[OpenCode interrupted turn (${msg.error.type ?? 'error'}): ${msg.error.message}]`
        : `[OpenCode assistant turn was interrupted before completion (${msg.isStreaming ? 'streaming' : 'incomplete'}).]`;
      records.push({
        id: `${baseId}-incomplete`,
        type: 'warning',
        timestamp: msg.timestamp,
        content: redactTranscriptSecrets(notice),
      });
    }

    return records;
  }

  // Non-user/non-assistant OpenCode messages remain strictly historical `info`
  // or `warning` records (never elevated to system instructions or user turns).
  const chunks: string[] = [];
  if (msg.kind === 'shell') {
    chunks.push(`[Historical OpenCode shell] ${msg.shellCommand ?? ''}`);
    if (msg.shellExitCode !== undefined) {
      chunks.push(`Exit code: ${msg.shellExitCode}`);
    }
    if (msg.shellOutput) {
      chunks.push(msg.shellOutput);
    }
  } else if (msg.kind === 'system') {
    chunks.push(
      `[Historical OpenCode system note — not M31A system instructions]\n${msg.text}`,
    );
  } else if (msg.kind === 'compaction') {
    chunks.push(`[Historical OpenCode compaction summary]\n${msg.text}`);
  } else if (msg.kind === 'idle') {
    const errText = msg.error ? ` — ${msg.error.message}` : '';
    chunks.push(`[OpenCode session lifecycle: idle${errText}]`);
  } else {
    const label = msg.rawType || msg.kind;
    if (msg.text.trim()) {
      chunks.push(`[Historical OpenCode ${label}]\n${msg.text.trim()}`);
    } else if (msg.error) {
      chunks.push(`[Historical OpenCode ${label} error: ${msg.error.message}]`);
    }
  }

  const infoText = redactTranscriptSecrets(chunks.join('\n').trim());
  if (infoText) {
    records.push({
      id: `${baseId}-${msg.kind}`,
      type: msg.error ? 'warning' : 'info',
      timestamp: msg.timestamp,
      content: infoText,
    });
  }

  return records;
}

function pendingItemsCountNote(
  transcript: ExternalNormalizedTranscript,
): string {
  const count = transcript.pendingInboxItems?.length ?? 0;
  return count > 0 ? ` (${count} pending item(s) preserved below)` : '';
}

/**
 * Converts a normalized OpenCode transcript into native M31A `MessageRecord[]`
 * while keeping historical tool executions strictly read-only (`info` records).
 */
export function convertOpenCodeTranscriptToNativeMessages(
  transcript: ExternalNormalizedTranscript,
  importedAtIso: string,
  assessment?: ContinuationAssessment,
): MessageRecord[] {
  const messages: MessageRecord[] = [];
  const scopeLabel =
    transcript.session.discoveryScope === 'global'
      ? 'global API'
      : 'project-scoped CLI';

  messages.push({
    id: `oc-import-banner-${deriveStableId([transcript.session.externalSessionId, importedAtIso])}`,
    type: 'info',
    timestamp: importedAtIso,
    content: redactTranscriptSecrets(
      [
        `Imported OpenCode session "${transcript.session.title}" (${transcript.session.externalSessionId})`,
        `Source scope: ${scopeLabel}${transcript.providerVersion ? ` · OpenCode ${transcript.providerVersion}` : ''}`,
        `Snapshot taken at ${transcript.snapshotTakenAt}${transcript.snapshotIsActive ? ' (source session was active)' : ''}${transcript.hasInterruptedTurn ? ' (interrupted turn detected)' : ''}.`,
        `Transcript completeness: ${transcript.transcriptCompleteness ?? 'unverified'} · Pending inbox: ${transcript.inboxState ?? 'unverified'}${transcript.inboxError ? ` (${transcript.inboxError})` : ''}${pendingItemsCountNote(transcript)}.`,
        'Historical OpenCode tool calls and shell executions below are read-only context and will not be automatically re-executed.',
      ].join('\n'),
    ),
  });

  for (let i = 0; i < transcript.messages.length; i++) {
    messages.push(
      ...convertExternalMessageToRecords(transcript.messages[i], i),
    );
  }

  // Pending (undelivered) inbox items were queued in OpenCode but never
  // delivered to that agent. User items are preserved as pending user
  // intent (labeled, never as completed turns); every other kind stays a
  // read-only historical note and never becomes an instruction.
  const pendingItems = transcript.pendingInboxItems ?? [];
  pendingItems.forEach((item, itemIndex) => {
    const baseId = `oc-inbox-${sanitizeFilenamePart(item.id) || itemIndex}`;
    const timestamp = item.timestamp ?? transcript.snapshotTakenAt;
    if (item.kind === 'user') {
      const filesNote =
        item.fileReferences.length > 0
          ? `\n[Referenced files: ${item.fileReferences.join(', ')}]`
          : '';
      const content = redactTranscriptSecrets(
        `[Undelivered pending OpenCode user request${item.delivery ? ` (${item.delivery})` : ''} — queued while the previous agent was busy; not yet answered in OpenCode]\n${item.text}${filesNote}`,
      );
      if (content) {
        messages.push({
          id: `${baseId}-user`,
          type: 'user',
          timestamp,
          content: [{ text: content }],
        });
      }
    } else {
      const detail = item.text.trim()
        ? `\n${item.text}`
        : item.kind === 'move' && item.metadata
          ? `\n${JSON.stringify(item.metadata)}`
          : '';
      messages.push({
        id: `${baseId}-${item.kind}`,
        type: 'info',
        timestamp,
        content: redactTranscriptSecrets(
          `[Historical undelivered OpenCode ${item.kind} inbox item — not a user instruction or M31A system instruction]${detail}`,
        ),
      });
    }
  });

  if (assessment) {
    messages.push({
      id: `oc-assessment-${assessment.id}`,
      type: 'info',
      timestamp: assessment.createdAt,
      content: assessment.compactBrief,
    });
  }

  return messages;
}

/**
 * Builds the active Layer-2 `HistoryTurn[]` for `M31aClient.resumeChat()` so large
 * imported histories remain within budget without discarding the original
 * objective or latest state, while Layer-1 native JSONL preserves everything.
 */
export function buildActiveContinuationHistory(
  conversation: ConversationRecord,
  assessment: ContinuationAssessment | undefined,
  charBudget = DEFAULT_ACTIVE_HISTORY_CHAR_BUDGET,
): HistoryTurn[] {
  const turns: HistoryTurn[] = [];
  const rawTurns = conversation.messages.filter(
    (m) => m.type === 'user' || m.type === 'm31a',
  );

  let totalChars = 0;
  const serializedTurns: Array<{ turn: HistoryTurn; chars: number }> = [];

  for (const msg of rawTurns) {
    const text =
      typeof msg.content === 'string'
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
              .map((p) =>
                typeof p === 'string'
                  ? p
                  : typeof p === 'object' && p !== null && 'text' in p
                    ? String((p as { text?: unknown }).text ?? '')
                    : '',
              )
              .join('\n')
          : '';
    if (!text.trim()) continue;
    const historyTurn: HistoryTurn = {
      id: msg.id,
      content: {
        role: msg.type === 'user' ? 'user' : 'model',
        parts: [{ text }],
      },
    };
    totalChars += text.length;
    serializedTurns.push({ turn: historyTurn, chars: text.length });
  }

  if (totalChars <= charBudget) {
    turns.push(...serializedTurns.map((item) => item.turn));
  } else if (serializedTurns.length > 0) {
    // Preserve first user objective turn + tail turns within budget.
    const firstUser = serializedTurns.find(
      (item) => item.turn.content.role === 'user',
    );
    let used = 0;
    const head: HistoryTurn[] = [];
    if (firstUser) {
      head.push(firstUser.turn);
      used += firstUser.chars;
    }

    const tail: HistoryTurn[] = [];
    for (let i = serializedTurns.length - 1; i >= 0; i--) {
      const candidate = serializedTurns[i];
      if (firstUser && candidate.turn.id === firstUser.turn.id) {
        continue;
      }
      if (used + candidate.chars > charBudget && tail.length > 0) {
        break;
      }
      tail.unshift(candidate.turn);
      used += candidate.chars;
    }

    turns.push(...head);
    if (tail.length < serializedTurns.length - head.length) {
      turns.push({
        id: deriveStableId([
          'oc-history-compaction-marker',
          conversation.sessionId,
        ]),
        content: {
          role: 'user',
          parts: [
            {
              text: '[Historical OpenCode transcript exceeded active context budget; middle turns are preserved in session storage and summarized in the continuation brief.]',
            },
          ],
        },
      });
    }
    turns.push(...tail);
  }

  if (assessment) {
    turns.push({
      id: `oc-active-brief-${assessment.id}`,
      content: {
        role: 'user',
        parts: [{ text: assessment.continuationInstruction }],
      },
    });
  }

  return turns;
}

function writeConversationAtomically(
  filePath: string,
  conversation: ConversationRecord,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const { messages, memoryScratchpad, historyEvents, ...metadata } =
    conversation;
  const lines: string[] = [JSON.stringify(metadata)];
  for (const msg of messages) {
    lines.push(JSON.stringify(msg));
  }
  for (const event of historyEvents ?? []) {
    lines.push(JSON.stringify({ $historyEvent: event }));
  }
  if (memoryScratchpad) {
    lines.push(JSON.stringify({ $set: { memoryScratchpad } }));
  }

  const tempPath = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 6)}`;
  try {
    fs.writeFileSync(tempPath, lines.join('\n') + '\n', 'utf8');
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup errors
    }
    throw error;
  }
}

function hasM31aContinuationActivity(
  existing: ConversationRecord,
  importRecord?: ExternalImportRecord | null,
): boolean {
  if (
    importRecord?.continuedInM31a ||
    existing.externalSource?.continuedInM31a
  ) {
    return true;
  }
  // Any non-`oc-` user/m31a message indicates the user already continued in M31A.
  return existing.messages.some(
    (m) => (m.type === 'user' || m.type === 'm31a') && !m.id.startsWith('oc-'),
  );
}

/**
 * Imports a normalized OpenCode session into a native M31A JSONL session file
 * with idempotency, source provenance, project verification, and continuation
 * assessment.
 */
async function importOpenCodeSessionUnlocked(
  transcript: ExternalNormalizedTranscript,
  options: ImportOpenCodeSessionOptions = {},
): Promise<ImportOpenCodeSessionResult> {
  const maxBytes = options.maxTranscriptBytes ?? 25 * 1024 * 1024;
  const approxSize = Buffer.byteLength(JSON.stringify(transcript), 'utf8');
  if (approxSize > maxBytes) {
    throw new ExternalImportError(
      'TRANSCRIPT_TOO_LARGE',
      `OpenCode session ${transcript.session.externalSessionId} (${Math.round(approxSize / 1024)} KiB) exceeds the maximum supported import size.`,
    );
  }

  const projectDirectory =
    options.targetProjectDirectory?.trim() ||
    transcript.session.projectDirectory?.trim();

  if (!projectDirectory) {
    throw new ExternalImportError(
      'PROJECT_DIRECTORY_MISSING',
      `OpenCode session ${transcript.session.externalSessionId} does not specify a project directory. Choose a project directory explicitly to continue.`,
    );
  }

  let dirStat: fs.Stats;
  try {
    dirStat = await fs.promises.stat(projectDirectory);
  } catch (err) {
    throw new ExternalImportError(
      'PROJECT_DIRECTORY_MISSING',
      `Project directory "${projectDirectory}" does not exist or cannot be accessed.`,
      err,
    );
  }
  if (!dirStat.isDirectory()) {
    throw new ExternalImportError(
      'PROJECT_DIRECTORY_INACCESSIBLE',
      `Project path "${projectDirectory}" is not a directory.`,
    );
  }
  try {
    await fs.promises.access(
      projectDirectory,
      fs.constants.R_OK | fs.constants.X_OK,
    );
  } catch (err) {
    throw new ExternalImportError(
      'PROJECT_DIRECTORY_INACCESSIBLE',
      `Project directory "${projectDirectory}" is not accessible.`,
      err,
    );
  }

  const storage = options.createStorage
    ? options.createStorage(projectDirectory)
    : new Storage(projectDirectory);
  await storage.initialize();

  const chatsDir = path.join(storage.getProjectTempDir(), 'chats');
  const projectHash = getProjectHash(storage.getProjectRoot());
  const registry = new ExternalImportRegistry(options.registryDir);

  let assessment: ContinuationAssessment | undefined;
  let assessmentError: string | undefined;
  const assess = options.buildAssessmentFn ?? buildContinuationAssessment;
  try {
    assessment = await assess(transcript, {
      projectDirectory,
      storage,
      readOnlyGitRunner: options.readOnlyGitRunner,
    });
  } catch (err) {
    assessmentError =
      err instanceof Error
        ? err.message
        : 'Failed to generate continuation assessment.';
  }

  const readiness = evaluateContinuationReadiness(
    transcript,
    assessment,
    assessmentError,
  );

  const now = new Date().toISOString();
  const existingRecord = await registry.find(
    'opencode',
    transcript.session.sourceInstance,
    transcript.session.externalSessionId,
  );

  let existingConversation: ConversationRecord | null = null;
  if (existingRecord && fs.existsSync(existingRecord.nativeFilePath)) {
    existingConversation = await loadConversationRecord(
      existingRecord.nativeFilePath,
    );
  }

  const continuationPrompt =
    'Continue the unfinished engineering task from the recovered OpenCode session. Verify the current project state first, respect the original requirements and constraints, and proceed with the next required step without repeating already-completed work.';

  // Case 1: Idempotent reuse when fingerprint is unchanged and target file exists
  if (
    existingRecord &&
    existingConversation &&
    existingRecord.sourceFingerprint === transcript.sourceFingerprint &&
    path.resolve(existingRecord.projectDirectory) ===
      path.resolve(projectDirectory)
  ) {
    const activeClientHistory = buildActiveContinuationHistory(
      existingConversation,
      assessment,
    );
    return {
      action: 'reused',
      resumedSessionData: {
        conversation: existingConversation,
        filePath: existingRecord.nativeFilePath,
      },
      assessment,
      assessmentError,
      readyForContinuation: readiness.ready,
      readiness,
      activeClientHistory,
      continuationPrompt,
      projectDirectory,
    };
  }

  const provenance: ExternalSessionProvenance = {
    version: 1,
    provider: 'opencode',
    externalSessionId: transcript.session.externalSessionId,
    sourceInstance: transcript.session.sourceInstance,
    projectDirectory: transcript.session.projectDirectory,
    projectId: transcript.session.projectId,
    parentSessionId: transcript.session.parentSessionId,
    createdAt: transcript.session.createdAt,
    updatedAt: transcript.session.updatedAt,
    importedAt: now,
    providerVersion: transcript.providerVersion,
    parserVersion: transcript.parserVersion || OPENCODE_PARSER_VERSION,
    sourceFingerprint: transcript.sourceFingerprint,
    continuedInM31a: false,
    ...(assessment ? { continuationAssessmentId: assessment.id } : {}),
    ...(transcript.transcriptCompleteness
      ? { transcriptCompleteness: transcript.transcriptCompleteness }
      : {}),
    ...(transcript.inboxState ? { inboxState: transcript.inboxState } : {}),
    ...(transcript.inboxError ? { inboxError: transcript.inboxError } : {}),
  };

  const convertedMessages = convertOpenCodeTranscriptToNativeMessages(
    transcript,
    now,
    assessment,
  );

  // Case 2: Source changed, but native session was NOT yet continued -> safe refresh
  if (
    existingRecord &&
    existingConversation &&
    !hasM31aContinuationActivity(existingConversation, existingRecord) &&
    path.resolve(existingRecord.projectDirectory) ===
      path.resolve(projectDirectory)
  ) {
    const refreshedConversation: ConversationRecord = {
      ...existingConversation,
      lastUpdated: now,
      summary: transcript.session.title,
      messages: convertedMessages,
      externalSource: provenance,
    };
    try {
      writeConversationAtomically(
        existingRecord.nativeFilePath,
        refreshedConversation,
      );
      await registry.upsert({
        ...existingRecord,
        sourceFingerprint: transcript.sourceFingerprint,
        updatedAt: now,
        ...(assessment ? { continuationAssessmentId: assessment.id } : {}),
        ...(transcript.transcriptCompleteness
          ? { transcriptCompleteness: transcript.transcriptCompleteness }
          : {}),
        ...(transcript.inboxState ? { inboxState: transcript.inboxState } : {}),
      });
    } catch (err) {
      throw new ExternalImportError(
        'SESSION_INIT_FAILED',
        `Failed to refresh imported M31A session: ${err instanceof Error ? err.message : String(err)}`,
        err,
      );
    }

    return {
      action: 'refreshed',
      resumedSessionData: {
        conversation: refreshedConversation,
        filePath: existingRecord.nativeFilePath,
      },
      assessment,
      assessmentError,
      readyForContinuation: readiness.ready,
      readiness,
      activeClientHistory: buildActiveContinuationHistory(
        refreshedConversation,
        assessment,
      ),
      continuationPrompt,
      projectDirectory,
    };
  }

  // Case 3: New native session (or branched new import if prior import already continued)
  const isBranchedRefresh = Boolean(
    existingRecord &&
      existingConversation &&
      hasM31aContinuationActivity(existingConversation, existingRecord),
  );

  const newSessionId = options.generateSessionId?.() ?? randomUUID();
  const safeSessionId = sanitizeFilenamePart(newSessionId);
  const fileTimestamp = now.slice(0, 16).replace(/:/g, '-');
  const shortId = safeSessionId.slice(0, 8);
  let fileName = `${SESSION_FILE_PREFIX}${fileTimestamp}-${shortId}.jsonl`;
  let collisionIndex = 1;
  while (fs.existsSync(path.join(chatsDir, fileName))) {
    fileName = `${SESSION_FILE_PREFIX}${fileTimestamp}-${collisionIndex++}-${shortId}.jsonl`;
  }
  const newFilePath = path.join(chatsDir, fileName);

  const newConversation: ConversationRecord = {
    sessionId: newSessionId,
    projectHash,
    startTime: transcript.session.createdAt || now,
    lastUpdated: now,
    summary: transcript.session.title,
    kind: 'main',
    messages: convertedMessages,
    externalSource: provenance,
    ...(isBranchedRefresh && existingConversation
      ? {
          history: {
            branch: {
              version: 2,
              conversationId:
                existingConversation.history?.branch?.conversationId ??
                existingConversation.sessionId,
              branchId: newSessionId,
              name: `OpenCode Refresh (${now.slice(0, 16).replace('T', ' ')})`,
              parentBranchId: existingConversation.sessionId,
            },
          },
        }
      : {}),
  };

  try {
    await registry.upsert({
      version: 1,
      provider: 'opencode',
      externalSessionId: transcript.session.externalSessionId,
      sourceInstance: transcript.session.sourceInstance,
      nativeSessionId: newSessionId,
      nativeFilePath: newFilePath,
      projectDirectory,
      sourceFingerprint: transcript.sourceFingerprint,
      importedAt: now,
      updatedAt: now,
      continuedInM31a: false,
      ...(assessment ? { continuationAssessmentId: assessment.id } : {}),
      ...(transcript.transcriptCompleteness
        ? { transcriptCompleteness: transcript.transcriptCompleteness }
        : {}),
      ...(transcript.inboxState ? { inboxState: transcript.inboxState } : {}),
    });
    writeConversationAtomically(newFilePath, newConversation);
  } catch (err) {
    throw new ExternalImportError(
      'SESSION_INIT_FAILED',
      `Failed to initialize native M31A session for imported OpenCode session: ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }

  return {
    action: isBranchedRefresh ? 'branched_new_import' : 'created',
    resumedSessionData: {
      conversation: newConversation,
      filePath: newFilePath,
    },
    assessment,
    assessmentError,
    readyForContinuation: readiness.ready,
    readiness,
    activeClientHistory: buildActiveContinuationHistory(
      newConversation,
      assessment,
    ),
    continuationPrompt,
    projectDirectory,
  };
}

/**
 * Imports are serialized by source identity before the registry is inspected.
 * The per-session lock covers lookup, native file creation/refresh and index
 * persistence so concurrent processes cannot create duplicate native imports.
 */
export async function importOpenCodeSession(
  transcript: ExternalNormalizedTranscript,
  options: ImportOpenCodeSessionOptions = {},
): Promise<ImportOpenCodeSessionResult> {
  const registry = new ExternalImportRegistry(options.registryDir);
  try {
    return await registry.withImportLock(
      'opencode',
      transcript.session.sourceInstance,
      transcript.session.externalSessionId,
      () => importOpenCodeSessionUnlocked(transcript, options),
    );
  } catch (error) {
    if (error instanceof ExternalImportError) {
      throw error;
    }
    const reason =
      error instanceof Error ? error.message : String(error);
    throw new ExternalImportError(
      'SESSION_INIT_FAILED',
      `OpenCode session import initialization failed: ${reason}`,
      error,
    );
  }
}
