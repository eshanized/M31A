/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type { Config } from '../config/config.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { isLspError } from '../lsp/errors.js';
import type {
  LspCodeActionsResult,
  LspCompletionResult,
  LspDiagnosticsResult,
  LspDocumentSymbolNode,
  LspDocumentSymbolsResult,
  LspHoverResult,
  LspIncomingCallsResult,
  LspLocationsResult,
  LspOperation,
  LspOperationResult,
  LspOutgoingCallsResult,
  LspPrepareCallHierarchyResult,
  LspRenamePreviewResult,
  LspWorkspaceEditPreview,
  LspWorkspaceSymbolsResult,
} from '../lsp/types.js';
import { getErrorMessage } from '../utils/errors.js';
import { validatePath } from '../utils/path-validator.js';
import { resolveActiveWorkspaceDir } from '../utils/pathCorrector.js';
import { resolveDefensiveToolPath, resolveToRealPath } from '../utils/paths.js';
import { LSP_DEFINITION } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import { ToolErrorType } from './tool-error.js';
import { LSP_DISPLAY_NAME, LSP_TOOL_NAME } from './tool-names.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ExecuteOptions,
  type ToolInvocation,
  type ToolLocation,
  type ToolResult,
} from './tools.js';

export interface LspToolParams {
  operation: LspOperation;
  file_path?: string;
  line?: number;
  character?: number;
  end_line?: number;
  end_character?: number;
  query?: string;
  include_declaration?: boolean;
  new_name?: string;
  max_results?: number;
  language?: string;
}

const VALID_OPERATIONS = new Set<LspOperation>([
  'definition',
  'references',
  'hover',
  'document_symbols',
  'workspace_symbols',
  'implementation',
  'type_definition',
  'prepare_call_hierarchy',
  'incoming_calls',
  'outgoing_calls',
  'diagnostics',
  'completion',
  'code_actions',
  'rename_preview',
]);

const POSITION_OPERATIONS = new Set<LspOperation>([
  'definition',
  'references',
  'hover',
  'implementation',
  'type_definition',
  'prepare_call_hierarchy',
  'incoming_calls',
  'outgoing_calls',
  'completion',
  'code_actions',
  'rename_preview',
]);

function formatWorkspaceEditLines(
  preview: LspWorkspaceEditPreview,
  lines: string[],
): void {
  if (preview.changes.length === 0) {
    lines.push('- No proposed edits.');
  } else {
    for (const fileEdit of preview.changes) {
      if (fileEdit.kind === 'edit') {
        const count = fileEdit.edits?.length ?? 0;
        lines.push(`- \`${fileEdit.relativePath}\` (${count} edit(s)):`);
        for (const te of (fileEdit.edits ?? []).slice(0, 20)) {
          const replacement = JSON.stringify(te.newText);
          lines.push(
            `  - L${te.range.start.line}:${te.range.start.character}..L${te.range.end.line}:${te.range.end.character} -> ${replacement}`,
          );
        }
      } else if (fileEdit.kind === 'rename') {
        lines.push(
          `- Rename \`${fileEdit.relativePath}\` -> \`${fileEdit.newRelativePath ?? fileEdit.newFilePath ?? ''}\``,
        );
      } else {
        lines.push(`- ${fileEdit.kind}: \`${fileEdit.relativePath}\``);
      }
    }
  }
  if (preview.redactedExternalCount > 0) {
    lines.push(
      `- *Redacted ${preview.redactedExternalCount} edit(s) outside authorized workspace roots.*`,
    );
  }
}

function formatDocumentSymbolTree(
  nodes: LspDocumentSymbolNode[],
  indent: string,
  lines: string[],
): void {
  for (const sym of nodes) {
    const detail = sym.detail ? ` — ${sym.detail}` : '';
    lines.push(
      `${indent}- \`${sym.name}\` (${sym.kind}) L${sym.selectionRange.start.line}:${sym.selectionRange.start.character}${detail}`,
    );
    if (sym.children && sym.children.length > 0) {
      formatDocumentSymbolTree(sym.children, `${indent}  `, lines);
    }
  }
}

export function formatLspResultMarkdown(result: LspOperationResult): string {
  const lines: string[] = [];
  lines.push(
    `## Native LSP: ${result.operation} (server: \`${result.serverId}\`)`,
  );

  switch (result.operation) {
    case 'definition':
    case 'references':
    case 'implementation':
    case 'type_definition': {
      const locRes: LspLocationsResult = result;
      lines.push(`- **Matches:** ${locRes.totalCount}`);
      for (const loc of locRes.locations) {
        lines.push(
          `- \`${loc.relativePath}:${loc.range.start.line}:${loc.range.start.character}\` (to L${loc.range.end.line}:${loc.range.end.character})`,
        );
      }
      if (locRes.truncated) {
        lines.push(
          `- *Showing ${locRes.locations.length} of ${locRes.totalCount} results.*`,
        );
      }
      if (locRes.redactedExternalCount > 0) {
        lines.push(
          `- *Redacted ${locRes.redactedExternalCount} location(s) outside authorized workspace roots.*`,
        );
      }
      break;
    }

    case 'hover': {
      const hoverRes: LspHoverResult = result;
      lines.push(`- **File:** \`${hoverRes.filePath}\``);
      if (hoverRes.range) {
        lines.push(
          `- **Range:** L${hoverRes.range.start.line}:${hoverRes.range.start.character}..L${hoverRes.range.end.line}:${hoverRes.range.end.character}`,
        );
      }
      lines.push('');
      lines.push(hoverRes.contents || '_No hover information available._');
      break;
    }

    case 'document_symbols': {
      const docRes: LspDocumentSymbolsResult = result;
      lines.push(`- **File:** \`${docRes.filePath}\``);
      lines.push(`- **Symbols:** ${docRes.totalCount}`);
      formatDocumentSymbolTree(docRes.symbols, '', lines);
      if (docRes.truncated) {
        lines.push(
          `- *Result truncated at ${docRes.symbols.length} top/nested items (total ${docRes.totalCount}).*`,
        );
      }
      break;
    }

    case 'workspace_symbols': {
      const wsRes: LspWorkspaceSymbolsResult = result;
      lines.push(`- **Query:** \`${wsRes.query}\``);
      lines.push(`- **Matches:** ${wsRes.totalCount}`);
      for (const sym of wsRes.symbols) {
        const container = sym.containerName
          ? ` in \`${sym.containerName}\``
          : '';
        lines.push(
          `- \`${sym.name}\` (${sym.kind}${container}) — \`${sym.location.relativePath}:${sym.location.range.start.line}:${sym.location.range.start.character}\``,
        );
      }
      if (wsRes.truncated) {
        lines.push(
          `- *Showing ${wsRes.symbols.length} of ${wsRes.totalCount} results.*`,
        );
      }
      if (wsRes.redactedExternalCount > 0) {
        lines.push(
          `- *Redacted ${wsRes.redactedExternalCount} symbol(s) outside authorized workspace roots.*`,
        );
      }
      break;
    }

    case 'prepare_call_hierarchy': {
      const prepRes: LspPrepareCallHierarchyResult = result;
      lines.push(`- **Items:** ${prepRes.items.length}`);
      for (const item of prepRes.items) {
        lines.push(
          `- \`${item.name}\` (${item.kind}) — \`${item.relativePath}:${item.selectionRange.start.line}:${item.selectionRange.start.character}\``,
        );
      }
      if (prepRes.redactedExternalCount > 0) {
        lines.push(
          `- *Redacted ${prepRes.redactedExternalCount} item(s) outside authorized workspace roots.*`,
        );
      }
      break;
    }

    case 'incoming_calls': {
      const inRes: LspIncomingCallsResult = result;
      if (inRes.target) {
        lines.push(
          `- **Target:** \`${inRes.target.name}\` (${inRes.target.kind}) at \`${inRes.target.relativePath}:${inRes.target.selectionRange.start.line}\``,
        );
      }
      lines.push(`- **Incoming Calls:** ${inRes.totalCount}`);
      for (const call of inRes.calls) {
        lines.push(
          `- \`${call.from.name}\` (${call.from.kind}) — \`${call.from.relativePath}:${call.from.selectionRange.start.line}:${call.from.selectionRange.start.character}\``,
        );
      }
      if (inRes.truncated) {
        lines.push(
          `- *Showing ${inRes.calls.length} of ${inRes.totalCount} incoming calls.*`,
        );
      }
      if (inRes.redactedExternalCount > 0) {
        lines.push(
          `- *Redacted ${inRes.redactedExternalCount} caller(s) outside authorized workspace roots.*`,
        );
      }
      break;
    }

    case 'outgoing_calls': {
      const outRes: LspOutgoingCallsResult = result;
      if (outRes.target) {
        lines.push(
          `- **Source:** \`${outRes.target.name}\` (${outRes.target.kind}) at \`${outRes.target.relativePath}:${outRes.target.selectionRange.start.line}\``,
        );
      }
      lines.push(`- **Outgoing Calls:** ${outRes.totalCount}`);
      for (const call of outRes.calls) {
        lines.push(
          `- \`${call.to.name}\` (${call.to.kind}) — \`${call.to.relativePath}:${call.to.selectionRange.start.line}:${call.to.selectionRange.start.character}\``,
        );
      }
      if (outRes.truncated) {
        lines.push(
          `- *Showing ${outRes.calls.length} of ${outRes.totalCount} outgoing calls.*`,
        );
      }
      if (outRes.redactedExternalCount > 0) {
        lines.push(
          `- *Redacted ${outRes.redactedExternalCount} callee(s) outside authorized workspace roots.*`,
        );
      }
      break;
    }

    case 'diagnostics': {
      const diagRes: LspDiagnosticsResult = result;
      lines.push(`- **Scope:** ${diagRes.scope} (${diagRes.sourceMethod})`);
      lines.push(`- **Diagnostics:** ${diagRes.totalCount}`);
      for (const d of diagRes.diagnostics) {
        const codePart = d.code !== undefined ? ` (${String(d.code)})` : '';
        const sourcePart = d.source ? ` [${d.source}]` : '';
        lines.push(
          `- [${d.severity.toUpperCase()}]${sourcePart}${codePart} \`${d.relativePath}:${d.range.start.line}:${d.range.start.character}\`: ${d.message}`,
        );
      }
      if (diagRes.truncated) {
        lines.push(
          `- *Showing ${diagRes.diagnostics.length} of ${diagRes.totalCount} diagnostics.*`,
        );
      }
      if (diagRes.redactedExternalCount > 0) {
        lines.push(
          `- *Redacted ${diagRes.redactedExternalCount} diagnostic entry(ies) outside authorized workspace roots.*`,
        );
      }
      break;
    }

    case 'completion': {
      const compRes: LspCompletionResult = result;
      lines.push(`- **File:** \`${compRes.filePath}\``);
      lines.push(
        `- **Items:** ${compRes.items.length} of ${compRes.totalCount}${compRes.isIncomplete ? ' (incomplete)' : ''}`,
      );
      for (const item of compRes.items) {
        const kind = item.kind ? ` (${item.kind})` : '';
        const detail = item.detail ? ` — ${item.detail}` : '';
        lines.push(`- \`${item.label}\`${kind}${detail}`);
      }
      break;
    }

    case 'code_actions': {
      const actionRes: LspCodeActionsResult = result;
      lines.push(`- **File:** \`${actionRes.filePath}\``);
      lines.push(
        `- **Available Code Actions (preview only):** ${actionRes.totalCount}`,
      );
      for (const action of actionRes.actions) {
        const kind = action.kind ? ` [${action.kind}]` : '';
        const disabled = action.disabledReason
          ? ` (disabled: ${action.disabledReason})`
          : '';
        const cmdNote = action.hasCommand
          ? ` (command: "${action.commandTitle ?? action.title}", not executed)`
          : '';
        lines.push(`- **${action.title}**${kind}${disabled}${cmdNote}`);
        if (action.editPreview) {
          formatWorkspaceEditLines(action.editPreview, lines);
        }
      }
      break;
    }

    case 'rename_preview': {
      const renameRes: LspRenamePreviewResult = result;
      lines.push(`- **File:** \`${renameRes.filePath}\``);
      lines.push(`- **New Name:** \`${renameRes.newName}\``);
      lines.push(`- **Can Rename:** ${renameRes.canRename ? 'yes' : 'no'}`);
      lines.push(`- **Preview Only:** yes (no files were modified)`);
      if (renameRes.canRename) {
        formatWorkspaceEditLines(renameRes.editPreview, lines);
      }
      break;
    }

    default:
      break;
  }

  return lines.join('\n');
}

class LspToolInvocation extends BaseToolInvocation<LspToolParams, ToolResult> {
  constructor(
    private readonly config: Config,
    params: LspToolParams,
    messageBus: MessageBus,
    toolName?: string,
    toolDisplayName?: string,
  ) {
    super(params, messageBus, toolName, toolDisplayName);
  }

  getDescription(): string {
    const target = this.params.file_path
      ? `${this.params.file_path}${this.params.line ? `:${this.params.line}:${this.params.character ?? 1}` : ''}`
      : (this.params.query ?? 'workspace');
    return `LSP ${this.params.operation} (${target})`;
  }

  override toolLocations(): ToolLocation[] {
    if (!this.params.file_path) {
      return [];
    }
    const resolved = this.resolvePathForRead(this.params.file_path);
    return [
      {
        path: resolved.resolvedPath,
        ...(this.params.line !== undefined ? { line: this.params.line } : {}),
      },
    ];
  }

  private resolvePathForRead(rawPath: string): {
    resolvedPath: string;
    accessError: string | null;
  } {
    const pathCheck = validatePath(rawPath);
    if (!pathCheck.isValid) {
      return {
        resolvedPath: rawPath,
        accessError: `Invalid path: ${pathCheck.error}`,
      };
    }
    const targetDir = resolveActiveWorkspaceDir(this.config, rawPath);
    const sanitized = resolveDefensiveToolPath(rawPath, targetDir);
    let resolved: string;
    try {
      resolved = resolveToRealPath(path.resolve(targetDir, sanitized));
    } catch {
      resolved = path.resolve(targetDir, sanitized);
    }
    const accessError = this.config.validatePathAccess(resolved, 'read');
    if (accessError) {
      return { resolvedPath: resolved, accessError };
    }

    // Native LSP queries are scoped to authorized workspace roots even when the
    // global read policy allows reading external host files.
    if (!this.config.getWorkspaceContext().isPathReadable(resolved)) {
      return {
        resolvedPath: resolved,
        accessError: `Path "${rawPath}" resolves outside authorized workspace directories.`,
      };
    }

    return { resolvedPath: resolved, accessError: null };
  }

  async execute({ abortSignal }: ExecuteOptions): Promise<ToolResult> {
    if (abortSignal.aborted) {
      return {
        llmContent: 'LSP operation aborted.',
        returnDisplay: 'Aborted.',
        error: {
          message: 'LSP operation aborted.',
          type: ToolErrorType.EXECUTION_FAILED,
        },
      };
    }

    let validatedFilePath: string | undefined;
    if (this.params.file_path) {
      const { resolvedPath, accessError } = this.resolvePathForRead(
        this.params.file_path,
      );
      if (accessError) {
        return {
          llmContent: accessError,
          returnDisplay: accessError,
          error: {
            message: accessError,
            type: ToolErrorType.PATH_NOT_IN_WORKSPACE,
          },
        };
      }
      validatedFilePath = resolvedPath;
    }

    try {
      const lspService = this.config.getLspService();
      const queryParams = {
        filePath: validatedFilePath,
        line: this.params.line,
        character: this.params.character,
        endLine: this.params.end_line,
        endCharacter: this.params.end_character,
        query: this.params.query,
        includeDeclaration: this.params.include_declaration,
        newName: this.params.new_name,
        maxResults: this.params.max_results,
        language: this.params.language,
        signal: abortSignal,
      };

      let result: LspOperationResult;
      switch (this.params.operation) {
        case 'definition':
          result = await lspService.definition(queryParams);
          break;
        case 'references':
          result = await lspService.references(queryParams);
          break;
        case 'hover':
          result = await lspService.hover(queryParams);
          break;
        case 'document_symbols':
          result = await lspService.documentSymbols(queryParams);
          break;
        case 'workspace_symbols':
          result = await lspService.workspaceSymbols(queryParams);
          break;
        case 'implementation':
          result = await lspService.implementation(queryParams);
          break;
        case 'type_definition':
          result = await lspService.typeDefinition(queryParams);
          break;
        case 'prepare_call_hierarchy':
          result = await lspService.prepareCallHierarchy(queryParams);
          break;
        case 'incoming_calls':
          result = await lspService.incomingCalls(queryParams);
          break;
        case 'outgoing_calls':
          result = await lspService.outgoingCalls(queryParams);
          break;
        case 'diagnostics':
          result = await lspService.diagnostics(queryParams);
          break;
        case 'completion':
          result = await lspService.completion(queryParams);
          break;
        case 'code_actions':
          result = await lspService.codeActions(queryParams);
          break;
        case 'rename_preview':
          result = await lspService.renamePreview(queryParams);
          break;
        default: {
          const msg = `Unsupported LSP operation "${String(this.params.operation)}".`;
          return {
            llmContent: msg,
            returnDisplay: msg,
            error: {
              message: msg,
              type: ToolErrorType.INVALID_TOOL_PARAMS,
            },
          };
        }
      }

      const markdown = formatLspResultMarkdown(result);
      return {
        llmContent: `${markdown}\n\n\`\`\`json\n${JSON.stringify(result, null, 2)}\n\`\`\``,
        returnDisplay: `LSP ${result.operation} (${result.serverId})`,
      };
    } catch (error) {
      const msg = getErrorMessage(error);
      let errorType = ToolErrorType.EXECUTION_FAILED;
      if (isLspError(error)) {
        if (error.code === 'WORKSPACE_BOUNDARY') {
          errorType = ToolErrorType.PATH_NOT_IN_WORKSPACE;
        } else if (error.code === 'INVALID_PARAMS') {
          errorType = ToolErrorType.INVALID_TOOL_PARAMS;
        } else if (error.code === 'UNTRUSTED_WORKSPACE') {
          errorType = ToolErrorType.PERMISSION_DENIED;
        }
      }
      const remediation =
        isLspError(error) && error.remediation
          ? `\nRemediation: ${error.remediation}`
          : '';
      return {
        llmContent: `LSP ${this.params.operation} failed: ${msg}${remediation}`,
        returnDisplay: `LSP error: ${msg}`,
        error: {
          message: msg,
          type: errorType,
        },
      };
    }
  }
}

/**
 * Read-only model-facing tool exposing native Language Server Protocol (LSP)
 * semantic navigation, inspection, diagnostics, and edit previews.
 */
export class LspTool extends BaseDeclarativeTool<LspToolParams, ToolResult> {
  static readonly Name = LSP_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      LspTool.Name,
      LSP_DISPLAY_NAME,
      LSP_DEFINITION.base.description ??
        'Query native Language Server Protocol (LSP) intelligence.',
      Kind.Search,
      LSP_DEFINITION.base.parametersJsonSchema,
      messageBus,
      true,
      false,
    );
  }

  protected override validateToolParamValues(
    params: LspToolParams,
  ): string | null {
    if (!VALID_OPERATIONS.has(params.operation)) {
      return `Invalid operation "${String(params.operation)}". Expected one of: ${Array.from(VALID_OPERATIONS).join(', ')}.`;
    }

    if (
      params.line !== undefined &&
      (!Number.isInteger(params.line) || params.line < 1)
    ) {
      return "Parameter 'line' must be a 1-based integer >= 1.";
    }
    if (
      params.character !== undefined &&
      (!Number.isInteger(params.character) || params.character < 1)
    ) {
      return "Parameter 'character' must be a 1-based integer >= 1.";
    }
    if (
      params.end_line !== undefined &&
      (!Number.isInteger(params.end_line) || params.end_line < 1)
    ) {
      return "Parameter 'end_line' must be a 1-based integer >= 1.";
    }
    if (
      params.end_character !== undefined &&
      (!Number.isInteger(params.end_character) || params.end_character < 1)
    ) {
      return "Parameter 'end_character' must be a 1-based integer >= 1.";
    }
    if (
      params.max_results !== undefined &&
      (!Number.isInteger(params.max_results) ||
        params.max_results < 1 ||
        params.max_results > 500)
    ) {
      return "Parameter 'max_results' must be an integer between 1 and 500.";
    }

    if (POSITION_OPERATIONS.has(params.operation)) {
      if (!params.file_path || params.file_path.trim().length === 0) {
        return `Operation '${params.operation}' requires 'file_path'.`;
      }
      if (params.line === undefined || params.character === undefined) {
        return `Operation '${params.operation}' requires 1-based 'line' and 'character'.`;
      }
    }

    if (params.operation === 'document_symbols') {
      if (!params.file_path || params.file_path.trim().length === 0) {
        return "Operation 'document_symbols' requires 'file_path'.";
      }
    }

    if (params.operation === 'workspace_symbols') {
      if (params.query === undefined || params.query === null) {
        return "Operation 'workspace_symbols' requires 'query'.";
      }
    }

    if (params.operation === 'rename_preview') {
      if (!params.new_name || params.new_name.trim().length === 0) {
        return "Operation 'rename_preview' requires a non-empty 'new_name'.";
      }
    }

    return null;
  }

  protected createInvocation(
    params: LspToolParams,
    messageBus: MessageBus,
    toolName?: string,
    toolDisplayName?: string,
  ): ToolInvocation<LspToolParams, ToolResult> {
    return new LspToolInvocation(
      this.config,
      params,
      messageBus,
      toolName,
      toolDisplayName,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(LSP_DEFINITION, modelId);
  }
}
