/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type { Config } from '../config/config.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import type { ImpactReport } from '../impact/types.js';
import { getErrorMessage } from '../utils/errors.js';
import { validatePath } from '../utils/path-validator.js';
import { resolveActiveWorkspaceDir } from '../utils/pathCorrector.js';
import { resolveDefensiveToolPath, resolveToRealPath } from '../utils/paths.js';
import { IMPACT_ANALYSIS_DEFINITION } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import { ToolErrorType } from './tool-error.js';
import {
  IMPACT_ANALYSIS_DISPLAY_NAME,
  IMPACT_ANALYSIS_TOOL_NAME,
} from './tool-names.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ExecuteOptions,
  type ToolInvocation,
  type ToolResult,
} from './tools.js';

export type ImpactToolMode = 'file' | 'symbol' | 'diff' | 'explain' | 'status';

export interface ImpactAnalysisToolParams {
  mode: ImpactToolMode;
  target?: string;
  file_path?: string;
  explain_target?: string;
  staged?: boolean;
  base_ref?: string;
  target_ref?: string;
  max_depth?: number;
  max_results?: number;
  include_indirect?: boolean;
  refresh?: boolean;
}

const VALID_MODES = new Set<ImpactToolMode>([
  'file',
  'symbol',
  'diff',
  'explain',
  'status',
]);

export interface FormatImpactReportOptions {
  compact?: boolean;
  maxResults?: number;
}

function capSectionLimit(
  defaultLimit: number,
  options?: FormatImpactReportOptions,
): number {
  if (options?.maxResults !== undefined && options.maxResults > 0) {
    return options.compact
      ? Math.min(options.maxResults, 5)
      : options.maxResults;
  }
  return options?.compact ? Math.min(defaultLimit, 5) : defaultLimit;
}

function formatWorkspaceRelativePath(
  filePath: string,
  primaryRoot: string,
): string {
  if (!primaryRoot) {
    return filePath;
  }
  const normalizedRoot = primaryRoot.replace(/\\/g, '/');
  const normalizedFile = filePath.replace(/\\/g, '/');
  const relative = path.posix.relative(normalizedRoot, normalizedFile);
  if (
    !relative ||
    relative.startsWith('..') ||
    path.posix.isAbsolute(relative)
  ) {
    return filePath;
  }
  return relative;
}

function formatDependencyChains(
  dependencyPaths: ImpactReport['dependencyPaths'],
  limit: number,
): string[] {
  const formatted: string[] = [];
  const seenFileSequences = new Set<string>();
  for (const p of dependencyPaths) {
    const nonSelfHops = p.hops.filter((h) => h.fromFile !== h.toFile);
    const effectiveHops = nonSelfHops.length > 0 ? nonSelfHops : p.hops;
    const fileSequence =
      effectiveHops.length > 0
        ? effectiveHops.map((h) => `${h.fromFile}->${h.toFile}`).join('|')
        : p.targetFile;
    if (seenFileSequences.has(fileSequence)) {
      continue;
    }
    seenFileSequences.add(fileSequence);
    const chain = effectiveHops
      .map(
        (h) =>
          `${path.posix.basename(h.fromFile)} -[${h.edgeKind}]-> ${path.posix.basename(h.toFile)}`,
      )
      .join(' | ');
    formatted.push(chain || p.targetFile);
    if (formatted.length >= limit) {
      break;
    }
  }
  return formatted;
}

export function formatImpactReportMarkdown(
  report: ImpactReport,
  options?: FormatImpactReportOptions,
): string {
  const compact = options?.compact === true;
  const primaryRoot = report.workspaceIdentity.primaryRoot;
  const lines: string[] = [];
  lines.push(
    `## M31A Impact Report (${report.queryKind}) — Risk: ${report.riskAssessment.level.toUpperCase()} (${report.riskAssessment.score}/100)`,
  );
  lines.push(`- **Analysis ID:** ${report.analysisId}`);
  lines.push(`- **Workspace:** ${primaryRoot}`);
  lines.push(
    `- **Index Coverage:** ${report.analysisCoverage.indexedFiles} indexed (${report.analysisCoverage.supportedFiles} supported, ${report.analysisCoverage.unsupportedFiles} unsupported, ${report.analysisCoverage.skippedFiles} skipped)`,
  );
  lines.push(`- **Risk Explanation:** ${report.riskAssessment.explanation}`);

  if (report.targets.length > 0) {
    const limit = capSectionLimit(20, options);
    lines.push('');
    lines.push('### Targets');
    for (const t of report.targets.slice(0, limit)) {
      const displayPath = t.filePath
        ? formatWorkspaceRelativePath(t.filePath, primaryRoot)
        : undefined;
      lines.push(
        `- \`${t.kind}\`: ${t.identifier}${displayPath ? ` (${displayPath})` : ''}`,
      );
    }
  }

  if (report.resolvedSymbols.length > 0) {
    const limit = capSectionLimit(25, options);
    lines.push('');
    lines.push('### Resolved Symbols');
    for (const s of report.resolvedSymbols.slice(0, limit)) {
      const displayPath = formatWorkspaceRelativePath(s.filePath, primaryRoot);
      lines.push(
        `- \`${s.qualifiedName}\` (${s.kind}${s.exported ? ', exported' : ''}) — ${displayPath}:${s.location.startLine}`,
      );
    }
  }

  if (report.directlyAffectedFiles.length > 0) {
    const limit = capSectionLimit(30, options);
    lines.push('');
    lines.push(
      `### Directly Affected Files (${report.directlyAffectedFiles.length})`,
    );
    for (const f of report.directlyAffectedFiles.slice(0, limit)) {
      lines.push(
        `- \`${f.relativePath}\` [${f.resolutionStatus}/${f.provenance}] — ${f.reason}`,
      );
    }
  }

  if (!compact && report.indirectlyAffectedFiles.length > 0) {
    const limit = capSectionLimit(30, options);
    lines.push('');
    lines.push(
      `### Indirectly Affected Files (${report.indirectlyAffectedFiles.length})`,
    );
    for (const f of report.indirectlyAffectedFiles.slice(0, limit)) {
      lines.push(
        `- \`${f.relativePath}\` (depth ${f.distance}, ${f.resolutionStatus}) — ${f.reason}`,
      );
    }
  }

  if (report.affectedModules.length > 0) {
    const limit = capSectionLimit(20, options);
    lines.push('');
    lines.push(`### Affected Modules (${report.affectedModules.length})`);
    for (const m of report.affectedModules.slice(0, limit)) {
      lines.push(
        `- \`${m.name}\` (distance ${m.distance}, ${m.resolutionStatus})`,
      );
    }
  }

  if (report.affectedTests.length > 0) {
    const limit = capSectionLimit(25, options);
    lines.push('');
    lines.push(`### Affected Tests (${report.affectedTests.length})`);
    for (const t of report.affectedTests.slice(0, limit)) {
      lines.push(
        `- \`${t.relativePath}\` [${t.associationKind}${t.isHeuristic ? ', HEURISTIC' : ''}] — ${t.reason}`,
      );
    }
  }

  if (report.executionCoverage) {
    const fileLimit = capSectionLimit(20, options);
    const symbolLimit = capSectionLimit(20, options);
    lines.push('');
    lines.push('### Execution Coverage');
    const coverage = report.executionCoverage;
    if (!coverage.available) {
      lines.push('- LCOV report unavailable; coverage was not measured.');
    } else {
      if (
        coverage.totals.executableLines === 0 ||
        coverage.totals.coveragePercent === null
      ) {
        lines.push(
          '- No matching executable lines in LCOV report; coverage for affected targets was not measured.',
        );
      } else {
        lines.push(
          `- **Measured lines:** ${coverage.totals.coveredLines}/${coverage.totals.executableLines} (${coverage.totals.coveragePercent}%)`,
        );
      }
      for (const file of coverage.files.slice(0, fileLimit)) {
        const displayPath = formatWorkspaceRelativePath(
          file.filePath,
          primaryRoot,
        );
        lines.push(
          file.coveragePercent === null
            ? `- \`${displayPath}\`: not measured (0 executable lines in LCOV)`
            : `- \`${displayPath}\`: ${file.coveredLines}/${file.executableLines} lines (${file.coveragePercent}%)`,
        );
      }
      for (const symbol of coverage.symbols.slice(0, symbolLimit)) {
        lines.push(
          symbol.coveragePercent === null
            ? `- Symbol \`${symbol.qualifiedName}\`: not measured (no LCOV lines in range)`
            : `- Symbol \`${symbol.qualifiedName}\`: ${symbol.coveredLines}/${symbol.executableLines} lines (${symbol.coveragePercent}%)`,
        );
      }
    }
  }

  if (!compact && report.dependencyPaths.length > 0) {
    const chains = formatDependencyChains(
      report.dependencyPaths,
      capSectionLimit(10, options),
    );
    if (chains.length > 0) {
      lines.push('');
      lines.push(`### Dependency Chains (showing up to ${chains.length})`);
      for (const chain of chains) {
        lines.push(`- ${chain}`);
      }
    }
  }

  if (report.unresolvedReferences.length > 0) {
    const limit = capSectionLimit(20, options);
    lines.push('');
    lines.push(
      `### Unresolved / Unsupported (${report.unresolvedReferences.length})`,
    );
    for (const u of report.unresolvedReferences.slice(0, limit)) {
      const displaySource = formatWorkspaceRelativePath(
        u.sourceFile,
        primaryRoot,
      );
      lines.push(
        `- [${u.reason}] \`${u.specifierOrName}\` in ${displaySource}${u.location ? `:${u.location.startLine}` : ''} — ${u.detail}`,
      );
    }
  }

  if (report.ideDiagnostics && report.ideDiagnostics.length > 0) {
    const limit = capSectionLimit(15, options);
    lines.push('');
    lines.push(`### IDE Diagnostics (${report.ideDiagnostics.length})`);
    for (const d of report.ideDiagnostics.slice(0, limit)) {
      const displayPath = formatWorkspaceRelativePath(d.filePath, primaryRoot);
      lines.push(
        `- [${d.severity}] ${displayPath}:${d.line}:${d.character} — ${d.message}`,
      );
    }
  }

  if (report.knownLimitations.length > 0) {
    lines.push('');
    lines.push('### Known Limitations');
    for (const lim of report.knownLimitations) {
      lines.push(`- ${lim}`);
    }
  }

  return lines.join('\n');
}

class ImpactAnalysisInvocation extends BaseToolInvocation<
  ImpactAnalysisToolParams,
  ToolResult
> {
  constructor(
    private readonly config: Config,
    params: ImpactAnalysisToolParams,
    messageBus: MessageBus,
    toolName?: string,
    toolDisplayName?: string,
  ) {
    super(params, messageBus, toolName, toolDisplayName);
  }

  getDescription(): string {
    switch (this.params.mode) {
      case 'file':
        return `Analyze impact for file "${this.params.file_path ?? this.params.target}"`;
      case 'symbol':
        return `Analyze impact for symbol "${this.params.target}"`;
      case 'diff':
        return `Analyze impact of git diff${this.params.staged ? ' (staged)' : ''}`;
      case 'explain':
        return `Explain dependency from "${this.params.target}" to "${this.params.explain_target}"`;
      case 'status':
        return 'Inspect M31A Impact index status and coverage';
      default:
        return 'Run M31A Impact analysis';
    }
  }

  private resolveAndValidateWorkspacePath(rawPath: string): {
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

    // Impact analysis is intentionally scoped to indexed workspace roots. The
    // global read policy permits agents to inspect external context files, but
    // that must not expand the code-indexing boundary.
    if (!this.config.getWorkspaceContext().isPathWithinWorkspace(resolved)) {
      return {
        resolvedPath: resolved,
        accessError: 'Path not in workspace',
      };
    }

    return { resolvedPath: resolved, accessError: null };
  }

  async execute({ abortSignal }: ExecuteOptions): Promise<ToolResult> {
    try {
      const impactService = this.config.getImpactService();
      const refresh = this.params.refresh !== false;
      const maxDepth = this.params.max_depth;
      const maxResults = this.params.max_results;
      const includeIndirect = this.params.include_indirect ?? true;

      let report: ImpactReport;

      switch (this.params.mode) {
        case 'file': {
          const rawFile = this.params.file_path ?? this.params.target ?? '';
          const { resolvedPath, accessError } =
            this.resolveAndValidateWorkspacePath(rawFile);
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
          report = await impactService.analyzeFile({
            filePath: resolvedPath,
            maxDepth,
            maxResults,
            includeIndirect,
            refresh,
            signal: abortSignal,
          });
          break;
        }
        case 'symbol': {
          let fileFilter: string | undefined;
          if (this.params.file_path) {
            const { resolvedPath, accessError } =
              this.resolveAndValidateWorkspacePath(this.params.file_path);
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
            fileFilter = resolvedPath;
          }
          report = await impactService.analyzeSymbol({
            symbol: this.params.target ?? '',
            filePath: fileFilter,
            maxDepth,
            maxResults,
            includeIndirect,
            refresh,
            signal: abortSignal,
          });
          break;
        }
        case 'diff': {
          report = await impactService.analyzeDiff({
            staged: this.params.staged,
            baseRef: this.params.base_ref,
            targetRef: this.params.target_ref,
            repoRoot: this.config.getTargetDir(),
            maxDepth,
            maxResults,
            includeIndirect,
            refresh,
            signal: abortSignal,
          });
          break;
        }
        case 'explain': {
          report = await impactService.explainDependency({
            source: this.params.target ?? '',
            target: this.params.explain_target ?? '',
            maxDepth,
            refresh,
            signal: abortSignal,
          });
          break;
        }
        case 'status': {
          report = await impactService.getStatus({
            refresh,
            signal: abortSignal,
          });
          break;
        }
        default: {
          return {
            llmContent: `Unsupported mode "${String(this.params.mode)}".`,
            returnDisplay: 'Invalid impact mode.',
            error: {
              message: `Unsupported mode "${String(this.params.mode)}".`,
              type: ToolErrorType.INVALID_TOOL_PARAMS,
            },
          };
        }
      }

      const markdown = formatImpactReportMarkdown(report);
      const summary = `${report.queryKind} impact: ${report.directlyAffectedFiles.length} direct, ${report.indirectlyAffectedFiles.length} indirect, ${report.affectedTests.length} test(s), risk ${report.riskAssessment.level} (${report.riskAssessment.score}/100).`;

      return {
        llmContent: `${markdown}\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\``,
        returnDisplay: summary,
      };
    } catch (error) {
      const msg = getErrorMessage(error);
      return {
        llmContent: `Impact analysis failed: ${msg}`,
        returnDisplay: `Impact analysis error: ${msg}`,
        error: {
          message: msg,
          type: ToolErrorType.EXECUTION_FAILED,
        },
      };
    }
  }
}

/**
 * Read-only model-facing tool exposing M31A Impact code intelligence and blast-radius queries.
 */
export class ImpactAnalysisTool extends BaseDeclarativeTool<
  ImpactAnalysisToolParams,
  ToolResult
> {
  static readonly Name = IMPACT_ANALYSIS_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      ImpactAnalysisTool.Name,
      IMPACT_ANALYSIS_DISPLAY_NAME,
      IMPACT_ANALYSIS_DEFINITION.base.description ??
        'Analyze static code impact and dependencies.',
      Kind.Search,
      IMPACT_ANALYSIS_DEFINITION.base.parametersJsonSchema,
      messageBus,
      true,
      false,
    );
  }

  protected override validateToolParamValues(
    params: ImpactAnalysisToolParams,
  ): string | null {
    if (!VALID_MODES.has(params.mode)) {
      return `Invalid mode "${String(params.mode)}". Expected one of: file, symbol, diff, explain, status.`;
    }
    if (params.mode === 'file' && !params.file_path && !params.target) {
      return "mode='file' requires 'file_path' or 'target'.";
    }
    if (
      params.mode === 'symbol' &&
      (!params.target || params.target.trim().length === 0)
    ) {
      return "mode='symbol' requires a non-empty 'target' symbol name.";
    }
    if (
      params.mode === 'explain' &&
      (!params.target || !params.explain_target)
    ) {
      return "mode='explain' requires both 'target' (source) and 'explain_target' (destination).";
    }
    if (params.staged && (params.base_ref || params.target_ref)) {
      return "Parameter 'staged' cannot be combined with 'base_ref' or 'target_ref'.";
    }
    if (params.base_ref && params.base_ref.startsWith('-')) {
      return "Parameter 'base_ref' must not start with '-'.";
    }
    if (params.target_ref && params.target_ref.startsWith('-')) {
      return "Parameter 'target_ref' must not start with '-'.";
    }
    if (
      params.max_depth !== undefined &&
      (!Number.isInteger(params.max_depth) ||
        params.max_depth < 1 ||
        params.max_depth > 25)
    ) {
      return "Parameter 'max_depth' must be an integer between 1 and 25.";
    }
    if (
      params.max_results !== undefined &&
      (!Number.isInteger(params.max_results) ||
        params.max_results < 1 ||
        params.max_results > 500)
    ) {
      return "Parameter 'max_results' must be an integer between 1 and 500.";
    }
    return null;
  }

  protected createInvocation(
    params: ImpactAnalysisToolParams,
    messageBus: MessageBus,
    toolName?: string,
    toolDisplayName?: string,
  ): ToolInvocation<ImpactAnalysisToolParams, ToolResult> {
    return new ImpactAnalysisInvocation(
      this.config,
      params,
      messageBus,
      toolName,
      toolDisplayName,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(IMPACT_ANALYSIS_DEFINITION, modelId);
  }
}
