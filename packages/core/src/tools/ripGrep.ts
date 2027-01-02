import type { MessageBus } from '../confirmation-bus/message-bus.js';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  createUnsupportedCapabilityError,
  getFileSystemCapabilities,
  StandardFileSystemService,
} from '../services/fileSystemService.js';
import { canExecuteCliSearchOnBackend } from './tool-capabilities.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ToolInvocation,
  type ToolResult,
  type ExecuteOptions,
  type GrepSearchDiagnostics,
  type GrepSearchOutcome,
} from './tools.js';
import { ToolErrorType } from './tool-error.js';
import {
  resolveToRealPath,
  shortenPath,
  makeRelative,
  isTrustedSystemPath,
} from '../utils/paths.js';
import { getErrorMessage, isNodeError } from '../utils/errors.js';
import type { Config } from '../config/config.js';
import { fileExists } from '../utils/fileUtils.js';
import { GREP_TOOL_NAME } from './tool-names.js';
import { debugLogger } from '../utils/debugLogger.js';
import {
  FileExclusions,
  COMMON_DIRECTORY_EXCLUDES,
} from '../utils/ignorePatterns.js';
import { FileDiscoveryService } from '../services/fileDiscoveryService.js';
import { execStreaming, resolveExecutable } from '../utils/shell-utils.js';
import {
  DEFAULT_TOTAL_MAX_MATCHES,
  DEFAULT_SEARCH_TIMEOUT_MS,
} from './constants.js';
import { RIP_GREP_DEFINITION } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import {
  type GrepMatch,
  containsAllMatchIdentities,
  createRipgrepParseStats,
  formatGrepResults,
  getGrepMatchIdentity,
  mergeEnrichedMatches,
  normalizePathForComparison,
  parseRipgrepJsonLine,
  type RipgrepParseStats,
} from './grep-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function mergeParseStats(
  target: RipgrepParseStats,
  source: RipgrepParseStats,
): void {
  target.rawLines += source.rawLines;
  target.matchEvents += source.matchEvents;
  target.contextEvents += source.contextEvents;
  target.parsedMatches += source.parsedMatches;
  target.droppedMalformedJson += source.droppedMalformedJson;
  target.droppedUndecodable += source.droppedUndecodable;
  target.droppedOutsideBasePath += source.droppedOutsideBasePath;
  target.ignoredNonMatchEvents += source.ignoredNonMatchEvents;
  target.excludedByPattern += source.excludedByPattern;
}

/**
 * Resolves the path to the ripgrep binary, either bundled or system-level.
 * Validates system binaries against trusted directories to prevent RCE.
 */
export async function resolveRipgrepPath(): Promise<string | null> {
  try {
    const platform = os.platform();
    const arch = os.arch();

    // Map to the correct bundled binary
    const binName = `rg-${platform}-${arch}${platform === 'win32' ? '.exe' : ''}`;

    const candidatePaths = [
      // 1. SEA runtime layout (Flattened): everything is in the root dir
      path.resolve(__dirname, binName),
      // 2. SEA runtime layout (Subdirectory): bundled into a vendor/ripgrep dir
      path.resolve(__dirname, 'vendor/ripgrep', binName),
      // 3. Dev/Dist layout (Actual): dist/src/tools/ripGrep.js -> packages/core/vendor/ripgrep
      path.resolve(__dirname, '../../../vendor/ripgrep', binName),
      // 4. Dev/Dist layout (Assumed/Bundled): dist/tools/ripGrep.js -> packages/core/vendor/ripgrep
      path.resolve(__dirname, '../../vendor/ripgrep', binName),
    ];

    for (const candidate of candidatePaths) {
      if (await fileExists(candidate)) {
        return candidate;
      }
    }

    // 3. Fallback: check system PATH
    const systemRg = resolveExecutable('rg');
    if (systemRg) {
      // Security: Validate the system executable to prevent Search Path Interruption.
      const realPath = resolveToRealPath(systemRg);

      if (isTrustedSystemPath(realPath)) {
        // Return absolute path to prevent re-resolution risk.
        return realPath;
      }
    }

    return null;
  } catch (error: unknown) {
    debugLogger.error('Error resolving ripgrep path:', error);
    return null;
  }
}

/**
 * Parameters for the GrepTool
 */
export interface RipGrepToolParams {
  /**
   * The regular expression pattern to search for in file contents
   */
  pattern: string;

  /**
   * The directory to search in (optional, defaults to current directory relative to root)
   */
  dir_path?: string;

  /**
   * File pattern to include in the search (e.g. "*.js", "*.{ts,tsx}")
   */
  include_pattern?: string;

  /**
   * Optional: A regular expression pattern to exclude from the search results.
   */
  exclude_pattern?: string;

  /**
   * Optional: If true, only the file paths of the matches will be returned.
   */
  names_only?: boolean;

  /**
   * If true, searches case-sensitively. Defaults to false.
   */
  case_sensitive?: boolean;

  /**
   * If true, treats pattern as a literal string. Defaults to false.
   */
  fixed_strings?: boolean;

  /**
   * Show num lines of context around each match.
   */
  context?: number;

  /**
   * Show num lines after each match.
   */
  after?: number;

  /**
   * Show num lines before each match.
   */
  before?: number;

  /**
   * If true, does not respect .gitignore or default ignores (like build/dist).
   */
  no_ignore?: boolean;

  /**
   * Optional: Maximum number of matches to return per file. Use this to prevent being overwhelmed by repetitive matches in large files.
   */
  max_matches_per_file?: number;

  /**
   * Optional: Maximum number of total matches to return. Use this to limit the overall size of the response. Defaults to 100 if omitted.
   */
  total_max_matches?: number;
}

class GrepToolInvocation extends BaseToolInvocation<
  RipGrepToolParams,
  ToolResult
> {
  constructor(
    private readonly config: Config,
    private readonly fileDiscoveryService: FileDiscoveryService,
    params: RipGrepToolParams,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
  ) {
    super(params, messageBus, _toolName, _toolDisplayName);
  }

  async execute({ abortSignal: signal }: ExecuteOptions): Promise<ToolResult> {
    try {
      // Default to '.' if path is explicitly undefined/null.
      // This forces CWD search instead of 'all workspaces' search by default.
      // NOTE: this intentionally differs from legacy GrepTool, which searches
      // all workspace directories when dir_path is omitted. The ripgrep
      // default (target dir only) is the tested contract for the primary
      // SearchText backend; callers needing other workspaces pass dir_path
      // explicitly, which is validated against the workspace below.
      const pathParam = this.params.dir_path || '.';
      const fsService = this.config.getFileSystemService();
      const rawDir = path.resolve(this.config.getTargetDir(), pathParam);
      const dirCaps = getFileSystemCapabilities(fsService, rawDir);

      let searchDirAbs: string;
      try {
        searchDirAbs =
          dirCaps.realpath && typeof fsService.resolveRealPath === 'function'
            ? await fsService.resolveRealPath(rawDir)
            : rawDir;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          llmContent: errMsg,
          returnDisplay: 'Error: Path resolution failed.',
          error: {
            message: errMsg,
            type: ToolErrorType.PATH_NOT_IN_WORKSPACE,
          },
        };
      }
      const validationError = this.config.validatePathAccess(
        searchDirAbs,
        'read',
      );
      if (validationError) {
        return {
          llmContent: validationError,
          returnDisplay: 'Error: Path not in workspace.',
          error: {
            message: validationError,
            type: ToolErrorType.PATH_NOT_IN_WORKSPACE,
          },
        };
      }

      if (!canExecuteCliSearchOnBackend(this.config, fsService, searchDirAbs)) {
        const err = createUnsupportedCapabilityError('execute', searchDirAbs);
        return {
          llmContent: err.message,
          returnDisplay:
            'Error: Filesystem backend does not support ripgrep execution.',
          error: {
            message: err.message,
            type: ToolErrorType.UNSUPPORTED_BACKEND_CAPABILITY,
          },
        };
      }

      // Check existence and type asynchronously when supported by the backend
      if (dirCaps.stat && typeof fsService.stat === 'function') {
        try {
          const stats = await fsService.stat(searchDirAbs);
          if (!stats.isDirectory && !stats.isFile) {
            const msg = `Path is not a valid directory or file: ${searchDirAbs}`;
            return {
              llmContent: msg,
              returnDisplay: 'Error: Path is not a valid directory or file.',
              error: {
                message: msg,
                type: ToolErrorType.INVALID_TOOL_PARAMS,
              },
            };
          }
        } catch (error: unknown) {
          if (isNodeError(error) && error.code === 'ENOENT') {
            return {
              llmContent: `Path does not exist: ${searchDirAbs}`,
              returnDisplay: 'Error: Path does not exist.',
              error: {
                message: `Path does not exist: ${searchDirAbs}`,
                type: ToolErrorType.FILE_NOT_FOUND,
              },
            };
          }
          const msg = `Failed to access path stats for ${searchDirAbs}: ${getErrorMessage(error)}`;
          return {
            llmContent: msg,
            returnDisplay: 'Error: Failed to access path.',
            error: {
              message: msg,
              type: ToolErrorType.EXECUTION_FAILED,
            },
          };
        }
      }

      const searchDirDisplay = pathParam;

      const totalMaxMatches =
        this.params.total_max_matches ?? DEFAULT_TOTAL_MAX_MATCHES;
      if (this.config.getDebugMode()) {
        debugLogger.log(`[GrepTool] Total result limit: ${totalMaxMatches}`);
      }

      // Create a timeout controller to prevent indefinitely hanging searches
      const timeoutController = new AbortController();
      const configTimeout = this.config.getFileFilteringOptions().searchTimeout;
      // If configTimeout is less than standard default, it might be too short for grep.
      // We check if it's greater or if we should use DEFAULT_SEARCH_TIMEOUT_MS as a fallback.
      // Let's assume the user can set it higher if they want. Using it directly if it exists, otherwise fallback.
      const timeoutMs =
        configTimeout && configTimeout > DEFAULT_SEARCH_TIMEOUT_MS
          ? configTimeout
          : DEFAULT_SEARCH_TIMEOUT_MS;
      const timeoutId = setTimeout(() => {
        timeoutController.abort();
      }, timeoutMs);

      // Link the passed signal to our timeout controller
      const onAbort = () => timeoutController.abort();
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      let allMatches: GrepMatch[];
      let effectiveContext: number | undefined;
      const diagnostics: GrepSearchDiagnostics = { backend: 'ripgrep' };
      const aggregateStats = createRipgrepParseStats();
      let enrichmentIncomplete = false;
      let cancelled = false;
      const timeoutError = () =>
        new Error(
          `Operation timed out after ${timeoutMs}ms. In large repositories, consider narrowing your search scope by specifying a 'dir_path' or an 'include_pattern'.`,
        );
      try {
        const initial = await this.performRipgrepSearch({
          pattern: this.params.pattern,
          path: searchDirAbs,
          include_pattern: this.params.include_pattern,
          exclude_pattern: this.params.exclude_pattern,
          case_sensitive: this.params.case_sensitive,
          fixed_strings: this.params.fixed_strings,
          context: this.params.context,
          after: this.params.after,
          before: this.params.before,
          no_ignore: this.params.no_ignore,
          maxMatches: totalMaxMatches,
          max_matches_per_file: this.params.max_matches_per_file,
          signal: timeoutController.signal,
        });
        allMatches = initial.matches;
        mergeParseStats(aggregateStats, initial.stats);

        // execStreaming treats aborts as a silent early return; surface a
        // cancellation/timeout during the authoritative first pass as an
        // error instead of conflating it with a genuine zero-match result.
        if (timeoutController.signal.aborted) {
          if (signal.aborted) {
            cancelled = true;
            const abortError = new Error('Search cancelled by user.');
            abortError.name = 'AbortError';
            throw abortError;
          }
          throw timeoutError();
        }

        const nonContextCount = (ms: GrepMatch[]) =>
          ms.filter((m) => !m.isContext).length;
        diagnostics.matchesBeforeFilter = nonContextCount(allMatches);
        diagnostics.initialMatchCount = diagnostics.matchesBeforeFilter;

        if (!this.params.no_ignore) {
          const getMatchAbsPath = (m: GrepMatch) =>
            m.absolutePath || path.resolve(searchDirAbs, m.filePath);
          // Keep original path representations for filesystem operations;
          // normalized forms are used only as comparison keys.
          const uniqueByKey = new Map<string, string>();
          for (const m of allMatches) {
            const abs = getMatchAbsPath(m);
            uniqueByKey.set(normalizePathForComparison(abs), abs);
          }
          const uniqueFiles = Array.from(uniqueByKey.values());
          const allowedFiles =
            this.fileDiscoveryService.filterFiles(uniqueFiles);
          // Compare on normalized identity, not raw strings, so a path
          // representation difference cannot silently discard valid matches.
          const allowedSet = new Set(
            allowedFiles.map(normalizePathForComparison),
          );
          diagnostics.candidateFiles = uniqueFiles.length;
          diagnostics.acceptedFiles = allowedFiles.length;
          diagnostics.rejectedFiles = uniqueFiles.length - allowedFiles.length;
          allMatches = allMatches.filter((m) =>
            allowedSet.has(normalizePathForComparison(getMatchAbsPath(m))),
          );
        }
        diagnostics.matchesAfterFilter = nonContextCount(allMatches);

        const matchCount = nonContextCount(allMatches);
        const enriched = await this.enrichWithRipgrepAutoContext(
          allMatches,
          matchCount,
          totalMaxMatches,
          searchDirAbs,
          timeoutController.signal,
        );
        // Enrichment is best-effort presentation only: the helper guarantees
        // first-pass matches survive (see mergeEnrichedMatches), and reports
        // incompleteness instead of throwing it over confirmed results.
        allMatches = enriched.matches;
        effectiveContext = enriched.effectiveContext;
        enrichmentIncomplete = enriched.incomplete;
        diagnostics.enrichmentRan = enriched.ran;
        diagnostics.enrichmentIncomplete = enriched.incomplete;
        diagnostics.enrichedMatchCount = enriched.enrichedMatchCount;
        if (enriched.cancelled) {
          cancelled = true;
        }
        if (enriched.stats) {
          mergeParseStats(aggregateStats, enriched.stats);
        }
      } catch (error) {
        if (timeoutController.signal.aborted && !signal.aborted) {
          throw timeoutError();
        }
        throw error;
      } finally {
        clearTimeout(timeoutId);
        signal.removeEventListener('abort', onAbort);
      }

      diagnostics.rawMatchEvents =
        aggregateStats.matchEvents + aggregateStats.contextEvents;
      diagnostics.parsedMatches = aggregateStats.parsedMatches;
      diagnostics.droppedMalformedJson = aggregateStats.droppedMalformedJson;
      diagnostics.droppedUndecodable = aggregateStats.droppedUndecodable;
      diagnostics.droppedOutsideBasePath =
        aggregateStats.droppedOutsideBasePath;
      diagnostics.finalMatchCount = allMatches.filter(
        (m) => !m.isContext,
      ).length;
      if (cancelled) {
        diagnostics.cancelled = true;
      }
      debugLogger.debug(
        `[GrepTool] search diagnostics: ${JSON.stringify(diagnostics)}`,
      );

      const droppedParseEvents =
        aggregateStats.droppedMalformedJson + aggregateStats.droppedUndecodable;
      let outcome: GrepSearchOutcome;
      if (allMatches.some((m) => !m.isContext)) {
        if (enrichmentIncomplete) {
          outcome = 'enrichment_incomplete';
        } else if (droppedParseEvents > 0) {
          outcome = 'parse_incomplete';
        } else if ((diagnostics.rejectedFiles ?? 0) > 0) {
          outcome = 'partial_results';
        } else {
          outcome = 'matches_found';
        }
      } else if (
        (diagnostics.matchesBeforeFilter ?? 0) > 0 &&
        (diagnostics.matchesAfterFilter ?? 0) === 0
      ) {
        outcome = 'matches_filtered';
      } else if (droppedParseEvents > 0) {
        outcome = 'parse_incomplete';
      } else if (enrichmentIncomplete) {
        outcome = 'enrichment_incomplete';
      } else {
        outcome = 'no_matches';
      }

      const searchLocationDescription = `in path "${searchDirDisplay}"`;

      const result = await formatGrepResults(
        allMatches,
        effectiveContext !== undefined
          ? { ...this.params, context: effectiveContext }
          : this.params,
        searchLocationDescription,
        totalMaxMatches,
        fsService,
        { outcome, diagnostics },
      );
      return {
        ...result,
        display: {
          name: this._toolDisplayName,
          description: this.getDescription(),
          resultSummary: result.returnDisplay.summary,
          result: {
            type: 'text',
            text: result.llmContent.split('\n---\n').slice(1).join('\n---\n'),
          },
        },
      };
    } catch (error) {
      debugLogger.warn(`Error during GrepLogic execution: ${error}`);
      const errorMessage = getErrorMessage(error);
      return {
        llmContent: `Error during grep search operation: ${errorMessage}`,
        returnDisplay: `Error: ${errorMessage}`,
        error: {
          message: errorMessage,
          type: ToolErrorType.EXECUTION_FAILED,
        },
      };
    }
  }

  /**
   * Best-effort second ripgrep pass that adds surrounding context lines.
   *
   * INVARIANT: the first-pass result set is authoritative. This helper must
   * never erase a confirmed match -- an empty, failed, malformed, partial,
   * or cancelled enrichment pass falls back to (or merges over) the initial
   * matches and reports `incomplete` instead of throwing over them.
   * Explicit user context options bypass this helper entirely, preserving
   * their existing semantics.
   */
  private async enrichWithRipgrepAutoContext(
    allMatches: GrepMatch[],
    matchCount: number,
    totalMaxMatches: number,
    searchDirAbs: string,
    signal: AbortSignal,
  ): Promise<{
    matches: GrepMatch[];
    effectiveContext?: number;
    ran: boolean;
    incomplete: boolean;
    cancelled: boolean;
    enrichedMatchCount?: number;
    stats?: RipgrepParseStats;
  }> {
    const notRan = {
      matches: allMatches,
      ran: false,
      incomplete: false,
      cancelled: false,
    };
    if (!(
      matchCount >= 1 &&
      matchCount <= 3 &&
      !this.params.names_only &&
      this.params.context === undefined &&
      this.params.before === undefined &&
      this.params.after === undefined
    )) {
      return notRan;
    }

    const contextLines = matchCount === 1 ? 50 : 15;
    // Dedupe by normalized identity but pass original paths to ripgrep.
    const uniqueByKey = new Map<string, string>();
    for (const m of allMatches) {
      if (m.isContext) continue;
      const abs = m.absolutePath || path.resolve(searchDirAbs, m.filePath);
      uniqueByKey.set(normalizePathForComparison(abs), abs);
    }
    const uniqueFiles = Array.from(uniqueByKey.values());

    try {
      const enrichedResult = await this.performRipgrepSearch({
        pattern: this.params.pattern,
        path: uniqueFiles,
        basePath: searchDirAbs,
        include_pattern: this.params.include_pattern,
        exclude_pattern: this.params.exclude_pattern,
        case_sensitive: this.params.case_sensitive,
        fixed_strings: this.params.fixed_strings,
        context: contextLines,
        no_ignore: this.params.no_ignore,
        maxMatches: totalMaxMatches,
        max_matches_per_file: this.params.max_matches_per_file,
        signal,
      });
      let enrichedMatches = enrichedResult.matches;

      if (!this.params.no_ignore) {
        const allowedFiles = this.fileDiscoveryService.filterFiles(uniqueFiles);
        const allowedSet = new Set(
          allowedFiles.map(normalizePathForComparison),
        );
        enrichedMatches = enrichedMatches.filter((m) =>
          allowedSet.has(normalizePathForComparison(m.absolutePath)),
        );
      }

      const cancelledDuringEnrichment = signal.aborted;
      // Count unique enrichment-pass match identities, not raw events:
      // duplicates in enrichment output are one match.
      const enrichedMatchCount = new Set(
        enrichedMatches.filter((m) => !m.isContext).map(getGrepMatchIdentity),
      ).size;
      if (enrichedMatches.length === 0) {
        // Empty enrichment must not replace confirmed first-pass matches.
        return {
          matches: allMatches,
          ran: true,
          incomplete: true,
          cancelled: cancelledDuringEnrichment,
          enrichedMatchCount,
          stats: enrichedResult.stats,
        };
      }

      const merged = mergeEnrichedMatches(allMatches, enrichedMatches);
      // Completeness is identity-based: the merge preserves every
      // authoritative match, so comparing merged vs initial counts can
      // never detect a missing enrichment match. Incomplete iff any
      // first-pass match identity is absent from the enrichment pass.
      const missingFromEnrichment = !containsAllMatchIdentities(
        allMatches,
        enrichedMatches,
      );
      return {
        matches: merged,
        effectiveContext: contextLines,
        ran: true,
        incomplete: cancelledDuringEnrichment || missingFromEnrichment,
        cancelled: cancelledDuringEnrichment,
        enrichedMatchCount,
        stats: enrichedResult.stats,
      };
    } catch (error) {
      debugLogger.debug(
        `GrepLogic: auto-context enrichment failed, keeping first-pass matches: ${getErrorMessage(error)}`,
      );
      return {
        matches: allMatches,
        ran: true,
        incomplete: true,
        cancelled: signal.aborted,
        stats: undefined,
      };
    }
  }

  private async performRipgrepSearch(options: {
    pattern: string;
    path: string | string[];
    basePath?: string;
    include_pattern?: string;
    exclude_pattern?: string;
    case_sensitive?: boolean;
    fixed_strings?: boolean;
    context?: number;
    after?: number;
    before?: number;
    no_ignore?: boolean;
    maxMatches: number;
    max_matches_per_file?: number;
    signal: AbortSignal;
  }): Promise<{ matches: GrepMatch[]; stats: RipgrepParseStats }> {
    const {
      pattern,
      path,
      basePath,
      include_pattern,
      exclude_pattern,
      case_sensitive,
      fixed_strings,
      context,
      after,
      before,
      no_ignore,
      maxMatches,
      max_matches_per_file,
    } = options;

    const searchPaths = Array.isArray(path) ? path : [path];

    const rgArgs = ['--json'];

    if (!case_sensitive) {
      rgArgs.push('--ignore-case');
    }

    if (fixed_strings) {
      rgArgs.push('--fixed-strings');
    }

    rgArgs.push('--regexp', pattern);

    if (context) {
      rgArgs.push('--context', context.toString());
    }
    if (after) {
      rgArgs.push('--after-context', after.toString());
    }
    if (before) {
      rgArgs.push('--before-context', before.toString());
    }
    if (no_ignore) {
      rgArgs.push('--no-ignore');
    }

    if (max_matches_per_file) {
      rgArgs.push('--max-count', max_matches_per_file.toString());
    }

    if (include_pattern) {
      rgArgs.push('--glob', include_pattern);
    }

    if (!no_ignore) {
      if (!this.config.getFileFilteringRespectGitIgnore()) {
        rgArgs.push('--no-ignore-vcs', '--no-ignore-exclude');
      }

      const fileExclusions = new FileExclusions(this.config);
      const excludes = fileExclusions.getGlobExcludes([
        ...COMMON_DIRECTORY_EXCLUDES,
        '*.log',
        '*.tmp',
      ]);
      excludes.forEach((exclude) => {
        rgArgs.push('--glob', `!${exclude}`);
      });

      // Add .m31aignore and custom ignore files support (if provided/mandated)
      // (ripgrep natively handles .gitignore)
      const m31aIgnorePaths = this.fileDiscoveryService.getIgnoreFilePaths();
      for (const ignorePath of m31aIgnorePaths) {
        rgArgs.push('--ignore-file', ignorePath);
      }
    }

    rgArgs.push('--threads', '4');
    rgArgs.push(...searchPaths);

    const results: GrepMatch[] = [];
    const stats = createRipgrepParseStats();
    try {
      const rgPath = await this.config.getRipgrepPath();
      if (!rgPath) {
        throw new Error('Cannot find bundled ripgrep binary.');
      }
      let stderrOutput = '';
      const MAX_CAPTURED_STDERR_CHARS = 2048;
      const generator = execStreaming(rgPath, rgArgs, {
        signal: options.signal,
        allowedExitCodes: [0, 1],
        sandboxManager: this.config.sandboxManager,
        onStderr: (chunk: string) => {
          if (stderrOutput.length < MAX_CAPTURED_STDERR_CHARS) {
            stderrOutput += chunk.slice(
              0,
              MAX_CAPTURED_STDERR_CHARS - stderrOutput.length,
            );
          }
        },
      });

      let matchesFound = 0;
      let excludeRegex: RegExp | null = null;
      if (exclude_pattern) {
        excludeRegex = new RegExp(exclude_pattern, case_sensitive ? '' : 'i');
      }

      const parseBasePath = basePath || searchPaths[0];

      for await (const line of generator) {
        const match = parseRipgrepJsonLine(line, parseBasePath, stats);
        if (match) {
          if (excludeRegex && excludeRegex.test(match.line)) {
            stats.excludedByPattern++;
            continue;
          }

          results.push(match);
          if (!match.isContext) {
            matchesFound++;
          }
          if (matchesFound >= maxMatches) {
            break;
          }
        }
      }

      // bwrap exits with code 1 when execvp fails (e.g. missing binary inside
      // sandbox), which allowedExitCodes: [0, 1] would otherwise mistake for a
      // genuine zero-match ripgrep run.
      if (matchesFound === 0 && /^\s*bwrap:\s/m.test(stderrOutput)) {
        throw new Error(
          `ripgrep sandbox execution failed: ${stderrOutput.trim()}`,
        );
      }

      return { matches: results, stats };
    } catch (error: unknown) {
      debugLogger.debug(`GrepLogic: ripgrep failed: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  /**
   * Gets a description of the grep operation
   * @param params Parameters for the grep operation
   * @returns A string describing the grep
   */
  getDescription(): string {
    let description = `'${this.params.pattern}'`;
    if (this.params.include_pattern) {
      description += ` in ${this.params.include_pattern}`;
    }
    const pathParam = this.params.dir_path || '.';
    const resolvedPath = path.resolve(this.config.getTargetDir(), pathParam);
    if (resolvedPath === this.config.getTargetDir() || pathParam === '.') {
      description += ` within ./`;
    } else {
      const relativePath = makeRelative(
        resolvedPath,
        this.config.getTargetDir(),
      );
      description += ` within ${shortenPath(relativePath)}`;
    }
    return description;
  }
}

/**
 * Implementation of the Grep tool logic (moved from CLI)
 */
export class RipGrepTool extends BaseDeclarativeTool<
  RipGrepToolParams,
  ToolResult
> {
  static readonly Name = GREP_TOOL_NAME;
  private readonly fileDiscoveryService: FileDiscoveryService;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      RipGrepTool.Name,
      'SearchText',
      RIP_GREP_DEFINITION.base.description!,
      Kind.Search,
      RIP_GREP_DEFINITION.base.parametersJsonSchema,
      messageBus,
      true, // isOutputMarkdown
      false, // canUpdateOutput
    );
    let targetDir = config.getTargetDir();
    try {
      targetDir = resolveToRealPath(targetDir);
    } catch {
      // Ignore and use raw targetDir
    }
    this.fileDiscoveryService = new FileDiscoveryService(
      targetDir,
      config.getFileFilteringOptions(),
    );
  }

  /**
   * Validates the parameters for the tool
   * @param params Parameters to validate
   * @returns An error message string if invalid, null otherwise
   */
  protected override validateToolParamValues(
    params: RipGrepToolParams,
  ): string | null {
    if (!params.fixed_strings) {
      try {
        new RegExp(params.pattern);
      } catch (error) {
        return `Invalid regular expression pattern provided: ${params.pattern}. Error: ${getErrorMessage(error)}`;
      }
    }

    if (params.exclude_pattern) {
      try {
        new RegExp(params.exclude_pattern);
      } catch (error) {
        return `Invalid exclude regular expression pattern provided: ${params.exclude_pattern}. Error: ${getErrorMessage(error)}`;
      }
    }

    if (
      params.max_matches_per_file !== undefined &&
      params.max_matches_per_file < 1
    ) {
      return 'max_matches_per_file must be at least 1.';
    }

    if (
      params.total_max_matches !== undefined &&
      params.total_max_matches < 1
    ) {
      return 'total_max_matches must be at least 1.';
    }

    // Only validate path if one is provided
    if (params.dir_path) {
      const rawDir = path.resolve(this.config.getTargetDir(), params.dir_path);
      const fsService = this.config.getFileSystemService();
      let resolvedPath = rawDir;
      if (fsService instanceof StandardFileSystemService) {
        try {
          resolvedPath = resolveToRealPath(rawDir);
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
      }
      const validationError = this.config.validatePathAccess(
        resolvedPath,
        'read',
      );
      if (validationError) {
        return validationError;
      }

      // Preserve synchronous existence/type validation for the local host backend
      if (fsService instanceof StandardFileSystemService) {
        try {
          const stats = fsService.statSync(resolvedPath);
          if (!stats.isDirectory && !stats.isFile) {
            return `Path is not a valid directory or file: ${resolvedPath}`;
          }
        } catch (error: unknown) {
          if (isNodeError(error) && error.code === 'ENOENT') {
            return `Path does not exist: ${resolvedPath}`;
          }
          return `Failed to access path stats for ${resolvedPath}: ${getErrorMessage(error)}`;
        }
      }
    }

    return null; // Parameters are valid
  }

  protected createInvocation(
    params: RipGrepToolParams,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
  ): ToolInvocation<RipGrepToolParams, ToolResult> {
    return new GrepToolInvocation(
      this.config,
      this.fileDiscoveryService,
      params,
      messageBus ?? this.messageBus,
      _toolName,
      _toolDisplayName,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(RIP_GREP_DEFINITION, modelId);
  }
}
