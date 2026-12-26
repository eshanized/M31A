import { type ThoughtSummary } from '../utils/thoughtUtils.js';
import { getProjectHash } from '../utils/paths.js';
import path from 'node:path';
import * as fs from 'node:fs';
import { sanitizeFilenamePart } from '../utils/fileUtils.js';
import { isNodeError } from '../utils/errors.js';
import {
  deleteSessionArtifactsAsync,
  deleteStoredSession,
} from '../utils/sessionOperations.js';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import type {
  PartListUnion,
  GenerateContentResponseUsageMetadata,
} from '@m31a/genai';
import { debugLogger } from '../utils/debugLogger.js';
import type { AgentLoopContext } from '../config/agent-loop-context.js';
import type { HistoryTurn } from '../core/agentChatHistory.js';
import { partListUnionToString } from '../core/m31aRequest.js';
import { isIgnoredUserContent } from '../utils/sessionUtils.js';
import {
  SESSION_FILE_PREFIX,
  MAX_HISTORY_MESSAGES,
  type TokensSummary,
  type ToolCallRecord,
  type ConversationRecordExtra,
  type MessageRecord,
  type ContextArchiveRecord,
  type ConversationRecord,
  type ResumedSessionData,
  type LoadConversationOptions,
  type RewindRecord,
  type HistoryEvent,
  type HistoryEventRecord,
  type SkillActivityRecord,
  type MessagePatch,
  type MessagePatchRecord,
  type MetadataUpdateRecord,
  type PartialMetadataRecord,
  type AssistantAttemptRecord,
  type AssistantDelta,
  type AssistantTurnLifecycle,
  type AssistantTurnStatus,
} from './chatRecordingTypes.js';
import { CoreToolCallStatus } from '../scheduler/types.js';
import { coreEvents } from '../utils/events.js';
export * from './chatRecordingTypes.js';

/**
 * Warning message shown when recording is disabled due to disk full.
 */
const ENOSPC_WARNING_MESSAGE =
  'Chat recording disabled: No space left on device. ' +
  'The conversation will continue but will not be saved to disk. ' +
  'Free up disk space and restart to enable recording.';

function hasProperty<T extends string>(
  obj: unknown,
  prop: T,
): obj is { [key in T]: unknown } {
  return obj !== null && typeof obj === 'object' && prop in obj;
}

function isStringProperty<T extends string>(
  obj: unknown,
  prop: T,
): obj is { [key in T]: string } {
  return hasProperty(obj, prop) && typeof obj[prop] === 'string';
}

function isObjectProperty<T extends string>(
  obj: unknown,
  prop: T,
): obj is { [key in T]: object } {
  return (
    hasProperty(obj, prop) &&
    obj[prop] !== null &&
    typeof obj[prop] === 'object'
  );
}

function isSkillActivity(value: unknown): value is SkillActivityRecord {
  if (
    !isStringProperty(value, 'skillName') ||
    !isStringProperty(value, 'source') ||
    !isStringProperty(value, 'status') ||
    !isStringProperty(value, 'promptId')
  ) {
    return false;
  }
  const sourceIsValid =
    value.source === 'user-attachment' || value.source === 'agent-activation';
  const validStatuses = new Set([
    'available',
    'requested',
    'awaiting_approval',
    'attached',
    'loaded',
    'failed',
    'cancelled',
    'not_activated',
  ]);
  return (
    sourceIsValid &&
    validStatuses.has(value.status) &&
    (!hasProperty(value, 'agentId') || typeof value.agentId === 'string') &&
    (!hasProperty(value, 'callId') || typeof value.callId === 'string') &&
    (!hasProperty(value, 'parentCallId') ||
      typeof value.parentCallId === 'string') &&
    (!hasProperty(value, 'error') || typeof value.error === 'string')
  );
}

function isHistoryEvent(value: unknown): value is HistoryEvent {
  if (
    !isStringProperty(value, 'id') ||
    !isStringProperty(value, 'type') ||
    !isStringProperty(value, 'conversationId') ||
    !isStringProperty(value, 'branchId') ||
    !isStringProperty(value, 'timestamp') ||
    !hasProperty(value, 'version') ||
    value.version !== 2
  ) {
    return false;
  }
  if (value.type === 'skill.activity') {
    return (
      isObjectProperty(value, 'skillActivity') &&
      isSkillActivity(value.skillActivity)
    );
  }
  return (
    value.type === 'branch.created' || value.type === 'session.metadata.updated'
  );
}

function isHistoryEventRecord(record: unknown): record is HistoryEventRecord {
  return (
    isObjectProperty(record, '$historyEvent') &&
    isHistoryEvent(record.$historyEvent)
  );
}

function filterValidHistoryEvents(value: unknown): HistoryEvent[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((event): event is HistoryEvent => isHistoryEvent(event));
}

function isRewindRecord(record: unknown): record is RewindRecord {
  return isStringProperty(record, '$rewindTo');
}

function isMessagePatchRecord(record: unknown): record is MessagePatchRecord {
  return isObjectProperty(record, '$patch');
}

function isMessageRecord(record: unknown): record is MessageRecord {
  return isStringProperty(record, 'id') && !hasProperty(record, '$patch');
}

function isContextArchiveRecord(
  record: unknown,
): record is { $contextArchive: ContextArchiveRecord } {
  if (!isRecordObject(record)) return false;
  const archive = record['$contextArchive'];
  if (!isRecordObject(archive)) return false;

  const sourceMessageIds = archive['sourceMessageIds'];
  const replacementMessageIds = archive['replacementMessageIds'];
  const messages = archive['messages'];
  const archiveId = archive['id'];
  const archiveCreatedAt = archive['createdAt'];

  return (
    archive['version'] === 1 &&
    typeof archiveId === 'string' &&
    typeof archiveCreatedAt === 'string' &&
    archive['reason'] === 'history-compaction' &&
    Array.isArray(sourceMessageIds) &&
    sourceMessageIds.every((id: unknown) => typeof id === 'string') &&
    Array.isArray(replacementMessageIds) &&
    replacementMessageIds.every((id: unknown) => typeof id === 'string') &&
    Array.isArray(messages) &&
    messages.every((message: unknown) => isMessageRecord(message))
  );
}

function isMetadataUpdateRecord(
  record: unknown,
): record is MetadataUpdateRecord {
  return isObjectProperty(record, '$set');
}

function isPartialMetadataRecord(
  record: unknown,
): record is PartialMetadataRecord {
  return (
    isStringProperty(record, 'sessionId') &&
    isStringProperty(record, 'projectHash')
  );
}

function isTextPart(part: unknown): part is { text: string } {
  return isStringProperty(part, 'text');
}

const ASSISTANT_TURN_STATUSES: ReadonlySet<string> = new Set([
  'streaming',
  'completed',
  'interrupted',
  'cancelled',
  'failed',
  'superseded',
]);

function isAssistantTurnStatus(value: unknown): value is AssistantTurnStatus {
  return typeof value === 'string' && ASSISTANT_TURN_STATUSES.has(value);
}

function isNumberProperty<T extends string>(
  obj: unknown,
  prop: T,
): obj is { [key in T]: number } {
  return hasProperty(obj, prop) && typeof obj[prop] === 'number';
}

function isAssistantDelta(value: unknown): value is AssistantDelta {
  return (
    isRecordObject(value) &&
    isStringProperty(value, 'id') &&
    isStringProperty(value, 'attemptId') &&
    isNumberProperty(value, 'seq') &&
    isStringProperty(value, 'text') &&
    isStringProperty(value, 'timestamp')
  );
}

function isAssistantTurnLifecycle(
  value: unknown,
): value is AssistantTurnLifecycle {
  return (
    isRecordObject(value) &&
    isAssistantTurnStatus(value['status']) &&
    isStringProperty(value, 'id') &&
    isStringProperty(value, 'attemptId') &&
    isStringProperty(value, 'timestamp')
  );
}

function isAssistantDeltaRecord(
  record: unknown,
): record is { $assistantDelta: AssistantDelta } {
  return (
    isObjectProperty(record, '$assistantDelta') &&
    isAssistantDelta(record.$assistantDelta)
  );
}

function isAssistantTurnRecord(
  record: unknown,
): record is { $assistantTurn: AssistantTurnLifecycle } {
  return (
    isObjectProperty(record, '$assistantTurn') &&
    isAssistantTurnLifecycle(record.$assistantTurn)
  );
}

/**
 * Appends visible text to a message content value in place where possible.
 * Streaming turns keep content as a plain string, so this is normally a
 * string concatenation; part-array content merges into a trailing text part.
 */
function appendVisibleTextToContent(
  content: PartListUnion,
  text: string,
): PartListUnion {
  if (typeof content === 'string') {
    return content + text;
  }
  if (Array.isArray(content)) {
    const last = content.at(-1);
    if (
      last &&
      isRecordObject(last) &&
      isStringProperty(last, 'text') &&
      !('functionCall' in last) &&
      !('functionResponse' in last)
    ) {
      return [...content.slice(0, -1), { ...last, text: last.text + text }];
    }
    return [...content, { text }];
  }
  if (content && isRecordObject(content) && isStringProperty(content, 'text')) {
    return { ...content, text: content.text + text };
  }
  return text;
}

interface AssistantAttemptAccum extends AssistantAttemptRecord {
  /** Highest delta seq applied (replay idempotency). */
  seqMax: number;
  hasText: boolean;
}

function compareAttempts(
  a: AssistantAttemptRecord,
  b: AssistantAttemptRecord,
): number {
  if (a.startedAt !== b.startedAt) return a.startedAt < b.startedAt ? -1 : 1;
  if (a.attemptIndex !== b.attemptIndex) return a.attemptIndex - b.attemptIndex;
  return a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0;
}

export interface AssistantTurnHandle {
  turnId: string;
  messageId: string;
  attemptId: string;
  attemptIndex: number;
}

export interface PersistenceErrorInfo {
  code: string;
  message: string;
  timestamp: string;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

interface ContentFingerprint {
  digest: string;
}

interface MessageMeta {
  id: string;
  type: MessageRecord['type'];
  isResumable: boolean;
  contentFp: ContentFingerprint;
  turnStatus?: AssistantTurnStatus;
}

interface ToolCallMeta {
  id: string;
  messageId: string;
  resultFp: ContentFingerprint;
}

function computeContentDigest(value: PartListUnion | null | undefined): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  let totalLen = 0;

  const mix = (code: number): void => {
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
    totalLen++;
  };

  const mixString = (str: string): void => {
    const len = str.length;
    mix(len);
    totalLen += len;
    if (len >= 4096) {
      const buf = Buffer.from(str);
      const wordEnd = buf.length - (buf.length % 4);
      for (let i = 0; i < wordEnd; i += 4) {
        const word = buf.readUInt32LE(i);
        h1 = Math.imul(h1 ^ word, 2654435761);
        h2 = Math.imul(h2 ^ word, 1597334677);
      }
      for (let i = wordEnd; i < buf.length; i++) {
        const byte = buf[i];
        h1 = Math.imul(h1 ^ byte, 2654435761);
        h2 = Math.imul(h2 ^ byte, 1597334677);
      }
      return;
    }
    for (let i = 0; i < len; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
  };

  const visit = (val: unknown): void => {
    if (val === null) {
      mix(0);
      return;
    }
    if (val === undefined) {
      mix(6);
      return;
    }
    if (typeof val === 'string') {
      mix(1);
      mixString(val);
    } else if (typeof val === 'number') {
      mix(2);
      mixString(String(val));
    } else if (typeof val === 'boolean') {
      mix(3);
      mix(val ? 1 : 0);
    } else if (Array.isArray(val)) {
      mix(4);
      mix(val.length);
      for (let i = 0; i < val.length; i++) {
        visit(val[i]);
      }
    } else if (typeof val === 'bigint') {
      mix(8);
      mixString(val.toString());
    } else if (typeof val === 'function') {
      mix(7);
      mixString(Function.prototype.toString.call(val));
    } else if (typeof val === 'symbol') {
      mix(9);
      mixString(val.toString());
    } else if (isRecordObject(val)) {
      mix(5);
      const keys = Object.keys(val).sort();
      mix(keys.length);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        mixString(k);
        visit(val[k]);
      }
    }
  };

  visit(value);

  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${totalLen}:${h1 >>> 0}:${h2 >>> 0}`;
}

function createFingerprint(
  value: PartListUnion | null | undefined,
): ContentFingerprint {
  return {
    digest: computeContentDigest(value),
  };
}

function updateFingerprintIfChanged(
  fp: ContentFingerprint,
  nextValue: PartListUnion | null | undefined,
): boolean {
  const nextDigest = computeContentDigest(nextValue);
  if (nextDigest === fp.digest) {
    return false;
  }
  fp.digest = nextDigest;
  return true;
}

/**
 * Returns true when a stored message represents conversation content worth
 * surfacing in resume flows.
 */
export function isResumableMessageRecord(message: MessageRecord): boolean {
  const contentString = message.content
    ? partListUnionToString(message.content)
    : '';

  if (message.type === 'user') {
    return !isIgnoredUserContent(contentString.trim());
  }

  if (message.type === 'm31a') {
    return (
      contentString.trim().length > 0 ||
      (message.toolCalls?.length ?? 0) > 0 ||
      (message.thoughts?.length ?? 0) > 0
    );
  }

  return false;
}

export function hasResumableConversationContent(
  messages?: readonly MessageRecord[],
): boolean {
  return (
    messages?.some((message) => isResumableMessageRecord(message)) ?? false
  );
}

type LoadedConversationResult = ConversationRecord & {
  messageCount?: number;
  userMessageCount?: number;
  firstUserMessage?: string;
  hasResumableContent?: boolean;
  memoryScratchpadIsStale?: boolean;
};

function createJsonlRecordAccumulator(options?: LoadConversationOptions) {
  let metadata: Partial<ConversationRecord> = {};
  const messagesMap = new Map<string, MessageRecord>();
  const archivedMessages: MessageRecord[] = [];
  const contextArchives: ContextArchiveRecord[] = [];
  const historyEvents: HistoryEvent[] = [];
  const messageIds: string[] = [];
  const messageKinds = new Map<
    string,
    { isUser: boolean; isResumable: boolean }
  >();
  let isTrackingMemoryScratchpadFreshness = false;
  let memoryScratchpadIsStale = false;
  let firstUserMessageStr: string | undefined;
  const attemptsMap = new Map<string, AssistantAttemptAccum>();
  const canonicalAttemptByMessage = new Map<
    string,
    { attemptId: string; attemptIndex: number }
  >();
  /**
   * Canonical text established by a $patch content write. A delta that
   * arrives after the patch (late flush of a retained buffer) must not
   * append again when its accumulated attempt text is already covered
   * by the patch; attempt records still accumulate it normally.
   */
  const patchContentByMessage = new Map<string, string>();

  const upsertAttemptFromMessage = (record: MessageRecord): void => {
    if (record.type !== 'm31a' || !isStringProperty(record, 'attemptId')) {
      return;
    }
    const attemptId = record.attemptId;
    const attemptIndex =
      typeof record.attemptIndex === 'number' ? record.attemptIndex : 0;
    const timestamp =
      typeof record.timestamp === 'string'
        ? record.timestamp
        : new Date().toISOString();
    let attempt = attemptsMap.get(attemptId);
    if (!attempt) {
      const initialText = options?.metadataOnly
        ? ''
        : partListUnionToString(record.content ?? '').trim()
          ? partListUnionToString(record.content ?? '')
          : '';
      attempt = {
        attemptId,
        turnId:
          typeof record.turnId === 'string' && record.turnId
            ? record.turnId
            : record.id,
        messageId: record.id,
        attemptIndex,
        status: isAssistantTurnStatus(record.turnStatus)
          ? record.turnStatus
          : 'streaming',
        model: record.model,
        promptId: record.promptId,
        userMessageId: record.userMessageId,
        startedAt: record.startedAt ?? timestamp,
        updatedAt: timestamp,
        completedAt: record.completedAt,
        content: initialText,
        seqMax: 0,
        hasText: initialText.length > 0,
      };
      attemptsMap.set(attemptId, attempt);
    } else {
      if (isAssistantTurnStatus(record.turnStatus)) {
        attempt.status = record.turnStatus;
      }
      attempt.updatedAt = timestamp;
      if (record.model) attempt.model = record.model;
      if (record.promptId) attempt.promptId = record.promptId;
      if (record.userMessageId) attempt.userMessageId = record.userMessageId;
      if (record.completedAt) attempt.completedAt = record.completedAt;
      if (!attempt.hasText && !options?.metadataOnly) {
        const text = partListUnionToString(record.content ?? '');
        if (text) {
          attempt.content = text;
          attempt.hasText = true;
        }
      }
    }
    const canonical = canonicalAttemptByMessage.get(record.id);
    if (
      !canonical ||
      attemptIndex >= canonical.attemptIndex ||
      canonical.attemptId === attemptId
    ) {
      canonicalAttemptByMessage.set(record.id, { attemptId, attemptIndex });
    }
  };

  const deleteAttemptsForMessages = (messageIds: Iterable<string>): void => {
    const removed = new Set(messageIds);
    if (removed.size === 0) return;
    for (const [attemptId, attempt] of attemptsMap) {
      if (removed.has(attempt.messageId)) {
        attemptsMap.delete(attemptId);
      }
    }
    for (const messageId of removed) {
      canonicalAttemptByMessage.delete(messageId);
      patchContentByMessage.delete(messageId);
    }
  };

  const applyAssistantDelta = (delta: AssistantDelta): void => {
    let attempt = attemptsMap.get(delta.attemptId);
    if (!attempt) {
      attempt = {
        attemptId: delta.attemptId,
        turnId: delta.id,
        messageId: delta.id,
        attemptIndex: 0,
        status: 'streaming',
        startedAt: delta.timestamp,
        updatedAt: delta.timestamp,
        content: '',
        seqMax: 0,
        hasText: false,
      };
      attemptsMap.set(delta.attemptId, attempt);
    }
    if (delta.seq <= attempt.seqMax) {
      return; // Duplicate replay of an already-applied delta.
    }
    attempt.seqMax = delta.seq;
    attempt.updatedAt = delta.timestamp;
    if (delta.text) {
      attempt.hasText = true;
      if (!options?.metadataOnly) {
        attempt.content += delta.text;
      }
    }
    const canonical = canonicalAttemptByMessage.get(delta.id);
    if (!canonical) {
      canonicalAttemptByMessage.set(delta.id, {
        attemptId: delta.attemptId,
        attemptIndex: attempt.attemptIndex,
      });
    }
    const isCanonical =
      canonicalAttemptByMessage.get(delta.id)?.attemptId === delta.attemptId;
    if (!options?.metadataOnly && isCanonical && delta.text) {
      const existing = messagesMap.get(delta.id);
      if (existing) {
        const patchText = patchContentByMessage.get(delta.id);
        if (patchText !== undefined) {
          if (
            attempt.content === patchText ||
            patchText.startsWith(attempt.content)
          ) {
            // Late delta already covered by the patch: canonical content
            // is already correct; appending would duplicate the text.
          } else if (attempt.content.startsWith(patchText)) {
            existing.content = attempt.content;
          }
          // Divergent attempt text: the patch remains canonical.
        } else {
          existing.content = appendVisibleTextToContent(
            existing.content ?? '',
            delta.text,
          );
        }
      }
    }
    if (options?.metadataOnly && isCanonical && delta.text) {
      const kind = messageKinds.get(delta.id);
      if (kind && !kind.isUser) {
        kind.isResumable = true;
      }
    }
  };

  const applyAssistantTurn = (turn: AssistantTurnLifecycle): void => {
    let attempt = attemptsMap.get(turn.attemptId);
    const isTerminal = (status: AssistantTurnStatus): boolean =>
      status !== 'streaming';
    if (!attempt) {
      attempt = {
        attemptId: turn.attemptId,
        turnId: turn.turnId || turn.id,
        messageId: turn.id,
        attemptIndex:
          typeof turn.attemptIndex === 'number' ? turn.attemptIndex : 0,
        status: turn.status,
        model: turn.model,
        promptId: turn.promptId,
        userMessageId: turn.userMessageId,
        startedAt: turn.startedAt ?? turn.timestamp,
        updatedAt: turn.timestamp,
        completedAt: turn.completedAt,
        content: '',
        seqMax: 0,
        hasText: false,
        error: turn.error,
      };
      attemptsMap.set(turn.attemptId, attempt);
    } else {
      // Never downgrade a terminal attempt (e.g. a redundant recovery pass
      // must not turn a completed attempt into an interrupted one). A failed
      // attempt may still be superseded by a later retry.
      const downgrade =
        isTerminal(attempt.status) &&
        (turn.status === 'streaming' || turn.status === 'interrupted');
      const completedOverwrite =
        attempt.status === 'completed' && turn.status !== 'completed';
      if (!downgrade && !completedOverwrite) {
        attempt.status = turn.status;
      }
      attempt.updatedAt = turn.timestamp;
      if (turn.model) attempt.model = turn.model;
      if (turn.promptId) attempt.promptId = turn.promptId;
      if (turn.userMessageId) attempt.userMessageId = turn.userMessageId;
      if (turn.startedAt) attempt.startedAt = turn.startedAt;
      if (turn.completedAt) attempt.completedAt = turn.completedAt;
      if (turn.error) attempt.error = turn.error;
      else if (turn.status === 'streaming') attempt.error = undefined;
    }
    const canonical = canonicalAttemptByMessage.get(turn.id);
    const isNewerAttempt =
      !canonical || attempt.attemptIndex >= canonical.attemptIndex;
    if (isNewerAttempt) {
      const previousCanonicalId = canonical?.attemptId;
      canonicalAttemptByMessage.set(turn.id, {
        attemptId: turn.attemptId,
        attemptIndex: attempt.attemptIndex,
      });
      if (
        turn.status === 'streaming' &&
        previousCanonicalId &&
        previousCanonicalId !== turn.attemptId &&
        !options?.metadataOnly
      ) {
        // A fresh attempt restarts the canonical content; the previous
        // attempt's text remains available in its own attempt record.
        const existing = messagesMap.get(turn.id);
        if (existing) {
          existing.content = '';
          patchContentByMessage.delete(turn.id);
        }
      }
    }
    if (!options?.metadataOnly) {
      const existing = messagesMap.get(turn.id);
      const isCanonical =
        canonicalAttemptByMessage.get(turn.id)?.attemptId === turn.attemptId;
      if (existing && existing.type === 'm31a' && isCanonical) {
        existing.turnStatus = attempt.status;
        existing.attemptId = attempt.attemptId;
        existing.attemptIndex = attempt.attemptIndex;
        existing.turnId = attempt.turnId;
        if (attempt.model) existing.model = attempt.model;
        if (attempt.promptId) existing.promptId = attempt.promptId;
        if (attempt.userMessageId)
          existing.userMessageId = attempt.userMessageId;
        if (attempt.completedAt) existing.completedAt = attempt.completedAt;
      }
    } else if (
      canonicalAttemptByMessage.get(turn.id)?.attemptId === turn.attemptId
    ) {
      const kind = messageKinds.get(turn.id);
      if (kind && !kind.isUser && attempt.hasText) {
        kind.isResumable = true;
      }
    }
  };

  const applySinglePatch = (patch: MessagePatch) => {
    if (options?.metadataOnly) {
      if ('content' in patch && patch.content !== undefined) {
        const kind = messageKinds.get(patch.id);
        if (kind) {
          const contentStr = partListUnionToString(patch.content).trim();
          if (kind.isUser) {
            kind.isResumable = !isIgnoredUserContent(contentStr);
          } else if (contentStr.length > 0) {
            kind.isResumable = true;
          }
        }
      }
      return;
    }

    const existing = messagesMap.get(patch.id);
    if (!existing) return;

    if ('content' in patch && patch.content !== undefined) {
      existing.content = patch.content;
      patchContentByMessage.set(
        patch.id,
        partListUnionToString(patch.content ?? ''),
      );
    }
    if (existing.type === 'm31a') {
      if ('thoughts' in patch && patch.thoughts !== undefined) {
        existing.thoughts = patch.thoughts;
      }
      if ('tokens' in patch && patch.tokens !== undefined) {
        existing.tokens = patch.tokens;
      }
      if ('model' in patch && patch.model !== undefined) {
        existing.model = patch.model;
      }
      if ('turnStatus' in patch && isAssistantTurnStatus(patch.turnStatus)) {
        existing.turnStatus = patch.turnStatus;
      }
      if ('completedAt' in patch && patch.completedAt !== undefined) {
        existing.completedAt = patch.completedAt;
      }
    }
    if (
      Array.isArray(patch.toolCalls) &&
      existing.type === 'm31a' &&
      existing.toolCalls
    ) {
      for (const tcPatch of patch.toolCalls) {
        const tc = existing.toolCalls.find((t) => t.id === tcPatch.id);
        if (!tc) continue;
        if ('result' in tcPatch) {
          tc.result = tcPatch.result;
        }
        if (tcPatch.status) {
          tc.status = tcPatch.status;
          if (
            tcPatch.status === CoreToolCallStatus.Executing &&
            !tc.executionStartedAt
          ) {
            tc.executionStartedAt = tcPatch.statusTimestamp;
          }
          if (
            (tcPatch.status === CoreToolCallStatus.Success ||
              tcPatch.status === CoreToolCallStatus.Error ||
              tcPatch.status === CoreToolCallStatus.Cancelled) &&
            tcPatch.statusTimestamp
          ) {
            tc.completedAt = tcPatch.statusTimestamp;
          }
        }
      }
    }
  };

  const processLine = (line: string) => {
    if (!line.trim()) return;
    try {
      const record = JSON.parse(line) as unknown;
      if (isHistoryEventRecord(record)) {
        historyEvents.push(record.$historyEvent);
      } else if (isContextArchiveRecord(record)) {
        if (options?.metadataOnly) {
          // Session indexes need provenance and counts, not the potentially
          // very large archived tool outputs themselves.
          contextArchives.push({
            ...record.$contextArchive,
            messages: [],
          });
        } else {
          contextArchives.push(record.$contextArchive);
          archivedMessages.push(...record.$contextArchive.messages);
        }
      } else if (isAssistantDeltaRecord(record)) {
        applyAssistantDelta(record.$assistantDelta);
      } else if (isAssistantTurnRecord(record)) {
        applyAssistantTurn(record.$assistantTurn);
      } else if (isRewindRecord(record)) {
        if (isTrackingMemoryScratchpadFreshness) {
          memoryScratchpadIsStale = true;
        }
        const rewindId = record.$rewindTo;
        if (options?.metadataOnly) {
          const idx = messageIds.indexOf(rewindId);
          if (idx !== -1) {
            const removedIds = messageIds.splice(idx);
            for (const removedId of removedIds) {
              messageKinds.delete(removedId);
            }
            deleteAttemptsForMessages(removedIds);
          } else {
            messageIds.length = 0;
            messageKinds.clear();
            attemptsMap.clear();
            canonicalAttemptByMessage.clear();
            patchContentByMessage.clear();
          }
        } else {
          let found = false;
          const idsToDelete: string[] = [];
          for (const [id] of messagesMap) {
            if (id === rewindId) found = true;
            if (found) idsToDelete.push(id);
          }
          if (found) {
            for (const id of idsToDelete) {
              messagesMap.delete(id);
            }
            deleteAttemptsForMessages(idsToDelete);
          } else {
            messagesMap.clear();
            attemptsMap.clear();
            canonicalAttemptByMessage.clear();
            patchContentByMessage.clear();
          }
        }
      } else if (isMessagePatchRecord(record)) {
        if (isTrackingMemoryScratchpadFreshness) {
          memoryScratchpadIsStale = true;
        }
        const patchObj = record.$patch;
        if (isStringProperty(patchObj, 'id')) {
          applySinglePatch(patchObj as MessagePatch);
        }
        if (
          hasProperty(patchObj, 'updates') &&
          Array.isArray(patchObj.updates)
        ) {
          for (const update of patchObj.updates) {
            if (isStringProperty(update, 'id')) {
              applySinglePatch(update as MessagePatch);
            }
          }
        }
        if (
          hasProperty(patchObj, 'removeIds') &&
          Array.isArray(patchObj.removeIds)
        ) {
          for (const remId of patchObj.removeIds) {
            if (typeof remId !== 'string') continue;
            if (options?.metadataOnly) {
              const idx = messageIds.indexOf(remId);
              if (idx !== -1) {
                messageIds.splice(idx, 1);
              }
              messageKinds.delete(remId);
            } else {
              messagesMap.delete(remId);
            }
            deleteAttemptsForMessages([remId]);
          }
        }
        if (
          hasProperty(patchObj, 'orderIds') &&
          Array.isArray(patchObj.orderIds)
        ) {
          if (options?.metadataOnly) {
            const orderSet = new Set<string>();
            const orderedIds: string[] = [];
            for (const id of patchObj.orderIds) {
              if (typeof id === 'string' && messageKinds.has(id)) {
                orderSet.add(id);
                orderedIds.push(id);
              }
            }
            const prefixIds = messageIds.filter((id) => !orderSet.has(id));
            messageIds.length = 0;
            messageIds.push(...prefixIds, ...orderedIds);
          } else {
            const orderSet = new Set<string>();
            const orderedEntries: Array<[string, MessageRecord]> = [];
            for (const id of patchObj.orderIds) {
              if (typeof id === 'string') {
                const msg = messagesMap.get(id);
                if (msg) {
                  orderSet.add(id);
                  orderedEntries.push([id, msg]);
                }
              }
            }
            const prefixEntries: Array<[string, MessageRecord]> = [];
            for (const [id, msg] of messagesMap) {
              if (!orderSet.has(id)) {
                prefixEntries.push([id, msg]);
              }
            }
            messagesMap.clear();
            for (const [id, msg] of prefixEntries) {
              messagesMap.set(id, msg);
            }
            for (const [id, msg] of orderedEntries) {
              messagesMap.set(id, msg);
            }
          }
        }
      } else if (isMessageRecord(record)) {
        if (isTrackingMemoryScratchpadFreshness) {
          memoryScratchpadIsStale = true;
        }
        const id = record.id;
        const isUser = hasProperty(record, 'type') && record.type === 'user';
        const isResumable = isResumableMessageRecord(record);
        if (options?.metadataOnly) {
          if (!messageKinds.has(id)) {
            messageIds.push(id);
          }
          messageKinds.set(id, { isUser, isResumable });
        }
        if (
          !firstUserMessageStr &&
          isUser &&
          hasProperty(record, 'content') &&
          record['content'] &&
          isResumable
        ) {
          const rawContent = record['content'];
          if (Array.isArray(rawContent)) {
            firstUserMessageStr = rawContent
              .map((p: unknown) => (isTextPart(p) ? p['text'] : ''))
              .join('');
          } else if (typeof rawContent === 'string') {
            firstUserMessageStr = rawContent;
          }
        }

        upsertAttemptFromMessage(record);
        if (!options?.metadataOnly) {
          patchContentByMessage.delete(id);
          const canonical = canonicalAttemptByMessage.get(id);
          const canonicalAttempt = canonical
            ? attemptsMap.get(canonical.attemptId)
            : undefined;
          if (
            canonicalAttempt &&
            canonicalAttempt.hasText &&
            !partListUnionToString(record.content ?? '')
          ) {
            // Attempt lines replayed before this message (rewritten files):
            // restore the accumulated delta text onto the canonical message.
            record.content = canonicalAttempt.content;
          }
          messagesMap.set(id, record);
          if (options?.maxMessages && messagesMap.size > options.maxMessages) {
            const firstKey = messagesMap.keys().next().value;
            if (typeof firstKey === 'string') messagesMap.delete(firstKey);
          }
        }
      } else if (isMetadataUpdateRecord(record)) {
        if (hasProperty(record.$set, 'memoryScratchpad')) {
          isTrackingMemoryScratchpadFreshness = Boolean(
            record.$set.memoryScratchpad,
          );
          memoryScratchpadIsStale = false;
        }
        if (
          hasProperty(record.$set, 'messages') &&
          Array.isArray(record.$set.messages)
        ) {
          messagesMap.clear();
          attemptsMap.clear();
          canonicalAttemptByMessage.clear();
          patchContentByMessage.clear();
          if (options?.metadataOnly) {
            messageIds.length = 0;
            messageKinds.clear();
          }
          for (const msg of record.$set.messages) {
            if (isMessageRecord(msg)) {
              const id = msg.id;
              const isUser = msg.type === 'user';
              const isResumable = isResumableMessageRecord(msg);

              if (options?.metadataOnly) {
                messageIds.push(id);
                messageKinds.set(id, {
                  isUser,
                  isResumable,
                });
              } else {
                messagesMap.set(id, msg);
              }
              upsertAttemptFromMessage(msg);

              if (
                !firstUserMessageStr &&
                isUser &&
                isResumable &&
                msg.content &&
                (Array.isArray(msg.content) || typeof msg.content === 'string')
              ) {
                if (Array.isArray(msg.content)) {
                  firstUserMessageStr = msg.content
                    .map((p: unknown) => (isTextPart(p) ? p.text : ''))
                    .join('');
                } else {
                  firstUserMessageStr = msg.content;
                }
              }
            }
          }
        }
        metadata = {
          ...metadata,
          ...record.$set,
        };
      } else if (isPartialMetadataRecord(record)) {
        metadata = { ...metadata, ...record };
        if (hasProperty(record, 'messages') && Array.isArray(record.messages)) {
          for (const msg of record.messages) {
            if (isMessageRecord(msg)) {
              const id = msg.id;
              const isUser = msg.type === 'user';
              const isResumable = isResumableMessageRecord(msg);

              if (options?.metadataOnly) {
                messageIds.push(id);
                messageKinds.set(id, {
                  isUser,
                  isResumable,
                });
              } else {
                messagesMap.set(id, msg);
              }
              upsertAttemptFromMessage(msg);

              if (
                !firstUserMessageStr &&
                isUser &&
                isResumable &&
                msg.content &&
                (Array.isArray(msg.content) || typeof msg.content === 'string')
              ) {
                if (Array.isArray(msg.content)) {
                  firstUserMessageStr = msg.content
                    .map((p: unknown) => (isTextPart(p) ? p.text : ''))
                    .join('');
                } else {
                  firstUserMessageStr = msg.content;
                }
              }
            }
          }
        }
      }
    } catch {
      // ignore parse errors on individual lines
    }
  };

  const finalize = (): LoadedConversationResult | null => {
    if (!metadata.sessionId || !metadata.projectHash) {
      return null;
    }

    const loadedMessages = Array.from(messagesMap.values());
    const metadataFirstUserMessage =
      loadedMessages.find(
        (message) =>
          message.type === 'user' && isResumableMessageRecord(message),
      ) ?? null;
    let fallbackFirstUserMessage = firstUserMessageStr;
    if (!fallbackFirstUserMessage && metadataFirstUserMessage) {
      const rawContent = metadataFirstUserMessage.content;
      if (Array.isArray(rawContent)) {
        fallbackFirstUserMessage = rawContent
          .map((part: unknown) => (isTextPart(part) ? part['text'] : ''))
          .join('');
      } else if (typeof rawContent === 'string') {
        fallbackFirstUserMessage = rawContent;
      }
    }
    const userMessageCount = options?.metadataOnly
      ? Array.from(messageKinds.values()).filter((m) => m.isUser).length
      : loadedMessages.filter((m) => m.type === 'user').length;
    const hasResumableContent = options?.metadataOnly
      ? Array.from(messageKinds.values()).some((m) => m.isResumable)
      : hasResumableConversationContent(loadedMessages);

    const assistantAttempts =
      attemptsMap.size > 0
        ? Array.from(attemptsMap.values())
            .sort(compareAttempts)
            .map(
              ({ seqMax: _seqMax, hasText: _hasText, ...attempt }) => attempt,
            )
        : undefined;

    return {
      sessionId: metadata.sessionId,
      projectHash: metadata.projectHash,
      startTime: metadata.startTime || new Date().toISOString(),
      lastUpdated: metadata.lastUpdated || new Date().toISOString(),
      summary: metadata.summary,
      memoryScratchpad: metadata.memoryScratchpad,
      directories: metadata.directories,
      activeSkills: metadata.activeSkills,
      kind: metadata.kind,
      history: metadata.history,
      ...(assistantAttempts ? { assistantAttempts } : {}),
      ...(metadata.externalSource
        ? { externalSource: metadata.externalSource }
        : {}),
      historyEvents: [
        ...filterValidHistoryEvents(metadata.historyEvents),
        ...historyEvents,
      ],
      contextArchives: [
        ...(metadata.contextArchives ?? []),
        ...contextArchives,
      ],
      archivedMessages: options?.metadataOnly
        ? []
        : [...(metadata.archivedMessages ?? []), ...archivedMessages],
      messages: options?.metadataOnly ? [] : loadedMessages,
      messageCount: options?.metadataOnly
        ? loadedMessages.length || messageIds.length
        : loadedMessages.length,
      userMessageCount,
      memoryScratchpadIsStale: isTrackingMemoryScratchpadFreshness
        ? memoryScratchpadIsStale
        : undefined,
      firstUserMessage: fallbackFirstUserMessage,
      hasResumableContent,
    };
  };

  return { processLine, finalize };
}

function parseJsonlContentWithAccumulator(
  content: string,
  options?: LoadConversationOptions,
): LoadedConversationResult | null {
  const accumulator = createJsonlRecordAccumulator(options);
  let start = 0;
  while (start < content.length) {
    const nl = content.indexOf('\n', start);
    const line = nl === -1 ? content.slice(start) : content.slice(start, nl);
    accumulator.processLine(line);
    if (nl === -1) break;
    start = nl + 1;
  }
  return accumulator.finalize();
}

function isLikelyPrettyJsonPrefix(text: string): boolean {
  let i = 0;
  while (i < text.length && text.charCodeAt(i) <= 32) {
    i++;
  }
  if (i >= text.length || text.charCodeAt(i) !== 123 /* { */) {
    return false;
  }
  const nl = text.indexOf('\n', i);
  if (nl === -1) {
    return false;
  }
  const firstLine = text.slice(i, nl).trim();
  return firstLine === '{' || !firstLine.endsWith('}');
}

function loadConversationRecordSync(
  filePath: string,
  options?: LoadConversationOptions,
): LoadedConversationResult | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  try {
    const content = fs.readFileSync(filePath, 'utf8');
    if (filePath.endsWith('.json') || isLikelyPrettyJsonPrefix(content)) {
      const legacy = parseLegacyContentFallback(content, options);
      if (legacy) {
        return legacy;
      }
      return parseJsonlContentWithAccumulator(content, options);
    }

    const result = parseJsonlContentWithAccumulator(content, options);
    if (result) {
      return result;
    }
    return parseLegacyContentFallback(content, options);
  } catch (error) {
    debugLogger.error(
      'Error loading conversation record synchronously:',
      error,
    );
    return null;
  }
}

export async function loadConversationRecord(
  filePath: string,
  options?: LoadConversationOptions,
): Promise<LoadedConversationResult | null> {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  try {
    if (filePath.endsWith('.json')) {
      const fileContent = await fs.promises.readFile(filePath, 'utf8');
      const legacy = parseLegacyContentFallback(fileContent, options);
      if (legacy) {
        return legacy;
      }
      return parseJsonlContentWithAccumulator(fileContent, options);
    }

    const fileStream = fs.createReadStream(filePath);
    const rl = readline.createInterface({
      input: fileStream,
      crlfDelay: Infinity,
    });

    const accumulator = createJsonlRecordAccumulator(options);
    let sawNonEmptyLine = false;
    let shouldFallbackToLegacy = false;
    for await (const line of rl) {
      if (!sawNonEmptyLine) {
        const trimmed = line.trim();
        if (!trimmed) {
          continue;
        }
        sawNonEmptyLine = true;
        if (
          trimmed === '{' ||
          (trimmed.startsWith('{') && !trimmed.endsWith('}'))
        ) {
          shouldFallbackToLegacy = true;
          break;
        }
      }
      accumulator.processLine(line);
    }

    if (shouldFallbackToLegacy) {
      rl.close();
      fileStream.destroy();
      return await parseLegacyRecordFallback(filePath, options);
    }

    const result = accumulator.finalize();
    if (result) {
      return result;
    }
    return await parseLegacyRecordFallback(filePath, options);
  } catch (error) {
    debugLogger.error('Error loading conversation record from JSONL:', error);
    return null;
  }
}

export class ChatRecordingService {
  private conversationFile: string | null = null;
  private cachedConversation: ConversationRecord | null = null;
  private sessionId: string;
  private projectHash: string;
  private kind?: 'main' | 'subagent';
  private queuedThoughts: Array<ThoughtSummary & { timestamp: string }> = [];
  private queuedTokens: TokensSummary | null = null;
  private context: AgentLoopContext;
  private isResumedSession = false;
  private initializationPromise: Promise<void> | null = null;
  private messageOrder: string[] = [];
  private messageMetaMap = new Map<string, MessageMeta>();
  private toolCallMetaMap = new Map<string, ToolCallMeta>();
  private hasEvictedMessages = false;
  private fullConversationCache: WeakRef<ConversationRecord> | null = null;
  private isCacheDirty = true;
  private ensuredConversationDir: string | null = null;
  private attemptsMap = new Map<string, AssistantAttemptRecord>();
  private attemptSeqMap = new Map<string, number>();
  private canonicalAttemptByMessage = new Map<string, string>();
  private activeAssistantTurn: AssistantTurnHandle | null = null;
  /**
   * Unflushed visible text keyed by attempt ID. Per-attempt ownership means
   * a failed flush for attempt A can never be discarded or merged into
   * attempt B when a retry starts; entries flush in attempt-start order.
   */
  private pendingDeltasByAttempt = new Map<string, string>();
  /** Set when the journal's last line lacks a trailing newline (torn write). */
  private journalTailNeedsNewline = false;
  private deltaFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private preservedMessageIds = new Set<string>();
  private persistenceError: PersistenceErrorInfo | null = null;
  private persistenceErrorNotifiedCode: string | null = null;
  /** Minimum accumulated visible bytes before a delta flush (bounded batching). */
  assistantDeltaFlushBytes = 1024;
  /** Idle milliseconds after which buffered deltas are flushed. */
  assistantDeltaFlushMs = 150;

  constructor(context: AgentLoopContext) {
    this.context = context;
    this.sessionId = context.promptId;
    this.projectHash = getProjectHash(context.config.getProjectRoot());
  }

  getIsResumedSession(): boolean {
    return this.isResumedSession;
  }

  setIsResumedSession(isResumed: boolean): void {
    this.isResumedSession = isResumed;
  }

  async initialize(
    resumedSessionData?: ResumedSessionData,
    kind?: 'main' | 'subagent',
  ): Promise<void> {
    this.isResumedSession = Boolean(resumedSessionData);
    this.initializationPromise = this.doInitialize(resumedSessionData, kind);
    return this.initializationPromise;
  }

  private async doInitialize(
    resumedSessionData?: ResumedSessionData,
    kind?: 'main' | 'subagent',
  ): Promise<void> {
    try {
      this.kind = kind;
      if (resumedSessionData) {
        this.conversationFile = resumedSessionData.filePath;
        this.sessionId = resumedSessionData.conversation.sessionId;
        this.kind = resumedSessionData.conversation.kind;

        const loadedRecord = await loadConversationRecord(
          this.conversationFile,
        );
        if (loadedRecord) {
          this.cachedConversation = {
            ...loadedRecord,
            messages: loadedRecord.messages ?? [],
          };
          this.projectHash = this.cachedConversation.projectHash;

          if (this.conversationFile.endsWith('.json')) {
            this.conversationFile = this.conversationFile + 'l'; // e.g. session-foo.jsonl

            // Migrate the entire legacy record to the new file atomically.
            const initialMetadata = {
              sessionId: this.sessionId,
              projectHash: this.projectHash,
              startTime: this.cachedConversation.startTime,
              lastUpdated: this.cachedConversation.lastUpdated,
              kind: this.cachedConversation.kind,
              directories: this.cachedConversation.directories,
              activeSkills: this.cachedConversation.activeSkills,
              summary: this.cachedConversation.summary,
              history: this.cachedConversation.history,
              ...(this.cachedConversation.externalSource
                ? { externalSource: this.cachedConversation.externalSource }
                : {}),
            };
            const migratedEvents = filterValidHistoryEvents(
              this.cachedConversation.historyEvents,
            );
            this.cachedConversation.historyEvents = migratedEvents;
            const lines: string[] = [
              JSON.stringify(initialMetadata),
              ...this.cachedConversation.messages.map((msg) =>
                JSON.stringify(msg),
              ),
              ...migratedEvents.map((event) =>
                JSON.stringify({ $historyEvent: event }),
              ),
            ];
            if (this.cachedConversation.memoryScratchpad) {
              lines.push(
                JSON.stringify({
                  $set: {
                    memoryScratchpad: this.cachedConversation.memoryScratchpad,
                  },
                }),
              );
            }
            this.writeLinesAtomically(lines.join('\n') + '\n');
          }

          this.rebuildIndexAndWindow(this.cachedConversation.messages);
          this.hydrateAttemptsFromConversation(this.cachedConversation);
          this.journalTailNeedsNewline = this.detectJournalTailWithoutNewline(
            this.conversationFile,
          );
          this.recoverInterruptedAssistantTurns();

          // Update the session ID in the existing file
          this.updateMetadata({ sessionId: this.sessionId });
        } else {
          // The file could not be reloaded (missing, corrupt metadata, or an
          // I/O error). Fall back to the in-memory conversation we were handed
          // rather than failing the caller, and rewrite a clean file from it.
          debugLogger.warn(
            'Failed to reload resumed session data from file; falling back ' +
              'to the in-memory conversation.',
          );
          this.cachedConversation = {
            ...resumedSessionData.conversation,
            messages: [...(resumedSessionData.conversation.messages ?? [])],
          };
          this.projectHash = this.cachedConversation.projectHash;
          this.hydrateAttemptsFromConversation(this.cachedConversation);
          this.rewriteConversationFile(this.cachedConversation);
          this.rebuildIndexAndWindow(this.cachedConversation.messages);
          this.recoverInterruptedAssistantTurns();
        }
      } else {
        // Create new session
        this.sessionId = this.context.promptId;
        let chatsDir = path.join(
          this.context.config.storage.getProjectTempDir(),
          'chats',
        );

        // subagents are nested under the complete parent session id
        if (this.kind === 'subagent' && this.context.parentSessionId) {
          const safeParentId = sanitizeFilenamePart(
            this.context.parentSessionId,
          );
          if (!safeParentId) {
            throw new Error(
              `Invalid parentSessionId after sanitization: ${this.context.parentSessionId}`,
            );
          }
          chatsDir = path.join(chatsDir, safeParentId);
        }

        fs.mkdirSync(chatsDir, { recursive: true });
        this.ensuredConversationDir = chatsDir;

        const timestamp = new Date()
          .toISOString()
          .slice(0, 16)
          .replace(/:/g, '-');
        const safeSessionId = sanitizeFilenamePart(this.sessionId);
        if (!safeSessionId) {
          throw new Error(
            `Invalid sessionId after sanitization: ${this.sessionId}`,
          );
        }

        let filename: string;
        if (this.kind === 'subagent') {
          filename = `${safeSessionId}.jsonl`;
        } else {
          const shortId = safeSessionId.slice(0, 8);
          filename = `${SESSION_FILE_PREFIX}${timestamp}-${shortId}.jsonl`;
          let collisionIndex = 1;
          while (fs.existsSync(path.join(chatsDir, filename))) {
            filename = `${SESSION_FILE_PREFIX}${timestamp}-${collisionIndex++}-${shortId}.jsonl`;
          }
        }
        this.conversationFile = path.join(chatsDir, filename);

        const directories =
          this.kind === 'subagent'
            ? [
                ...(this.context.config
                  .getWorkspaceContext()
                  ?.getDirectories() ?? []),
              ]
            : undefined;

        let fileAlreadyExisted = false;
        if (fs.existsSync(this.conversationFile)) {
          fileAlreadyExisted = true;
          const loadedRecord = await loadConversationRecord(
            this.conversationFile,
          );
          if (loadedRecord) {
            this.cachedConversation = {
              ...loadedRecord,
              messages: loadedRecord.messages ?? [],
            };
            this.projectHash = this.cachedConversation.projectHash;
            if (
              loadedRecord.hasResumableContent ||
              hasResumableConversationContent(this.cachedConversation.messages)
            ) {
              this.isResumedSession = true;
            }
          }
        }

        if (!fileAlreadyExisted || !this.cachedConversation) {
          const initialMetadata = {
            sessionId: this.sessionId,
            projectHash: this.projectHash,
            startTime: new Date().toISOString(),
            lastUpdated: new Date().toISOString(),
            kind: this.kind,
            directories,
          };

          this.appendRecord(initialMetadata);
          this.cachedConversation = {
            ...initialMetadata,
            messages: [],
          };
          this.rebuildIndexAndWindow([]);
        } else {
          this.rebuildIndexAndWindow(this.cachedConversation.messages);
          this.hydrateAttemptsFromConversation(this.cachedConversation);
          this.journalTailNeedsNewline = this.detectJournalTailWithoutNewline(
            this.conversationFile,
          );
          this.recoverInterruptedAssistantTurns();
        }
      }

      this.queuedThoughts = [];
      this.queuedTokens = null;
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOSPC') {
        this.conversationFile = null;
        debugLogger.warn(ENOSPC_WARNING_MESSAGE);
        return;
      }
      debugLogger.error('Error initializing chat recording service:', error);
      throw error;
    }
  }

  private indexMessage(msg: MessageRecord): void {
    if (!this.messageMetaMap.has(msg.id)) {
      this.messageOrder.push(msg.id);
    }
    this.messageMetaMap.set(msg.id, {
      id: msg.id,
      type: msg.type,
      isResumable: isResumableMessageRecord(msg),
      contentFp: createFingerprint(msg.content),
      turnStatus: msg.type === 'm31a' ? msg.turnStatus : undefined,
    });
    if (msg.type === 'm31a' && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        this.toolCallMetaMap.set(tc.id, {
          id: tc.id,
          messageId: msg.id,
          resultFp: createFingerprint(tc.result),
        });
      }
    }
  }

  private trimCachedMessages(): void {
    if (!this.cachedConversation) return;
    const msgs = this.cachedConversation.messages;
    if (msgs.length > MAX_HISTORY_MESSAGES) {
      const excess = msgs.length - MAX_HISTORY_MESSAGES;
      msgs.splice(0, excess);
    }
    this.hasEvictedMessages = msgs.length < this.messageOrder.length;
  }

  private rebuildIndexAndWindow(messages?: readonly MessageRecord[]): void {
    const safeMessages = messages ?? [];
    this.messageOrder = [];
    this.messageMetaMap.clear();
    this.toolCallMetaMap.clear();
    this.preservedMessageIds.clear();
    const messageIdSet = new Set(safeMessages.map((m) => m.id));
    for (const [attemptId, attempt] of this.attemptsMap) {
      if (!messageIdSet.has(attempt.messageId)) {
        this.attemptsMap.delete(attemptId);
        this.attemptSeqMap.delete(attemptId);
        this.pendingDeltasByAttempt.delete(attemptId);
      }
    }
    for (const messageId of this.canonicalAttemptByMessage.keys()) {
      if (!messageIdSet.has(messageId)) {
        this.canonicalAttemptByMessage.delete(messageId);
      }
    }

    for (const msg of safeMessages) {
      this.indexMessage(msg);
    }

    if (this.cachedConversation) {
      this.cachedConversation.messages =
        safeMessages.length > MAX_HISTORY_MESSAGES
          ? safeMessages.slice(-MAX_HISTORY_MESSAGES)
          : [...safeMessages];
      this.hasEvictedMessages =
        this.cachedConversation.messages.length < this.messageOrder.length;
    } else {
      this.hasEvictedMessages = false;
    }
  }

  private detectJournalTailWithoutNewline(filePath: string): boolean {
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size === 0) return false;
      const fd = fs.openSync(filePath, 'r');
      try {
        const buf = Buffer.alloc(1);
        fs.readSync(fd, buf, 0, 1, stat.size - 1);
        return buf[0] !== 0x0a;
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  }

  private appendRecord(record: unknown): void {
    if (!this.conversationFile) return;
    this.isCacheDirty = true;
    this.fullConversationCache = null;
    try {
      // If a previous process died mid-append, the journal may end with a
      // torn line and no newline; terminate it first so this record starts
      // on its own line (the loader skips the malformed tail line).
      const line =
        (this.journalTailNeedsNewline ? '\n' : '') +
        JSON.stringify(record) +
        '\n';
      const dir = path.dirname(this.conversationFile);
      if (this.ensuredConversationDir !== dir) {
        fs.mkdirSync(dir, { recursive: true });
        this.ensuredConversationDir = dir;
      }
      try {
        fs.appendFileSync(this.conversationFile, line);
      } catch (writeError) {
        if (isNodeError(writeError) && writeError.code === 'ENOENT') {
          fs.mkdirSync(dir, { recursive: true });
          this.ensuredConversationDir = dir;
          fs.appendFileSync(this.conversationFile, line);
        } else {
          throw writeError;
        }
      }
      this.journalTailNeedsNewline = false;
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOSPC') {
        this.conversationFile = null;
        this.notePersistenceFailure(error, ENOSPC_WARNING_MESSAGE);
        debugLogger.warn(ENOSPC_WARNING_MESSAGE);
      } else {
        throw error;
      }
    }
  }

  private notePersistenceFailure(error: unknown, message: string): void {
    const code =
      isNodeError(error) && typeof error.code === 'string'
        ? error.code
        : 'UNKNOWN';
    this.persistenceError = {
      code,
      message,
      timestamp: new Date().toISOString(),
    };
    if (this.persistenceErrorNotifiedCode !== code) {
      this.persistenceErrorNotifiedCode = code;
      try {
        coreEvents.emitFeedback('warning', message, error);
      } catch {
        // Feedback emission must never break recording paths.
      }
    }
  }

  /** Most recent persistence failure, or null when recording is healthy. */
  getPersistenceError(): PersistenceErrorInfo | null {
    return this.persistenceError;
  }

  /** True when journaling is unavailable (e.g. disabled after ENOSPC). */
  isPersistenceDisabled(): boolean {
    return this.persistenceError !== null && !this.conversationFile;
  }

  /**
   * Rewrites the session file from an in-memory record. Any existing
   * (unreadable) file is preserved alongside rather than destroyed, and the
   * new file is written atomically (temp file + rename).
   */
  private rewriteConversationFile(conversation: ConversationRecord): void {
    if (!this.conversationFile) return;
    this.isCacheDirty = true;
    this.fullConversationCache = null;

    // Normalize legacy `.json` paths to the `.jsonl` format we write.
    if (this.conversationFile.endsWith('.json')) {
      this.conversationFile = this.conversationFile + 'l';
    }

    const {
      messages,
      memoryScratchpad,
      historyEvents,
      assistantAttempts,
      contextArchives,
      archivedMessages: _archivedMessages,
      ...metadata
    } = conversation;
    const lines: string[] = [JSON.stringify(metadata)];
    // Attempt lifecycle/delta lines precede message lines: replay buffers
    // delta text per attempt and the canonical message line then carries
    // the latest attempt's final content without duplication.
    const attemptsToWrite = (
      assistantAttempts ?? Array.from(this.attemptsMap.values())
    ).sort(compareAttempts);
    for (const attempt of attemptsToWrite) {
      lines.push(
        JSON.stringify({
          $assistantTurn: {
            id: attempt.messageId,
            turnId: attempt.turnId,
            attemptId: attempt.attemptId,
            attemptIndex: attempt.attemptIndex,
            status: attempt.status,
            model: attempt.model,
            promptId: attempt.promptId,
            userMessageId: attempt.userMessageId,
            startedAt: attempt.startedAt,
            completedAt: attempt.completedAt,
            timestamp: attempt.completedAt ?? attempt.updatedAt,
            error: attempt.error,
          },
        }),
      );
      if (attempt.content) {
        lines.push(
          JSON.stringify({
            $assistantDelta: {
              id: attempt.messageId,
              attemptId: attempt.attemptId,
              seq: 1,
              text: attempt.content,
              timestamp: attempt.updatedAt,
            },
          }),
        );
      }
    }
    for (const msg of messages) {
      lines.push(JSON.stringify(msg));
    }
    for (const event of filterValidHistoryEvents(historyEvents)) {
      lines.push(JSON.stringify({ $historyEvent: event }));
    }
    for (const archive of contextArchives ?? []) {
      lines.push(JSON.stringify({ $contextArchive: archive }));
    }
    if (memoryScratchpad) {
      lines.push(JSON.stringify({ $set: { memoryScratchpad } }));
    }
    const content = lines.join('\n') + '\n';

    try {
      fs.mkdirSync(path.dirname(this.conversationFile), { recursive: true });

      // The existing file was unreadable, but it may have been only
      // transiently so (a lock or I/O blip) rather than truly corrupt. Keep
      // its bytes rather than destroying them.
      if (fs.existsSync(this.conversationFile)) {
        const backup = `${this.conversationFile}.unreadable-${Date.now()}`;
        try {
          fs.renameSync(this.conversationFile, backup);
          debugLogger.warn(
            `Preserved the unreadable session file at ${backup}.`,
          );
        } catch (backupError) {
          debugLogger.error(
            'Failed to preserve the unreadable session file.',
            backupError,
          );
        }
      }

      this.writeLinesAtomically(content);
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOSPC') {
        this.conversationFile = null;
        debugLogger.warn(ENOSPC_WARNING_MESSAGE);
      } else {
        throw error;
      }
    }
  }

  private writeLinesAtomically(content: string): void {
    if (!this.conversationFile) return;
    this.isCacheDirty = true;
    this.fullConversationCache = null;

    try {
      const dir = path.dirname(this.conversationFile);
      fs.mkdirSync(dir, { recursive: true });
      this.ensuredConversationDir = dir;

      const tempFile = `${this.conversationFile}.tmp-${process.pid}`;
      try {
        fs.writeFileSync(tempFile, content);
        fs.renameSync(tempFile, this.conversationFile);
      } catch (error) {
        // The rename did not complete, so the temp file would be left behind.
        try {
          fs.unlinkSync(tempFile);
        } catch {
          // Ignore cleanup errors so the original failure still surfaces.
        }
        throw error;
      }
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOSPC') {
        this.conversationFile = null;
        debugLogger.warn(ENOSPC_WARNING_MESSAGE);
      } else {
        throw error;
      }
    }
  }

  private updateMetadata(
    updates: Partial<Omit<ConversationRecord, 'messages'>>,
  ): void {
    if (!this.cachedConversation) return;
    Object.assign(this.cachedConversation, updates);
    this.appendRecord({ $set: updates });
  }

  private pushMessage(msg: MessageRecord): void {
    if (!this.cachedConversation) return;

    // We append the full message to the log
    this.appendRecord(msg);

    // Update lightweight session index
    this.indexMessage(msg);

    // Now update bounded in-memory window
    const index = this.cachedConversation.messages.findIndex(
      (m) => m.id === msg.id,
    );
    if (index !== -1) {
      this.cachedConversation.messages[index] = msg;
    } else {
      this.cachedConversation.messages.push(msg);
    }
    this.trimCachedMessages();
  }

  private getLastMessage(
    conversation: ConversationRecord,
  ): MessageRecord | undefined {
    return conversation.messages.at(-1);
  }

  private newMessage(
    type: ConversationRecordExtra['type'],
    content: PartListUnion,
    displayContent?: PartListUnion,
    id?: string,
  ): MessageRecord {
    return {
      id: id || randomUUID(),
      timestamp: new Date().toISOString(),
      type,
      content,
      displayContent,
    };
  }

  recordMessage(message: {
    model: string | undefined;
    type: ConversationRecordExtra['type'];
    content: PartListUnion;
    displayContent?: PartListUnion;
    id?: string;
  }): string {
    if (!this.conversationFile || !this.cachedConversation)
      return message.id || randomUUID();

    try {
      const msg = this.newMessage(
        message.type,
        message.content,
        message.displayContent,
        message.id,
      );
      if (msg.type === 'm31a') {
        msg.thoughts = this.queuedThoughts;
        msg.tokens = this.queuedTokens;
        msg.model = message.model;
        this.queuedThoughts = [];
        this.queuedTokens = null;
      }
      this.pushMessage(msg);
      this.updateMetadata({ lastUpdated: new Date().toISOString() });
      return msg.id;
    } catch (error) {
      debugLogger.error('Error saving message to chat history.', error);
      throw error;
    }
  }

  /**
   * Records a synthetic message (e.g. Binary Received, Snapshot/Summary)
   * and returns its durable ID.
   */
  recordSyntheticMessage(
    type: ConversationRecordExtra['type'],
    content: PartListUnion,
    id?: string,
  ): string {
    return this.recordMessage({
      model: undefined,
      type,
      content,
      id,
    });
  }

  recordThought(thought: ThoughtSummary): void {
    if (!this.conversationFile) return;
    this.queuedThoughts.push({
      ...thought,
      timestamp: new Date().toISOString(),
    });
  }

  recordMessageTokens(
    respUsageMetadata: GenerateContentResponseUsageMetadata,
  ): void {
    if (!this.conversationFile || !this.cachedConversation) return;

    try {
      const tokens = {
        input: respUsageMetadata.promptTokenCount ?? 0,
        output: respUsageMetadata.candidatesTokenCount ?? 0,
        cached: respUsageMetadata.cachedContentTokenCount ?? 0,
        thoughts: respUsageMetadata.thoughtsTokenCount ?? 0,
        tool: respUsageMetadata.toolUsePromptTokenCount ?? 0,
        total: respUsageMetadata.totalTokenCount ?? 0,
      };
      const lastMsg = this.getLastMessage(this.cachedConversation);
      if (lastMsg && lastMsg.type === 'm31a' && !lastMsg.tokens) {
        lastMsg.tokens = tokens;
        this.queuedTokens = null;
        this.pushMessage(lastMsg);
      } else {
        this.queuedTokens = tokens;
      }
    } catch (error) {
      debugLogger.error(
        'Error updating message tokens in chat history.',
        error,
      );
      throw error;
    }
  }

  private deleteAttemptsForMessages(messageIds: Iterable<string>): void {
    const removed = new Set(messageIds);
    for (const [attemptId, attempt] of this.attemptsMap) {
      if (removed.has(attempt.messageId)) {
        this.attemptsMap.delete(attemptId);
        this.attemptSeqMap.delete(attemptId);
        this.pendingDeltasByAttempt.delete(attemptId);
      }
    }
    if (removed.size > 0) {
      this.syncAttemptsToCache();
    }
  }

  private syncAttemptsToCache(): void {
    if (!this.cachedConversation) return;
    if (this.attemptsMap.size === 0) {
      delete this.cachedConversation.assistantAttempts;
      return;
    }
    this.cachedConversation.assistantAttempts = Array.from(
      this.attemptsMap.values(),
    ).sort(compareAttempts);
  }

  private hydrateAttemptsFromConversation(
    conversation: ConversationRecord,
  ): void {
    this.attemptsMap.clear();
    this.attemptSeqMap.clear();
    this.canonicalAttemptByMessage.clear();
    this.pendingDeltasByAttempt.clear();
    for (const source of conversation.assistantAttempts ?? []) {
      const attempt: AssistantAttemptRecord = { ...source };
      this.attemptsMap.set(attempt.attemptId, attempt);
      this.attemptSeqMap.set(attempt.attemptId, 0);
      const canonicalMessageId = attempt.messageId;
      const current = this.attemptsMap.get(
        this.canonicalAttemptByMessage.get(canonicalMessageId) ?? '',
      );
      if (!current || attempt.attemptIndex >= current.attemptIndex) {
        this.canonicalAttemptByMessage.set(
          canonicalMessageId,
          attempt.attemptId,
        );
      }
    }
    // Derive attempt stubs for canonical messages that carry lifecycle
    // fields but have no attempt record (partial journals).
    for (const msg of conversation.messages ?? []) {
      if (
        msg.type !== 'm31a' ||
        typeof msg.attemptId !== 'string' ||
        this.attemptsMap.has(msg.attemptId)
      ) {
        continue;
      }
      const attempt: AssistantAttemptRecord = {
        attemptId: msg.attemptId,
        turnId: msg.turnId ?? msg.id,
        messageId: msg.id,
        attemptIndex:
          typeof msg.attemptIndex === 'number' ? msg.attemptIndex : 0,
        status: isAssistantTurnStatus(msg.turnStatus)
          ? msg.turnStatus
          : 'streaming',
        model: msg.model,
        promptId: msg.promptId,
        userMessageId: msg.userMessageId,
        startedAt: msg.startedAt ?? msg.timestamp,
        updatedAt: msg.timestamp,
        completedAt: msg.completedAt,
        content: partListUnionToString(msg.content ?? ''),
      };
      this.attemptsMap.set(attempt.attemptId, attempt);
      this.attemptSeqMap.set(attempt.attemptId, 0);
      this.canonicalAttemptByMessage.set(msg.id, attempt.attemptId);
    }
    this.syncAttemptsToCache();
  }

  /** Current status of an attempt, or undefined when unknown. */
  getAssistantAttemptStatus(
    attemptId: string,
  ): AssistantTurnStatus | undefined {
    return this.attemptsMap.get(attemptId)?.status;
  }

  /**
   * The most recent failed, cancelled, or recovered-interrupted assistant
   * attempt as an interruption cause (`"<status>: <error>"`), or undefined
   * when no attempt has reached a terminal interruption state. Lets resumed
   * sessions recover *why* the previous turn was interrupted, not just that it was.
   */
  getLastInterruptionCause(): { attemptId: string; cause: string } | undefined {
    let latest: AssistantAttemptRecord | undefined;
    for (const attempt of this.attemptsMap.values()) {
      if (
        attempt.status !== 'failed' &&
        attempt.status !== 'cancelled' &&
        attempt.status !== 'interrupted'
      ) {
        continue;
      }
      const stamp = attempt.completedAt ?? attempt.updatedAt;
      const latestStamp = latest?.completedAt ?? latest?.updatedAt;
      if (!latest || (stamp && (!latestStamp || stamp > latestStamp))) {
        latest = attempt;
      }
    }
    if (!latest) return undefined;
    return {
      attemptId: latest.attemptId,
      cause: `${latest.status}${latest.error ? `: ${latest.error}` : ''}`,
    };
  }

  /** All reconstructed attempts for a canonical message, oldest first. */
  getAssistantAttempts(messageId: string): AssistantAttemptRecord[] {
    return Array.from(this.attemptsMap.values())
      .filter((a) => a.messageId === messageId)
      .sort(compareAttempts);
  }

  /**
   * Marks every still-streaming attempt as interrupted. Called on session
   * load: a `streaming` attempt found in a journal being opened belongs to a
   * process that is no longer running it. Idempotent — the appended terminal
   * lifecycle record means the next open finds no streaming attempts.
   */
  recoverInterruptedAssistantTurns(): AssistantAttemptRecord[] {
    const recovered: AssistantAttemptRecord[] = [];
    const now = new Date().toISOString();
    for (const attempt of this.attemptsMap.values()) {
      if (attempt.status !== 'streaming') continue;
      attempt.status = 'interrupted';
      attempt.updatedAt = now;
      attempt.completedAt = now;
      attempt.error ??= 'Session ended before the assistant turn completed.';
      this.appendRecord({
        $assistantTurn: {
          id: attempt.messageId,
          turnId: attempt.turnId,
          attemptId: attempt.attemptId,
          attemptIndex: attempt.attemptIndex,
          status: 'interrupted',
          model: attempt.model,
          promptId: attempt.promptId,
          userMessageId: attempt.userMessageId,
          startedAt: attempt.startedAt,
          completedAt: now,
          timestamp: now,
          error: attempt.error,
        },
      });
      if (
        this.canonicalAttemptByMessage.get(attempt.messageId) ===
        attempt.attemptId
      ) {
        const msg = this.cachedConversation?.messages.find(
          (m) => m.id === attempt.messageId,
        );
        if (msg && msg.type === 'm31a') {
          msg.turnStatus = 'interrupted';
          msg.completedAt = now;
        }
      }
      recovered.push(attempt);
    }
    if (recovered.length > 0) {
      this.syncAttemptsToCache();
    }
    return recovered;
  }

  /**
   * Persists the start of a logical assistant turn before model execution.
   * The canonical message (id = turnId) exists in the journal from this
   * point, so a crash before completion still recovers the turn shell.
   */
  beginAssistantTurn(options: {
    model?: string;
    promptId?: string;
    userMessageId?: string;
  }): AssistantTurnHandle {
    const turnId = randomUUID();
    const attemptId = randomUUID();
    const now = new Date().toISOString();
    const attempt: AssistantAttemptRecord = {
      attemptId,
      turnId,
      messageId: turnId,
      attemptIndex: 0,
      status: 'streaming',
      model: options.model,
      promptId: options.promptId,
      userMessageId: options.userMessageId,
      startedAt: now,
      updatedAt: now,
      content: '',
    };
    this.attemptsMap.set(attemptId, attempt);
    this.attemptSeqMap.set(attemptId, 0);
    this.canonicalAttemptByMessage.set(turnId, attemptId);
    const handle: AssistantTurnHandle = {
      turnId,
      messageId: turnId,
      attemptId,
      attemptIndex: 0,
    };
    this.activeAssistantTurn = handle;
    this.pendingDeltasByAttempt.set(attemptId, '');
    if (this.conversationFile && this.cachedConversation) {
      const msg: MessageRecord = {
        id: turnId,
        timestamp: now,
        type: 'm31a',
        content: '',
        model: options.model,
        turnStatus: 'streaming',
        turnId,
        attemptId,
        attemptIndex: 0,
        promptId: options.promptId,
        userMessageId: options.userMessageId,
        startedAt: now,
      };
      this.pushMessage(msg);
    }
    this.syncAttemptsToCache();
    return { ...handle };
  }

  private clearDeltaFlushTimer(): void {
    if (this.deltaFlushTimer !== null) {
      clearTimeout(this.deltaFlushTimer);
      this.deltaFlushTimer = null;
    }
  }

  private hasPendingDeltas(): boolean {
    for (const text of this.pendingDeltasByAttempt.values()) {
      if (text) return true;
    }
    return false;
  }

  /** Attempt IDs with pending text, in attempt-start (journal) order. */
  private pendingAttemptIdsInOrder(): string[] {
    const ordered: string[] = [];
    const sorted = Array.from(this.attemptsMap.values()).sort(compareAttempts);
    for (const attempt of sorted) {
      if (this.pendingDeltasByAttempt.get(attempt.attemptId)) {
        ordered.push(attempt.attemptId);
      }
    }
    // Defensive: pending entries whose attempt record is gone (should not
    // happen; cleanup paths delete pending entries with their attempts).
    for (const attemptId of this.pendingDeltasByAttempt.keys()) {
      if (
        this.pendingDeltasByAttempt.get(attemptId) &&
        !ordered.includes(attemptId)
      ) {
        ordered.push(attemptId);
      }
    }
    return ordered;
  }

  private scheduleDeltaFlush(): void {
    if (this.deltaFlushTimer !== null || !this.hasPendingDeltas()) return;
    const timer = setTimeout(() => {
      this.deltaFlushTimer = null;
      // Timer-triggered flushes do not re-arm on failure (no spin loop
      // against a failing disk); the next delta, lifecycle transition,
      // or shutdown flush re-arms the retry.
      this.flushAllPendingDeltas(true);
    }, this.assistantDeltaFlushMs);
    this.deltaFlushTimer = timer;
    if (typeof timer === 'object' && timer !== null) {
      timer.unref();
    }
  }

  /**
   * Buffers one visible-text chunk for its originating attempt. In-memory
   * state (attempt + canonical cache) is updated immediately; the journal
   * append is batched by byte/time thresholds and flushed at lifecycle
   * boundaries.
   */
  recordAssistantDelta(handle: AssistantTurnHandle, text: string): void {
    if (!text) return;
    const attempt = this.attemptsMap.get(handle.attemptId);
    if (!attempt || attempt.status !== 'streaming') return;
    attempt.content += text;
    attempt.updatedAt = new Date().toISOString();
    if (
      this.canonicalAttemptByMessage.get(handle.messageId) === handle.attemptId
    ) {
      const messages = this.cachedConversation?.messages;
      if (messages) {
        for (let i = messages.length - 1; i >= 0; i--) {
          const msg = messages[i];
          if (msg.id === handle.messageId) {
            msg.content = appendVisibleTextToContent(msg.content ?? '', text);
            break;
          }
        }
      }
    }
    const pending =
      (this.pendingDeltasByAttempt.get(handle.attemptId) ?? '') + text;
    this.pendingDeltasByAttempt.set(handle.attemptId, pending);
    if (Buffer.byteLength(pending, 'utf8') >= this.assistantDeltaFlushBytes) {
      this.flushAssistantTurn(handle);
    } else {
      this.scheduleDeltaFlush();
    }
  }

  /**
   * Flushes one attempt's buffered deltas. On success only that attempt's
   * pending entry is removed; on failure the exact payload is retained
   * under its attempt ID for a later retry and the failure is recorded.
   * Returns true only when the text reached the journal.
   */
  private flushAssistantAttempt(attemptId: string): boolean {
    const text = this.pendingDeltasByAttempt.get(attemptId) ?? '';
    if (!text) return true;
    const attempt = this.attemptsMap.get(attemptId);
    if (!attempt) {
      this.pendingDeltasByAttempt.delete(attemptId);
      return true;
    }
    if (!this.conversationFile) return false;
    const seq = (this.attemptSeqMap.get(attemptId) ?? 0) + 1;
    try {
      this.appendRecord({
        $assistantDelta: {
          id: attempt.messageId,
          attemptId,
          seq,
          text,
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      this.notePersistenceFailure(
        error,
        'Failed to persist streaming assistant output; buffered content will be retried.',
      );
      debugLogger.error(
        'Error flushing streaming assistant delta to chat history.',
        error,
      );
      return false;
    }
    if (!this.conversationFile) {
      // Recording was disabled during the append (e.g. ENOSPC): the delta
      // did not reach the journal, so keep it buffered in memory.
      return false;
    }
    this.attemptSeqMap.set(attemptId, seq);
    this.pendingDeltasByAttempt.delete(attemptId);
    this.persistenceErrorNotifiedCode = null;
    return true;
  }

  /**
   * Flushes every attempt's pending deltas in attempt-start order, stopping
   * at the first failure so journal order is never violated. Returns true
   * only when all pending text reached the journal.
   */
  private flushAllPendingDeltas(fromTimer: boolean): boolean {
    let allFlushed = true;
    for (const attemptId of this.pendingAttemptIdsInOrder()) {
      if (!this.flushAssistantAttempt(attemptId)) {
        allFlushed = false;
        break;
      }
    }
    if (!allFlushed && !fromTimer) {
      this.scheduleDeltaFlush();
    }
    if (allFlushed && !this.hasPendingDeltas()) {
      this.clearDeltaFlushTimer();
    }
    return allFlushed;
  }

  /**
   * Flushes buffered deltas to the journal. With a handle, only that
   * attempt is flushed; without one, all attempts flush in start order
   * (the shutdown semantic). On write failure pending text stays
   * associated with its originating attempt for a later retry; it is
   * never silently reported as persisted.
   */
  flushAssistantTurn(handle?: AssistantTurnHandle): boolean {
    if (handle) {
      const flushed = this.flushAssistantAttempt(handle.attemptId);
      if (!flushed) {
        this.scheduleDeltaFlush();
      } else if (!this.hasPendingDeltas()) {
        this.clearDeltaFlushTimer();
      }
      return flushed;
    }
    return this.flushAllPendingDeltas(false);
  }

  /**
   * Flushes all pending assistant deltas across every attempt, in journal
   * order. Used by shutdown owners; returns false when any pending text
   * could not be persisted (e.g. recording disabled after ENOSPC).
   */
  flushAllAssistantTurns(): boolean {
    return this.flushAllPendingDeltas(false);
  }

  private appendAssistantLifecycle(
    attempt: AssistantAttemptRecord,
    status: AssistantTurnStatus,
    timestamp: string,
    error?: string,
  ): void {
    this.appendRecord({
      $assistantTurn: {
        id: attempt.messageId,
        turnId: attempt.turnId,
        attemptId: attempt.attemptId,
        attemptIndex: attempt.attemptIndex,
        status,
        model: attempt.model,
        promptId: attempt.promptId,
        userMessageId: attempt.userMessageId,
        startedAt: attempt.startedAt,
        completedAt: timestamp,
        timestamp,
        error,
      },
    });
  }

  /**
   * Transitions an attempt to a terminal non-completed status, flushing any
   * buffered deltas first so received visible text survives the transition.
   */
  markAssistantAttemptTerminal(
    handle: AssistantTurnHandle,
    status: Exclude<AssistantTurnStatus, 'streaming' | 'completed'>,
    error?: string,
  ): void {
    const attempt = this.attemptsMap.get(handle.attemptId);
    if (!attempt || attempt.status !== 'streaming') return;
    // Flush all pending deltas (in attempt order) before the lifecycle
    // record. If a write still fails, this attempt's pending text stays
    // associated with it in pendingDeltasByAttempt for the next flush;
    // replay appends late deltas to the attempt record even when they
    // land after its lifecycle record, so history remains correct and
    // the retry that follows can never merge or discard the buffer.
    this.flushAllPendingDeltas(false);
    const now = new Date().toISOString();
    attempt.status = status;
    attempt.updatedAt = now;
    attempt.completedAt = now;
    if (error) attempt.error = error;
    this.appendAssistantLifecycle(attempt, status, now, error);
    if (
      this.canonicalAttemptByMessage.get(handle.messageId) === handle.attemptId
    ) {
      const msg = this.cachedConversation?.messages.find(
        (m) => m.id === handle.messageId,
      );
      if (msg && msg.type === 'm31a') {
        msg.turnStatus = status;
        msg.completedAt = now;
        this.indexMessage(msg);
      }
    }
    if (this.activeAssistantTurn?.attemptId === handle.attemptId) {
      this.activeAssistantTurn = null;
    }
    if (!this.hasPendingDeltas()) {
      this.clearDeltaFlushTimer();
    } else {
      // Retained pending text (failed flush) keeps a retry armed.
      this.scheduleDeltaFlush();
    }
    this.syncAttemptsToCache();
  }

  /**
   * Starts a new attempt for an existing logical turn (retry). The previous
   * attempt is superseded durably first; canonical content then restarts
   * empty while the superseded attempt's text stays in attempt history.
   */
  beginAssistantAttempt(turnId: string): AssistantTurnHandle {
    const priorAttempts = Array.from(this.attemptsMap.values())
      .filter((a) => a.turnId === turnId)
      .sort(compareAttempts);
    const latest = priorAttempts.at(-1);
    if (latest && latest.status === 'streaming') {
      this.markAssistantAttemptTerminal(
        {
          turnId,
          messageId: latest.messageId,
          attemptId: latest.attemptId,
          attemptIndex: latest.attemptIndex,
        },
        'superseded',
      );
    }
    const attemptIndex = (latest?.attemptIndex ?? -1) + 1;
    const attemptId = randomUUID();
    const now = new Date().toISOString();
    const messageId = latest?.messageId ?? turnId;
    const attempt: AssistantAttemptRecord = {
      attemptId,
      turnId,
      messageId,
      attemptIndex,
      status: 'streaming',
      model: latest?.model,
      promptId: latest?.promptId,
      userMessageId: latest?.userMessageId,
      startedAt: now,
      updatedAt: now,
      content: '',
    };
    this.attemptsMap.set(attemptId, attempt);
    this.attemptSeqMap.set(attemptId, 0);
    this.canonicalAttemptByMessage.set(messageId, attemptId);
    const msg = this.cachedConversation?.messages.find(
      (m) => m.id === messageId,
    );
    if (msg && msg.type === 'm31a') {
      msg.content = '';
      msg.turnStatus = 'streaming';
      msg.attemptId = attemptId;
      msg.attemptIndex = attemptIndex;
      msg.startedAt = now;
      delete msg.completedAt;
      this.indexMessage(msg);
    }
    this.appendRecord({
      $assistantTurn: {
        id: messageId,
        turnId,
        attemptId,
        attemptIndex,
        status: 'streaming',
        model: attempt.model,
        promptId: attempt.promptId,
        userMessageId: attempt.userMessageId,
        startedAt: now,
        timestamp: now,
      },
    });
    const handle: AssistantTurnHandle = {
      turnId,
      messageId,
      attemptId,
      attemptIndex,
    };
    this.activeAssistantTurn = handle;
    this.pendingDeltasByAttempt.set(attemptId, '');
    this.syncAttemptsToCache();
    return { ...handle };
  }

  /**
   * Commits a successfully completed assistant turn: flushes deltas, patches
   * the canonical message with the final consolidated content (including
   * queued thoughts/tokens, mirroring recordMessage), and records the
   * completed lifecycle transition.
   */
  completeAssistantTurn(
    handle: AssistantTurnHandle,
    options: { content: PartListUnion; model?: string },
  ): string {
    // Flush in attempt order (earlier retained attempts first) so the
    // final patch/lifecycle never leapfrogs uncommitted prior output.
    const flushed = this.flushAllPendingDeltas(false);
    const attempt = this.attemptsMap.get(handle.attemptId);
    const now = new Date().toISOString();
    const msg = this.cachedConversation?.messages.find(
      (m) => m.id === handle.messageId,
    );
    const thoughts =
      this.queuedThoughts.length > 0 ? this.queuedThoughts : undefined;
    this.queuedThoughts = [];
    const tokens = this.queuedTokens;
    this.queuedTokens = null;
    if (msg && msg.type === 'm31a') {
      msg.content = options.content;
      if (thoughts) msg.thoughts = thoughts;
      if (tokens) msg.tokens = tokens;
      if (options.model) msg.model = options.model;
      msg.turnStatus = 'completed';
      msg.completedAt = now;
      msg.attemptId = handle.attemptId;
      msg.attemptIndex = handle.attemptIndex;
      msg.turnId = handle.turnId;
      this.indexMessage(msg);
    }
    // Avoid duplicating the full content when the flushed deltas already
    // replay to exactly the final content (the common plain-text case);
    // the lifecycle record below still marks the turn completed.
    const contentAlreadyJournaled =
      flushed &&
      typeof options.content === 'string' &&
      attempt !== undefined &&
      attempt.content === options.content;
    if (!contentAlreadyJournaled || thoughts || tokens) {
      this.appendRecord({
        $patch: {
          id: handle.messageId,
          ...(contentAlreadyJournaled ? {} : { content: options.content }),
          ...(thoughts ? { thoughts } : {}),
          ...(tokens ? { tokens } : {}),
          ...(options.model ? { model: options.model } : {}),
          turnStatus: 'completed',
          completedAt: now,
        },
      });
    }
    if (attempt) {
      attempt.status = 'completed';
      attempt.updatedAt = now;
      attempt.completedAt = now;
      if (options.model) attempt.model = options.model;
      this.appendAssistantLifecycle(attempt, 'completed', now);
    }
    if (this.activeAssistantTurn?.attemptId === handle.attemptId) {
      this.activeAssistantTurn = null;
    }
    if (!this.hasPendingDeltas()) {
      this.clearDeltaFlushTimer();
    } else {
      this.scheduleDeltaFlush();
    }
    this.syncAttemptsToCache();
    return handle.messageId;
  }

  /**
   * Records a non-terminal tool status transition (executing / awaiting
   * approval / validating) on its canonical message so a crash mid-execution
   * is distinguishable from a tool that never ran. Terminal outcomes continue
   * to be recorded with their results via recordToolCalls.
   */
  recordToolCallStatus(
    toolCallId: string,
    status: import('../scheduler/types.js').CoreToolCallStatus,
    statusTimestamp: string = new Date().toISOString(),
  ): boolean {
    if (!this.conversationFile || !this.cachedConversation) return false;
    const meta = this.toolCallMetaMap.get(toolCallId);
    if (!meta) return false;
    const msg = this.cachedConversation.messages.find(
      (m) => m.id === meta.messageId && m.type === 'm31a',
    );
    const tc =
      msg && msg.type === 'm31a'
        ? msg.toolCalls?.find((t) => t.id === toolCallId)
        : undefined;
    if (tc) {
      tc.status = status;
      if (status === CoreToolCallStatus.Executing && !tc.executionStartedAt) {
        tc.executionStartedAt = statusTimestamp;
      }
      if (
        (status === CoreToolCallStatus.Success ||
          status === CoreToolCallStatus.Error ||
          status === CoreToolCallStatus.Cancelled) &&
        statusTimestamp
      ) {
        tc.completedAt = statusTimestamp;
      }
    }
    try {
      this.appendRecord({
        $patch: {
          id: meta.messageId,
          toolCalls: [{ id: toolCallId, status, statusTimestamp }],
        },
      });
    } catch (error) {
      debugLogger.error(
        'Error recording tool call status in chat history.',
        error,
      );
      return false;
    }
    return true;
  }

  recordToolCalls(model: string, toolCalls: ToolCallRecord[]): void {
    if (!this.conversationFile || !this.cachedConversation) return;

    const toolRegistry = this.context.toolRegistry;
    const enrichedToolCalls = toolCalls.map((toolCall) => {
      const toolInstance = toolRegistry.getTool(toolCall.name);
      return {
        ...toolCall,
        displayName: toolInstance?.displayName || toolCall.name,
        description:
          toolCall.description?.trim() || toolInstance?.description || '',
        renderOutputAsMarkdown: toolInstance?.isOutputMarkdown || false,
      };
    });

    try {
      const incomingIds = new Set(enrichedToolCalls.map((tc) => tc.id));
      type M31aMessageRecord = MessageRecord & { type: 'm31a' };
      let targetMsg: M31aMessageRecord | undefined;

      for (let i = this.cachedConversation.messages.length - 1; i >= 0; i--) {
        const msg = this.cachedConversation.messages[i];
        if (
          msg.type === 'm31a' &&
          msg.toolCalls?.some((tc) => incomingIds.has(tc.id))
        ) {
          targetMsg = msg;
          break;
        }
      }

      if (!targetMsg) {
        const lastMsg = this.getLastMessage(this.cachedConversation);
        if (
          lastMsg &&
          lastMsg.type === 'm31a' &&
          this.queuedThoughts.length === 0
        ) {
          targetMsg = lastMsg;
        }
      }

      if (!targetMsg) {
        const newMsg: MessageRecord = {
          ...this.newMessage('m31a' as const, ''),
          type: 'm31a' as const,
          toolCalls: enrichedToolCalls,
          model,
        };
        if (this.queuedThoughts.length > 0) {
          newMsg.thoughts = this.queuedThoughts;
          this.queuedThoughts = [];
        }
        if (this.queuedTokens) {
          newMsg.tokens = this.queuedTokens;
          this.queuedTokens = null;
        }
        this.pushMessage(newMsg);
      } else {
        if (!targetMsg.toolCalls) {
          targetMsg.toolCalls = [];
        }
        // Deep clone toolCalls to avoid modifying memory references directly
        const updatedToolCalls = [...targetMsg.toolCalls];

        for (const toolCall of enrichedToolCalls) {
          const index = updatedToolCalls.findIndex(
            (tc) => tc.id === toolCall.id,
          );
          if (index !== -1) {
            updatedToolCalls[index] = {
              ...updatedToolCalls[index],
              ...toolCall,
            };
          } else {
            updatedToolCalls.push(toolCall);
          }
        }

        targetMsg.toolCalls = updatedToolCalls;
        this.pushMessage(targetMsg);
      }
    } catch (error) {
      debugLogger.error(
        'Error adding tool call to message in chat history.',
        error,
      );
      throw error;
    }
  }

  saveSummary(summary: string): void {
    if (!this.conversationFile) return;
    try {
      this.updateMetadata({ summary });
    } catch (error) {
      debugLogger.error('Error saving summary to chat history.', error);
    }
  }

  recordDirectories(directories: readonly string[]): void {
    if (!this.conversationFile) return;
    try {
      this.updateMetadata({ directories: [...directories] });
    } catch (error) {
      debugLogger.error('Error saving directories to chat history.', error);
    }
  }

  getConversation(): ConversationRecord | null {
    if (!this.conversationFile || !this.cachedConversation) return null;
    if (!this.hasEvictedMessages) {
      return this.cachedConversation;
    }
    const cachedFull = !this.isCacheDirty
      ? this.fullConversationCache?.deref()
      : undefined;
    if (cachedFull) {
      return cachedFull;
    }
    const loaded = loadConversationRecordSync(this.conversationFile);
    if (loaded) {
      const fullRecord: ConversationRecord = {
        ...this.cachedConversation,
        messages: loaded.messages ?? [],
      };
      this.fullConversationCache = new WeakRef(fullRecord);
      this.isCacheDirty = false;
      return fullRecord;
    }
    return this.cachedConversation;
  }

  /**
   * Asynchronously retrieves the full conversation record without blocking the
   * event loop when messages have been evicted from the in-memory window.
   */
  async getConversationAsync(): Promise<ConversationRecord | null> {
    if (!this.conversationFile || !this.cachedConversation) return null;
    if (!this.hasEvictedMessages) {
      return this.cachedConversation;
    }
    const cachedFull = !this.isCacheDirty
      ? this.fullConversationCache?.deref()
      : undefined;
    if (cachedFull) {
      return cachedFull;
    }
    const loaded = await loadConversationRecord(this.conversationFile);
    if (loaded) {
      const fullRecord: ConversationRecord = {
        ...this.cachedConversation,
        messages: loaded.messages ?? [],
      };
      this.fullConversationCache = new WeakRef(fullRecord);
      this.isCacheDirty = false;
      return fullRecord;
    }
    return this.cachedConversation;
  }

  getConversationFilePath(): string | null {
    return this.conversationFile;
  }

  /**
   * Deletes a session file by sessionId, filename, or basename.
   * Derives an 8-character shortId to find and delete all associated files
   * (parent and subagents).
   *
   * @throws {Error} If shortId validation fails.
   */
  async deleteSession(sessionIdOrBasename: string): Promise<void> {
    return deleteStoredSession(this.context.config, sessionIdOrBasename);
  }

  /**
   * Asynchronously deletes the current session's chat file and tool outputs.
   * This encapsulates the session ID logic and uses non-blocking I/O to avoid
   * blocking the event loop on exit.
   */
  async deleteCurrentSessionAsync(): Promise<void> {
    if (!this.conversationFile) {
      return;
    }

    try {
      const tempDir = this.context.config.storage.getProjectTempDir();

      // Delete the conversation file directly using the tracked path.
      await fs.promises.unlink(this.conversationFile).catch(() => {
        // File may not exist; ignore.
      });

      // Delegate tool-output and log cleanup to the shared utility.
      await deleteSessionArtifactsAsync(this.sessionId, tempDir);
    } catch (error) {
      debugLogger.error('Error deleting current session.', error);
      throw error;
    }
  }

  /**
   * Deletes the current session only if it has no resumable conversation
   * content. This removes abandoned startup-only sessions while preserving any
   * session with a real user prompt, model response, or tool activity.
   */
  async deleteCurrentSessionIfNotResumableAsync(): Promise<void> {
    if (this.initializationPromise) {
      try {
        await this.initializationPromise;
      } catch {
        // Ignore initialization error during exit cleanup
      }
    }

    if (this.isResumedSession) {
      return;
    }

    if (!this.conversationFile) {
      return;
    }

    if (
      (this.cachedConversation &&
        hasResumableConversationContent(
          this.cachedConversation.messages ?? [],
        )) ||
      Array.from(this.messageMetaMap.values()).some((m) => m.isResumable)
    ) {
      return;
    }

    // Check file content on disk in case in-memory cache was uninitialized or incomplete
    if (fs.existsSync(this.conversationFile)) {
      try {
        const fileRecord = await loadConversationRecord(this.conversationFile);
        if (
          fileRecord &&
          (fileRecord.hasResumableContent ||
            hasResumableConversationContent(fileRecord.messages ?? []))
        ) {
          return;
        }
      } catch {
        // Ignore read errors and proceed
      }
    }

    await this.deleteCurrentSessionAsync();
  }

  /**
   * Persists a versioned lifecycle event alongside the transcript.
   */
  recordHistoryEvent(event: HistoryEvent): void {
    if (!this.conversationFile || !this.cachedConversation) return;
    try {
      this.appendRecord({ $historyEvent: event });
      if (!this.cachedConversation.historyEvents) {
        this.cachedConversation.historyEvents = [event];
      } else {
        this.cachedConversation.historyEvents.push(event);
      }
      this.cachedConversation.lastUpdated = event.timestamp;
      this.appendRecord({ $set: { lastUpdated: event.timestamp } });
    } catch (error) {
      debugLogger.error('Error recording history event.', error);
      throw error;
    }
  }

  /**
   * Appends one skill lifecycle observation to the session journal.
   * User attachments deliberately do not modify
   * ConversationRecord.activeSkills.
   */
  recordSkillActivity(activity: SkillActivityRecord): void {
    if (!this.conversationFile || !this.cachedConversation) return;
    if (!activity.skillName?.trim() || !activity.promptId?.trim()) return;
    // Errors can originate from arbitrary tool result displays; keep journal
    // entries bounded and single-purpose instead of persisting unbounded text.
    const normalizedError = activity.error?.trim()
      ? activity.error.trim().slice(0, 500)
      : undefined;
    const normalizedActivity: SkillActivityRecord = normalizedError
      ? { ...activity, error: normalizedError }
      : { ...activity, error: undefined };

    const previous = this.cachedConversation.historyEvents ?? [];
    const targetAgentId = activity.agentId ?? 'main';
    let hasAvailableMatch = false;
    let hasCallStatusMatch = false;
    for (let i = previous.length - 1; i >= 0; i--) {
      const entry = previous[i].skillActivity;
      if (
        entry !== undefined &&
        entry.promptId === activity.promptId &&
        (entry.agentId ?? 'main') === targetAgentId &&
        entry.skillName === activity.skillName &&
        entry.source === activity.source
      ) {
        if (activity.status === 'available') {
          hasAvailableMatch = true;
          break;
        }
        if (
          activity.callId &&
          entry.callId === activity.callId &&
          entry.status === activity.status
        ) {
          hasCallStatusMatch = true;
          break;
        }
      }
    }

    // Availability is a per-turn fact, not a new event on every model retry.
    if (hasAvailableMatch || hasCallStatusMatch) {
      return;
    }

    try {
      const branch = this.cachedConversation.history?.branch;
      const timestamp = new Date().toISOString();
      this.recordHistoryEvent({
        version: 2,
        id: randomUUID(),
        type: 'skill.activity',
        conversationId:
          branch?.conversationId ?? this.cachedConversation.sessionId,
        branchId: branch?.branchId ?? this.cachedConversation.sessionId,
        timestamp,
        skillActivity: normalizedActivity,
      });

      // Keep the legacy session summary field meaningful for agent activations
      // only. In particular, @skill attachments remain prompt-scoped.
      if (
        activity.source === 'agent-activation' &&
        activity.status === 'loaded'
      ) {
        const existingSkills = this.cachedConversation.activeSkills ?? [];
        const activeSkills = [
          ...new Set([...existingSkills, activity.skillName]),
        ].sort();
        if (activeSkills.length !== existingSkills.length) {
          this.cachedConversation.activeSkills = activeSkills;
          this.appendRecord({ $set: { activeSkills } });
        }
      }
    } catch (error) {
      debugLogger.warn(
        'Could not persist skill activity; continuing the agent run.',
        error,
      );
    }
  }

  /**
   * Marks advertised agent skills as not activated when their owning turn ends.
   * Skills with an activation attempt retain its final or pending status.
   */
  recordSkillActivityTurnCompleted(promptId: string, agentId = 'main'): void {
    if (!this.cachedConversation) return;
    const events = this.cachedConversation.historyEvents ?? [];
    const available = events
      .map((event) => event.skillActivity)
      .filter(
        (entry): entry is SkillActivityRecord =>
          entry !== undefined &&
          entry.source === 'agent-activation' &&
          entry.status === 'available' &&
          entry.promptId === promptId &&
          (entry.agentId ?? 'main') === agentId,
      );
    const names = new Set(available.map((entry) => entry.skillName));
    for (const skillName of names) {
      const hadAttempt = events.some((event) => {
        const entry = event.skillActivity;
        return (
          entry !== undefined &&
          entry.source === 'agent-activation' &&
          entry.skillName === skillName &&
          entry.promptId === promptId &&
          (entry.agentId ?? 'main') === agentId &&
          entry.status !== 'available'
        );
      });
      if (!hadAttempt) {
        this.recordSkillActivity({
          skillName,
          source: 'agent-activation',
          status: 'not_activated',
          promptId,
          agentId,
        });
      }
    }
  }

  /**
   * Returns the latest state for each skill/source within a turn. The journal
   * retains every transition; this projection is intended for concise UI views.
   */
  getSkillActivityForTurn(
    promptId: string,
    agentId?: string,
  ): SkillActivityRecord[] {
    const latest = new Map<string, SkillActivityRecord>();
    for (const event of this.cachedConversation?.historyEvents ?? []) {
      const entry = event.skillActivity;
      if (!entry || entry.promptId !== promptId) continue;
      if (agentId && (entry.agentId ?? 'main') !== agentId) continue;
      const key = [entry.source, entry.skillName, entry.agentId ?? 'main'].join(
        '|',
      );
      latest.set(key, entry);
    }
    return [...latest.values()].sort(
      (a, b) =>
        a.skillName.localeCompare(b.skillName) ||
        a.source.localeCompare(b.source),
    );
  }

  /**
   * Creates a new branch before the selected message without modifying the
   * source conversation. The selected user message is intentionally excluded
   * so the caller can place its text back in the input for a new continuation.
   */
  async forkAtAsync(
    messageId: string,
    branchName?: string,
  ): Promise<ResumedSessionData | null> {
    const source = await this.getConversationAsync();
    if (!source || !this.conversationFile) return null;

    const forkIndex = source.messages.findIndex(
      (message) => message.id === messageId,
    );
    if (forkIndex === -1) {
      throw new Error(
        'The selected message is no longer present in this conversation.',
      );
    }

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const safeSessionId = sanitizeFilenamePart(sessionId);
    if (!safeSessionId) {
      throw new Error('Could not create a safe session ID for the new branch.');
    }

    const parentBranch = source.history?.branch;
    const branchEvent: HistoryEvent = {
      version: 2,
      id: randomUUID(),
      type: 'branch.created',
      conversationId: parentBranch?.conversationId ?? source.sessionId,
      branchId: sessionId,
      timestamp: now,
      parentBranchId: parentBranch?.branchId ?? source.sessionId,
      forkedFromMessageId: messageId,
    };
    const history = {
      ...source.history,
      branch: {
        version: 2 as const,
        conversationId: parentBranch?.conversationId ?? source.sessionId,
        branchId: sessionId,
        name:
          branchName?.trim() ||
          `Alternative (${now.slice(0, 16).replace('T', ' ')})`,
        parentBranchId: parentBranch?.branchId ?? source.sessionId,
        forkedFromMessageId: messageId,
      },
      pinned: false,
      archived: false,
    };

    const forkedMessages = source.messages.slice(0, forkIndex);
    const forkedMessageIds = new Set(forkedMessages.map((m) => m.id));
    const sourceArchives = source.contextArchives ?? [];
    const includedArchiveIds = new Set<string>();
    const recoverableMessageIds = new Set(forkedMessageIds);

    // Compactions can form a chain (source -> summary A -> summary B). A fork
    // from summary B must carry every ancestor archive needed to recover the
    // complete source transcript, not only the final compaction step.
    let foundArchive = true;
    while (foundArchive) {
      foundArchive = false;
      for (const archive of sourceArchives) {
        if (
          includedArchiveIds.has(archive.id) ||
          !archive.replacementMessageIds.some((id) =>
            recoverableMessageIds.has(id),
          )
        ) {
          continue;
        }

        includedArchiveIds.add(archive.id);
        foundArchive = true;
        for (const id of archive.sourceMessageIds) {
          recoverableMessageIds.add(id);
        }
        for (const message of archive.messages) {
          recoverableMessageIds.add(message.id);
        }
      }
    }

    const contextArchives = sourceArchives
      .filter((archive) => includedArchiveIds.has(archive.id))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const archivedMessages = contextArchives.flatMap(
      (archive) => archive.messages,
    );
    const forkedAttempts = (
      source.assistantAttempts ?? Array.from(this.attemptsMap.values())
    )
      .filter((a) => forkedMessageIds.has(a.messageId))
      .sort(compareAttempts);

    const conversation: ConversationRecord = {
      sessionId,
      projectHash: source.projectHash,
      startTime: now,
      lastUpdated: now,
      messages: forkedMessages,
      ...(source.directories ? { directories: [...source.directories] } : {}),
      ...(source.activeSkills
        ? { activeSkills: [...source.activeSkills] }
        : {}),
      kind: 'main',
      history,
      historyEvents: [branchEvent],
      ...(contextArchives.length > 0
        ? { contextArchives, archivedMessages }
        : {}),
      ...(forkedAttempts.length > 0
        ? { assistantAttempts: forkedAttempts }
        : {}),
    };

    const chatsDir = path.join(
      this.context.config.storage.getProjectTempDir(),
      'chats',
    );
    fs.mkdirSync(chatsDir, { recursive: true });

    const timestamp = now.slice(0, 16).replace(/:/g, '-');
    let fileName = `${SESSION_FILE_PREFIX}${timestamp}-${safeSessionId.slice(0, 8)}.jsonl`;
    let collisionIndex = 1;
    while (fs.existsSync(path.join(chatsDir, fileName))) {
      fileName = `${SESSION_FILE_PREFIX}${timestamp}-${collisionIndex++}-${safeSessionId.slice(0, 8)}.jsonl`;
    }

    const filePath = path.join(chatsDir, fileName);
    const {
      messages,
      historyEvents,
      assistantAttempts,
      contextArchives: contextArchiveRecords,
      archivedMessages: _archivedMessages,
      ...metadata
    } = conversation;
    const attemptLines = (assistantAttempts ?? []).flatMap((attempt) => {
      const lines = [
        JSON.stringify({
          $assistantTurn: {
            id: attempt.messageId,
            turnId: attempt.turnId,
            attemptId: attempt.attemptId,
            attemptIndex: attempt.attemptIndex,
            status: attempt.status,
            model: attempt.model,
            promptId: attempt.promptId,
            userMessageId: attempt.userMessageId,
            startedAt: attempt.startedAt,
            completedAt: attempt.completedAt,
            timestamp: attempt.completedAt ?? attempt.updatedAt,
            error: attempt.error,
          },
        }),
      ];
      if (attempt.content) {
        lines.push(
          JSON.stringify({
            $assistantDelta: {
              id: attempt.messageId,
              attemptId: attempt.attemptId,
              seq: 1,
              text: attempt.content,
              timestamp: attempt.updatedAt,
            },
          }),
        );
      }
      return lines;
    });
    const contents =
      [
        JSON.stringify(metadata),
        ...attemptLines,
        ...messages.map((message) => JSON.stringify(message)),
        ...(historyEvents ?? []).map((event) =>
          JSON.stringify({ $historyEvent: event }),
        ),
        ...(contextArchiveRecords ?? []).map((archive) =>
          JSON.stringify({ $contextArchive: archive }),
        ),
      ].join('\n') + '\n';
    const tempPath = `${filePath}.tmp-${process.pid}`;

    try {
      fs.writeFileSync(tempPath, contents);
      fs.renameSync(tempPath, filePath);
    } catch (error) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Preserve the original write error.
      }
      throw error;
    }

    this.recordHistoryEvent({
      ...branchEvent,
      // The same event is written to the child file and the parent transcript
      // so either branch can be inspected without losing its origin record.
    });

    return { conversation, filePath };
  }

  /**
   * Rewinds the conversation to the state just before the specified message ID.
   * All messages from (and including) the specified ID onwards are removed.
   */
  rewindTo(messageId: string): ConversationRecord | null {
    if (!this.conversationFile || !this.cachedConversation) return null;

    const orderIndex = this.messageOrder.indexOf(messageId);
    if (orderIndex === -1) {
      debugLogger.error(
        'Message to rewind to not found in conversation history',
      );
      return this.getConversation();
    }

    let rewoundMessages: MessageRecord[];
    if (!this.hasEvictedMessages) {
      const messageIndex = this.cachedConversation.messages.findIndex(
        (m) => m.id === messageId,
      );
      rewoundMessages =
        messageIndex !== -1
          ? this.cachedConversation.messages.slice(0, messageIndex)
          : [];
    } else if (orderIndex === 0) {
      rewoundMessages = [];
    } else {
      const fullConversation = loadConversationRecordSync(
        this.conversationFile,
      );
      const allMessages =
        fullConversation?.messages ?? this.cachedConversation.messages;
      const messageIndex = allMessages.findIndex((m) => m.id === messageId);
      rewoundMessages =
        messageIndex !== -1 ? allMessages.slice(0, messageIndex) : [];
    }

    this.appendRecord({ $rewindTo: messageId });
    this.rebuildIndexAndWindow(rewoundMessages);

    if (!this.hasEvictedMessages) {
      return this.cachedConversation;
    }
    return {
      ...this.cachedConversation,
      messages: rewoundMessages,
    };
  }

  /**
   * Asynchronously rewinds the conversation to the state right BEFORE the
   * specified message ID without blocking the event loop on large session files.
   */
  async rewindToAsync(messageId: string): Promise<ConversationRecord | null> {
    if (!this.conversationFile || !this.cachedConversation) return null;

    const orderIndex = this.messageOrder.indexOf(messageId);
    if (orderIndex === -1) {
      debugLogger.error(
        'Message to rewind to not found in conversation history',
      );
      return this.getConversationAsync();
    }

    let rewoundMessages: MessageRecord[];
    if (!this.hasEvictedMessages) {
      const messageIndex = this.cachedConversation.messages.findIndex(
        (m) => m.id === messageId,
      );
      rewoundMessages =
        messageIndex !== -1
          ? this.cachedConversation.messages.slice(0, messageIndex)
          : [];
    } else if (orderIndex === 0) {
      rewoundMessages = [];
    } else {
      const fullConversation = await this.getConversationAsync();
      const allMessages =
        fullConversation?.messages ?? this.cachedConversation.messages;
      const messageIndex = allMessages.findIndex((m) => m.id === messageId);
      rewoundMessages =
        messageIndex !== -1 ? allMessages.slice(0, messageIndex) : [];
    }

    this.appendRecord({ $rewindTo: messageId });
    this.rebuildIndexAndWindow(rewoundMessages);

    if (!this.hasEvictedMessages) {
      return this.cachedConversation;
    }
    return {
      ...this.cachedConversation,
      messages: rewoundMessages,
    };
  }

  updateMessagesFromHistory(
    history: readonly HistoryTurn[],
    options?: {
      preserveMessageIds?: Iterable<string>;
      preserveCanonicalHistory?: boolean;
    },
  ): void {
    if (!this.conversationFile || !this.cachedConversation) return;

    try {
      const previousMessageOrder = [...this.messageOrder];
      const previousMessageOrderSet = new Set(previousMessageOrder);
      const historyIds = history.map((turn) => turn.id);
      const historyIdSet = new Set(historyIds);
      // Compute the compaction diff and persist source evidence before mutating
      // message metadata, cached records, or the active session index.
      const implicitPreserved = previousMessageOrder.filter((id) => {
        const status = this.messageMetaMap.get(id)?.turnStatus;
        return status !== undefined && status !== 'completed';
      });
      const preservedSet = new Set<string>(
        [
          ...this.preservedMessageIds,
          ...(options?.preserveMessageIds ?? []),
          ...implicitPreserved,
        ].filter(
          (id) => previousMessageOrderSet.has(id) && !historyIdSet.has(id),
        ),
      );
      const removedIds = previousMessageOrder.filter(
        (id) => !historyIdSet.has(id) && !preservedSet.has(id),
      );
      const cachedDigestByTurnId = new Map<string, string>();
      const getTurnDigest = (turn: (typeof history)[number]): string => {
        let digest = cachedDigestByTurnId.get(turn.id);
        if (digest === undefined) {
          digest = computeContentDigest(turn.content.parts || []);
          cachedDigestByTurnId.set(turn.id, digest);
        }
        return digest;
      };

      if (options?.preserveCanonicalHistory) {
        const archiveSourceConversation =
          this.hasEvictedMessages && this.conversationFile
            ? loadConversationRecordSync(this.conversationFile)
            : this.cachedConversation;
        const archiveSourceById = new Map(
          (archiveSourceConversation?.messages ?? []).map((message) => [
            message.id,
            message,
          ]),
        );
        const changedSourceIds = history
          .filter((turn) => {
            const existingMeta = this.messageMetaMap.get(turn.id);
            return (
              existingMeta !== undefined &&
              getTurnDigest(turn) !== existingMeta.contentFp.digest
            );
          })
          .map((turn) => turn.id);
        const sourceMessageIds = Array.from(
          new Set([...removedIds, ...changedSourceIds]),
        );

        if (sourceMessageIds.length > 0) {
          const sourceMessages = sourceMessageIds.map((id) => {
            const message = archiveSourceById.get(id);
            return message ? structuredClone(message) : undefined;
          });
          if (sourceMessages.some((message) => message === undefined)) {
            throw new Error(
              'Cannot compact session history because one or more source messages could not be archived.',
            );
          }

          const archive: ContextArchiveRecord = {
            version: 1,
            id: randomUUID(),
            createdAt: new Date().toISOString(),
            reason: 'history-compaction',
            sourceMessageIds,
            replacementMessageIds: [...historyIds],
            messages: sourceMessages.filter(
              (message): message is MessageRecord => message !== undefined,
            ),
          };

          // The append-only source archive is committed before any content
          // patch or removeIds record can replace the original transcript.
          this.appendRecord({ $contextArchive: archive });
          if (!this.conversationFile) {
            throw new Error(
              'Cannot compact session history because the source archive could not be persisted.',
            );
          }
          if (!this.cachedConversation.contextArchives) {
            this.cachedConversation.contextArchives = [archive];
          } else {
            this.cachedConversation.contextArchives.push(archive);
          }
          if (!this.cachedConversation.archivedMessages) {
            this.cachedConversation.archivedMessages = [...archive.messages];
          } else {
            this.cachedConversation.archivedMessages.push(...archive.messages);
          }
        }
      }

      let anyChange = false;
      let newMessagesAdded = false;
      const patchesByMsgId = new Map<string, MessagePatch>();

      const getOrCreatePatch = (id: string): MessagePatch => {
        let patch = patchesByMsgId.get(id);
        if (!patch) {
          patch = { id };
          patchesByMsgId.set(id, patch);
        }
        return patch;
      };

      // Build O(1) index over cached messages for sync & masking updates
      const cachedMsgIndexById = new Map<string, number>();
      for (let i = 0; i < this.cachedConversation.messages.length; i++) {
        cachedMsgIndexById.set(this.cachedConversation.messages[i].id, i);
      }

      // 1. Sync content and IDs
      for (const turn of history) {
        const turnParts = turn.content.parts || [];
        const existingMeta = this.messageMetaMap.get(turn.id);

        if (existingMeta) {
          const cachedDigest = cachedDigestByTurnId.get(turn.id);
          const contentChanged =
            cachedDigest !== undefined
              ? cachedDigest !== existingMeta.contentFp.digest
                ? updateFingerprintIfChanged(existingMeta.contentFp, turnParts)
                : false
              : updateFingerprintIfChanged(existingMeta.contentFp, turnParts);
          if (contentChanged) {
            anyChange = true;
            const cachedIdx = cachedMsgIndexById.get(turn.id);
            if (cachedIdx !== undefined) {
              this.cachedConversation.messages[cachedIdx] = {
                ...this.cachedConversation.messages[cachedIdx],
                content: turnParts,
              };
            }
            const patch = getOrCreatePatch(turn.id);
            patch.content = turnParts;
            const contentStr = partListUnionToString(turnParts).trim();
            if (existingMeta.type === 'user') {
              existingMeta.isResumable = !isIgnoredUserContent(contentStr);
            } else if (existingMeta.type === 'm31a' && contentStr.length > 0) {
              existingMeta.isResumable = true;
            }
          }
        } else {
          anyChange = true;
          newMessagesAdded = true;
          const newMsg = this.newMessage(
            turn.content.role === 'user' ? 'user' : 'm31a',
            turnParts,
            undefined,
            turn.id,
          );
          this.appendRecord(newMsg);
          this.indexMessage(newMsg);
          cachedMsgIndexById.set(
            newMsg.id,
            this.cachedConversation.messages.length,
          );
          this.cachedConversation.messages.push(newMsg);
        }
      }

      // 2. Specialized 'Masking Sync' for tool call results
      // If a user turn in history contains a functionResponse, we update the
      // corresponding ToolCallRecord in the preceding m31a message.
      for (const turn of history) {
        if (turn.content.role !== 'user') continue;
        const turnParts = turn.content.parts || [];
        let turnDigest: string | undefined;
        for (const part of turnParts) {
          if (part.functionResponse) {
            const callId = part.functionResponse.id;
            if (!callId) continue;
            const tcMeta = this.toolCallMetaMap.get(callId);
            if (tcMeta) {
              if (turnDigest === undefined) {
                turnDigest =
                  cachedDigestByTurnId.get(turn.id) ??
                  computeContentDigest(turnParts);
              }
              if (turnDigest !== tcMeta.resultFp.digest) {
                updateFingerprintIfChanged(tcMeta.resultFp, turnParts);
                anyChange = true;
                const m31aIdx = cachedMsgIndexById.get(tcMeta.messageId);
                const m31aMsg =
                  m31aIdx !== undefined
                    ? this.cachedConversation.messages[m31aIdx]
                    : undefined;
                if (m31aMsg && m31aMsg.type === 'm31a' && m31aMsg.toolCalls) {
                  const tc = m31aMsg.toolCalls.find((t) => t.id === callId);
                  if (tc) {
                    tc.result = turnParts;
                  }
                }
                const patch = getOrCreatePatch(tcMeta.messageId);
                if (!patch.toolCalls) {
                  patch.toolCalls = [];
                }
                const existingTcPatch = patch.toolCalls.find(
                  (t) => t.id === callId,
                );
                if (existingTcPatch) {
                  existingTcPatch.result = turnParts;
                } else {
                  patch.toolCalls.push({ id: callId, result: turnParts });
                }
              }
            }
          }
        }
      }

      // 3. Reconcile removals, rollbacks, and ordering
      const mergedOrder: string[] = [...historyIds];
      for (const preservedId of previousMessageOrder.filter((id) =>
        preservedSet.has(id),
      )) {
        const prevIdx = previousMessageOrder.indexOf(preservedId);
        let insertAt = Math.min(prevIdx, mergedOrder.length);
        for (let i = prevIdx - 1; i >= 0; i--) {
          const predIdx = mergedOrder.indexOf(previousMessageOrder[i]);
          if (predIdx !== -1) {
            insertAt = predIdx + 1;
            break;
          }
        }
        mergedOrder.splice(insertAt, 0, preservedId);
      }

      if (removedIds.length > 0) {
        const removedSet = new Set(removedIds);
        for (const remId of removedIds) {
          this.messageMetaMap.delete(remId);
        }
        this.deleteAttemptsForMessages(removedSet);
        for (const [tcId, tcMeta] of this.toolCallMetaMap) {
          if (removedSet.has(tcMeta.messageId)) {
            this.toolCallMetaMap.delete(tcId);
          }
        }
      }

      const remainingOrder = this.messageOrder.filter((id) =>
        historyIdSet.has(id),
      );
      const orderChanged =
        remainingOrder.length !== historyIds.length ||
        remainingOrder.some((id, idx) => id !== historyIds[idx]);

      const isPureTailRollback =
        removedIds.length > 0 &&
        !newMessagesAdded &&
        patchesByMsgId.size === 0 &&
        !orderChanged &&
        previousMessageOrder.length === historyIds.length + removedIds.length &&
        previousMessageOrder
          .slice(historyIds.length)
          .every((id, idx) => id === removedIds[idx]);

      if (isPureTailRollback) {
        this.appendRecord({ $rewindTo: removedIds[0] });
        anyChange = true;
      } else if (
        patchesByMsgId.size > 0 ||
        removedIds.length > 0 ||
        orderChanged
      ) {
        const patchPayload: MessagePatchRecord['$patch'] = {};
        if (patchesByMsgId.size > 0) {
          patchPayload.updates = Array.from(patchesByMsgId.values());
        }
        if (removedIds.length > 0) {
          patchPayload.removeIds = removedIds;
        }
        if (orderChanged) {
          patchPayload.orderIds = mergedOrder;
        }
        this.appendRecord({ $patch: patchPayload });
        anyChange = true;
      }

      const targetWindowIds = mergedOrder.slice(-MAX_HISTORY_MESSAGES);
      const cachedById = new Map(
        this.cachedConversation.messages.map((m) => [m.id, m]),
      );
      const missingFromWindow = targetWindowIds.some(
        (id) => !cachedById.has(id),
      );

      let reloadedFromDisk = false;
      if (
        this.hasEvictedMessages &&
        this.conversationFile &&
        (removedIds.length > 0 || orderChanged) &&
        missingFromWindow
      ) {
        const cachedFull = !this.isCacheDirty
          ? this.fullConversationCache?.deref()
          : undefined;
        const fullConversation =
          cachedFull ?? loadConversationRecordSync(this.conversationFile);
        if (fullConversation) {
          const msgMap = new Map(
            (fullConversation.messages ?? []).map((m) => [m.id, m]),
          );
          this.cachedConversation.messages = targetWindowIds
            .map((id) => msgMap.get(id))
            .filter((m): m is MessageRecord => m !== undefined);
          reloadedFromDisk = true;
        }
      }

      if (!reloadedFromDisk) {
        if (removedIds.length > 0 || orderChanged) {
          this.cachedConversation.messages = targetWindowIds
            .map((id) => cachedById.get(id))
            .filter((m): m is MessageRecord => m !== undefined);
        }
      }

      this.messageOrder = mergedOrder;
      this.preservedMessageIds = preservedSet;
      this.trimCachedMessages();

      if (anyChange) {
        this.updateMetadata({
          lastUpdated: new Date().toISOString(),
        });
      }
    } catch (error) {
      debugLogger.error(
        'Error updating conversation history from memory.',
        error,
      );
      throw error;
    }
  }
}

function parseLegacyContentFallback(
  fileContent: string,
  options?: LoadConversationOptions,
): LoadedConversationResult | null {
  try {
    const parsed = JSON.parse(fileContent) as unknown;

    const isLegacyRecord = (val: unknown): val is ConversationRecord =>
      typeof val === 'object' && val !== null && 'sessionId' in val;

    if (isLegacyRecord(parsed)) {
      const legacyRecord = parsed;
      const validHistoryEvents = Array.isArray(legacyRecord.historyEvents)
        ? filterValidHistoryEvents(legacyRecord.historyEvents)
        : undefined;
      const messages = legacyRecord.messages;
      let userMessageCount = 0;
      let hasResumableContent = false;
      let firstUserMessageStr: string | undefined;

      if (messages) {
        for (let i = 0; i < messages.length; i++) {
          const m = messages[i];
          if (m.type === 'user') {
            userMessageCount++;
          }
          const needFirstUser =
            options?.metadataOnly && !firstUserMessageStr && m.type === 'user';
          if (!hasResumableContent || needFirstUser) {
            if (isResumableMessageRecord(m)) {
              hasResumableContent = true;
              if (needFirstUser) {
                const rawContent = m.content;
                if (Array.isArray(rawContent)) {
                  firstUserMessageStr = rawContent
                    .map((p: unknown) => (isTextPart(p) ? p['text'] : ''))
                    .join('');
                } else if (typeof rawContent === 'string') {
                  firstUserMessageStr = rawContent;
                }
              }
            }
          }
        }
      }

      if (options?.metadataOnly) {
        return {
          ...legacyRecord,
          historyEvents: validHistoryEvents,
          messages: [],
          messageCount: messages?.length || 0,
          userMessageCount,
          firstUserMessage: firstUserMessageStr,
          hasResumableContent,
        };
      }
      return {
        ...legacyRecord,
        historyEvents: validHistoryEvents,
        userMessageCount,
        hasResumableContent,
      };
    }
  } catch {
    // ignore legacy fallback parse error
  }
  return null;
}

async function parseLegacyRecordFallback(
  filePath: string,
  options?: LoadConversationOptions,
): Promise<LoadedConversationResult | null> {
  try {
    const fileContent = await fs.promises.readFile(filePath, 'utf8');
    return parseLegacyContentFallback(fileContent, options);
  } catch {
    return null;
  }
}
