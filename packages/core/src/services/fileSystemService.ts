import { randomUUID } from 'node:crypto';
import fsCallback, { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isNodeError } from '../utils/errors.js';
import { resolveToRealPath } from '../utils/paths.js';
import {
  sliceTextContent,
  streamTextRangeFromBytes,
  type StreamTextRangeOptions,
  type StreamTextRangeResult,
} from '../utils/textRangeReader.js';

export { sliceTextContent };

export interface FileSystemStats {
  size: number;
  isFile: boolean;
  isDirectory: boolean;
  dev?: number;
  ino?: number;
}

export interface FileSystemCapabilities {
  text: boolean;
  binary: boolean;
  stat: boolean;
}

export type ReadTextRangeOptions = StreamTextRangeOptions;
export type ReadTextRangeResult = StreamTextRangeResult;

/**
 * Resolves the effective read capabilities for any `FileSystemService`
 * (including minimal test doubles that omit `getCapabilities`).
 */
export function getFileSystemCapabilities(
  service: FileSystemService,
  filePath: string,
): FileSystemCapabilities {
  if (typeof service.getCapabilities === 'function') {
    return service.getCapabilities(filePath);
  }
  return {
    text:
      typeof service.readTextRange === 'function' ||
      typeof service.readTextFile === 'function',
    binary:
      typeof service.readBinaryFile === 'function' ||
      typeof service.readBinaryHead === 'function',
    stat: typeof service.stat === 'function',
  };
}

const STREAM_CHUNK_SIZE = 64 * 1024;

/**
 * Compares two `Stats` / `FileSystemStats` snapshots to detect whether the
 * underlying file device (`dev`) or inode (`ino`) changed.
 */
export function hasFileIdentityChanged(
  a: Pick<FileSystemStats, 'dev' | 'ino'> | undefined,
  b: Pick<FileSystemStats, 'dev' | 'ino'> | undefined,
): boolean {
  if (
    !a ||
    !b ||
    a.dev === undefined ||
    a.ino === undefined ||
    b.dev === undefined ||
    b.ino === undefined
  ) {
    return false;
  }

  // Work around upstream libuv 1.49.x-1.50.0 issue on Windows (Node 22.12-22.16)
  // where path-based stat() reports dev: 0 while fstat() reports the volume serial number.
  const isWin32ZeroDev =
    process.platform === 'win32' && (a.dev === 0 || b.dev === 0);
  const devChanged = !isWin32ZeroDev && a.dev !== b.dev;
  return devChanged || a.ino !== b.ino;
}

function createFileTooLargeError(filePath: string, maxBytes: number): Error {
  const err = new Error(
    `File size exceeds maximum readable byte limit (${maxBytes} bytes): ${filePath}`,
  ) as NodeJS.ErrnoException;
  err.code = 'FILE_TOO_LARGE';
  return err;
}

/**
 * Interface for file system operations that may be delegated to different implementations
 */
export interface FileSystemService {
  /**
   * Read text content from a file
   *
   * @param filePath - The path to the file to read
   * @returns The file content as a string
   */
  readTextFile(filePath: string): Promise<string>;

  /**
   * Write text content to a file
   *
   * @param filePath - The path to the file to write
   * @param content - The content to write
   */
  writeTextFile(filePath: string, content: string): Promise<void>;

  /**
   * Delete a file if supported by the filesystem backend.
   *
   * @param filePath - The path to the file to delete
   */
  deleteFile?(filePath: string): Promise<void>;

  /**
   * Describe supported read capabilities for a given path.
   */
  getCapabilities?(filePath: string): FileSystemCapabilities;

  /**
   * Retrieve metadata for a file or directory (following symlinks).
   */
  stat?(filePath: string): Promise<FileSystemStats>;

  /**
   * Resolve a path to its canonical real path if supported by the backend.
   */
  resolveRealPath?(filePath: string): Promise<string>;

  /**
   * Read raw bytes from a file, optionally rejecting if it exceeds `maxBytes`.
   */
  readBinaryFile?(filePath: string, maxBytes?: number): Promise<Buffer>;

  /**
   * Read up to `maxBytes` from the beginning of a file for sniffing.
   */
  readBinaryHead?(filePath: string, maxBytes: number): Promise<Buffer>;

  /**
   * Read a line-bounded range (1-based inclusive) of a text file.
   */
  readTextRange?(
    filePath: string,
    options?: ReadTextRangeOptions,
  ): Promise<ReadTextRangeResult>;
}

/** Rename retries, for transient Windows lock errors. */
const RENAME_MAX_RETRIES = 5;

/**
 * Standard file system implementation
 */
export class StandardFileSystemService implements FileSystemService {
  getCapabilities(): FileSystemCapabilities {
    return { text: true, binary: true, stat: true };
  }

  async stat(filePath: string): Promise<FileSystemStats> {
    const stats = await fs.stat(filePath);
    const isDirectory = stats.isDirectory();
    return {
      size: stats.size,
      isFile:
        typeof stats.isFile === 'function' ? stats.isFile() : !isDirectory,
      isDirectory,
      dev: stats.dev,
      ino: stats.ino,
    };
  }

  async resolveRealPath(filePath: string): Promise<string> {
    return fs.realpath(filePath);
  }

  async readTextFile(filePath: string): Promise<string> {
    return fs.readFile(filePath, 'utf-8');
  }

  async readBinaryHead(filePath: string, maxBytes: number): Promise<Buffer> {
    if (maxBytes <= 0) {
      return Buffer.alloc(0);
    }
    return new Promise<Buffer>((resolve, reject) => {
      fsCallback.open(filePath, 'r', (openErr, fd) => {
        if (openErr) {
          reject(openErr);
          return;
        }
        const buf = Buffer.allocUnsafe(maxBytes);
        fsCallback.read(fd, buf, 0, maxBytes, 0, (readErr, bytesRead) => {
          fsCallback.close(fd, () => {
            if (readErr) {
              reject(readErr);
              return;
            }
            resolve(buf.subarray(0, bytesRead));
          });
        });
      });
    });
  }

  async readBinaryFile(
    filePath: string,
    maxBytes?: number,
    expectedStats?: Pick<FileSystemStats, 'size' | 'dev' | 'ino'>,
  ): Promise<Buffer> {
    const initialStats = expectedStats ?? (await fs.stat(filePath));
    if (maxBytes !== undefined && initialStats.size > maxBytes) {
      throw createFileTooLargeError(filePath, maxBytes);
    }

    let fileHandle: fs.FileHandle | undefined;
    let handleStats: Stats | undefined;

    try {
      if (typeof fs.open === 'function') {
        try {
          fileHandle = await fs.open(filePath, 'r');
        } catch {
          // If opening file descriptor failed or is mocked without stat, continue to readFile
        }
        if (fileHandle && typeof fileHandle.stat === 'function') {
          handleStats = await fileHandle.stat();
          if (hasFileIdentityChanged(initialStats, handleStats)) {
            throw new Error(
              `File device or inode changed during read: ${filePath}`,
            );
          }
          if (maxBytes !== undefined && handleStats.size > maxBytes) {
            throw createFileTooLargeError(filePath, maxBytes);
          }
        }
      }

      const contentBuffer = fileHandle
        ? await fileHandle.readFile()
        : await fs.readFile(filePath);

      if (maxBytes !== undefined && contentBuffer.length > maxBytes) {
        throw createFileTooLargeError(filePath, maxBytes);
      }

      let postStats: Stats | undefined;
      try {
        postStats = await fs.stat(filePath);
      } catch {
        // If post-stat failed due to file removal, ignore here
      }
      if (
        hasFileIdentityChanged(initialStats, postStats) ||
        hasFileIdentityChanged(handleStats, postStats)
      ) {
        throw new Error(
          `File device or inode changed during read: ${filePath}`,
        );
      }

      return contentBuffer;
    } finally {
      if (fileHandle) {
        await fileHandle.close().catch(() => {});
      }
    }
  }

  async readTextRange(
    filePath: string,
    options: ReadTextRangeOptions = {},
  ): Promise<ReadTextRangeResult> {
    const initialStats = await fs.stat(filePath);
    if (
      options.maxBytes !== undefined &&
      initialStats.size > options.maxBytes
    ) {
      throw createFileTooLargeError(filePath, options.maxBytes);
    }

    let fileHandle: fs.FileHandle | undefined;
    let handleStats: Stats | undefined;

    try {
      if (typeof fs.open === 'function') {
        try {
          fileHandle = await fs.open(filePath, 'r');
        } catch {
          // If opening descriptor failed or is mocked, fall back to readFile below
        }
        if (fileHandle && typeof fileHandle.stat === 'function') {
          handleStats = await fileHandle.stat();
          if (hasFileIdentityChanged(initialStats, handleStats)) {
            throw new Error(
              `File device or inode changed during read: ${filePath}`,
            );
          }
          if (
            options.maxBytes !== undefined &&
            handleStats.size > options.maxBytes
          ) {
            throw createFileTooLargeError(filePath, options.maxBytes);
          }
        }
      }

      let result: ReadTextRangeResult;
      if (fileHandle && typeof fileHandle.read === 'function') {
        const chunkStream = (async function* () {
          let position = 0;
          const buffer = Buffer.allocUnsafe(STREAM_CHUNK_SIZE);
          while (true) {
            const { bytesRead } = await fileHandle.read(
              buffer,
              0,
              STREAM_CHUNK_SIZE,
              position,
            );
            if (bytesRead === 0) {
              break;
            }
            position += bytesRead;
            yield Buffer.from(buffer.subarray(0, bytesRead));
          }
        })();
        result = await streamTextRangeFromBytes(chunkStream, options);
      } else {
        const fullBuffer = fileHandle
          ? await fileHandle.readFile()
          : await fs.readFile(filePath);
        result = await streamTextRangeFromBytes(
          (async function* () {
            if (fullBuffer.length > 0) {
              yield fullBuffer;
            }
          })(),
          options,
        );
      }

      let postStats: Stats | undefined;
      try {
        postStats = await fs.stat(filePath);
      } catch {
        // Ignore post-stat failure if file removed concurrently
      }
      if (
        hasFileIdentityChanged(initialStats, postStats) ||
        hasFileIdentityChanged(handleStats, postStats)
      ) {
        throw new Error(
          `File device or inode changed during read: ${filePath}`,
        );
      }

      return result;
    } finally {
      if (fileHandle) {
        await fileHandle.close().catch(() => {});
      }
    }
  }

  async deleteFile(filePath: string): Promise<void> {
    await fs.unlink(filePath);
  }

  /**
   * Writes `content` to `filePath` atomically.
   *
   * A plain `fs.writeFile` truncates the destination and then streams the
   * content in chunks, so anything reading the file concurrently can observe
   * a truncated prefix. Writing to a sibling temp file and renaming it into
   * place means an observer sees either the old file or the new one.
   *
   * The one exception is a destination with multiple hard links, which is
   * written in place so that every link keeps seeing the same content.
   */
  async writeTextFile(filePath: string, content: string): Promise<void> {
    // When filePath is a symlink, resolve to its real target path so that the
    // rename updates the underlying target file rather than replacing the
    // symlink itself with a regular file.
    let realPath = filePath;
    try {
      realPath = resolveToRealPath(filePath);
    } catch {
      try {
        const dir = path.dirname(filePath);
        const base = path.basename(filePath);
        realPath = path.join(resolveToRealPath(dir), base);
      } catch {
        realPath = filePath;
      }
    }

    const existingStats = await this.statIfExists(realPath);

    if (existingStats !== undefined) {
      // A rename is governed by the directory's permissions alone, so without
      // this check an atomic replace would silently overwrite a read-only
      // file that a plain write refuses with EACCES.
      await this.assertWritable(realPath);

      // Hard links share one inode. Renaming a temp file over this name would
      // point it at a new inode and leave the other names on the old content,
      // so write in place instead, trading atomicity for keeping the links
      // together.
      if (existingStats.nlink > 1) {
        await fs.writeFile(realPath, content, 'utf-8');
        return;
      }
    }

    // The temp file must share a directory with the destination so that the
    // rename stays within one filesystem, and must be uniquely named so that
    // concurrent writers do not clobber each other's temp file.
    const tmpPath = `${realPath}.${randomUUID()}.tmp`;

    // A fresh temp file does not inherit the destination's permissions, so
    // without this, replacing a 0600 file would silently widen it to the
    // default mode.
    const existingMode =
      existingStats === undefined ? undefined : existingStats.mode & 0o777;

    try {
      // Create the temp file already carrying the destination's mode, so the
      // content is never briefly readable through a wider default mode. The
      // mode is masked by umask, so this can only be more restrictive.
      await fs.writeFile(tmpPath, content, {
        encoding: 'utf-8',
        ...(existingMode !== undefined ? { mode: existingMode } : {}),
      });

      if (existingMode !== undefined) {
        try {
          // Correct any narrowing that umask applied above. Best effort: some
          // filesystems (FAT32, exFAT, a few NFS/CIFS mounts) and restricted
          // sandboxes reject chmod with EPERM/ENOTSUP, and permissions must
          // not be the reason a write fails.
          await fs.chmod(tmpPath, existingMode);
        } catch {
          // Keep whatever mode the temp file was created with.
        }
      }

      await this.renameWithRetry(tmpPath, realPath);
    } catch (error) {
      await fs.rm(tmpPath, { force: true }).catch(() => {
        // Best effort: the original error is the one worth reporting.
      });
      throw error;
    }
  }

  private async statIfExists(filePath: string): Promise<Stats | undefined> {
    try {
      return await fs.stat(filePath);
    } catch {
      // New file, or a destination we cannot stat; treat it as absent.
      return undefined;
    }
  }

  /**
   * Rejects with the same error a plain write would raise when `filePath`
   * exists but is not writable.
   */
  private async assertWritable(filePath: string): Promise<void> {
    try {
      await fs.access(filePath, constants.W_OK);
    } catch (error) {
      // libuv reports a read-only file as EPERM on Windows, whereas opening it
      // for writing fails with EACCES there as it does everywhere else. Keep
      // the code a plain write would have produced so that callers classify
      // the failure as a permission error on every platform.
      if (
        process.platform === 'win32' &&
        isNodeError(error) &&
        error.code === 'EPERM'
      ) {
        throw Object.assign(
          new Error(`EACCES: permission denied, access '${filePath}'`),
          { code: 'EACCES', path: filePath, syscall: 'access' },
        );
      }
      throw error;
    }
  }

  private async renameWithRetry(from: string, to: string): Promise<void> {
    for (let attempt = 0; attempt < RENAME_MAX_RETRIES; attempt++) {
      try {
        await fs.rename(from, to);
        return;
      } catch (error: unknown) {
        // Windows can transiently refuse a rename while another process has
        // the destination open (antivirus, editors, watchers).
        const code = isNodeError(error) ? error.code : '';
        const isRetryable =
          code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
        if (!isRetryable || attempt === RENAME_MAX_RETRIES - 1) {
          throw error;
        }
        const delayMs = Math.pow(2, attempt) * 50;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
}
