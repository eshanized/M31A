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
  | 'continued'
  | 'source_updated';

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
  verifiedClaimedFiles: string[];
  missingClaimedFiles: string[];
  changesAfterSourceSession: boolean;
  workspaceDocsConsulted: string[];
  workspaceConflicts: string[];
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
  completedWork: ClassifiedStatement[];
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
