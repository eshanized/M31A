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

export type HistoryEventType = 'branch.created' | 'session.metadata.updated';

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
    };

/**
 * A single message record in a conversation.
 */
export type MessageRecord = BaseMessageRecord & ConversationRecordExtra;

/**
 * Complete conversation record stored in session files.
 */
export interface ConversationRecord {
  sessionId: string;
  projectHash: string;
  startTime: string;
  lastUpdated: string;
  messages: MessageRecord[];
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
}

export interface MessagePatch {
  id: string;
  content?: PartListUnion;
  toolCalls?: ToolCallPatch[];
}

export interface MessagePatchRecord {
  $patch: {
    id?: string;
    content?: PartListUnion;
    toolCalls?: ToolCallPatch[];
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
