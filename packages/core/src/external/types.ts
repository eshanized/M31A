/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

export type ExternalSessionProvider = 'opencode';

export type OpenCodeDiscoveryScope = 'global' | 'project';

export interface OpenCodeIntegrationConfig {
  enabled: boolean;
  executablePath?: string;
  serverUrl?: string;
}

export interface ExternalSessionConfig {
  opencode: OpenCodeIntegrationConfig;
}

export type ExternalImportStatus =
  | 'not_imported'
  | 'imported'
  | 'imported_incomplete'
  | 'continued'
  | 'source_updated';

/**
 * Completeness of the delivered transcript (`GET /api/session/{id}/message`).
 * - `complete`: every available page was retrieved.
 * - `truncated`: the configured pagination safety limit was reached while a
 *   next cursor remained; the retrieved prefix is preserved but incomplete.
 * - `pagination_failed`: a later page request failed after earlier pages
 *   succeeded; any preserved prefix is incomplete.
 * - `invalid`: the payload was structurally invalid.
 */
export type ExternalTranscriptCompleteness =
  | 'complete'
  | 'truncated'
  | 'pagination_failed'
  | 'invalid';

/**
 * Completeness of the pending inbox (`GET /api/session/{id}/inbox`),
 * tracked independently of transcript completeness.
 * - `complete`: retrieval succeeded and pending items exist.
 * - `empty`: retrieval succeeded and no pending items exist.
 * - `unavailable`: retrieval could not be completed (see `inboxError`).
 * - `unsupported`: the OpenCode version does not expose the inbox endpoint.
 * An unavailable/unsupported inbox must never be presented as `empty`.
 */
export type ExternalInboxState =
  | 'complete'
  | 'empty'
  | 'unavailable'
  | 'unsupported';

export type ExternalInboxItemKind =
  | 'user'
  | 'synthetic'
  | 'compaction'
  | 'move'
  | 'unknown';

/**
 * A single not-yet-delivered inbox item, normalized and secret-redacted.
 * Pending `user` items are queued user intent, not completed turns.
 * `synthetic`/`compaction`/`move`/`unknown` items are historical
 * information only and must never become M31A system instructions.
 */
export interface ExternalInboxItem {
  id: string;
  kind: ExternalInboxItemKind;
  /** ISO timestamp derived from the source item time, when available. */
  timestamp?: string;
  /** Visible text for user/synthetic items (redacted); empty for others. */
  text: string;
  /** Source delivery mode (`steer`/`queue`) when reported. */
  delivery?: string;
  fileReferences: string[];
  /** Redacted, lossy metadata summary (never credentials or raw payloads). */
  metadata?: Record<string, unknown>;
}

export interface ExternalModelRef {
  providerId?: string;
  modelId?: string;
  variant?: string;
}

export interface ExternalSessionSummary {
  provider: ExternalSessionProvider;
  externalSessionId: string;
  sourceInstance: string;
  title: string;
  projectId?: string;
  projectDirectory?: string;
  parentSessionId?: string;
  createdAt: string;
  updatedAt: string;
  archived?: boolean;
  isActive?: boolean;
  hasInterruptedTurn?: boolean;
  outcome?: string;
  model?: ExternalModelRef;
  agent?: string;
  messageCount?: number;
  discoveryScope: OpenCodeDiscoveryScope;
  sourceFingerprint: string;
  importStatus?: ExternalImportStatus;
  importedNativeSessionId?: string;
  metadata?: Record<string, unknown>;
}

export type ExternalToolState =
  | 'streaming'
  | 'running'
  | 'completed'
  | 'error'
  | 'unknown';

export interface ExternalFileReference {
  path: string;
  status?: string;
  additions?: number;
  deletions?: number;
}

export interface ExternalToolActivity {
  id: string;
  name: string;
  state: ExternalToolState;
  args?: Record<string, unknown>;
  output?: string;
  error?: string;
  command?: string;
  exitCode?: number;
  fileReferences?: ExternalFileReference[];
  timestamp?: string;
  truncated?: boolean;
}

export type ExternalMessageKind =
  | 'user'
  | 'assistant'
  | 'synthetic'
  | 'system'
  | 'shell'
  | 'skill'
  | 'compaction'
  | 'idle'
  | 'unknown';

export interface ExternalMessageError {
  type?: string;
  message: string;
  status?: number;
}

export interface ExternalMessage {
  id: string;
  kind: ExternalMessageKind;
  timestamp: string;
  text: string;
  hasReasoning?: boolean;
  toolActivities: ExternalToolActivity[];
  fileReferences: string[];
  shellCommand?: string;
  shellOutput?: string;
  shellExitCode?: number;
  model?: ExternalModelRef;
  agent?: string;
  finish?: string;
  error?: ExternalMessageError;
  isIncomplete?: boolean;
  isStreaming?: boolean;
  rawType?: string;
  unknownFields?: Record<string, unknown>;
}

export interface ExternalNormalizedTranscript {
  provider: ExternalSessionProvider;
  parserVersion: string;
  providerVersion?: string;
  session: ExternalSessionSummary;
  messages: ExternalMessage[];
  /**
   * Pending (undelivered) inbox items in source order, excluding items
   * already represented in delivered `messages`. Optional only for
   * backward compatibility with records/fixtures predating inbox support;
   * absence means inbox state was NOT verified (see `inboxState`).
   */
  pendingInboxItems?: ExternalInboxItem[];
  /** Verified inbox retrieval state; undefined means "not verified". */
  inboxState?: ExternalInboxState;
  /** Exact reason inbox retrieval failed, when `inboxState` is
   * `unavailable` or `unsupported`. */
  inboxError?: string;
  /**
   * Delivered-transcript completeness; undefined means "not verified"
   * (legacy records). Automatic continuation requires `complete`.
   */
  transcriptCompleteness?: ExternalTranscriptCompleteness;
  snapshotTakenAt: string;
  snapshotIsActive: boolean;
  hasInterruptedTurn: boolean;
  sourceFingerprint: string;
  warnings: string[];
}

export type EvidenceClassification = 'verified' | 'reported' | 'unknown';

export interface ClassifiedStatement {
  text: string;
  evidence: EvidenceClassification;
  source?: string;
}

export interface ContinuationExecutionHistoryEntry {
  id: string;
  summary: string;
  status: ExternalToolState;
  command?: string;
  exitCode?: number;
  files?: string[];
  evidence: EvidenceClassification;
}

export interface ContinuationProjectState {
  directoryExists: boolean;
  directoryAccessible: boolean;
  isGitRepo: boolean;
  branch?: string;
  headCommit?: string;
  sourceBranchExists?: boolean;
  modifiedFiles: string[];
  untrackedFiles: string[];
  stagedFiles: string[];
  /**
   * Filesystem observation only: claimed files that currently exist on
   * disk. Existence does NOT establish that OpenCode made a correct or
   * complete change; use `existingClaimedFiles` in new code.
   * @deprecated misnomer retained for backward compatibility; prefer
   * `existingClaimedFiles`.
   */
  verifiedClaimedFiles: string[];
  /** Filesystem observation: claimed files that currently exist on disk. */
  existingClaimedFiles: string[];
  missingClaimedFiles: string[];
  changesAfterSourceSession: boolean;
  workspaceDocsConsulted: string[];
  /**
   * Only conflicts independently established by a deterministic check.
   * Generic "please review consistency" reminders are NOT conflicts;
   * see `workspaceReviewAreas`.
   */
  workspaceConflicts: string[];
  /** Areas that require human/agent review against retrieved ADRs;
   * no conflict has been established for these. */
  workspaceReviewAreas: string[];
  /** Whether implementation-vs-ADR consistency was actually evaluated.
   * Currently always false: no deterministic compliance check is run. */
  workspaceConsistencyEvaluated: boolean;
  notes: string[];
}

export interface ContinuationAssessment {
  id: string;
  createdAt: string;
  provider: ExternalSessionProvider;
  externalSessionId: string;
  projectDirectory: string;
  objective: ClassifiedStatement[];
  requirements: ClassifiedStatement[];
  architecturalDecisions: ClassifiedStatement[];
  /**
   * Work whose specific result was independently established in this
   * session. File existence and historical tool/test claims do NOT belong
   * here; see `filesystemObservations` and `executionHistory`.
   */
  completedWork: ClassifiedStatement[];
  /**
   * Direct filesystem/git observations (existence, missing files, mtimes,
   * git status). A `verified` entry here verifies only the observation
   * itself, never that an implementation is correct or complete.
   */
  filesystemObservations: ClassifiedStatement[];
  incompleteWork: ClassifiedStatement[];
  pendingWork: ClassifiedStatement[];
  executionHistory: ContinuationExecutionHistoryEntry[];
  currentProjectState: ContinuationProjectState;
  risks: ClassifiedStatement[];
  nextAction: ClassifiedStatement;
  compactBrief: string;
  continuationInstruction: string;
}

export interface ExternalImportRecord {
  version: 1;
  provider: ExternalSessionProvider;
  externalSessionId: string;
  sourceInstance: string;
  nativeSessionId: string;
  nativeFilePath: string;
  projectDirectory: string;
  sourceFingerprint: string;
  importedAt: string;
  updatedAt: string;
  continuedInM31a: boolean;
  continuationAssessmentId?: string;
  /** Optional for backward compatibility with pre-existing records. */
  transcriptCompleteness?: ExternalTranscriptCompleteness;
  /** Optional for backward compatibility with pre-existing records. */
  inboxState?: ExternalInboxState;
}

export type OpenCodeDiscoveryState =
  | 'idle'
  | 'discovering'
  | 'ready'
  | 'unavailable'
  | 'error';

export interface OpenCodeDiscoverySnapshot {
  state: OpenCodeDiscoveryState;
  installed: boolean;
  executablePath?: string;
  version?: string;
  apiAccessible: boolean;
  serverUrl?: string;
  discoveryScope?: OpenCodeDiscoveryScope;
  sessions: ExternalSessionSummary[];
  lastRefreshedAt?: string;
  error?: string;
}
