/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

export type LspOperation =
  | 'definition'
  | 'references'
  | 'hover'
  | 'document_symbols'
  | 'workspace_symbols'
  | 'implementation'
  | 'type_definition'
  | 'prepare_call_hierarchy'
  | 'incoming_calls'
  | 'outgoing_calls'
  | 'diagnostics'
  | 'completion'
  | 'code_actions'
  | 'rename_preview';

export type LspPositionEncoding = 'utf-16' | 'utf-8' | 'utf-32';

export type LspServerSource = 'preset' | 'user' | 'workspace' | 'system';

export interface LspServerConfigInput {
  command: string;
  args?: string[];
  extensions?: string[];
  rootMarkers?: string[];
  languageIds?: Record<string, string>;
  env?: Record<string, string>;
  cwd?: string;
  initializationOptions?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  enabled?: boolean;
  source?: LspServerSource;
}

export interface LspServerConfig {
  id: string;
  command: string;
  args: string[];
  extensions: string[];
  rootMarkers: string[];
  languageIds: Record<string, string>;
  env: Record<string, string>;
  cwd?: string;
  initializationOptions?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  enabled: boolean;
  source: LspServerSource;
}

export interface LspConfigInput {
  enabled?: boolean;
  requestTimeoutMs?: number;
  startupTimeoutMs?: number;
  maxConcurrentServers?: number;
  maxConcurrentRequestsPerServer?: number;
  maxRestartAttempts?: number;
  usePresets?: boolean;
  servers?: Record<string, LspServerConfigInput>;
}

export interface LspConfig {
  enabled: boolean;
  requestTimeoutMs: number;
  startupTimeoutMs: number;
  maxConcurrentServers: number;
  maxConcurrentRequestsPerServer: number;
  maxRestartAttempts: number;
  usePresets: boolean;
  servers: Record<string, LspServerConfig>;
}

export type LspServerLifecycleState =
  | 'stopped'
  | 'starting'
  | 'ready'
  | 'unhealthy'
  | 'shutting_down';

/**
 * 1-based position exposed to M31A models and callers.
 */
export interface LspModelPosition {
  line: number;
  character: number;
}

/**
 * 1-based range exposed to M31A models and callers.
 */
export interface LspModelRange {
  start: LspModelPosition;
  end: LspModelPosition;
}

export interface LspNormalizedLocation {
  filePath: string;
  relativePath: string;
  uri: string;
  range: LspModelRange;
  targetSelectionRange?: LspModelRange;
  originSelectionRange?: LspModelRange;
  preview?: string;
}

export interface LspHoverResult {
  operation: 'hover';
  serverId: string;
  filePath: string;
  contents: string;
  range?: LspModelRange;
}

export interface LspLocationsResult {
  operation: 'definition' | 'references' | 'implementation' | 'type_definition';
  serverId: string;
  locations: LspNormalizedLocation[];
  totalCount: number;
  truncated: boolean;
  redactedExternalCount: number;
}

export interface LspDocumentSymbolNode {
  name: string;
  detail?: string;
  kind: string;
  kindCode: number;
  range: LspModelRange;
  selectionRange: LspModelRange;
  filePath?: string;
  deprecated?: boolean;
  children?: LspDocumentSymbolNode[];
}

export interface LspDocumentSymbolsResult {
  operation: 'document_symbols';
  serverId: string;
  filePath: string;
  symbols: LspDocumentSymbolNode[];
  totalCount: number;
  truncated: boolean;
}

export interface LspWorkspaceSymbolItem {
  name: string;
  kind: string;
  kindCode: number;
  containerName?: string;
  location: LspNormalizedLocation;
}

export interface LspWorkspaceSymbolsResult {
  operation: 'workspace_symbols';
  serverId: string;
  query: string;
  symbols: LspWorkspaceSymbolItem[];
  totalCount: number;
  truncated: boolean;
  redactedExternalCount: number;
}

export interface LspCallHierarchyItemNode {
  name: string;
  kind: string;
  kindCode: number;
  detail?: string;
  filePath: string;
  relativePath: string;
  uri: string;
  range: LspModelRange;
  selectionRange: LspModelRange;
  data?: unknown;
}

export interface LspPrepareCallHierarchyResult {
  operation: 'prepare_call_hierarchy';
  serverId: string;
  items: LspCallHierarchyItemNode[];
  redactedExternalCount: number;
}

export interface LspIncomingCallNode {
  from: LspCallHierarchyItemNode;
  fromRanges: LspModelRange[];
}

export interface LspIncomingCallsResult {
  operation: 'incoming_calls';
  serverId: string;
  target?: LspCallHierarchyItemNode;
  calls: LspIncomingCallNode[];
  totalCount: number;
  truncated: boolean;
  redactedExternalCount: number;
}

export interface LspOutgoingCallNode {
  to: LspCallHierarchyItemNode;
  fromRanges: LspModelRange[];
}

export interface LspOutgoingCallsResult {
  operation: 'outgoing_calls';
  serverId: string;
  target?: LspCallHierarchyItemNode;
  calls: LspOutgoingCallNode[];
  totalCount: number;
  truncated: boolean;
  redactedExternalCount: number;
}

export type LspDiagnosticSeverity =
  | 'error'
  | 'warning'
  | 'information'
  | 'hint';

export interface LspRelatedDiagnosticInfo {
  filePath: string;
  relativePath: string;
  range: LspModelRange;
  message: string;
}

export interface LspNormalizedDiagnostic {
  filePath: string;
  relativePath: string;
  severity: LspDiagnosticSeverity;
  code?: string | number;
  source?: string;
  message: string;
  range: LspModelRange;
  documentVersion?: number;
  relatedInformation?: LspRelatedDiagnosticInfo[];
}

export interface LspDiagnosticsResult {
  operation: 'diagnostics';
  serverId: string;
  scope: 'file' | 'workspace';
  sourceMethod: 'pull' | 'publish_cache' | 'pull_and_cache';
  diagnostics: LspNormalizedDiagnostic[];
  totalCount: number;
  truncated: boolean;
  redactedExternalCount: number;
}

export interface LspCompletionItemNode {
  label: string;
  kind?: string;
  kindCode?: number;
  detail?: string;
  documentation?: string;
  insertText?: string;
  sortText?: string;
  deprecated?: boolean;
}

export interface LspCompletionResult {
  operation: 'completion';
  serverId: string;
  filePath: string;
  isIncomplete: boolean;
  items: LspCompletionItemNode[];
  totalCount: number;
  truncated: boolean;
}

export interface LspTextEditPreview {
  range: LspModelRange;
  newText: string;
}

export interface LspFileEditPreview {
  kind: 'edit' | 'create' | 'rename' | 'delete';
  filePath: string;
  relativePath: string;
  newFilePath?: string;
  newRelativePath?: string;
  edits?: LspTextEditPreview[];
}

export interface LspWorkspaceEditPreview {
  changes: LspFileEditPreview[];
  totalEdits: number;
  redactedExternalCount: number;
}

export interface LspCodeActionPreview {
  title: string;
  kind?: string;
  isPreferred?: boolean;
  disabledReason?: string;
  hasCommand: boolean;
  commandTitle?: string;
  editPreview?: LspWorkspaceEditPreview;
}

export interface LspCodeActionsResult {
  operation: 'code_actions';
  serverId: string;
  filePath: string;
  actions: LspCodeActionPreview[];
  totalCount: number;
  truncated: boolean;
}

export interface LspRenamePreviewResult {
  operation: 'rename_preview';
  serverId: string;
  filePath: string;
  newName: string;
  canRename: boolean;
  placeholder?: string;
  prepareRange?: LspModelRange;
  editPreview: LspWorkspaceEditPreview;
  previewOnly: true;
}

export type LspOperationResult =
  | LspLocationsResult
  | LspHoverResult
  | LspDocumentSymbolsResult
  | LspWorkspaceSymbolsResult
  | LspPrepareCallHierarchyResult
  | LspIncomingCallsResult
  | LspOutgoingCallsResult
  | LspDiagnosticsResult
  | LspCompletionResult
  | LspCodeActionsResult
  | LspRenamePreviewResult;

export interface LspServerStatusSnapshot {
  key: string;
  serverId: string;
  workspaceRoot: string;
  state: LspServerLifecycleState;
  positionEncoding: LspPositionEncoding;
  pid?: number;
  restartCount: number;
  openDocuments: number;
  lastError?: string;
}

export interface LspQueryBaseParams {
  filePath?: string;
  line?: number;
  character?: number;
  endLine?: number;
  endCharacter?: number;
  query?: string;
  includeDeclaration?: boolean;
  newName?: string;
  maxResults?: number;
  language?: string;
  signal?: AbortSignal;
}
