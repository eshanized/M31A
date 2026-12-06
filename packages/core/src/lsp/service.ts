/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import {
  CallHierarchyIncomingCallsRequest,
  CallHierarchyOutgoingCallsRequest,
  CallHierarchyPrepareRequest,
  CodeActionRequest,
  CompletionItemKind,
  CompletionRequest,
  CompletionTriggerKind,
  DefinitionRequest,
  DocumentDiagnosticReportKind,
  DocumentDiagnosticRequest,
  DocumentSymbolRequest,
  HoverRequest,
  ImplementationRequest,
  PrepareRenameRequest,
  ReferencesRequest,
  RenameRequest,
  SymbolKind,
  TypeDefinitionRequest,
  WorkspaceDiagnosticRequest,
  WorkspaceSymbolRequest,
  type AnnotatedTextEdit,
  type CallHierarchyItem,
  type CodeAction,
  type Command,
  type CompletionItem,
  type CompletionList,
  type CreateFile,
  type DeleteFile,
  type Diagnostic,
  type DocumentSymbol,
  type Hover,
  type Location,
  type LocationLink,
  type MarkupContent,
  type MarkedString,
  type Position,
  type Range,
  type RenameFile,
  type SnippetTextEdit,
  type SymbolInformation,
  type TextDocumentEdit,
  type TextEdit,
  type WorkspaceEdit,
} from 'vscode-languageserver-protocol/node';
import type { EnvironmentSanitizationConfig } from '../services/environmentSanitization.js';
import type { FileSystemService } from '../services/fileSystemService.js';
import { resolveDefensiveToolPath, resolveToRealPath } from '../utils/paths.js';
import { validatePath } from '../utils/path-validator.js';
import type {
  Unsubscribe,
  WorkspaceContext,
} from '../utils/workspaceContext.js';
import { normalizeLspConfig } from './config.js';
import { LspError } from './errors.js';
import {
  lspRangeToModelRange,
  modelPositionToLspPosition,
  validateModelPosition,
} from './positionUtils.js';
import { LspServerManager, type ManagedLspServer } from './serverManager.js';
import {
  findCandidateServersForFile,
  findCandidateServersForWorkspace,
} from './serverRegistry.js';
import type {
  LspCallHierarchyItemNode,
  LspCodeActionPreview,
  LspCodeActionsResult,
  LspCompletionItemNode,
  LspCompletionResult,
  LspConfig,
  LspConfigInput,
  LspDiagnosticsResult,
  LspDocumentSymbolNode,
  LspDocumentSymbolsResult,
  LspFileEditPreview,
  LspHoverResult,
  LspIncomingCallNode,
  LspIncomingCallsResult,
  LspLocationsResult,
  LspModelRange,
  LspNormalizedDiagnostic,
  LspNormalizedLocation,
  LspOutgoingCallNode,
  LspOutgoingCallsResult,
  LspPrepareCallHierarchyResult,
  LspQueryBaseParams,
  LspRenamePreviewResult,
  LspServerConfig,
  LspServerStatusSnapshot,
  LspTextEditPreview,
  LspWorkspaceEditPreview,
  LspWorkspaceSymbolItem,
  LspWorkspaceSymbolsResult,
} from './types.js';
import { pathToFileUri, sanitizeLspUri } from './uriUtils.js';
import { resolveWorkspaceRootForFile } from './workspaceManager.js';

export const DEFAULT_LSP_MAX_RESULTS = 100;
export const MAX_LSP_MAX_RESULTS = 500;
const MAX_HOVER_CHARS = 12_000;
const MAX_COMPLETION_DOC_CHARS = 500;

export interface LspServiceOptions {
  workspaceContext: WorkspaceContext;
  lspConfig?: LspConfigInput;
  isTrustedWorkspace: () => boolean;
  validatePathAccess?: (
    absolutePath: string,
    checkType?: 'read' | 'write',
  ) => string | null;
  sanitizationConfig?: EnvironmentSanitizationConfig;
  fileSystemService?: FileSystemService;
  clientVersion?: string;
}

const SYMBOL_KIND_NAMES: Readonly<Record<number, string>> = {
  [SymbolKind.File]: 'File',
  [SymbolKind.Module]: 'Module',
  [SymbolKind.Namespace]: 'Namespace',
  [SymbolKind.Package]: 'Package',
  [SymbolKind.Class]: 'Class',
  [SymbolKind.Method]: 'Method',
  [SymbolKind.Property]: 'Property',
  [SymbolKind.Field]: 'Field',
  [SymbolKind.Constructor]: 'Constructor',
  [SymbolKind.Enum]: 'Enum',
  [SymbolKind.Interface]: 'Interface',
  [SymbolKind.Function]: 'Function',
  [SymbolKind.Variable]: 'Variable',
  [SymbolKind.Constant]: 'Constant',
  [SymbolKind.String]: 'String',
  [SymbolKind.Number]: 'Number',
  [SymbolKind.Boolean]: 'Boolean',
  [SymbolKind.Array]: 'Array',
  [SymbolKind.Object]: 'Object',
  [SymbolKind.Key]: 'Key',
  [SymbolKind.Null]: 'Null',
  [SymbolKind.EnumMember]: 'EnumMember',
  [SymbolKind.Struct]: 'Struct',
  [SymbolKind.Event]: 'Event',
  [SymbolKind.Operator]: 'Operator',
  [SymbolKind.TypeParameter]: 'TypeParameter',
};

const COMPLETION_KIND_NAMES: Readonly<Record<number, string>> = {
  [CompletionItemKind.Text]: 'Text',
  [CompletionItemKind.Method]: 'Method',
  [CompletionItemKind.Function]: 'Function',
  [CompletionItemKind.Constructor]: 'Constructor',
  [CompletionItemKind.Field]: 'Field',
  [CompletionItemKind.Variable]: 'Variable',
  [CompletionItemKind.Class]: 'Class',
  [CompletionItemKind.Interface]: 'Interface',
  [CompletionItemKind.Module]: 'Module',
  [CompletionItemKind.Property]: 'Property',
  [CompletionItemKind.Unit]: 'Unit',
  [CompletionItemKind.Value]: 'Value',
  [CompletionItemKind.Enum]: 'Enum',
  [CompletionItemKind.Keyword]: 'Keyword',
  [CompletionItemKind.Snippet]: 'Snippet',
  [CompletionItemKind.Color]: 'Color',
  [CompletionItemKind.File]: 'File',
  [CompletionItemKind.Reference]: 'Reference',
  [CompletionItemKind.Folder]: 'Folder',
  [CompletionItemKind.EnumMember]: 'EnumMember',
  [CompletionItemKind.Constant]: 'Constant',
  [CompletionItemKind.Struct]: 'Struct',
  [CompletionItemKind.Event]: 'Event',
  [CompletionItemKind.Operator]: 'Operator',
  [CompletionItemKind.TypeParameter]: 'TypeParameter',
};

function symbolKindName(kind: number): string {
  return SYMBOL_KIND_NAMES[kind] ?? `Symbol(${kind})`;
}

function completionKindName(kind: number | undefined): string | undefined {
  if (kind === undefined) {
    return undefined;
  }
  return COMPLETION_KIND_NAMES[kind] ?? `Kind(${kind})`;
}

function clampMaxResults(maxResults?: number): number {
  if (maxResults === undefined || !Number.isFinite(maxResults)) {
    return DEFAULT_LSP_MAX_RESULTS;
  }
  return Math.max(1, Math.min(MAX_LSP_MAX_RESULTS, Math.round(maxResults)));
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`;
}

function isMarkupContent(value: unknown): value is MarkupContent {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    'value' in value &&
    typeof value.value === 'string'
  );
}

function formatMarkedString(entry: MarkedString): string {
  if (typeof entry === 'string') {
    return entry;
  }
  const lang = entry.language ? entry.language.trim() : '';
  return `\`\`\`${lang}\n${entry.value}\n\`\`\``;
}

function formatHoverContents(contents: Hover['contents']): string {
  if (typeof contents === 'string') {
    return truncateText(contents.trim(), MAX_HOVER_CHARS);
  }
  if (isMarkupContent(contents)) {
    return truncateText(contents.value.trim(), MAX_HOVER_CHARS);
  }
  if (Array.isArray(contents)) {
    return truncateText(
      contents
        .map((c) => formatMarkedString(c))
        .filter((s) => s.trim().length > 0)
        .join('\n\n'),
      MAX_HOVER_CHARS,
    );
  }
  return truncateText(formatMarkedString(contents).trim(), MAX_HOVER_CHARS);
}

function formatDocumentation(
  doc: string | MarkupContent | undefined,
): string | undefined {
  if (!doc) {
    return undefined;
  }
  const raw = typeof doc === 'string' ? doc : doc.value;
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  return truncateText(trimmed, MAX_COMPLETION_DOC_CHARS);
}

function isLocationLink(item: Location | LocationLink): item is LocationLink {
  return 'targetUri' in item;
}

function isDocumentSymbolArray(
  items: DocumentSymbol[] | SymbolInformation[],
): items is DocumentSymbol[] {
  return items.length > 0 && 'selectionRange' in items[0];
}

function isTextDocumentEdit(
  change: TextDocumentEdit | CreateFile | RenameFile | DeleteFile,
): change is TextDocumentEdit {
  return 'textDocument' in change && 'edits' in change;
}

function isCodeActionObject(item: Command | CodeAction): item is CodeAction {
  return !('command' in item && typeof item.command === 'string');
}

function isCompletionList(
  result: CompletionList | CompletionItem[],
): result is CompletionList {
  return !Array.isArray(result) && 'items' in result;
}

function isRangeObject(value: unknown): value is Range {
  return (
    typeof value === 'object' &&
    value !== null &&
    'start' in value &&
    'end' in value
  );
}

/**
 * High-level native LSP service providing IDE-independent semantic code
 * intelligence backed by configured language servers.
 */
export class LspService {
  private readonly config: LspConfig;
  private readonly serverManager: LspServerManager;
  private readonly unsubscribeDirs: Unsubscribe;
  private disposed = false;

  constructor(private readonly options: LspServiceOptions) {
    this.config = normalizeLspConfig(options.lspConfig);
    this.serverManager = new LspServerManager({
      config: this.config,
      workspaceContext: options.workspaceContext,
      isTrustedWorkspace: options.isTrustedWorkspace,
      sanitizationConfig: options.sanitizationConfig,
      fileSystemService: options.fileSystemService,
      clientVersion: options.clientVersion,
    });
    this.unsubscribeDirs = options.workspaceContext.onDirectoriesChanged(() => {
      void this.serverManager.pruneOutsideWorkspace();
    });
  }

  getConfig(): LspConfig {
    return this.config;
  }

  getServerStatuses(): LspServerStatusSnapshot[] {
    return this.serverManager.getServerStatuses();
  }

  /**
   * Notifies active language servers if an already-open workspace file was edited.
   */
  async notifyFileChanged(filePath: string): Promise<void> {
    if (this.disposed || !this.config.enabled) {
      return;
    }
    let resolved: string;
    try {
      resolved = resolveToRealPath(filePath);
    } catch {
      resolved = path.resolve(filePath);
    }
    await this.serverManager.notifyFileChanged(resolved);
  }

  private assertEnabled(): void {
    if (this.disposed) {
      throw new LspError('LspService has been disposed.', 'DISPOSED');
    }
    if (!this.config.enabled) {
      throw new LspError(
        'Native LSP support is disabled in configuration (lsp.enabled = false).',
        'DISABLED',
        { remediation: 'Set lsp.enabled to true in settings.json to use LSP.' },
      );
    }
  }

  private resolveAndValidateReadPath(rawPath: string): string {
    const check = validatePath(rawPath);
    if (!check.isValid) {
      throw new LspError(`Invalid file path: ${check.error}`, 'INVALID_PARAMS');
    }
    const targetDir = this.options.workspaceContext.targetDir;
    const defensive = resolveDefensiveToolPath(rawPath, targetDir);
    let resolved: string;
    try {
      resolved = resolveToRealPath(path.resolve(targetDir, defensive));
    } catch {
      resolved = path.resolve(targetDir, defensive);
    }

    if (!this.options.workspaceContext.isPathReadable(resolved)) {
      throw new LspError(
        `Path "${rawPath}" resolves outside authorized workspace directories.`,
        'WORKSPACE_BOUNDARY',
      );
    }
    if (this.options.validatePathAccess) {
      const accessError = this.options.validatePathAccess(resolved, 'read');
      if (accessError) {
        throw new LspError(accessError, 'WORKSPACE_BOUNDARY');
      }
    }
    return resolved;
  }

  private readAccessValidator():
    | ((absolutePath: string) => string | null)
    | undefined {
    const validator = this.options.validatePathAccess;
    if (!validator) {
      return undefined;
    }
    return (p: string) => validator(p, 'read');
  }

  private selectServerConfigForFile(
    filePath: string,
    languageHint?: string,
  ): LspServerConfig {
    const candidates = findCandidateServersForFile(
      filePath,
      this.config,
      languageHint,
    );
    if (candidates.length === 0) {
      const ext = path.extname(filePath) || '(no extension)';
      throw new LspError(
        `No enabled language server is configured for "${ext}" (${path.basename(filePath)}). Configure one under lsp.servers in settings.json.`,
        'SERVER_NOT_CONFIGURED',
        {
          remediation:
            'Add a server entry under lsp.servers with matching file extensions and command.',
        },
      );
    }
    return candidates[0];
  }

  private async prepareFileServer(
    rawFilePath: string,
    options?: { languageHint?: string; signal?: AbortSignal },
  ): Promise<{
    server: ManagedLspServer;
    filePath: string;
    uri: string;
    documentText: string;
  }> {
    this.assertEnabled();
    const filePath = this.resolveAndValidateReadPath(rawFilePath);
    const serverConfig = this.selectServerConfigForFile(
      filePath,
      options?.languageHint,
    );
    const workspaceRoot = resolveWorkspaceRootForFile(
      filePath,
      serverConfig.rootMarkers,
      this.options.workspaceContext,
    );
    const server = await this.serverManager.getOrStartServer(
      serverConfig,
      workspaceRoot,
      options?.signal,
    );
    const { state } = await server.documents.ensureDocumentSynced(filePath);
    return {
      server,
      filePath,
      uri: state.uri,
      documentText: state.text,
    };
  }

  private async prepareWorkspaceServer(options?: {
    languageHint?: string;
    signal?: AbortSignal;
  }): Promise<ManagedLspServer> {
    this.assertEnabled();
    const candidates = findCandidateServersForWorkspace(
      this.config,
      this.options.workspaceContext,
      options?.languageHint,
    );
    if (candidates.length === 0) {
      throw new LspError(
        'No enabled language server is available for this workspace.',
        'SERVER_NOT_CONFIGURED',
      );
    }
    const workspaceRoot = resolveToRealPath(
      this.options.workspaceContext.targetDir,
    );
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        return await this.serverManager.getOrStartServer(
          candidate,
          workspaceRoot,
          options?.signal,
        );
      } catch (error) {
        lastError = error;
        if (options?.languageHint) {
          throw error;
        }
      }
    }
    if (lastError instanceof LspError) {
      throw lastError;
    }
    throw new LspError(
      `Failed to start a language server for workspace: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      'EXECUTION_FAILED',
      { cause: lastError },
    );
  }

  private assertCapability(
    server: ManagedLspServer,
    capabilityPresent: boolean,
    dynamicMethod: string,
    featureName: string,
  ): void {
    if (capabilityPresent || server.hasDynamicCapability(dynamicMethod)) {
      return;
    }
    throw new LspError(
      `Language server "${server.serverId}" does not advertise support for ${featureName} (${dynamicMethod}).`,
      'CAPABILITY_UNSUPPORTED',
      { serverId: server.serverId },
    );
  }

  private getDocumentTextForUri(
    server: ManagedLspServer,
    uri: string,
  ): string | undefined {
    return server.documents.getOpenDocument(uri)?.text;
  }

  private normalizeLocationItems(
    server: ManagedLspServer,
    raw: Location | Location[] | LocationLink[] | null | undefined,
    maxResults: number,
  ): {
    locations: LspNormalizedLocation[];
    totalCount: number;
    truncated: boolean;
    redactedExternalCount: number;
  } {
    if (!raw) {
      return {
        locations: [],
        totalCount: 0,
        truncated: false,
        redactedExternalCount: 0,
      };
    }

    const items = Array.isArray(raw) ? raw : [raw];
    const sanitized: LspNormalizedLocation[] = [];
    let redactedExternalCount = 0;

    for (const item of items) {
      if (isLocationLink(item)) {
        const loc = sanitizeLspUri(
          item.targetUri,
          this.options.workspaceContext,
          this.readAccessValidator(),
        );
        if (!loc) {
          redactedExternalCount += 1;
          continue;
        }
        const targetText = this.getDocumentTextForUri(server, loc.uri);
        sanitized.push({
          filePath: loc.filePath,
          relativePath: loc.relativePath,
          uri: loc.uri,
          range: lspRangeToModelRange(
            item.targetRange,
            server.positionEncoding,
            targetText,
          ),
          targetSelectionRange: lspRangeToModelRange(
            item.targetSelectionRange,
            server.positionEncoding,
            targetText,
          ),
          ...(item.originSelectionRange
            ? {
                originSelectionRange: lspRangeToModelRange(
                  item.originSelectionRange,
                  server.positionEncoding,
                ),
              }
            : {}),
        });
      } else {
        const loc = sanitizeLspUri(
          item.uri,
          this.options.workspaceContext,
          this.readAccessValidator(),
        );
        if (!loc) {
          redactedExternalCount += 1;
          continue;
        }
        const targetText = this.getDocumentTextForUri(server, loc.uri);
        sanitized.push({
          filePath: loc.filePath,
          relativePath: loc.relativePath,
          uri: loc.uri,
          range: lspRangeToModelRange(
            item.range,
            server.positionEncoding,
            targetText,
          ),
        });
      }
    }

    const totalCount = sanitized.length;
    const truncated = totalCount > maxResults;
    return {
      locations: sanitized.slice(0, maxResults),
      totalCount,
      truncated,
      redactedExternalCount,
    };
  }

  private normalizeCallHierarchyItem(
    server: ManagedLspServer,
    item: CallHierarchyItem,
  ): LspCallHierarchyItemNode | null {
    const loc = sanitizeLspUri(
      item.uri,
      this.options.workspaceContext,
      this.readAccessValidator(),
    );
    if (!loc) {
      return null;
    }
    const text = this.getDocumentTextForUri(server, loc.uri);
    return {
      name: item.name,
      kind: symbolKindName(item.kind),
      kindCode: item.kind,
      ...(item.detail ? { detail: item.detail } : {}),
      filePath: loc.filePath,
      relativePath: loc.relativePath,
      uri: loc.uri,
      range: lspRangeToModelRange(item.range, server.positionEncoding, text),
      selectionRange: lspRangeToModelRange(
        item.selectionRange,
        server.positionEncoding,
        text,
      ),
      ...(item.data !== undefined ? { data: item.data } : {}),
    };
  }

  private normalizeWorkspaceEdit(
    server: ManagedLspServer,
    edit: WorkspaceEdit | null | undefined,
  ): LspWorkspaceEditPreview {
    if (!edit) {
      return { changes: [], totalEdits: 0, redactedExternalCount: 0 };
    }

    const changes: LspFileEditPreview[] = [];
    let totalEdits = 0;
    let redactedExternalCount = 0;

    const convertTextEdits = (
      edits: Array<TextEdit | AnnotatedTextEdit | SnippetTextEdit>,
      docUri: string,
    ): LspTextEditPreview[] => {
      const docText = this.getDocumentTextForUri(server, docUri);
      return edits.map((te) => ({
        range: lspRangeToModelRange(te.range, server.positionEncoding, docText),
        newText: 'snippet' in te ? te.snippet.value : te.newText,
      }));
    };

    if (edit.documentChanges) {
      for (const change of edit.documentChanges) {
        if (isTextDocumentEdit(change)) {
          const loc = sanitizeLspUri(
            change.textDocument.uri,
            this.options.workspaceContext,
            this.readAccessValidator(),
          );
          if (!loc) {
            redactedExternalCount += 1;
            continue;
          }
          const converted = convertTextEdits(change.edits, loc.uri);
          totalEdits += converted.length;
          changes.push({
            kind: 'edit',
            filePath: loc.filePath,
            relativePath: loc.relativePath,
            edits: converted,
          });
        } else if (change.kind === 'create') {
          const loc = sanitizeLspUri(
            change.uri,
            this.options.workspaceContext,
            this.readAccessValidator(),
          );
          if (!loc) {
            redactedExternalCount += 1;
            continue;
          }
          totalEdits += 1;
          changes.push({
            kind: 'create',
            filePath: loc.filePath,
            relativePath: loc.relativePath,
          });
        } else if (change.kind === 'delete') {
          const loc = sanitizeLspUri(
            change.uri,
            this.options.workspaceContext,
            this.readAccessValidator(),
          );
          if (!loc) {
            redactedExternalCount += 1;
            continue;
          }
          totalEdits += 1;
          changes.push({
            kind: 'delete',
            filePath: loc.filePath,
            relativePath: loc.relativePath,
          });
        } else if (change.kind === 'rename') {
          const oldLoc = sanitizeLspUri(
            change.oldUri,
            this.options.workspaceContext,
            this.readAccessValidator(),
          );
          const newLoc = sanitizeLspUri(
            change.newUri,
            this.options.workspaceContext,
            this.readAccessValidator(),
          );
          if (!oldLoc || !newLoc) {
            redactedExternalCount += 1;
            continue;
          }
          totalEdits += 1;
          changes.push({
            kind: 'rename',
            filePath: oldLoc.filePath,
            relativePath: oldLoc.relativePath,
            newFilePath: newLoc.filePath,
            newRelativePath: newLoc.relativePath,
          });
        }
      }
    } else if (edit.changes) {
      for (const [uri, edits] of Object.entries(edit.changes)) {
        const loc = sanitizeLspUri(
          uri,
          this.options.workspaceContext,
          this.readAccessValidator(),
        );
        if (!loc) {
          redactedExternalCount += 1;
          continue;
        }
        const converted = convertTextEdits(edits, loc.uri);
        totalEdits += converted.length;
        changes.push({
          kind: 'edit',
          filePath: loc.filePath,
          relativePath: loc.relativePath,
          edits: converted,
        });
      }
    }

    return { changes, totalEdits, redactedExternalCount };
  }

  private requireFileAndPosition(params: LspQueryBaseParams): {
    filePath: string;
    line: number;
    character: number;
  } {
    if (!params.filePath) {
      throw new LspError(
        'Parameter "file_path" is required.',
        'INVALID_PARAMS',
      );
    }
    if (params.line === undefined || params.character === undefined) {
      throw new LspError(
        'Parameters "line" and "character" (1-based) are required.',
        'INVALID_PARAMS',
      );
    }
    validateModelPosition(params.line, params.character);
    return {
      filePath: params.filePath,
      line: params.line,
      character: params.character,
    };
  }

  async definition(params: LspQueryBaseParams): Promise<LspLocationsResult> {
    const { filePath, line, character } = this.requireFileAndPosition(params);
    const maxResults = clampMaxResults(params.maxResults);
    const { server, uri, documentText } = await this.prepareFileServer(
      filePath,
      { languageHint: params.language, signal: params.signal },
    );
    this.assertCapability(
      server,
      Boolean(server.capabilities.definitionProvider),
      DefinitionRequest.method,
      'definition',
    );
    const position = modelPositionToLspPosition(
      documentText,
      line,
      character,
      server.positionEncoding,
    );
    const raw = await server.sendRequest(
      DefinitionRequest.type,
      { textDocument: { uri }, position },
      { signal: params.signal },
    );
    return {
      operation: 'definition',
      serverId: server.serverId,
      ...this.normalizeLocationItems(server, raw, maxResults),
    };
  }

  async references(params: LspQueryBaseParams): Promise<LspLocationsResult> {
    const { filePath, line, character } = this.requireFileAndPosition(params);
    const maxResults = clampMaxResults(params.maxResults);
    const { server, uri, documentText } = await this.prepareFileServer(
      filePath,
      { languageHint: params.language, signal: params.signal },
    );
    this.assertCapability(
      server,
      Boolean(server.capabilities.referencesProvider),
      ReferencesRequest.method,
      'references',
    );
    const position = modelPositionToLspPosition(
      documentText,
      line,
      character,
      server.positionEncoding,
    );
    const raw = await server.sendRequest(
      ReferencesRequest.type,
      {
        textDocument: { uri },
        position,
        context: { includeDeclaration: params.includeDeclaration ?? true },
      },
      { signal: params.signal },
    );
    return {
      operation: 'references',
      serverId: server.serverId,
      ...this.normalizeLocationItems(server, raw, maxResults),
    };
  }

  async implementation(
    params: LspQueryBaseParams,
  ): Promise<LspLocationsResult> {
    const { filePath, line, character } = this.requireFileAndPosition(params);
    const maxResults = clampMaxResults(params.maxResults);
    const { server, uri, documentText } = await this.prepareFileServer(
      filePath,
      { languageHint: params.language, signal: params.signal },
    );
    this.assertCapability(
      server,
      Boolean(server.capabilities.implementationProvider),
      ImplementationRequest.method,
      'implementation',
    );
    const position = modelPositionToLspPosition(
      documentText,
      line,
      character,
      server.positionEncoding,
    );
    const raw = await server.sendRequest(
      ImplementationRequest.type,
      { textDocument: { uri }, position },
      { signal: params.signal },
    );
    return {
      operation: 'implementation',
      serverId: server.serverId,
      ...this.normalizeLocationItems(server, raw, maxResults),
    };
  }

  async typeDefinition(
    params: LspQueryBaseParams,
  ): Promise<LspLocationsResult> {
    const { filePath, line, character } = this.requireFileAndPosition(params);
    const maxResults = clampMaxResults(params.maxResults);
    const { server, uri, documentText } = await this.prepareFileServer(
      filePath,
      { languageHint: params.language, signal: params.signal },
    );
    this.assertCapability(
      server,
      Boolean(server.capabilities.typeDefinitionProvider),
      TypeDefinitionRequest.method,
      'type_definition',
    );
    const position = modelPositionToLspPosition(
      documentText,
      line,
      character,
      server.positionEncoding,
    );
    const raw = await server.sendRequest(
      TypeDefinitionRequest.type,
      { textDocument: { uri }, position },
      { signal: params.signal },
    );
    return {
      operation: 'type_definition',
      serverId: server.serverId,
      ...this.normalizeLocationItems(server, raw, maxResults),
    };
  }

  async hover(params: LspQueryBaseParams): Promise<LspHoverResult> {
    const { filePath, line, character } = this.requireFileAndPosition(params);
    const {
      server,
      filePath: resolvedPath,
      uri,
      documentText,
    } = await this.prepareFileServer(filePath, {
      languageHint: params.language,
      signal: params.signal,
    });
    this.assertCapability(
      server,
      Boolean(server.capabilities.hoverProvider),
      HoverRequest.method,
      'hover',
    );
    const position = modelPositionToLspPosition(
      documentText,
      line,
      character,
      server.positionEncoding,
    );
    const raw = await server.sendRequest(
      HoverRequest.type,
      { textDocument: { uri }, position },
      { signal: params.signal },
    );
    return {
      operation: 'hover',
      serverId: server.serverId,
      filePath: resolvedPath,
      contents: raw ? formatHoverContents(raw.contents) : '',
      ...(raw?.range
        ? {
            range: lspRangeToModelRange(
              raw.range,
              server.positionEncoding,
              documentText,
            ),
          }
        : {}),
    };
  }

  async documentSymbols(
    params: LspQueryBaseParams,
  ): Promise<LspDocumentSymbolsResult> {
    if (!params.filePath) {
      throw new LspError(
        'Parameter "file_path" is required for document_symbols.',
        'INVALID_PARAMS',
      );
    }
    const maxResults = clampMaxResults(params.maxResults);
    const {
      server,
      filePath: resolvedPath,
      uri,
      documentText,
    } = await this.prepareFileServer(params.filePath, {
      languageHint: params.language,
      signal: params.signal,
    });
    this.assertCapability(
      server,
      Boolean(server.capabilities.documentSymbolProvider),
      DocumentSymbolRequest.method,
      'document_symbols',
    );
    const raw = await server.sendRequest(
      DocumentSymbolRequest.type,
      { textDocument: { uri } },
      { signal: params.signal },
    );

    if (!raw || raw.length === 0) {
      return {
        operation: 'document_symbols',
        serverId: server.serverId,
        filePath: resolvedPath,
        symbols: [],
        totalCount: 0,
        truncated: false,
      };
    }

    let totalCount = 0;
    const convertDocSymbol = (
      sym: DocumentSymbol,
      remainingBudget: { count: number },
    ): LspDocumentSymbolNode | null => {
      totalCount += 1;
      if (remainingBudget.count <= 0) {
        return null;
      }
      remainingBudget.count -= 1;
      const children: LspDocumentSymbolNode[] = [];
      if (sym.children) {
        for (const child of sym.children) {
          const converted = convertDocSymbol(child, remainingBudget);
          if (converted) {
            children.push(converted);
          }
        }
      }
      return {
        name: sym.name,
        ...(sym.detail ? { detail: sym.detail } : {}),
        kind: symbolKindName(sym.kind),
        kindCode: sym.kind,
        range: lspRangeToModelRange(
          sym.range,
          server.positionEncoding,
          documentText,
        ),
        selectionRange: lspRangeToModelRange(
          sym.selectionRange,
          server.positionEncoding,
          documentText,
        ),
        filePath: resolvedPath,
        ...(sym.deprecated ? { deprecated: sym.deprecated } : {}),
        ...(children.length > 0 ? { children } : {}),
      };
    };

    if (isDocumentSymbolArray(raw)) {
      const budget = { count: maxResults };
      const nodes: LspDocumentSymbolNode[] = [];
      for (const item of raw) {
        const node = convertDocSymbol(item, budget);
        if (node) {
          nodes.push(node);
        }
      }
      return {
        operation: 'document_symbols',
        serverId: server.serverId,
        filePath: resolvedPath,
        symbols: nodes,
        totalCount,
        truncated: totalCount > maxResults,
      };
    }

    const flatNodes: LspDocumentSymbolNode[] = [];
    for (const sym of raw) {
      totalCount += 1;
      if (flatNodes.length >= maxResults) {
        continue;
      }
      const range = lspRangeToModelRange(
        sym.location.range,
        server.positionEncoding,
        documentText,
      );
      flatNodes.push({
        name: sym.name,
        ...(sym.containerName ? { detail: sym.containerName } : {}),
        kind: symbolKindName(sym.kind),
        kindCode: sym.kind,
        range,
        selectionRange: range,
        filePath: resolvedPath,
        ...(sym.deprecated ? { deprecated: sym.deprecated } : {}),
      });
    }

    return {
      operation: 'document_symbols',
      serverId: server.serverId,
      filePath: resolvedPath,
      symbols: flatNodes,
      totalCount,
      truncated: totalCount > maxResults,
    };
  }

  async workspaceSymbols(
    params: LspQueryBaseParams,
  ): Promise<LspWorkspaceSymbolsResult> {
    if (params.query === undefined || params.query === null) {
      throw new LspError(
        'Parameter "query" is required for workspace_symbols.',
        'INVALID_PARAMS',
      );
    }
    const maxResults = clampMaxResults(params.maxResults);
    const server = params.filePath
      ? (
          await this.prepareFileServer(params.filePath, {
            languageHint: params.language,
            signal: params.signal,
          })
        ).server
      : await this.prepareWorkspaceServer({
          languageHint: params.language,
          signal: params.signal,
        });

    this.assertCapability(
      server,
      Boolean(server.capabilities.workspaceSymbolProvider),
      WorkspaceSymbolRequest.method,
      'workspace_symbols',
    );

    const raw = await server.sendRequest(
      WorkspaceSymbolRequest.type,
      { query: params.query },
      { signal: params.signal },
    );

    if (!raw || raw.length === 0) {
      return {
        operation: 'workspace_symbols',
        serverId: server.serverId,
        query: params.query,
        symbols: [],
        totalCount: 0,
        truncated: false,
        redactedExternalCount: 0,
      };
    }

    const items: LspWorkspaceSymbolItem[] = [];
    let redactedExternalCount = 0;

    for (const sym of raw) {
      const symbolEntry = sym;
      if (!('location' in symbolEntry) || !symbolEntry.location) {
        continue;
      }
      const rawUri = symbolEntry.location.uri;
      const loc = sanitizeLspUri(
        rawUri,
        this.options.workspaceContext,
        this.readAccessValidator(),
      );
      if (!loc) {
        redactedExternalCount += 1;
        continue;
      }
      const range: LspModelRange =
        'range' in symbolEntry.location
          ? lspRangeToModelRange(
              symbolEntry.location.range,
              server.positionEncoding,
              this.getDocumentTextForUri(server, loc.uri),
            )
          : {
              start: { line: 1, character: 1 },
              end: { line: 1, character: 1 },
            };

      items.push({
        name: symbolEntry.name,
        kind: symbolKindName(symbolEntry.kind),
        kindCode: symbolEntry.kind,
        ...(symbolEntry.containerName
          ? { containerName: symbolEntry.containerName }
          : {}),
        location: {
          filePath: loc.filePath,
          relativePath: loc.relativePath,
          uri: loc.uri,
          range,
        },
      });
    }

    return {
      operation: 'workspace_symbols',
      serverId: server.serverId,
      query: params.query,
      symbols: items.slice(0, maxResults),
      totalCount: items.length,
      truncated: items.length > maxResults,
      redactedExternalCount,
    };
  }

  private async prepareCallHierarchyRaw(params: LspQueryBaseParams): Promise<{
    server: ManagedLspServer;
    rawItems: CallHierarchyItem[];
  }> {
    const { filePath, line, character } = this.requireFileAndPosition(params);
    const { server, uri, documentText } = await this.prepareFileServer(
      filePath,
      { languageHint: params.language, signal: params.signal },
    );
    this.assertCapability(
      server,
      Boolean(server.capabilities.callHierarchyProvider),
      CallHierarchyPrepareRequest.method,
      'call_hierarchy',
    );
    const position = modelPositionToLspPosition(
      documentText,
      line,
      character,
      server.positionEncoding,
    );
    const rawItems = await server.sendRequest(
      CallHierarchyPrepareRequest.type,
      { textDocument: { uri }, position },
      { signal: params.signal },
    );
    return { server, rawItems: rawItems ?? [] };
  }

  async prepareCallHierarchy(
    params: LspQueryBaseParams,
  ): Promise<LspPrepareCallHierarchyResult> {
    const { server, rawItems } = await this.prepareCallHierarchyRaw(params);
    const items: LspCallHierarchyItemNode[] = [];
    let redactedExternalCount = 0;

    for (const rawItem of rawItems) {
      const normalized = this.normalizeCallHierarchyItem(server, rawItem);
      if (!normalized) {
        redactedExternalCount += 1;
        continue;
      }
      items.push(normalized);
    }

    return {
      operation: 'prepare_call_hierarchy',
      serverId: server.serverId,
      items,
      redactedExternalCount,
    };
  }

  async incomingCalls(
    params: LspQueryBaseParams,
  ): Promise<LspIncomingCallsResult> {
    const maxResults = clampMaxResults(params.maxResults);
    const { server, rawItems } = await this.prepareCallHierarchyRaw(params);
    if (rawItems.length === 0) {
      return {
        operation: 'incoming_calls',
        serverId: server.serverId,
        calls: [],
        totalCount: 0,
        truncated: false,
        redactedExternalCount: 0,
      };
    }

    const rawTarget = rawItems[0];
    const targetNode =
      this.normalizeCallHierarchyItem(server, rawTarget) ?? undefined;
    const rawCalls = await server.sendRequest(
      CallHierarchyIncomingCallsRequest.type,
      { item: rawTarget },
      { signal: params.signal },
    );

    const calls: LspIncomingCallNode[] = [];
    let redactedExternalCount = 0;

    for (const entry of rawCalls ?? []) {
      const fromNode = this.normalizeCallHierarchyItem(server, entry.from);
      if (!fromNode) {
        redactedExternalCount += 1;
        continue;
      }
      const fromText = this.getDocumentTextForUri(server, fromNode.uri);
      calls.push({
        from: fromNode,
        fromRanges: entry.fromRanges.map((r) =>
          lspRangeToModelRange(r, server.positionEncoding, fromText),
        ),
      });
    }

    return {
      operation: 'incoming_calls',
      serverId: server.serverId,
      target: targetNode,
      calls: calls.slice(0, maxResults),
      totalCount: calls.length,
      truncated: calls.length > maxResults,
      redactedExternalCount,
    };
  }

  async outgoingCalls(
    params: LspQueryBaseParams,
  ): Promise<LspOutgoingCallsResult> {
    const maxResults = clampMaxResults(params.maxResults);
    const { server, rawItems } = await this.prepareCallHierarchyRaw(params);
    if (rawItems.length === 0) {
      return {
        operation: 'outgoing_calls',
        serverId: server.serverId,
        calls: [],
        totalCount: 0,
        truncated: false,
        redactedExternalCount: 0,
      };
    }

    const rawTarget = rawItems[0];
    const targetNode =
      this.normalizeCallHierarchyItem(server, rawTarget) ?? undefined;
    const rawCalls = await server.sendRequest(
      CallHierarchyOutgoingCallsRequest.type,
      { item: rawTarget },
      { signal: params.signal },
    );

    const calls: LspOutgoingCallNode[] = [];
    let redactedExternalCount = 0;
    const targetText = targetNode
      ? this.getDocumentTextForUri(server, targetNode.uri)
      : undefined;

    for (const entry of rawCalls ?? []) {
      const toNode = this.normalizeCallHierarchyItem(server, entry.to);
      if (!toNode) {
        redactedExternalCount += 1;
        continue;
      }
      calls.push({
        to: toNode,
        fromRanges: entry.fromRanges.map((r) =>
          lspRangeToModelRange(r, server.positionEncoding, targetText),
        ),
      });
    }

    return {
      operation: 'outgoing_calls',
      serverId: server.serverId,
      target: targetNode,
      calls: calls.slice(0, maxResults),
      totalCount: calls.length,
      truncated: calls.length > maxResults,
      redactedExternalCount,
    };
  }

  async diagnostics(params: LspQueryBaseParams): Promise<LspDiagnosticsResult> {
    const maxResults = clampMaxResults(params.maxResults);
    const validator = this.readAccessValidator();

    if (params.filePath) {
      const {
        server,
        filePath: resolvedPath,
        uri,
      } = await this.prepareFileServer(params.filePath, {
        languageHint: params.language,
        signal: params.signal,
      });

      const supportsPull =
        Boolean(server.capabilities.diagnosticProvider) ||
        server.hasDynamicCapability(DocumentDiagnosticRequest.method);

      let rawItems: Diagnostic[] = [];
      let version: number | undefined =
        server.documents.getOpenDocument(uri)?.version;
      let sourceMethod: LspDiagnosticsResult['sourceMethod'] = 'publish_cache';

      if (supportsPull) {
        try {
          const report = await server.sendRequest(
            DocumentDiagnosticRequest.type,
            { textDocument: { uri } },
            { signal: params.signal },
          );
          if (report.kind === DocumentDiagnosticReportKind.Full) {
            rawItems = report.items;
            sourceMethod = 'pull';
          } else {
            const cached = server.diagnostics.getPublishedForFile(resolvedPath);
            rawItems = cached?.diagnostics ?? [];
            version = cached?.version ?? version;
            sourceMethod = 'pull_and_cache';
          }
        } catch (error) {
          // Fall back to publishDiagnostics cache only if server rejected pull method cleanly
          if (error instanceof LspError && error.code === 'CANCELLED') {
            throw error;
          }
          const cached = server.diagnostics.getPublishedForFile(resolvedPath);
          rawItems = cached?.diagnostics ?? [];
          version = cached?.version ?? version;
          sourceMethod = 'publish_cache';
        }
      } else {
        await server.diagnostics.waitForRecentPublish(
          resolvedPath,
          300,
          params.signal,
        );
        const cached = server.diagnostics.getPublishedForFile(resolvedPath);
        rawItems = cached?.diagnostics ?? [];
        version = cached?.version ?? version;
        sourceMethod = 'publish_cache';
      }

      const normalized = server.diagnostics.normalizeDiagnosticsForUri(
        uri,
        rawItems,
        version,
        this.options.workspaceContext,
        server.positionEncoding,
        (targetUri) => this.getDocumentTextForUri(server, targetUri),
        validator,
      );

      return {
        operation: 'diagnostics',
        serverId: server.serverId,
        scope: 'file',
        sourceMethod,
        diagnostics: normalized.items.slice(0, maxResults),
        totalCount: normalized.items.length,
        truncated: normalized.items.length > maxResults,
        redactedExternalCount: normalized.redactedExternalCount,
      };
    }

    // Workspace-scoped diagnostics
    const server = await this.prepareWorkspaceServer({
      languageHint: params.language,
      signal: params.signal,
    });

    const diagCap = server.capabilities.diagnosticProvider;
    const supportsWorkspacePull =
      typeof diagCap === 'object' &&
      diagCap !== null &&
      'workspaceDiagnostics' in diagCap &&
      Boolean(diagCap.workspaceDiagnostics);

    const allDiagnostics: LspNormalizedDiagnostic[] = [];
    let redactedExternalCount = 0;
    let sourceMethod: LspDiagnosticsResult['sourceMethod'] = 'publish_cache';

    if (supportsWorkspacePull) {
      sourceMethod = 'pull';
      const report = await server.sendRequest(
        WorkspaceDiagnosticRequest.type,
        { previousResultIds: [] },
        { signal: params.signal },
      );
      for (const item of report.items) {
        if (item.kind === DocumentDiagnosticReportKind.Full) {
          const normalized = server.diagnostics.normalizeDiagnosticsForUri(
            item.uri,
            item.items,
            item.version ?? undefined,
            this.options.workspaceContext,
            server.positionEncoding,
            (targetUri) => this.getDocumentTextForUri(server, targetUri),
            validator,
          );
          allDiagnostics.push(...normalized.items);
          redactedExternalCount += normalized.redactedExternalCount;
        }
      }
    } else {
      for (const entry of server.diagnostics.getAllPublished()) {
        const normalized = server.diagnostics.normalizeDiagnosticsForUri(
          entry.uri,
          entry.diagnostics,
          entry.version,
          this.options.workspaceContext,
          server.positionEncoding,
          (targetUri) => this.getDocumentTextForUri(server, targetUri),
          validator,
        );
        allDiagnostics.push(...normalized.items);
        redactedExternalCount += normalized.redactedExternalCount;
      }
    }

    return {
      operation: 'diagnostics',
      serverId: server.serverId,
      scope: 'workspace',
      sourceMethod,
      diagnostics: allDiagnostics.slice(0, maxResults),
      totalCount: allDiagnostics.length,
      truncated: allDiagnostics.length > maxResults,
      redactedExternalCount,
    };
  }

  async completion(params: LspQueryBaseParams): Promise<LspCompletionResult> {
    const { filePath, line, character } = this.requireFileAndPosition(params);
    const maxResults = clampMaxResults(params.maxResults);
    const {
      server,
      filePath: resolvedPath,
      uri,
      documentText,
    } = await this.prepareFileServer(filePath, {
      languageHint: params.language,
      signal: params.signal,
    });
    this.assertCapability(
      server,
      Boolean(server.capabilities.completionProvider),
      CompletionRequest.method,
      'completion',
    );
    const position = modelPositionToLspPosition(
      documentText,
      line,
      character,
      server.positionEncoding,
    );
    const raw = await server.sendRequest(
      CompletionRequest.type,
      {
        textDocument: { uri },
        position,
        context: { triggerKind: CompletionTriggerKind.Invoked },
      },
      { signal: params.signal },
    );

    if (!raw) {
      return {
        operation: 'completion',
        serverId: server.serverId,
        filePath: resolvedPath,
        isIncomplete: false,
        items: [],
        totalCount: 0,
        truncated: false,
      };
    }

    const isIncomplete = isCompletionList(raw) ? raw.isIncomplete : false;
    const rawItems = isCompletionList(raw) ? raw.items : raw;
    const items: LspCompletionItemNode[] = rawItems
      .slice(0, maxResults)
      .map((item) => ({
        label: item.label,
        ...(item.kind !== undefined
          ? { kind: completionKindName(item.kind), kindCode: item.kind }
          : {}),
        ...(item.detail ? { detail: item.detail } : {}),
        ...(item.documentation
          ? { documentation: formatDocumentation(item.documentation) }
          : {}),
        ...(item.insertText ? { insertText: item.insertText } : {}),
        ...(item.sortText ? { sortText: item.sortText } : {}),
        ...(item.deprecated ? { deprecated: item.deprecated } : {}),
      }));

    return {
      operation: 'completion',
      serverId: server.serverId,
      filePath: resolvedPath,
      isIncomplete,
      items,
      totalCount: rawItems.length,
      truncated: rawItems.length > maxResults,
    };
  }

  async codeActions(params: LspQueryBaseParams): Promise<LspCodeActionsResult> {
    const { filePath, line, character } = this.requireFileAndPosition(params);
    const maxResults = clampMaxResults(params.maxResults);
    const endLine = params.endLine ?? line;
    const endCharacter = params.endCharacter ?? character;
    validateModelPosition(endLine, endCharacter);

    const {
      server,
      filePath: resolvedPath,
      uri,
      documentText,
    } = await this.prepareFileServer(filePath, {
      languageHint: params.language,
      signal: params.signal,
    });
    this.assertCapability(
      server,
      Boolean(server.capabilities.codeActionProvider),
      CodeActionRequest.method,
      'code_actions',
    );

    const start = modelPositionToLspPosition(
      documentText,
      line,
      character,
      server.positionEncoding,
    );
    const end = modelPositionToLspPosition(
      documentText,
      endLine,
      endCharacter,
      server.positionEncoding,
    );

    // Include matching diagnostics for the requested range when available
    const cached = server.diagnostics.getPublishedForFile(resolvedPath);
    const matchingDiagnostics = (cached?.diagnostics ?? []).filter(
      (d) => d.range.end.line >= start.line && d.range.start.line <= end.line,
    );

    const raw = await server.sendRequest(
      CodeActionRequest.type,
      {
        textDocument: { uri },
        range: { start, end },
        context: { diagnostics: matchingDiagnostics },
      },
      { signal: params.signal },
    );

    const list = raw ?? [];
    const actions: LspCodeActionPreview[] = list
      .slice(0, maxResults)
      .map((entry) => {
        if (isCodeActionObject(entry)) {
          return {
            title: entry.title,
            ...(entry.kind ? { kind: entry.kind } : {}),
            ...(entry.isPreferred !== undefined
              ? { isPreferred: entry.isPreferred }
              : {}),
            ...(entry.disabled?.reason
              ? { disabledReason: entry.disabled.reason }
              : {}),
            hasCommand: Boolean(entry.command),
            ...(entry.command?.title
              ? { commandTitle: entry.command.title }
              : {}),
            ...(entry.edit
              ? { editPreview: this.normalizeWorkspaceEdit(server, entry.edit) }
              : {}),
          };
        }
        return {
          title: entry.title,
          hasCommand: true,
          commandTitle: entry.title,
        };
      });

    return {
      operation: 'code_actions',
      serverId: server.serverId,
      filePath: resolvedPath,
      actions,
      totalCount: list.length,
      truncated: list.length > maxResults,
    };
  }

  async renamePreview(
    params: LspQueryBaseParams,
  ): Promise<LspRenamePreviewResult> {
    const { filePath, line, character } = this.requireFileAndPosition(params);
    if (!params.newName || params.newName.trim().length === 0) {
      throw new LspError(
        'Parameter "new_name" is required for rename_preview.',
        'INVALID_PARAMS',
      );
    }

    const {
      server,
      filePath: resolvedPath,
      uri,
      documentText,
    } = await this.prepareFileServer(filePath, {
      languageHint: params.language,
      signal: params.signal,
    });
    const renameCap = server.capabilities.renameProvider;
    this.assertCapability(
      server,
      Boolean(renameCap),
      RenameRequest.method,
      'rename_preview',
    );

    const position: Position = modelPositionToLspPosition(
      documentText,
      line,
      character,
      server.positionEncoding,
    );

    let placeholder: string | undefined;
    let prepareRange: LspModelRange | undefined;
    const supportsPrepare =
      (typeof renameCap === 'object' &&
        renameCap !== null &&
        Boolean(renameCap.prepareProvider)) ||
      server.hasDynamicCapability(PrepareRenameRequest.method);

    if (supportsPrepare) {
      const prepareResult = await server.sendRequest(
        PrepareRenameRequest.type,
        { textDocument: { uri }, position },
        { signal: params.signal },
      );
      if (prepareResult === null) {
        return {
          operation: 'rename_preview',
          serverId: server.serverId,
          filePath: resolvedPath,
          newName: params.newName,
          canRename: false,
          editPreview: { changes: [], totalEdits: 0, redactedExternalCount: 0 },
          previewOnly: true,
        };
      }
      if ('range' in prepareResult) {
        prepareRange = lspRangeToModelRange(
          prepareResult.range,
          server.positionEncoding,
          documentText,
        );
        placeholder = prepareResult.placeholder;
      } else if (isRangeObject(prepareResult)) {
        prepareRange = lspRangeToModelRange(
          prepareResult,
          server.positionEncoding,
          documentText,
        );
      }
    }

    const workspaceEdit = await server.sendRequest(
      RenameRequest.type,
      {
        textDocument: { uri },
        position,
        newName: params.newName,
      },
      { signal: params.signal },
    );

    const editPreview = this.normalizeWorkspaceEdit(server, workspaceEdit);
    return {
      operation: 'rename_preview',
      serverId: server.serverId,
      filePath: resolvedPath,
      newName: params.newName,
      canRename: workspaceEdit !== null,
      ...(placeholder !== undefined ? { placeholder } : {}),
      ...(prepareRange !== undefined ? { prepareRange } : {}),
      editPreview,
      previewOnly: true,
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribeDirs();
    await this.serverManager.dispose();
  }
}

export { pathToFileUri };
