import path from 'node:path';
import os from 'node:os';
import * as Diff from 'diff';
import { WRITE_FILE_TOOL_NAME, WRITE_FILE_DISPLAY_NAME } from './tool-names.js';
import type { Config } from '../config/config.js';
import {
  getFileSystemCapabilities,
  StandardFileSystemService,
} from '../services/fileSystemService.js';

import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type FileDiff,
  type ToolCallConfirmationDetails,
  type ToolEditConfirmationDetails,
  type ToolInvocation,
  type ToolLocation,
  type ToolResult,
  type ToolConfirmationOutcome,
  type PolicyUpdateOptions,
  type ExecuteOptions,
} from './tools.js';
import { buildFilePathArgsPattern } from '../policy/utils.js';
import { ToolErrorType } from './tool-error.js';
import {
  makeRelative,
  shortenPath,
  resolveDefensiveToolPath,
  resolveToRealPath,
} from '../utils/paths.js';
import { resolveActiveWorkspaceDir } from '../utils/pathCorrector.js';
import { getErrorMessage, isNodeError } from '../utils/errors.js';
import { ensureCorrectFileContent } from '../utils/editCorrector.js';
import { detectLineEnding } from '../utils/textUtils.js';
import { DEFAULT_DIFF_OPTIONS, getDiffStat } from './diffOptions.js';
import { getDiffContextSnippet } from './diff-utils.js';
import type {
  ModifiableDeclarativeTool,
  ModifyContext,
} from './modifiable-tool.js';
import { logFileOperation } from '../telemetry/loggers.js';
import { FileOperationEvent } from '../telemetry/types.js';
import { FileOperation } from '../telemetry/metrics.js';
import { getSpecificMimeType } from '../utils/fileUtils.js';
import { getLanguageFromFilePath } from '../utils/language-detection.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { debugLogger } from '../utils/debugLogger.js';
import { WRITE_FILE_DEFINITION } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import { detectOmissionPlaceholders } from './omissionPlaceholderDetector.js';
import { resolveAndValidatePlanPath } from '../utils/planUtils.js';
import { discoverJitContext, appendJitContext } from './jit-context.js';
import { isBuildFile } from '../utils/buildFileUtils.js';
import { recordModifiedBuildFile } from '../utils/untrustedContextTracker.js';
import { withPathLock } from '../utils/pathMutex.js';
import { splitBom, joinBom } from '../utils/bom.js';
import {
  formatEditedFile,
  rereadFormattedContent,
} from '../services/formatterService.js';

/**
 * Parameters for the WriteFile tool
 */
export interface WriteFileToolParams {
  /**
   * The absolute path to the file to write to
   */
  file_path: string;

  /**
   * The content to write to the file
   */
  content: string;

  /**
   * Whether the proposed content was modified by the user.
   */
  modified_by_user?: boolean;

  /**
   * Initially proposed content.
   */
  ai_proposed_content?: string;
}

export function isWriteFileToolParams(
  args: unknown,
): args is WriteFileToolParams {
  if (typeof args !== 'object' || args === null) {
    return false;
  }
  return (
    'file_path' in args &&
    typeof args.file_path === 'string' &&
    'content' in args &&
    typeof args.content === 'string'
  );
}

interface GetCorrectedFileContentResult {
  originalContent: string;
  correctedContent: string;
  fileExists: boolean;
  error?: { message: string; code?: string };
}

export async function getCorrectedFileContent(
  config: Config,
  filePath: string,
  proposedContent: string,
  abortSignal: AbortSignal,
): Promise<GetCorrectedFileContentResult> {
  let originalContent = '';
  let fileExists = false;
  let correctedContent = proposedContent;

  const fsService = config.getFileSystemService();
  const isStandardHostFs = fsService instanceof StandardFileSystemService;

  let resolvedPath: string;
  if (config.isPlanMode()) {
    try {
      const cleanFilePath = filePath.replace(/\0/g, '');
      const planPath = resolveAndValidatePlanPath(
        cleanFilePath,
        config.storage.getPlansDir(),
        config.getProjectRoot(),
      );
      resolvedPath = isStandardHostFs ? resolveToRealPath(planPath) : planPath;
    } catch (err) {
      return {
        originalContent: '',
        correctedContent: proposedContent,
        fileExists: false,
        error: {
          message:
            'Failed to resolve plan path: ' +
            (err instanceof Error ? err.message : String(err)),
          code: 'EINVAL',
        },
      };
    }
  } else {
    const targetDir = resolveActiveWorkspaceDir(config, filePath);
    const sanitizedPath = resolveDefensiveToolPath(filePath, targetDir);
    const candidate = path.resolve(targetDir, sanitizedPath);
    try {
      resolvedPath = isStandardHostFs
        ? resolveToRealPath(candidate)
        : candidate;
    } catch (err) {
      return {
        originalContent: '',
        correctedContent: proposedContent,
        fileExists: false,
        error: {
          message:
            'Failed to resolve path: ' +
            (err instanceof Error ? err.message : String(err)),
          code: 'EINVAL',
        },
      };
    }
  }

  const validationError = config.validatePathAccess(resolvedPath);
  if (validationError) {
    return {
      originalContent: '',
      correctedContent: proposedContent,
      fileExists: false,
      error: { message: validationError, code: 'EACCES' },
    };
  }

  try {
    originalContent = await config
      .getFileSystemService()
      .readTextFile(resolvedPath);
    fileExists = true; // File exists and was read
  } catch (err) {
    if (isNodeError(err) && err.code === 'ENOENT') {
      fileExists = false;
      originalContent = '';
    } else {
      // File exists but could not be read (permissions, etc.)
      fileExists = true; // Mark as existing but problematic
      originalContent = ''; // Can't use its content
      const error = {
        message: getErrorMessage(err),
        code: isNodeError(err) ? err.code : undefined,
      };
      // Return early as we can't proceed with content correction meaningfully
      return { originalContent, correctedContent, fileExists, error };
    }
  }

  const fileExt = path.extname(filePath).toLowerCase();
  const isJsonOrIpynb = ['.json', '.ipynb', '.jsonc', '.json5'].includes(
    fileExt,
  );

  if (!isJsonOrIpynb) {
    correctedContent = await ensureCorrectFileContent(
      proposedContent,
      config.getBaseLlmClient(),
      abortSignal,
      config.getDisableLLMCorrection(),
      false,
    );
  }

  return { originalContent, correctedContent, fileExists };
}

class WriteFileToolInvocation extends BaseToolInvocation<
  WriteFileToolParams,
  ToolResult
> {
  private readonly resolvedPath: string;

  constructor(
    private readonly config: Config,
    params: WriteFileToolParams,
    messageBus: MessageBus,
    toolName?: string,
    displayName?: string,
  ) {
    super(
      params,
      messageBus,
      toolName,
      displayName,
      undefined,
      undefined,
      true,
      () => this.config.getApprovalMode(),
    );

    const isStandardHostFs =
      this.config.getFileSystemService() instanceof StandardFileSystemService;
    if (this.config.isPlanMode()) {
      try {
        const cleanFilePath = this.params.file_path.replace(/\0/g, '');
        const planPath = resolveAndValidatePlanPath(
          cleanFilePath,
          this.config.storage.getPlansDir(),
          this.config.getProjectRoot(),
        );
        this.resolvedPath = isStandardHostFs
          ? resolveToRealPath(planPath)
          : planPath;
      } catch (e) {
        debugLogger.error(
          'Failed to resolve plan path during WriteFileTool invocation setup',
          e,
        );
        // Validation fails, set resolvedPath to something that will fail validation downstream or just the raw path.
        this.resolvedPath = this.params.file_path.replace(/\0/g, '');
      }
    } else {
      const targetDir = resolveActiveWorkspaceDir(
        this.config,
        this.params.file_path,
      );
      const sanitizedPath = resolveDefensiveToolPath(
        this.params.file_path,
        targetDir,
      );
      const candidate = path.resolve(targetDir, sanitizedPath);
      if (isStandardHostFs) {
        try {
          this.resolvedPath = resolveToRealPath(candidate);
        } catch {
          this.resolvedPath = candidate;
        }
      } else {
        this.resolvedPath = candidate;
      }
    }
  }

  override toolLocations(): ToolLocation[] {
    return [{ path: this.resolvedPath }];
  }

  override getPolicyUpdateOptions(
    _outcome: ToolConfirmationOutcome,
  ): PolicyUpdateOptions | undefined {
    return {
      argsPattern: buildFilePathArgsPattern(this.params.file_path),
    };
  }

  override getDescription(): string {
    const relativePath = makeRelative(
      this.resolvedPath,
      resolveActiveWorkspaceDir(this.config, this.params.file_path),
    );
    return `Writing to ${shortenPath(relativePath)}`;
  }

  protected override async getConfirmationDetails(
    abortSignal: AbortSignal,
  ): Promise<ToolCallConfirmationDetails | false> {
    const correctedContentResult = await getCorrectedFileContent(
      this.config,
      this.resolvedPath,
      this.params.content,
      abortSignal,
    );

    if (correctedContentResult.error) {
      // If file exists but couldn't be read, we can't show a diff for confirmation.
      return false;
    }

    const { originalContent, correctedContent } = correctedContentResult;
    const relativePath = makeRelative(
      this.resolvedPath,
      resolveActiveWorkspaceDir(this.config, this.params.file_path),
    );
    const fileName = path.basename(this.resolvedPath);

    const fileDiff = Diff.createPatch(
      fileName,
      originalContent, // Original content (empty if new file or unreadable)
      correctedContent, // Content after potential correction
      'Current',
      'Proposed',
      DEFAULT_DIFF_OPTIONS,
    );

    const confirmationDetails: ToolEditConfirmationDetails = {
      type: 'edit',
      title: `Confirm Write: ${shortenPath(relativePath)}`,
      fileName,
      filePath: this.resolvedPath,
      fileDiff,
      originalContent,
      newContent: correctedContent,
      onConfirm: async (_outcome: ToolConfirmationOutcome) => {
        // Mode transitions (e.g. AUTO_EDIT) and policy updates are now
        // handled centrally by the scheduler.
      },
      isBuildFile: isBuildFile(this.resolvedPath),
    };
    return confirmationDetails;
  }

  async execute({
    abortSignal: abortSignal,
  }: ExecuteOptions): Promise<ToolResult> {
    const validationError = this.config.validatePathAccess(this.resolvedPath);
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

    // Serialize against other writers of this path, so that the existence
    // check and content read that produce the diff cannot be interleaved with
    // another write to the same file.
    let lockKey = path.resolve(this.config.getTargetDir(), this.resolvedPath);
    if (
      this.config.getFileSystemService() instanceof StandardFileSystemService
    ) {
      try {
        lockKey = resolveToRealPath(lockKey);
      } catch {
        try {
          const dir = path.dirname(lockKey);
          const base = path.basename(lockKey);
          lockKey = path.join(resolveToRealPath(dir), base);
        } catch {
          // Keep unresolved lockKey
        }
      }
    }
    try {
      return await withPathLock(
        lockKey,
        () => this.applyWrite(abortSignal),
        abortSignal,
      );
    } catch (err) {
      if (err instanceof Error && err.message === 'Aborted') {
        throw new Error('Write aborted');
      }
      throw err;
    }
  }

  /**
   * Writes the file.
   *
   * Must be called while holding the path lock for `this.resolvedPath`.
   */
  private async applyWrite(abortSignal: AbortSignal): Promise<ToolResult> {
    if (abortSignal.aborted) {
      throw new Error('Write aborted');
    }
    const { content, ai_proposed_content, modified_by_user } = this.params;
    const correctedContentResult = await getCorrectedFileContent(
      this.config,
      this.resolvedPath,
      content,
      abortSignal,
    );

    if (correctedContentResult.error) {
      const errDetails = correctedContentResult.error;
      const errorMsg = errDetails.code
        ? `Error checking existing file '${this.resolvedPath}': ${errDetails.message} (${errDetails.code})`
        : `Error checking existing file: ${errDetails.message}`;
      return {
        llmContent: errorMsg,
        returnDisplay: errorMsg,
        error: {
          message: errorMsg,
          type: ToolErrorType.FILE_WRITE_FAILURE,
        },
      };
    }

    const {
      originalContent,
      correctedContent: fileContent,
      fileExists,
    } = correctedContentResult;
    // fileExists is true if the file existed (and was readable or unreadable but caught by readError).
    // fileExists is false if the file did not exist (ENOENT).
    const isNewFile =
      !fileExists ||
      (correctedContentResult.error !== undefined &&
        !correctedContentResult.fileExists);

    try {
      const fsService = this.config.getFileSystemService();
      const targetCaps = getFileSystemCapabilities(
        fsService,
        this.resolvedPath,
      );
      if (targetCaps.stat && typeof fsService.lstat === 'function') {
        try {
          const existingStats = await fsService.lstat(this.resolvedPath);
          if (existingStats.isDirectory) {
            const errorMsg = `Path is a directory, not a file: ${this.resolvedPath}`;
            return {
              llmContent: errorMsg,
              returnDisplay: errorMsg,
              error: {
                message: errorMsg,
                type: ToolErrorType.TARGET_IS_DIRECTORY,
              },
            };
          }
        } catch (statError: unknown) {
          if (!isNodeError(statError) || statError.code !== 'ENOENT') {
            throw statError;
          }
        }
      }

      const dirName = path.dirname(this.resolvedPath);
      const dirCaps = getFileSystemCapabilities(fsService, dirName);
      if (dirCaps.mkdir && typeof fsService.mkdir === 'function') {
        const dirExists =
          dirCaps.stat && typeof fsService.exists === 'function'
            ? await fsService.exists(dirName)
            : false;
        if (!dirExists) {
          await fsService.mkdir(dirName, { recursive: true });
        }
      }

      let finalContent = fileContent;
      const useCRLF =
        !isNewFile && originalContent
          ? detectLineEnding(originalContent) === '\r\n'
          : os.EOL === '\r\n';

      if (useCRLF) {
        finalContent = finalContent.replace(/\r?\n/g, '\r\n');
      }
      if (!isNewFile && originalContent && splitBom(originalContent).bom) {
        finalContent = joinBom(finalContent, true);
      }

      await fsService.writeTextFile(this.resolvedPath, finalContent);
      const formatterUsed = await formatEditedFile(
        this.resolvedPath,
        this.config.getTargetDir(),
        {
          sandboxManager: this.config.sandboxManager,
          fileSystemService: fsService,
          filePath: this.resolvedPath,
        },
      );
      const actualContent = formatterUsed
        ? await rereadFormattedContent(
            fsService,
            this.resolvedPath,
            finalContent,
          )
        : finalContent;
      const reportedContent = formatterUsed ? actualContent : fileContent;
      void this.config.notifyLspFileChanged?.(this.resolvedPath);

      if (isBuildFile(this.resolvedPath)) {
        recordModifiedBuildFile(this.resolvedPath, this.config);
      }

      // Generate diff for display result
      const fileName = path.basename(this.resolvedPath);
      // If there was a readError, originalContent in correctedContentResult is '',
      // but for the diff, we want to show the original content as it was before the write if possible.
      // However, if it was unreadable, currentContentForDiff will be empty.
      const currentContentForDiff = correctedContentResult.error
        ? '' // Or some indicator of unreadable content
        : originalContent;

      const fileDiff = Diff.createPatch(
        fileName,
        currentContentForDiff,
        reportedContent,
        'Original',
        'Written',
        DEFAULT_DIFF_OPTIONS,
      );

      const originallyProposedContent = ai_proposed_content || content;
      const diffStat = getDiffStat(
        fileName,
        currentContentForDiff,
        originallyProposedContent,
        formatterUsed ? actualContent : content,
      );

      const llmSuccessMessageParts = [
        isNewFile
          ? `Successfully created and wrote to new file: ${this.resolvedPath}.`
          : `Successfully overwrote file: ${this.resolvedPath}.`,
      ];
      if (modified_by_user) {
        llmSuccessMessageParts.push(
          `User modified the \`content\` to be: ${content}`,
        );
      }

      // Return a diff of the file before and after the write so that the agent
      // can avoid the need to spend a turn doing a verification read.
      const snippet = getDiffContextSnippet(
        isNewFile ? '' : originalContent,
        actualContent,
        5,
      );
      llmSuccessMessageParts.push(`Here is the updated code:\n${snippet}`);

      // Log file operation for telemetry (without diff_stat to avoid double-counting)
      const mimetype = getSpecificMimeType(this.resolvedPath);
      const programmingLanguage = getLanguageFromFilePath(this.resolvedPath);
      const extension = path.extname(this.resolvedPath);
      const operation = isNewFile ? FileOperation.CREATE : FileOperation.UPDATE;

      logFileOperation(
        this.config,
        new FileOperationEvent(
          WRITE_FILE_TOOL_NAME,
          operation,
          reportedContent.split('\n').length,
          mimetype,
          extension,
          programmingLanguage,
        ),
      );

      const displayResult: FileDiff = {
        fileDiff,
        fileName,
        filePath: this.resolvedPath,
        originalContent: correctedContentResult.originalContent,
        newContent: reportedContent,
        diffStat,
        isNewFile,
        isBuildFile: isBuildFile(this.resolvedPath),
      };

      // Discover JIT subdirectory context for the written file path
      const jitContext = await discoverJitContext(
        this.config,
        this.resolvedPath,
      );
      let llmContent = llmSuccessMessageParts.join(' ');
      if (jitContext) {
        llmContent = appendJitContext(llmContent, jitContext);
      }

      return {
        llmContent,
        display: {
          name: WRITE_FILE_DISPLAY_NAME,
          description: this.getDescription(),
          resultSummary: diffStat
            ? `${diffStat.model_added_lines} added, ${diffStat.model_removed_lines} removed`
            : 'Written',
          result: {
            type: 'diff',
            path: this.resolvedPath,
            beforeText: correctedContentResult.originalContent ?? '',
            afterText: reportedContent,
          },
        },
        returnDisplay: displayResult,
      };
    } catch (error) {
      // Capture detailed error information for debugging
      let errorMsg: string;
      let errorType = ToolErrorType.FILE_WRITE_FAILURE;

      if (isNodeError(error)) {
        // Handle specific Node.js errors with their error codes
        errorMsg = `Error writing to file '${this.resolvedPath}': ${error.message} (${error.code})`;

        // Log specific error types for better debugging
        if (error.code === 'EACCES') {
          errorMsg = `Permission denied writing to file: ${this.resolvedPath} (${error.code})`;
          errorType = ToolErrorType.PERMISSION_DENIED;
        } else if (error.code === 'ENOSPC') {
          errorMsg = `No space left on device: ${this.resolvedPath} (${error.code})`;
          errorType = ToolErrorType.NO_SPACE_LEFT;
        } else if (error.code === 'EISDIR') {
          errorMsg = `Target is a directory, not a file: ${this.resolvedPath} (${error.code})`;
          errorType = ToolErrorType.TARGET_IS_DIRECTORY;
        }

        // Include stack trace in debug mode for better troubleshooting
        if (this.config.getDebugMode() && error.stack) {
          debugLogger.error('Write file error stack:', error.stack);
        }
      } else if (error instanceof Error) {
        errorMsg = `Error writing to file: ${error.message}`;
      } else {
        errorMsg = `Error writing to file: ${String(error)}`;
      }

      return {
        llmContent: errorMsg,
        returnDisplay: errorMsg,
        error: {
          message: errorMsg,
          type: errorType,
        },
      };
    }
  }
}

/**
 * Implementation of the WriteFile tool logic
 */
export class WriteFileTool
  extends BaseDeclarativeTool<WriteFileToolParams, ToolResult>
  implements ModifiableDeclarativeTool<WriteFileToolParams>
{
  static readonly Name = WRITE_FILE_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      WriteFileTool.Name,
      WRITE_FILE_DISPLAY_NAME,
      WRITE_FILE_DEFINITION.base.description!,
      Kind.Edit,
      WRITE_FILE_DEFINITION.base.parametersJsonSchema,
      messageBus,
      true,
      false,
    );
  }

  protected override validateToolParamValues(
    params: WriteFileToolParams,
  ): string | null {
    const filePath = params.file_path;

    if (!filePath) {
      return `Missing or empty "file_path"`;
    }

    const fsService = this.config.getFileSystemService();
    const isStandardHostFs = fsService instanceof StandardFileSystemService;
    let resolvedPath: string;
    if (this.config.isPlanMode()) {
      try {
        const cleanFilePath = filePath.replace(/\0/g, '');
        const planPath = resolveAndValidatePlanPath(
          cleanFilePath,
          this.config.storage.getPlansDir(),
          this.config.getProjectRoot(),
        );
        resolvedPath = isStandardHostFs
          ? resolveToRealPath(planPath)
          : planPath;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    } else {
      const targetDir = resolveActiveWorkspaceDir(this.config, filePath);
      const sanitizedPath = resolveDefensiveToolPath(filePath, targetDir);
      const candidate = path.resolve(targetDir, sanitizedPath);
      try {
        resolvedPath = isStandardHostFs
          ? resolveToRealPath(candidate)
          : candidate;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    }

    const validationError = this.config.validatePathAccess(resolvedPath);
    if (validationError) {
      return validationError;
    }

    if (fsService instanceof StandardFileSystemService) {
      try {
        if (
          fsService.existsSync(resolvedPath) &&
          fsService.lstatSync(resolvedPath).isDirectory
        ) {
          return `Path is a directory, not a file: ${resolvedPath}`;
        }
      } catch (statError: unknown) {
        return `Error accessing path properties for validation: ${resolvedPath}. Reason: ${
          statError instanceof Error ? statError.message : String(statError)
        }`;
      }
    }

    const omissionPlaceholders = detectOmissionPlaceholders(params.content);
    if (omissionPlaceholders.length > 0) {
      return "`content` contains an omission placeholder (for example 'rest of methods ...'). Provide complete file content.";
    }

    return null;
  }

  protected createInvocation(
    params: WriteFileToolParams,
    messageBus: MessageBus,
  ): ToolInvocation<WriteFileToolParams, ToolResult> {
    return new WriteFileToolInvocation(
      this.config,
      params,
      messageBus ?? this.messageBus,
      this.name,
      this.displayName,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(WRITE_FILE_DEFINITION, modelId);
  }

  getModifyContext(
    abortSignal: AbortSignal,
  ): ModifyContext<WriteFileToolParams> {
    return {
      getFilePath: (params: WriteFileToolParams) => params.file_path,
      getCurrentContent: async (params: WriteFileToolParams) => {
        const correctedContentResult = await getCorrectedFileContent(
          this.config,
          params.file_path,
          params.content,
          abortSignal,
        );
        return correctedContentResult.originalContent;
      },
      getProposedContent: async (params: WriteFileToolParams) => {
        const correctedContentResult = await getCorrectedFileContent(
          this.config,
          params.file_path,
          params.content,
          abortSignal,
        );
        return correctedContentResult.correctedContent;
      },
      createUpdatedParams: (
        _oldContent: string,
        modifiedProposedContent: string,
        originalParams: WriteFileToolParams,
      ) => {
        const content = originalParams.content;
        return {
          ...originalParams,
          ai_proposed_content: content,
          content: modifiedProposedContent,
          modified_by_user: true,
        };
      },
    };
  }
}
