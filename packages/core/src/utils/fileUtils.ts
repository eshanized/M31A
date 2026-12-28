import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import type { PartUnion } from '@m31a/genai';
import { isBinaryFile as isBinaryFileCheck } from 'isbinaryfile';
import mime from 'mime/lite';
import {
  getFileSystemCapabilities,
  StandardFileSystemService,
  type FileSystemService,
  type FileSystemStats,
  type ReadTextRangeOptions,
  type ReadTextRangeResult,
} from '../services/fileSystemService.js';
import { ToolErrorType } from '../tools/tool-error.js';
import { BINARY_EXTENSIONS } from './ignorePatterns.js';
import { createRequire as createModuleRequire } from 'node:module';
import { debugLogger } from './debugLogger.js';
import { resolveToRealPath } from './paths.js';
import { isNodeError } from './errors.js';
import {
  detectBOM,
  decodeBOMContent,
  sliceTextContent,
  StreamingEncodingDecoder,
} from './textRangeReader.js';

import {
  DEFAULT_MAX_LINES_TEXT_FILE,
  MAX_LINE_LENGTH_TEXT_FILE,
  MAX_FILE_SIZE_MB,
} from './constants.js';

const requireModule = createModuleRequire(import.meta.url);

export async function readWasmBinaryFromDisk(
  specifier: string,
): Promise<Uint8Array> {
  const resolvedPath = requireModule.resolve(specifier);
  const buffer = await fsPromises.readFile(resolvedPath);
  return new Uint8Array(buffer);
}

export async function loadWasmBinary(
  dynamicImport: () => Promise<{ default: Uint8Array }>,
  fallbackSpecifier: string,
): Promise<Uint8Array> {
  try {
    const module = await dynamicImport();
    if (module?.default instanceof Uint8Array) {
      return module.default;
    }
  } catch (error) {
    try {
      return await readWasmBinaryFromDisk(fallbackSpecifier);
    } catch {
      throw error;
    }
  }

  try {
    return await readWasmBinaryFromDisk(fallbackSpecifier);
  } catch (error) {
    throw new Error('WASM binary module did not provide a Uint8Array export', {
      cause: error,
    });
  }
}

// Default values for encoding and separator format
export const DEFAULT_ENCODING: BufferEncoding = 'utf-8';

// --- Unicode BOM detection & decoding helpers --------------------------------

export { detectBOM };

function decodeBufferWithBOM(full: Buffer): string {
  if (full.length === 0) return '';
  const bom = detectBOM(full);
  if (!bom) {
    return full.toString('utf8');
  }
  return decodeBOMContent(full, bom);
}

/**
 * Reads a file as a Buffer while verifying device and inode (dev + ino) before,
 * during (via fstat on the opened file descriptor), and after reading to ensure
 * file consistency.
 */
export async function readSecureFileBuffer(
  filePath: string,
  expectedStats?: fs.Stats,
): Promise<Buffer> {
  return new StandardFileSystemService().readBinaryFile(
    filePath,
    undefined,
    expectedStats,
  );
}

/**
 * Read a file as text, honoring BOM encodings (UTF‑8/16/32) and stripping the BOM.
 * Falls back to utf8 when no BOM is present.
 */
export async function readFileWithEncoding(
  filePath: string,
  expectedStats?: fs.Stats,
): Promise<string> {
  const full = await readSecureFileBuffer(filePath, expectedStats);
  return decodeBufferWithBOM(full);
}

/**
 * Looks up the specific MIME type for a file path.
 * @param filePath Path to the file.
 * @returns The specific MIME type string (e.g., 'text/python', 'application/javascript') or undefined if not found or ambiguous.
 */
export function getSpecificMimeType(filePath: string): string | undefined {
  const lookedUpMime = mime.getType(filePath);
  return typeof lookedUpMime === 'string' ? lookedUpMime : undefined;
}

const SUPPORTED_AUDIO_MIME_TYPES_BY_EXTENSION = new Map<string, string>([
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.aiff', 'audio/aiff'],
  ['.aif', 'audio/aiff'],
  ['.aac', 'audio/aac'],
  ['.ogg', 'audio/ogg'],
  ['.flac', 'audio/flac'],
]);

const AUDIO_MIME_TYPE_NORMALIZATION: Record<string, string> = {
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/wave': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/x-pn-wav': 'audio/wav',
  'audio/x-aiff': 'audio/aiff',
  'audio/aif': 'audio/aiff',
  'audio/x-aac': 'audio/aac',
};

function formatSupportedAudioFormats(): string {
  const displayNames = Array.from(
    new Set(
      Array.from(SUPPORTED_AUDIO_MIME_TYPES_BY_EXTENSION.keys()).map((ext) => {
        if (ext === '.aif' || ext === '.aiff') {
          return 'AIFF';
        }
        return ext.slice(1).toUpperCase();
      }),
    ),
  );

  if (displayNames.length <= 1) {
    return displayNames[0] ?? '';
  }

  return `${displayNames.slice(0, -1).join(', ')}, and ${displayNames.at(-1)}`;
}

const SUPPORTED_AUDIO_FORMATS_DISPLAY = formatSupportedAudioFormats();

function getSupportedAudioMimeTypeForFile(
  filePath: string,
): string | undefined {
  const extension = path.extname(filePath).toLowerCase();
  const extensionMimeType =
    SUPPORTED_AUDIO_MIME_TYPES_BY_EXTENSION.get(extension);
  const lookedUpMimeType = getSpecificMimeType(filePath)?.toLowerCase();
  const normalizedMimeType = lookedUpMimeType
    ? (AUDIO_MIME_TYPE_NORMALIZATION[lookedUpMimeType] ?? lookedUpMimeType)
    : undefined;

  if (
    normalizedMimeType &&
    [...SUPPORTED_AUDIO_MIME_TYPES_BY_EXTENSION.values()].includes(
      normalizedMimeType,
    )
  ) {
    return normalizedMimeType;
  }

  return extensionMimeType;
}

export function canonicalizeMacosPath(p: string): string {
  if (process.platform === 'darwin') {
    if (p === '/var' || p.startsWith('/var/')) {
      return '/private' + p;
    }
    if (p === '/tmp' || p.startsWith('/tmp/')) {
      return '/private' + p;
    }
    if (p === '/etc' || p.startsWith('/etc/')) {
      return '/private' + p;
    }
  }
  return p;
}

/**
 * Checks if a path is within a given root directory.
 * @param pathToCheck The absolute path to check.
 * @param rootDirectory The absolute root directory.
 * @returns True if the path is within the root directory, false otherwise.
 */
export function isWithinRoot(
  pathToCheck: string,
  rootDirectory: string,
): boolean {
  const isWindows = process.platform === 'win32';
  const pathModule = isWindows ? path.win32 : path;

  const resolvedPathToCheck = canonicalizeMacosPath(
    pathModule.resolve(pathToCheck),
  );
  const resolvedRootDirectory = canonicalizeMacosPath(
    pathModule.resolve(rootDirectory),
  );

  // Windows (NTFS/Win32) treats paths case-insensitively, so normalize casing
  // before prefix comparison while preserving case sensitivity on Linux/macOS.
  const normalizedPathToCheck = isWindows
    ? resolvedPathToCheck.toLowerCase()
    : resolvedPathToCheck;
  const normalizedRootDirectory = isWindows
    ? resolvedRootDirectory.toLowerCase()
    : resolvedRootDirectory;

  // Ensure the rootDirectory path ends with a separator for correct startsWith comparison,
  // unless it's the root path itself (e.g., '/' or 'C:\').
  const rootWithSeparator =
    normalizedRootDirectory === pathModule.sep ||
    normalizedRootDirectory.endsWith(pathModule.sep)
      ? normalizedRootDirectory
      : normalizedRootDirectory + pathModule.sep;

  if (
    normalizedPathToCheck === normalizedRootDirectory ||
    normalizedPathToCheck.startsWith(rootWithSeparator)
  ) {
    return true;
  }

  // Cross-platform check for macOS /private symlink aliases
  if (process.platform === 'darwin') {
    try {
      const realPathToCheck = resolveToRealPath(normalizedPathToCheck);
      const realRootDirectory = resolveToRealPath(normalizedRootDirectory);
      const realRootWithSeparator =
        realRootDirectory === path.sep || realRootDirectory.endsWith(path.sep)
          ? realRootDirectory
          : realRootDirectory + path.sep;

      return (
        realPathToCheck === realRootDirectory ||
        realPathToCheck.startsWith(realRootWithSeparator)
      );
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Safely resolves a path to its real path if it exists, otherwise returns the absolute resolved path.
 */
export function getRealPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

// Scan chunk for isEmpty's full-file read. 64 KiB matches STREAM_CHUNK_SIZE in
// fileSystemService; a 1 KiB chunk costs ~19us/read (syscall + decode + trim),
// i.e. 10,241 reads for a 10 MiB whitespace-only file instead of 161.
const IS_EMPTY_SCAN_CHUNK_BYTES = 64 * 1024;

/**
 * Checks if a file's content is empty or contains only whitespace.
 * Reads in chunks until it finds non-whitespace content or reaches EOF.
 * Honors Unicode BOM encodings.
 */
export async function isEmpty(filePath: string): Promise<boolean> {
  try {
    const stats = await fsPromises.stat(filePath);
    if (stats.size === 0) return true;

    const fd = await fsPromises.open(filePath, 'r');
    try {
      const decoder = new StreamingEncodingDecoder();
      const buffer = Buffer.alloc(
        Math.min(IS_EMPTY_SCAN_CHUNK_BYTES, stats.size),
      );
      while (true) {
        const { bytesRead } = await fd.read(buffer);
        if (bytesRead === 0) return decoder.end().trim().length === 0;
        if (decoder.write(buffer.subarray(0, bytesRead)).trim()) return false;
      }
    } finally {
      await fd.close();
    }
  } catch {
    // If file is unreadable, we treat it as empty/invalid for validation purposes
    return true;
  }
}

const BINARY_SNIFF_BYTES = 512;

/**
 * Heuristic: determine if a file is likely binary.
 * Delegates to the `isbinaryfile` package for UTF-8-aware detection.
 * When `fileSystemService` is provided, uses its binary-head capability instead
 * of accessing the host filesystem directly.
 */
export async function isBinaryFile(
  filePath: string,
  fileSystemService?: FileSystemService,
): Promise<boolean> {
  if (fileSystemService) {
    const caps = getFileSystemCapabilities(fileSystemService, filePath);
    if (
      !caps.binary ||
      typeof fileSystemService.readBinaryHead !== 'function'
    ) {
      return false;
    }
    try {
      const head = await fileSystemService.readBinaryHead(
        filePath,
        BINARY_SNIFF_BYTES,
      );
      if (head.length === 0) return false;
      return await isBinaryFileCheck(head, head.length);
    } catch (error) {
      if (
        isNodeError(error) &&
        (error.code === 'ENOENT' || error.code === 'EISDIR')
      ) {
        throw error;
      }
      debugLogger.warn(
        `Failed to check if file is binary: ${filePath}`,
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
  }

  try {
    const stats = await fsPromises.stat(filePath);
    if (!stats.isFile()) return false;
    return await isBinaryFileCheck(filePath, stats.size);
  } catch (error) {
    debugLogger.warn(
      `Failed to check if file is binary: ${filePath}`,
      error instanceof Error ? error.message : String(error),
    );
    return false;
  }
}

/**
 * Detects the type of file based on extension and content.
 * @param filePath Path to the file.
 * @param fileSystemService Optional filesystem backend for content sniffing.
 * @returns Promise that resolves to 'text', 'image', 'pdf', 'audio', 'video', 'binary' or 'svg'.
 */
export async function detectFileType(
  filePath: string,
  fileSystemService?: FileSystemService,
): Promise<'text' | 'image' | 'pdf' | 'audio' | 'video' | 'binary' | 'svg'> {
  const ext = path.extname(filePath).toLowerCase();

  // The mimetype for various TypeScript extensions (ts, mts, cts, tsx) can be
  // MPEG transport stream (a video format), but we want to assume these are
  // TypeScript files instead.
  if (['.ts', '.mts', '.cts'].includes(ext)) {
    return 'text';
  }

  if (ext === '.svg') {
    return 'svg';
  }

  const lookedUpMimeType = mime.getType(filePath); // Returns null if not found, or the mime type string
  if (lookedUpMimeType) {
    if (lookedUpMimeType.startsWith('image/')) {
      return 'image';
    }
    // Verify audio/video with content check to avoid MIME misidentification (#16888)
    if (
      lookedUpMimeType.startsWith('audio/') ||
      lookedUpMimeType.startsWith('video/')
    ) {
      if (!(await isBinaryFile(filePath, fileSystemService))) {
        return 'text';
      }
      return lookedUpMimeType.startsWith('audio/') ? 'audio' : 'video';
    }
    if (lookedUpMimeType === 'application/pdf') {
      return 'pdf';
    }
  }

  const supportedAudioMimeType = getSupportedAudioMimeTypeForFile(filePath);
  if (supportedAudioMimeType) {
    if (!(await isBinaryFile(filePath, fileSystemService))) {
      return 'text';
    }
    return 'audio';
  }

  // Stricter binary check for common non-text extensions before content check
  // These are often not well-covered by mime-types or might be misidentified.
  if (BINARY_EXTENSIONS.includes(ext)) {
    return 'binary';
  }

  // Fall back to content-based check if mime type wasn't conclusive for image/pdf
  // and it's not a known binary extension.
  if (await isBinaryFile(filePath, fileSystemService)) {
    return 'binary';
  }

  return 'text';
}

export interface ProcessedFileReadResult {
  llmContent: PartUnion; // string for text, Part for image/pdf/unreadable binary
  returnDisplay: string;
  error?: string; // Optional error message for the LLM if file processing failed
  errorType?: ToolErrorType; // Structured error type
  isTruncated?: boolean; // For text files, indicates if content was truncated
  originalLineCount?: number; // For text files
  linesShown?: [number, number]; // For text files [startLine, endLine] (1-based for display)
}

async function readRangeThroughService(
  filePath: string,
  fileSystemService: FileSystemService,
  options: ReadTextRangeOptions,
): Promise<ReadTextRangeResult> {
  if (typeof fileSystemService.readTextRange === 'function') {
    return fileSystemService.readTextRange(filePath, options);
  }
  const content = await fileSystemService.readTextFile(filePath);
  return sliceTextContent(content, options);
}

/**
 * Reads and processes a single file through the configured `FileSystemService`,
 * handling text (including streamed line-range reads on large files), images,
 * audio, video, SVG, and PDFs.
 *
 * @param filePath Absolute path to the file.
 * @param rootDirectory Absolute path to the project root for relative path display.
 * @param fileSystemService Configured filesystem backend used for all read operations.
 * @param startLine Optional 1-based line number to start reading from.
 * @param endLine Optional 1-based line number to end reading at (inclusive).
 * @returns ProcessedFileReadResult object.
 */
export async function processSingleFileContent(
  filePath: string,
  rootDirectory: string,
  fileSystemService: FileSystemService,
  startLine?: number,
  endLine?: number,
): Promise<ProcessedFileReadResult> {
  const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
  const relativePathForDisplay = path
    .relative(rootDirectory, filePath)
    .replace(/\\/g, '/');

  try {
    const caps = getFileSystemCapabilities(fileSystemService, filePath);
    let stats: FileSystemStats | undefined;

    if (caps.stat && typeof fileSystemService.stat === 'function') {
      stats = await fileSystemService.stat(filePath);
      if (stats.isDirectory) {
        return {
          llmContent:
            'Could not read file because the provided path is a directory, not a file.',
          returnDisplay: 'Path is a directory.',
          error: `Path is a directory, not a file: ${filePath}`,
          errorType: ToolErrorType.TARGET_IS_DIRECTORY,
        };
      }
    }

    const fileType = await detectFileType(filePath, fileSystemService);
    const hasExplicitRange = startLine !== undefined || endLine !== undefined;

    switch (fileType) {
      case 'binary': {
        if (
          !caps.stat &&
          caps.binary &&
          typeof fileSystemService.readBinaryHead === 'function'
        ) {
          await fileSystemService.readBinaryHead(filePath, 1);
        }
        return {
          llmContent: `Cannot display content of binary file: ${relativePathForDisplay}`,
          returnDisplay: `Skipped binary file: ${relativePathForDisplay}`,
        };
      }
      case 'svg': {
        const SVG_MAX_SIZE_BYTES = 1 * 1024 * 1024;
        if (stats && stats.size > SVG_MAX_SIZE_BYTES) {
          return {
            llmContent: `Cannot display content of SVG file larger than 1MB: ${relativePathForDisplay}`,
            returnDisplay: `Skipped large SVG file (>1MB): ${relativePathForDisplay}`,
          };
        }

        let content: string;
        if (
          caps.binary &&
          typeof fileSystemService.readBinaryFile === 'function'
        ) {
          try {
            const buf = await fileSystemService.readBinaryFile(
              filePath,
              SVG_MAX_SIZE_BYTES,
            );
            content = decodeBufferWithBOM(buf);
          } catch (err) {
            if (isNodeError(err) && err.code === 'FILE_TOO_LARGE') {
              return {
                llmContent: `Cannot display content of SVG file larger than 1MB: ${relativePathForDisplay}`,
                returnDisplay: `Skipped large SVG file (>1MB): ${relativePathForDisplay}`,
              };
            }
            throw err;
          }
        } else {
          content = await fileSystemService.readTextFile(filePath);
          if (Buffer.byteLength(content, 'utf8') > SVG_MAX_SIZE_BYTES) {
            return {
              llmContent: `Cannot display content of SVG file larger than 1MB: ${relativePathForDisplay}`,
              returnDisplay: `Skipped large SVG file (>1MB): ${relativePathForDisplay}`,
            };
          }
        }

        return {
          llmContent: content,
          returnDisplay: `Read SVG as text: ${relativePathForDisplay}`,
        };
      }
      case 'text': {
        if (!hasExplicitRange && stats && stats.size > MAX_FILE_SIZE_BYTES) {
          const fileSizeInMB = stats.size / (1024 * 1024);
          return {
            llmContent: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit.`,
            returnDisplay: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit.`,
            error: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit: ${filePath} (${fileSizeInMB.toFixed(2)}MB)`,
            errorType: ToolErrorType.FILE_TOO_LARGE,
          };
        }

        const isKnownLarge =
          stats !== undefined && stats.size > MAX_FILE_SIZE_BYTES;
        const rangeOptions: ReadTextRangeOptions = {
          startLine,
          endLine,
          maxLineLength: MAX_LINE_LENGTH_TEXT_FILE,
          defaultMaxLines: DEFAULT_MAX_LINES_TEXT_FILE,
          ...(isKnownLarge || stats === undefined
            ? { maxLines: DEFAULT_MAX_LINES_TEXT_FILE }
            : {}),
          ...(!hasExplicitRange ? { maxBytes: MAX_FILE_SIZE_BYTES } : {}),
          ...(isKnownLarge
            ? { stopEarlyThresholdBytes: 0 }
            : stats === undefined && hasExplicitRange
              ? { stopEarlyThresholdBytes: 256 * 1024 }
              : {}),
        };

        const rangeResult = await readRangeThroughService(
          filePath,
          fileSystemService,
          rangeOptions,
        );

        const actualStart = rangeResult.startLine;
        const sliceEnd = rangeResult.endLine;
        const originalLineCount = rangeResult.totalLineCount;
        const isTruncated =
          actualStart > 1 ||
          rangeResult.hasMoreLines ||
          rangeResult.linesWereTruncatedInLength;
        const llmContent = rangeResult.lines.join('\n');

        let returnDisplay = '';
        if (actualStart > 1 || rangeResult.hasMoreLines) {
          returnDisplay =
            originalLineCount !== undefined
              ? `Read lines ${actualStart}-${sliceEnd} of ${originalLineCount} from ${relativePathForDisplay}`
              : `Read lines ${actualStart}-${sliceEnd} from ${relativePathForDisplay}`;
          if (rangeResult.linesWereTruncatedInLength) {
            returnDisplay += ' (some lines were shortened)';
          }
        } else if (rangeResult.linesWereTruncatedInLength) {
          returnDisplay =
            originalLineCount !== undefined
              ? `Read all ${originalLineCount} lines from ${relativePathForDisplay} (some lines were shortened)`
              : `Read lines ${actualStart}-${sliceEnd} from ${relativePathForDisplay} (some lines were shortened)`;
        }

        return {
          llmContent,
          returnDisplay,
          isTruncated,
          originalLineCount,
          linesShown: [actualStart, sliceEnd],
        };
      }
      case 'audio': {
        const mimeType = getSupportedAudioMimeTypeForFile(filePath);
        if (!mimeType) {
          return {
            llmContent: `Could not read audio file because its format is not supported. Supported audio formats are ${SUPPORTED_AUDIO_FORMATS_DISPLAY}.`,
            returnDisplay: `Unsupported audio file format: ${relativePathForDisplay}`,
            error: `Unsupported audio file format for ${filePath}. Supported audio formats are ${SUPPORTED_AUDIO_FORMATS_DISPLAY}.`,
            errorType: ToolErrorType.READ_CONTENT_FAILURE,
          };
        }
        if (
          !caps.binary ||
          typeof fileSystemService.readBinaryFile !== 'function'
        ) {
          return {
            llmContent: `Cannot read audio file ${relativePathForDisplay}: the configured filesystem backend does not support binary reads.`,
            returnDisplay: `Unsupported binary read: ${relativePathForDisplay}`,
            error: `Configured filesystem backend does not support binary reads for ${filePath}`,
            errorType: ToolErrorType.READ_CONTENT_FAILURE,
          };
        }
        if (stats && stats.size > MAX_FILE_SIZE_BYTES) {
          const fileSizeInMB = stats.size / (1024 * 1024);
          return {
            llmContent: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit.`,
            returnDisplay: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit.`,
            error: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit: ${filePath} (${fileSizeInMB.toFixed(2)}MB)`,
            errorType: ToolErrorType.FILE_TOO_LARGE,
          };
        }
        const contentBuffer = await fileSystemService.readBinaryFile(
          filePath,
          MAX_FILE_SIZE_BYTES,
        );
        const base64Data = contentBuffer.toString('base64');
        return {
          llmContent: {
            inlineData: {
              data: base64Data,
              mimeType,
            },
          },
          returnDisplay: `Read audio file: ${relativePathForDisplay}`,
        };
      }
      case 'image':
      case 'pdf':
      case 'video': {
        if (
          !caps.binary ||
          typeof fileSystemService.readBinaryFile !== 'function'
        ) {
          return {
            llmContent: `Cannot read ${fileType} file ${relativePathForDisplay}: the configured filesystem backend does not support binary reads.`,
            returnDisplay: `Unsupported binary read: ${relativePathForDisplay}`,
            error: `Configured filesystem backend does not support binary reads for ${filePath}`,
            errorType: ToolErrorType.READ_CONTENT_FAILURE,
          };
        }
        if (stats && stats.size > MAX_FILE_SIZE_BYTES) {
          const fileSizeInMB = stats.size / (1024 * 1024);
          return {
            llmContent: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit.`,
            returnDisplay: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit.`,
            error: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit: ${filePath} (${fileSizeInMB.toFixed(2)}MB)`,
            errorType: ToolErrorType.FILE_TOO_LARGE,
          };
        }
        const mimeType =
          getSpecificMimeType(filePath) ?? 'application/octet-stream';
        const contentBuffer = await fileSystemService.readBinaryFile(
          filePath,
          MAX_FILE_SIZE_BYTES,
        );
        const base64Data = contentBuffer.toString('base64');
        return {
          llmContent: {
            inlineData: {
              data: base64Data,
              mimeType,
            },
          },
          returnDisplay: `Read ${fileType} file: ${relativePathForDisplay}`,
        };
      }
      default: {
        // Should not happen with current detectFileType logic
        const exhaustiveCheck: never = fileType;
        return {
          llmContent: `Unhandled file type: ${exhaustiveCheck}`,
          returnDisplay: `Skipped unhandled file type: ${relativePathForDisplay}`,
          error: `Unhandled file type for ${filePath}`,
        };
      }
    }
  } catch (error) {
    if (isNodeError(error)) {
      if (error.code === 'ENOENT') {
        return {
          llmContent:
            'Could not read file because no file was found at the specified path.',
          returnDisplay: 'File not found.',
          error: `File not found: ${filePath}`,
          errorType: ToolErrorType.FILE_NOT_FOUND,
        };
      }
      if (error.code === 'EISDIR') {
        return {
          llmContent:
            'Could not read file because the provided path is a directory, not a file.',
          returnDisplay: 'Path is a directory.',
          error: `Path is a directory, not a file: ${filePath}`,
          errorType: ToolErrorType.TARGET_IS_DIRECTORY,
        };
      }
      if (error.code === 'FILE_TOO_LARGE') {
        return {
          llmContent: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit.`,
          returnDisplay: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit.`,
          error: `File size exceeds the ${MAX_FILE_SIZE_MB}MB limit: ${filePath}`,
          errorType: ToolErrorType.FILE_TOO_LARGE,
        };
      }
    }

    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      llmContent: `Error reading file ${relativePathForDisplay}: ${errorMessage}`,
      returnDisplay: `Error reading file ${relativePathForDisplay}: ${errorMessage}`,
      error: `Error reading file ${filePath}: ${errorMessage}`,
      errorType: ToolErrorType.READ_CONTENT_FAILURE,
    };
  }
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fsPromises.access(filePath, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sanitizes a string for use as a filename part by removing path traversal
 * characters and other non-alphanumeric characters.
 */
export function sanitizeFilenamePart(part: string): string {
  return part.replace(/[^a-zA-Z0-9_-]/g, '_');
}

/**
 * Formats a truncated message for tool output.
 * Shows the first 20% and last 80% of the allowed characters with a marker in between.
 */
export function formatTruncatedToolOutput(
  contentStr: string,
  outputFile: string,
  maxChars: number,
): string {
  const budget = Number.isFinite(maxChars)
    ? Math.max(0, Math.floor(maxChars))
    : 0;
  if (contentStr.length <= budget) return contentStr;
  if (budget <= 0) {
    // Never fail open: a zero/negative/NaN budget must not return full content.
    return `Output too large (${contentStr.length.toLocaleString()} characters omitted). For full output see: ${outputFile}`;
  }

  const plannedHeadChars = Math.floor(budget * 0.2);
  let headChars = plannedHeadChars;
  if (headChars > 0 && headChars < contentStr.length) {
    const lastCode = contentStr.charCodeAt(headChars - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      headChars -= 1;
    }
  }

  const plannedTailChars = budget - plannedHeadChars;
  let tailStart = contentStr.length - plannedTailChars;
  if (tailStart > 0 && tailStart < contentStr.length) {
    const firstCode = contentStr.charCodeAt(tailStart);
    if (firstCode >= 0xdc00 && firstCode <= 0xdfff) {
      tailStart += 1;
    }
  }

  const head = contentStr.slice(0, headChars);
  const tail = contentStr.slice(tailStart);
  const tailChars = tail.length;
  const omittedChars = contentStr.length - headChars - tailChars;

  return `Output too large. Showing first ${headChars.toLocaleString()} and last ${tailChars.toLocaleString()} characters. For full output see: ${outputFile}
${head}

... [${omittedChars.toLocaleString()} characters omitted] ...

${tail}`;
}

/**
 * Saves tool output to a temporary file for later retrieval.
 */
export const TOOL_OUTPUTS_DIR = 'tool-outputs';
const CLEANUP_THROTTLE_MS = 15 * 60 * 1000;
const lastCleanupByDir = new Map<string, number>();

/**
 * Deletes spilled tool-output files older than `maxAgeMs` (default: 7 days)
 * inside `toolOutputBaseDir` and any empty `session-*` subdirectories.
 */
export async function cleanupExpiredToolOutputs(
  toolOutputBaseDir: string,
  maxAgeMs: number = 7 * 24 * 60 * 60 * 1000,
  now: number = Date.now(),
): Promise<number> {
  let removed = 0;
  const cutoff = now - maxAgeMs;
  try {
    const entries = await fsPromises.readdir(toolOutputBaseDir, {
      withFileTypes: true,
    });
    for (const entry of entries) {
      const fullPath = path.join(toolOutputBaseDir, entry.name);
      if (entry.isDirectory() && entry.name.startsWith('session-')) {
        removed += await cleanupExpiredToolOutputs(fullPath, maxAgeMs, now);
        try {
          const remaining = await fsPromises.readdir(fullPath);
          if (remaining.length === 0) {
            await fsPromises.rmdir(fullPath);
          }
        } catch {
          // Ignore best-effort empty directory cleanup
        }
      } else if (entry.isFile() && entry.name.endsWith('.txt')) {
        try {
          const stat = await fsPromises.stat(fullPath);
          if (stat.mtimeMs < cutoff) {
            await fsPromises.unlink(fullPath);
            removed++;
          }
        } catch {
          // Ignore missing/locked files
        }
      }
    }
  } catch {
    // Directory may not exist yet
  }
  return removed;
}

export async function saveTruncatedToolOutput(
  content: string,
  toolName: string,
  id: string | number, // Accept string (callId) or number (truncationId)
  projectTempDir: string,
  sessionId?: string,
): Promise<{ outputFile: string }> {
  const safeToolName = sanitizeFilenamePart(toolName).toLowerCase();
  const safeId = sanitizeFilenamePart(id.toString()).toLowerCase();
  const fileName = safeId.startsWith(safeToolName)
    ? `${safeId}.txt`
    : `${safeToolName}_${safeId}.txt`;

  const baseOutputDir = path.join(projectTempDir, TOOL_OUTPUTS_DIR);
  let toolOutputDir = baseOutputDir;
  if (sessionId) {
    const safeSessionId = sanitizeFilenamePart(sessionId);
    toolOutputDir = path.join(toolOutputDir, `session-${safeSessionId}`);
  }
  const outputFile = path.join(toolOutputDir, fileName);

  await fsPromises.mkdir(toolOutputDir, { recursive: true });
  await fsPromises.writeFile(outputFile, content);

  const now = Date.now();
  const lastCleanup = lastCleanupByDir.get(baseOutputDir) ?? 0;
  if (now - lastCleanup > CLEANUP_THROTTLE_MS) {
    lastCleanupByDir.set(baseOutputDir, now);
    void cleanupExpiredToolOutputs(baseOutputDir, undefined, now);
  }

  return { outputFile };
}
