import type { MessageBus } from '../confirmation-bus/message-bus.js';
import path from 'node:path';
import { escape } from 'glob';
import {
  createUnsupportedCapabilityError,
  getFileSystemCapabilities,
  isUnsupportedCapabilityError,
  StandardFileSystemService,
} from '../services/fileSystemService.js';
import { DEFAULT_MAX_GLOB_RESULTS } from '../sandbox/utils/sandboxGlob.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ToolInvocation,
  type ToolResult,
  type PolicyUpdateOptions,
  type ToolConfirmationOutcome,
  type ExecuteOptions,
} from './tools.js';
import {
  shortenPath,
  makeRelative,
  resolveToRealPath,
  toPathKey,
} from '../utils/paths.js';
import { type Config } from '../config/config.js';
import { DEFAULT_FILE_FILTERING_OPTIONS } from '../config/constants.js';
import { ToolErrorType } from './tool-error.js';
import { GLOB_TOOL_NAME, GLOB_DISPLAY_NAME } from './tool-names.js';
import { buildPatternArgsPattern } from '../policy/utils.js';
import { getErrorMessage } from '../utils/errors.js';
import { debugLogger } from '../utils/debugLogger.js';
import { GLOB_DEFINITION } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';

// Subset of 'Path' interface provided by 'glob' that we can implement for testing
export interface GlobPath {
  fullpath(): string;
  mtimeMs?: number;
}

/**
 * Sorts file entries based on recency and then alphabetically.
 * Recent files (modified within recencyThresholdMs) are listed first, newest to oldest.
 * Older files are listed after recent ones, sorted alphabetically by path.
 */
export function sortFileEntries(
  entries: GlobPath[],
  nowTimestamp: number,
  recencyThresholdMs: number,
): GlobPath[] {
  const sortedEntries = [...entries];
  sortedEntries.sort((a, b) => {
    const mtimeA = a.mtimeMs ?? 0;
    const mtimeB = b.mtimeMs ?? 0;
    const aIsRecent = nowTimestamp - mtimeA < recencyThresholdMs;
    const bIsRecent = nowTimestamp - mtimeB < recencyThresholdMs;

    if (aIsRecent && bIsRecent) {
      return mtimeB - mtimeA;
    } else if (aIsRecent) {
      return -1;
    } else if (bIsRecent) {
      return 1;
    } else {
      return a.fullpath().localeCompare(b.fullpath());
    }
  });
  return sortedEntries;
}

/**
 * Parameters for the GlobTool
 */
export interface GlobToolParams {
  /**
   * The glob pattern to match files against
   */
  pattern: string;

  /**
   * The directory to search in (optional, defaults to current directory)
   */
  dir_path?: string;

  /**
   * Whether the search should be case-sensitive (optional, defaults to false)
   */
  case_sensitive?: boolean;

  /**
   * Whether to respect .gitignore patterns (optional, defaults to true)
   */
  respect_git_ignore?: boolean;

  /**
   * Whether to respect .m31aignore patterns (optional, defaults to true)
   */
  respect_m31a_ignore?: boolean;
}

class GlobToolInvocation extends BaseToolInvocation<
  GlobToolParams,
  ToolResult
> {
  constructor(
    private config: Config,
    params: GlobToolParams,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
  ) {
    super(params, messageBus, _toolName, _toolDisplayName);
  }

  getDescription(): string {
    let description = `'${this.params.pattern}'`;
    if (this.params.dir_path) {
      const searchDir = path.resolve(
        this.config.getTargetDir(),
        this.params.dir_path || '.',
      );
      const relativePath = makeRelative(searchDir, this.config.getTargetDir());
      description += ` within ${shortenPath(relativePath)}`;
    }
    return description;
  }

  override getPolicyUpdateOptions(
    _outcome: ToolConfirmationOutcome,
  ): PolicyUpdateOptions | undefined {
    return {
      argsPattern: buildPatternArgsPattern(this.params.pattern),
    };
  }

  async execute({ abortSignal: signal }: ExecuteOptions): Promise<ToolResult> {
    try {
      const workspaceContext = this.config.getWorkspaceContext();
      const workspaceDirectories = workspaceContext.getDirectories();
      const fsService = this.config.getFileSystemService();

      // If a specific path is provided, resolve it and check if it's within workspace
      let searchDirectories: readonly string[];
      if (this.params.dir_path) {
        const rawDir = path.resolve(
          this.config.getTargetDir(),
          this.params.dir_path,
        );
        const dirCaps = getFileSystemCapabilities(fsService, rawDir);
        let searchDirAbsolute: string;
        try {
          searchDirAbsolute =
            dirCaps.realpath && typeof fsService.resolveRealPath === 'function'
              ? await fsService.resolveRealPath(rawDir)
              : rawDir;
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          return {
            llmContent: errMsg,
            returnDisplay: 'Path resolution failed.',
            error: {
              message: errMsg,
              type: ToolErrorType.PATH_NOT_IN_WORKSPACE,
            },
          };
        }
        const validationError = this.config.validatePathAccess(
          searchDirAbsolute,
          'read',
        );
        if (validationError) {
          return {
            llmContent: validationError,
            returnDisplay: 'Path not in workspace.',
            error: {
              message: validationError,
              type: ToolErrorType.PATH_NOT_IN_WORKSPACE,
            },
          };
        }
        if (dirCaps.stat && typeof fsService.stat === 'function') {
          let dirStats;
          try {
            dirStats = await fsService.stat(searchDirAbsolute);
          } catch (err) {
            const errMsg = `Search path does not exist or cannot be accessed: ${searchDirAbsolute} (${getErrorMessage(err)})`;
            return {
              llmContent: errMsg,
              returnDisplay: 'Search path not found.',
              error: {
                message: errMsg,
                type: ToolErrorType.GLOB_EXECUTION_ERROR,
              },
            };
          }
          if (!dirStats.isDirectory) {
            const errMsg = `Search path is not a directory: ${searchDirAbsolute}`;
            return {
              llmContent: errMsg,
              returnDisplay: 'Search path is not a directory.',
              error: {
                message: errMsg,
                type: ToolErrorType.GLOB_EXECUTION_ERROR,
              },
            };
          }
        }
        searchDirectories = [searchDirAbsolute];
      } else {
        // Search across all workspace directories
        searchDirectories = workspaceDirectories;
      }

      // Get centralized file discovery service
      const fileDiscovery = this.config.getFileService();

      // Collect entries from all search directories
      const allEntries: GlobPath[] = [];
      let backendTruncated = false;
      for (const searchDir of searchDirectories) {
        const searchCaps = getFileSystemCapabilities(fsService, searchDir);
        if (!searchCaps.glob || typeof fsService.glob !== 'function') {
          const err = createUnsupportedCapabilityError('glob', searchDir);
          return {
            llmContent: err.message,
            returnDisplay:
              'Error: Filesystem backend does not support glob search.',
            error: {
              message: err.message,
              type: ToolErrorType.UNSUPPORTED_BACKEND_CAPABILITY,
            },
          };
        }

        let pattern = this.params.pattern;
        const fullPath = path.join(searchDir, pattern);
        const literalExists =
          typeof fsService.exists === 'function' && searchCaps.stat
            ? await fsService.exists(fullPath)
            : false;
        if (literalExists) {
          pattern = escape(pattern);
        }

        const rawEntries = await fsService.glob(pattern, {
          cwd: searchDir,
          nodir: true,
          nocase: !this.params.case_sensitive,
          dot: true,
          ignore: this.config.getFileExclusions().getGlobExcludes(),
          follow: false,
          signal,
          onResultMetadata: ({ truncated }) => {
            if (truncated) {
              backendTruncated = true;
            }
          },
        });

        const entries: GlobPath[] = rawEntries.map((entry) => ({
          fullpath: () => entry.fullPath,
          mtimeMs: entry.mtimeMs,
        }));

        allEntries.push(...entries);
      }

      let realTargetDir = this.config.getTargetDir();
      const targetCaps = getFileSystemCapabilities(fsService, realTargetDir);
      if (
        targetCaps.realpath &&
        typeof fsService.resolveRealPath === 'function'
      ) {
        try {
          realTargetDir = await fsService.resolveRealPath(realTargetDir);
        } catch {
          // Ignore and use raw targetDir
        }
      }

      const resolvedPathMap = new Map<GlobPath, string>();
      const relativePaths: string[] = Array.from(
        { length: allEntries.length },
        () => '',
      );
      const RESOLVE_BATCH_SIZE = 32;
      for (let i = 0; i < allEntries.length; i += RESOLVE_BATCH_SIZE) {
        const batch = allEntries.slice(i, i + RESOLVE_BATCH_SIZE);
        await Promise.all(
          batch.map(async (p, offset) => {
            let realFullPath = p.fullpath();
            const entryCaps = getFileSystemCapabilities(
              fsService,
              realFullPath,
            );
            if (
              entryCaps.realpath &&
              typeof fsService.resolveRealPath === 'function'
            ) {
              try {
                realFullPath = await fsService.resolveRealPath(realFullPath);
              } catch {
                // Ignore and use raw fullpath
              }
            }
            resolvedPathMap.set(p, realFullPath);
            relativePaths[i + offset] = path.relative(
              realTargetDir,
              realFullPath,
            );
          }),
        );
      }

      const { filteredPaths, ignoredCount } =
        fileDiscovery.filterFilesWithReport(relativePaths, {
          respectGitIgnore:
            this.params?.respect_git_ignore ??
            this.config.getFileFilteringOptions().respectGitIgnore ??
            DEFAULT_FILE_FILTERING_OPTIONS.respectGitIgnore,
          respectM31aIgnore:
            this.params?.respect_m31a_ignore ??
            this.config.getFileFilteringOptions().respectM31aIgnore ??
            DEFAULT_FILE_FILTERING_OPTIONS.respectM31aIgnore,
        });

      const filteredAbsolutePaths = new Set(
        filteredPaths
          .map((p) => path.resolve(realTargetDir, p))
          .filter((p) => !this.config.validatePathAccess(p, 'read'))
          .map((p) => toPathKey(p)),
      );

      const seenCanonicalPaths = new Set<string>();
      const filteredEntries = allEntries.filter((entry) => {
        const canonicalPath = resolvedPathMap.get(entry) ?? entry.fullpath();
        const pathKey = toPathKey(canonicalPath);
        if (
          !filteredAbsolutePaths.has(pathKey) ||
          seenCanonicalPaths.has(pathKey)
        ) {
          return false;
        }
        seenCanonicalPaths.add(pathKey);
        return true;
      });

      if (!filteredEntries || filteredEntries.length === 0) {
        let message = `No files found matching pattern "${this.params.pattern}"`;
        if (searchDirectories.length === 1) {
          message += ` within ${searchDirectories[0]}`;
        } else {
          message += ` within ${searchDirectories.length} workspace directories`;
        }
        if (ignoredCount > 0) {
          message += ` (${ignoredCount} files were ignored)`;
        }
        if (backendTruncated) {
          message +=
            ' (backend discovery limit was reached before filtering; refine pattern or dir_path to search more thoroughly)';
        }
        return {
          llmContent: message,
          returnDisplay: backendTruncated
            ? `No files found (backend truncated)`
            : `No files found`,
        };
      }

      // Set filtering such that we first show the most recent files
      const oneDayInMs = 24 * 60 * 60 * 1000;
      const nowTimestamp = new Date().getTime();

      // Sort the filtered entries using the new helper function
      const sortedEntries = sortFileEntries(
        filteredEntries,
        nowTimestamp,
        oneDayInMs,
      );

      const totalCount = sortedEntries.length;
      const truncated = totalCount > DEFAULT_MAX_GLOB_RESULTS;
      const displayedEntries = truncated
        ? sortedEntries.slice(0, DEFAULT_MAX_GLOB_RESULTS)
        : sortedEntries;

      const sortedAbsolutePaths = displayedEntries.map(
        (entry) => resolvedPathMap.get(entry) ?? entry.fullpath(),
      );
      const fileListDescription = sortedAbsolutePaths.join('\n');

      let resultMessage = `Found ${totalCount} file(s) matching "${this.params.pattern}"`;
      if (searchDirectories.length === 1) {
        resultMessage += ` within ${searchDirectories[0]}`;
      } else {
        resultMessage += ` across ${searchDirectories.length} workspace directories`;
      }
      if (ignoredCount > 0) {
        resultMessage += ` (${ignoredCount} additional files were ignored)`;
      }
      if (truncated) {
        resultMessage += ` (showing first ${DEFAULT_MAX_GLOB_RESULTS} of ${totalCount}; refine pattern or dir_path to see more)`;
      }
      if (backendTruncated) {
        resultMessage +=
          ' (backend discovery limit was reached; results may be incomplete and recency ordering applies only to returned entries)';
      }
      resultMessage += `, sorted by modification time (newest first):\n${fileListDescription}`;

      return {
        llmContent: resultMessage,
        returnDisplay: truncated
          ? `Found ${totalCount} matching file(s) (showing ${DEFAULT_MAX_GLOB_RESULTS}${backendTruncated ? ', backend truncated' : ''})`
          : backendTruncated
            ? `Found ${totalCount} matching file(s) (backend truncated)`
            : `Found ${totalCount} matching file(s)`,
      };
    } catch (error) {
      debugLogger.warn(`GlobLogic execute Error`, error);
      const errorMessage = getErrorMessage(error);
      if (isUnsupportedCapabilityError(error)) {
        return {
          llmContent: errorMessage,
          returnDisplay:
            'Error: Filesystem backend does not support glob search.',
          error: {
            message: errorMessage,
            type: ToolErrorType.UNSUPPORTED_BACKEND_CAPABILITY,
          },
        };
      }
      const rawError = `Error during glob search operation: ${errorMessage}`;
      return {
        llmContent: rawError,
        returnDisplay: `Error: An unexpected error occurred.`,
        error: {
          message: rawError,
          type: ToolErrorType.GLOB_EXECUTION_ERROR,
        },
      };
    }
  }
}

/**
 * Implementation of the Glob tool logic
 */
export class GlobTool extends BaseDeclarativeTool<GlobToolParams, ToolResult> {
  static readonly Name = GLOB_TOOL_NAME;
  constructor(
    private config: Config,
    messageBus: MessageBus,
  ) {
    super(
      GlobTool.Name,
      GLOB_DISPLAY_NAME,
      GLOB_DEFINITION.base.description!,
      Kind.Search,
      GLOB_DEFINITION.base.parametersJsonSchema,
      messageBus,
      true,
      false,
    );
  }

  /**
   * Validates the parameters for the tool.
   */
  protected override validateToolParamValues(
    params: GlobToolParams,
  ): string | null {
    const rawDir = path.resolve(
      this.config.getTargetDir(),
      params.dir_path || '.',
    );
    const fsService = this.config.getFileSystemService();
    const isStandardHostFs = fsService instanceof StandardFileSystemService;

    let searchDirAbsolute = rawDir;
    if (isStandardHostFs) {
      try {
        searchDirAbsolute = resolveToRealPath(rawDir);
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    }

    const validationError = this.config.validatePathAccess(
      searchDirAbsolute,
      'read',
    );
    if (validationError) {
      return validationError;
    }

    if (isStandardHostFs) {
      const targetDir = searchDirAbsolute || this.config.getTargetDir();
      try {
        if (!fsService.existsSync(targetDir)) {
          return `Search path does not exist ${targetDir}`;
        }
        if (!fsService.statSync(targetDir).isDirectory) {
          return `Search path is not a directory: ${targetDir}`;
        }
      } catch (e: unknown) {
        return `Error accessing search path: ${e}`;
      }
    }

    if (
      !params.pattern ||
      typeof params.pattern !== 'string' ||
      params.pattern.trim() === ''
    ) {
      return "The 'pattern' parameter cannot be empty.";
    }

    return null;
  }

  protected createInvocation(
    params: GlobToolParams,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
  ): ToolInvocation<GlobToolParams, ToolResult> {
    return new GlobToolInvocation(
      this.config,
      params,
      messageBus,
      _toolName,
      _toolDisplayName,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(GLOB_DEFINITION, modelId);
  }
}
