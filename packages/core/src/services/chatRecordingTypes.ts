import type { PartListUnion } from '@m31a/genai';
import type { Status } from '../scheduler/types.js';
import type { ToolResultDisplay } from '../tools/tools.js';
import { type ThoughtSummary } from '../utils/thoughtUtils.js';

export const SESSION_FILE_PREFIX = 'session-';
export const MAX_HISTORY_MESSAGES = 50;
export const MAX_TOOL_OUTPUT_SIZE = 50 * 1024; // 50KB

/**
 * Token usage summary for a message or conversation.
 */
export interface TokensSummary {
  input: number; // promptTokenCount
  output: number; // candidatesTokenCount
  cached: number; // cachedContentTokenCount
  thoughts?: number; // thoughtsTokenCount
  tool?: number; // toolUsePromptTokenCount
  total: number; // totalTokenCount
}

export type MemoryValidationStatus = 'passed' | 'failed' | 'unknown';

/**
 * Lightweight workflow metadata attached to a session for memory extraction.
 */
export interface MemoryScratchpad {
  version: 1;
  workflowSummary?: string;
  toolSequence?: string[];
  touchedPaths?: string[];
  validationStatus?: MemoryValidationStatus;
}

/**
 * Versioned branch metadata for a conversation continuation. Existing sessions
 * without this field are treated as the root branch of their own conversation.
 */
export interface HistoryBranchMetadata {
  version: 2;
  conversationId: string;
  branchId: string;
  name: string;
  parentBranchId?: string;
  forkedFromMessageId?: string;
}

export type HistoryEventType =
  | 'branch.created'
  | 'session.metadata.updated'
  | 'skill.activity';

export type SkillActivitySource = 'user-attachment' | 'agent-activation';

export type SkillActivityStatus =
  | 'available'
  | 'requested'
  | 'awaiting_approval'
  | 'attached'
  | 'loaded'
  | 'failed'
  | 'cancelled'
  | 'not_activated';

/**
 * One auditable skill lifecycle observation. "Loaded" and "Attached" describe
 * context delivery only; they do not assert that the model followed the skill.
 */
export interface SkillActivityRecord {
  skillName: string;
  source: SkillActivitySource;
  status: SkillActivityStatus;
  /** Prompt ID is the stable turn/delegation correlation key. */
  promptId: string;
  agentId?: string;
  callId?: string;
  parentCallId?: string;
  error?: string;
}

/**
 * Typed, append-only History V2 event. Events supplement the transcript records
 * with lifecycle and organization changes that should remain auditable.
 */
export interface HistoryEvent {
  version: 2;
  id: string;
  type: HistoryEventType;
  conversationId: string;
  branchId: string;
  timestamp: string;
  /** Skill lifecycle observation for `skill.activity` events. */
  skillActivity?: SkillActivityRecord;
  parentBranchId?: string;
  forkedFromMessageId?: string;
  metadata?: {
    pinned?: boolean;
    archived?: boolean;
    tags?: string[];
  };
}

export interface HistoryEventRecord {
  $historyEvent: HistoryEvent;
}

/** User-controlled organization metadata stored independently from summaries. */
export interface HistorySessionMetadata {
  pinned?: boolean;
  archived?: boolean;
  tags?: string[];
  branch?: HistoryBranchMetadata;
}

/**
 * Base fields common to all messages.
 */
export interface BaseMessageRecord {
  id: string;
  timestamp: string;
  content: PartListUnion;
  displayContent?: PartListUnion;
}

/**
 * Versioned external-session provenance attached to conversations imported from
 * supported external coding agents (e.g. OpenCode).
 */
export interface ExternalSessionProvenance {
  version: 1;
  provider: 'opencode';
  externalSessionId: string;
  sourceInstance?: string;
  projectDirectory?: string;
  projectId?: string;
  parentSessionId?: string;
  createdAt?: string;
  updatedAt?: string;
  importedAt: string;
  providerVersion?: string;
  parserVersion: string;
  sourceFingerprint: string;
  continuedInM31a?: boolean;
  continuationAssessmentId?: string;
  /** Optional for backward compatibility with pre-existing session files. */
  transcriptCompleteness?:
    | 'complete'
    | 'truncated'
    | 'pagination_failed'
    | 'invalid';
  /** Optional for backward compatibility with pre-existing session files. */
  inboxState?: 'complete' | 'empty' | 'unavailable' | 'unsupported';
  inboxError?: string;
}

/**
 * Record of a tool call execution within a conversation.
 */
export interface ToolCallRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: PartListUnion | null;
  status: Status;
  timestamp: string;
  /** When execution actually started, when journaled (distinguishes scheduled from executing). */
  executionStartedAt?: string;
  /** When the tool reached a terminal state, when journaled. */
  completedAt?: string;
  agentId?: string;
  /** Defense-in-depth flag: external read-only records must never become executable function calls. */
  isExternalReadOnly?: boolean;
  // UI-specific fields for display purposes
  displayName?: string;
  description?: string;
  resultDisplay?: ToolResultDisplay;
  renderOutputAsMarkdown?: boolean;
}

/**
 * Message type and message type-specific fields.
 */
export type ConversationRecordExtra =
  | {
      type: 'user' | 'info' | 'error' | 'warning';
    }
  | {
      type: 'm31a';
      toolCalls?: ToolCallRecord[];
      thoughts?: Array<ThoughtSummary & { timestamp: string }>;
      tokens?: TokensSummary | null;
      model?: string;
      /**
       * Durable assistant-turn lifecycle (additive; absent on legacy records,
       * which must be treated as completed history, never as interrupted).
       */
      turnStatus?: AssistantTurnStatus;
      /** Logical turn ID; equal to `id` for turns created by the incremental recorder. */
      turnId?: string;
      /** Latest attempt ID reflected by this canonical message. */
      attemptId?: string;
      attemptIndex?: number;
      /** Request/prompt ID that initiated the turn, when known. */
      promptId?: string;
      /** Durable ID of the preceding user message, when known. */
      userMessageId?: string;
      startedAt?: string;
      completedAt?: string;
    };

/**
 * A single message record in a conversation.
 */
export type MessageRecord = BaseMessageRecord & ConversationRecordExtra;

/**
 * Durable source material removed from the model-facing history by compaction.
 * Archive events are append-only and are excluded from active prompt history.
 */
export interface ContextArchiveRecord {
  version: 1;
  id: string;
  createdAt: string;
  reason: 'history-compaction';
  sourceMessageIds: string[];
  replacementMessageIds: string[];
  messages: MessageRecord[];
}

/**
 * Complete conversation record stored in session files.
 */
export interface ConversationRecord {
  sessionId: string;
  projectHash: string;
  startTime: string;
  lastUpdated: string;
  messages: MessageRecord[];
  /** Full source messages preserved outside the active prompt after compaction. */
  archivedMessages?: MessageRecord[];
  /** Provenance from each compaction to the active replacement messages. */
  contextArchives?: ContextArchiveRecord[];
  summary?: string;
  memoryScratchpad?: MemoryScratchpad;
  /** Workspace directories added during the session via /dir add */
  directories?: string[];
  /** Activated skill names persisted across session resume/compaction */
  activeSkills?: string[];
  /** The kind of conversation (main agent or subagent) */
  kind?: 'main' | 'subagent';
  /** Branch and organization metadata added by History V2. */
  history?: HistorySessionMetadata;
  /** Append-only History V2 lifecycle and organization events. */
  historyEvents?: HistoryEvent[];
  /**
   * Reconstructed per-attempt assistant execution history (derived from
   * `$assistantDelta`/`$assistantTurn` journal records on load). Additive and
   * optional; absent for sessions recorded before incremental persistence.
   */
  assistantAttempts?: AssistantAttemptRecord[];
  /** Provenance metadata when this session was imported from an external agent. */
  externalSource?: ExternalSessionProvenance;
}

/**
 * Data structure for resuming an existing session.
 */
export interface ResumedSessionData {
  conversation: ConversationRecord;
  filePath: string;
}

/**
 * Loads a ConversationRecord from a JSONL session file.
 * Returns null if the file is invalid or cannot be read.
 */
export interface LoadConversationOptions {
  maxMessages?: number;
  metadataOnly?: boolean;
}

export interface RewindRecord {
  $rewindTo: string;
}

export interface ToolCallPatch {
  id: string;
  result?: PartListUnion | null;
  /** Lifecycle status transition (e.g. scheduled -> executing) when present. */
  status?: import('../scheduler/types.js').CoreToolCallStatus;
  /** ISO timestamp of the status transition when present. */
  statusTimestamp?: string;
}

/**
 * Durable lifecycle of one logical assistant response (and of each model
 * execution attempt made to produce it). `streaming` is the only non-terminal
 * state; a journal that ends in `streaming` is recovered as `interrupted` on
 * the next session open.
 */
export type AssistantTurnStatus =
  | 'streaming'
  | 'completed'
  | 'interrupted'
  | 'cancelled'
  | 'failed'
  | 'superseded';

/**
 * One model execution attempt for a logical assistant turn. Attempts are the
 * durable/audit history of what was generated; only the latest (canonical)
 * attempt's content is the conversation message. Failed attempts are
 * preserved here without being promoted into canonical model history.
 */
export interface AssistantAttemptRecord {
  attemptId: string;
  /** Logical assistant turn ID (equal to the canonical message ID). */
  turnId: string;
  /** Canonical message ID this attempt belongs to. */
  messageId: string;
  attemptIndex: number;
  status: AssistantTurnStatus;
  model?: string;
  /** Request/prompt ID that initiated the turn, when known. */
  promptId?: string;
  /** Durable ID of the preceding user message, when known. */
  userMessageId?: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  /** Accumulated visible assistant text received for this attempt. */
  content: string;
  error?: string;
}

/**
 * Append-only incremental visible-text delta for an in-flight assistant turn.
 * Deltas are batched by the recording service (byte/time thresholds) so a
 * long stream does not rewrite the transcript per token; `seq` is monotonic
 * per attempt and makes replay idempotent.
 */
export interface AssistantDelta {
  /** Canonical message ID. */
  id: string;
  attemptId: string;
  seq: number;
  text: string;
  timestamp: string;
}

export interface AssistantDeltaRecord {
  $assistantDelta: AssistantDelta;
}

/** Lifecycle transition for an assistant turn attempt. */
export interface AssistantTurnLifecycle {
  /** Canonical message ID. */
  id: string;
  turnId: string;
  attemptId: string;
  attemptIndex: number;
  status: AssistantTurnStatus;
  model?: string;
  promptId?: string;
  userMessageId?: string;
  startedAt?: string;
  completedAt?: string;
  timestamp: string;
  error?: string;
}

export interface AssistantTurnRecord {
  $assistantTurn: AssistantTurnLifecycle;
}

export interface MessagePatch {
  id: string;
  content?: PartListUnion;
  toolCalls?: ToolCallPatch[];
  thoughts?: Array<ThoughtSummary & { timestamp: string }>;
  tokens?: TokensSummary | null;
  model?: string;
  turnStatus?: AssistantTurnStatus;
  completedAt?: string;
}

export interface MessagePatchRecord {
  $patch: {
    id?: string;
    content?: PartListUnion;
    toolCalls?: ToolCallPatch[];
    thoughts?: Array<ThoughtSummary & { timestamp: string }>;
    tokens?: TokensSummary | null;
    model?: string;
    turnStatus?: AssistantTurnStatus;
    completedAt?: string;
    updates?: MessagePatch[];
    removeIds?: string[];
    orderIds?: string[];
  };
}

export interface MetadataUpdateRecord {
  $set: Partial<Omit<ConversationRecord, 'messages'>> & {
    /** @deprecated Legacy full-history checkpoint; use append-only MessageRecord and MessagePatchRecord instead. */
    messages?: MessageRecord[];
  };
}

export interface PartialMetadataRecord {
  sessionId: string;
  projectHash: string;
  startTime?: string;
  lastUpdated?: string;
  summary?: string;
  memoryScratchpad?: MemoryScratchpad;
  directories?: string[];
  kind?: 'main' | 'subagent';
  history?: HistorySessionMetadata;
  externalSource?: ExternalSessionProvenance;
}
