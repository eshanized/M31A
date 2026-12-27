import { spawn } from 'node:child_process';
import {
  createUnsupportedCapabilityError,
  type FileSystemGlobEntry,
  type FileSystemGlobOptions,
  type FileSystemService,
  type FileSystemStats,
  type ReadTextRangeOptions,
  type ReadTextRangeResult,
  type ResolvedFileSystemCapabilities,
} from './fileSystemService.js';
import {
  type SandboxedCommand,
  type SandboxManager,
} from './sandboxManager.js';
import {
  DEFAULT_MAX_SANDBOX_GLOB_OUTPUT_BYTES,
  buildSandboxGlobPayload,
  parseSandboxGlobOutput,
  resolveSandboxGlobTimeoutMs,
} from '../sandbox/utils/sandboxGlob.js';
import { debugLogger } from '../utils/debugLogger.js';
import { isNodeError } from '../utils/errors.js';
import { resolveToRealPath, isSubpath } from '../utils/paths.js';
import { streamTextRangeFromBytes } from '../utils/textRangeReader.js';

function buildSandboxReadError(
  filePath: string,
  code: number | null,
  stderrOutput: string,
): Error {
  const lower = stderrOutput.toLowerCase();
  const isEnoent =
    lower.includes('no such file or directory') ||
    lower.includes('enoent') ||
    lower.includes('could not find file') ||
    lower.includes('could not find a part of the path');
  const isEisdir = lower.includes('is a directory') || lower.includes('eisdir');

  const err = new Error(
    `Sandbox Error: read_file failed for '${filePath}'. Exit code ${code}. ${stderrOutput ? 'Details: ' + stderrOutput : ''}`,
  ) as NodeJS.ErrnoException;
  if (isEnoent) {
    err.code = 'ENOENT';
  } else if (isEisdir) {
    err.code = 'EISDIR';
  }
  return err;
}

/**
 * A FileSystemService implementation that performs operations through a sandbox.
 */
export class SandboxedFileSystemService implements FileSystemService {
  constructor(
    private sandboxManager: SandboxManager,
    private cwd: string,
    private validateReadPath?: (absolutePath: string) => string | null,
  ) {}

  private sanitizeAndValidatePath(
    filePath: string,
    access: 'read' | 'write',
  ): string {
    const resolvedPath = resolveToRealPath(filePath);

    // A read has already passed Config's central read policy. The exact file
    // is then granted to the sandbox for this __read invocation only.
    if (access === 'read' && this.validateReadPath) {
      const validationError = this.validateReadPath(resolvedPath);
      if (validationError) {
        throw new Error(validationError);
      }
      return resolvedPath;
    }

    const workspace = resolveToRealPath(this.sandboxManager.getWorkspace());

    if (isSubpath(workspace, resolvedPath) || workspace === resolvedPath) {
      return resolvedPath;
    }

    // Check if the path is explicitly allowed by the sandbox manager
    const options = this.sandboxManager.getOptions();
    const allowedPaths = options?.includeDirectories ?? [];

    for (const allowed of allowedPaths) {
      const resolvedAllowed = resolveToRealPath(allowed);
      if (
        isSubpath(resolvedAllowed, resolvedPath) ||
        resolvedAllowed === resolvedPath
      ) {
        return resolvedPath;
      }
    }

    throw new Error(
      `Access denied: Path '${filePath}' is outside the workspace and not in allowed paths.`,
    );
  }

  getCapabilities(): ResolvedFileSystemCapabilities {
    const supportsGlob =
      typeof this.sandboxManager.supportsVirtualCommand === 'function' &&
      this.sandboxManager.supportsVirtualCommand('__glob');
    return {
      text: true,
      binary: true,
      stat: false,
      readdir: false,
      mkdir: false,
      glob: supportsGlob,
      delete: false,
      realpath: false,
      write: true,
      execute: true,
    };
  }

  async stat(filePath: string): Promise<FileSystemStats> {
    throw createUnsupportedCapabilityError(
      'stat',
      filePath,
      'Sandbox filesystem backend',
    );
  }

  async lstat(filePath: string): Promise<FileSystemStats> {
    throw createUnsupportedCapabilityError(
      'stat',
      filePath,
      'Sandbox filesystem backend',
    );
  }

  async exists(filePath: string): Promise<boolean> {
    throw createUnsupportedCapabilityError(
      'stat',
      filePath,
      'Sandbox filesystem backend',
    );
  }

  async readDir(dirPath: string): Promise<string[]> {
    throw createUnsupportedCapabilityError(
      'readdir',
      dirPath,
      'Sandbox filesystem backend',
    );
  }

  async mkdir(dirPath: string): Promise<void> {
    throw createUnsupportedCapabilityError(
      'mkdir',
      dirPath,
      'Sandbox filesystem backend',
    );
  }

  async glob(
    patterns: string | string[],
    options: FileSystemGlobOptions,
  ): Promise<FileSystemGlobEntry[]> {
    const supportsGlob =
      typeof this.sandboxManager.supportsVirtualCommand === 'function' &&
      this.sandboxManager.supportsVirtualCommand('__glob');
    if (!supportsGlob) {
      throw createUnsupportedCapabilityError(
        'glob',
        options.cwd,
        'Sandbox filesystem backend',
      );
    }

    if (options.signal?.aborted) {
      const abortErr = new Error('Glob search aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const safeCwd = this.sanitizeAndValidatePath(options.cwd, 'read');
    const timeoutMs = resolveSandboxGlobTimeoutMs(options.timeoutMs);
    const payload = buildSandboxGlobPayload(
      patterns,
      { ...options, cwd: safeCwd, timeoutMs },
      [safeCwd],
    );
    const prepared = await this.sandboxManager.prepareCommand({
      command: '__glob',
      args: [safeCwd],
      cwd: safeCwd,
      env: process.env,
      policy: {
        additionalPermissions: {
          fileSystem: {
            read: [safeCwd],
          },
        },
      },
    });

    try {
      return await new Promise<FileSystemGlobEntry[]>((resolve, reject) => {
        let settled = false;
        let outputBytes = 0;
        const stdoutChunks: Buffer[] = [];
        let stderrOutput = '';
        let timeoutId: NodeJS.Timeout | undefined;

        const child = spawn(prepared.program, prepared.args, {
          cwd: safeCwd,
          env: prepared.env,
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        const cleanupTimersAndListeners = () => {
          if (timeoutId !== undefined) {
            clearTimeout(timeoutId);
            timeoutId = undefined;
          }
          if (options.signal && onAbort) {
            options.signal.removeEventListener('abort', onAbort);
          }
        };

        const finishReject = (err: Error) => {
          if (settled) return;
          settled = true;
          cleanupTimersAndListeners();
          reject(err);
        };

        const onAbort = () => {
          if (typeof child.kill === 'function') {
            child.kill('SIGKILL');
          }
          const abortErr = new Error('Glob search aborted');
          abortErr.name = 'AbortError';
          finishReject(abortErr);
        };

        timeoutId = setTimeout(() => {
          if (typeof child.kill === 'function') {
            child.kill('SIGKILL');
          }
          const timeoutErr = new Error(
            `Sandbox Error: glob timed out after ${timeoutMs}ms for '${safeCwd}'. Refine the pattern or dir_path.`,
          ) as NodeJS.ErrnoException;
          timeoutErr.code = 'ETIMEDOUT';
          finishReject(timeoutErr);
        }, timeoutMs);
        timeoutId.unref?.();

        if (options.signal) {
          if (options.signal.aborted) {
            onAbort();
            return;
          }
          options.signal.addEventListener('abort', onAbort, { once: true });
        }

        child.stdout?.on('data', (data: Buffer | string) => {
          if (settled) return;
          const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
          outputBytes += chunk.length;
          if (outputBytes > DEFAULT_MAX_SANDBOX_GLOB_OUTPUT_BYTES) {
            if (typeof child.kill === 'function') {
              child.kill('SIGKILL');
            }
            finishReject(
              new Error(
                `Sandbox Error: glob output exceeded maximum allowed size (${DEFAULT_MAX_SANDBOX_GLOB_OUTPUT_BYTES} bytes) for '${safeCwd}'.`,
              ),
            );
            return;
          }
          stdoutChunks.push(chunk);
        });

        child.stderr?.on('data', (data: Buffer | string) => {
          if (stderrOutput.length < 4096) {
            stderrOutput += data.toString();
          }
        });

        child.stdin?.on('error', (err) => {
          if (isNodeError(err) && err.code === 'EPIPE') {
            return;
          }
          debugLogger.debug(
            `Sandbox glob stdin error for '${safeCwd}': ${err.message}`,
          );
        });

        child.on('error', (err) => {
          finishReject(
            new Error(
              `Sandbox Error: Failed to spawn glob for '${safeCwd}': ${err.message}`,
            ),
          );
        });

        child.on('close', (code) => {
          if (settled) return;
          settled = true;
          cleanupTimersAndListeners();
          if (code !== 0) {
            reject(
              new Error(
                `Sandbox Error: glob failed for '${safeCwd}'. Exit code ${code}.${stderrOutput ? ` Details: ${stderrOutput.trim()}` : ''}`,
              ),
            );
            return;
          }
          try {
            const parsed = parseSandboxGlobOutput(
              Buffer.concat(stdoutChunks).toString('utf8'),
            );
            options.onResultMetadata?.({ truncated: parsed.truncated });
            resolve(parsed.entries);
          } catch (err) {
            reject(
              new Error(
                `Sandbox Error: failed to parse glob output for '${safeCwd}': ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
          }
        });

        child.stdin?.write(JSON.stringify(payload));
        child.stdin?.end();
      });
    } finally {
      prepared.cleanup?.();
    }
  }

  async deleteFile(filePath: string): Promise<void> {
    throw createUnsupportedCapabilityError(
      'delete',
      filePath,
      'Sandbox filesystem backend',
    );
  }

  async resolveRealPath(filePath: string): Promise<string> {
    throw createUnsupportedCapabilityError(
      'realpath',
      filePath,
      'Sandbox filesystem backend',
    );
  }

  private async prepareRead(filePath: string): Promise<SandboxedCommand> {
    const safePath = this.sanitizeAndValidatePath(filePath, 'read');
    return this.sandboxManager.prepareCommand({
      command: '__read',
      args: [safePath],
      cwd: this.cwd,
      env: process.env,
      policy: {
        allowedPaths: [safePath],
      },
    });
  }

  private async *streamSandboxRead(
    filePath: string,
  ): AsyncGenerator<Buffer, void, unknown> {
    const prepared = await this.prepareRead(filePath);
    const child = spawn(prepared.program, prepared.args, {
      cwd: this.cwd,
      env: prepared.env,
    });

    const queue: Buffer[] = [];
    let stderrOutput = '';
    let ended = false;
    let failure: Error | null = null;
    let cancelled = false;
    let notify: (() => void) | null = null;

    const wake = () => {
      const fn = notify;
      notify = null;
      fn?.();
    };

    child.stdout?.on('data', (data: Buffer | string) => {
      if (cancelled) return;
      queue.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
      wake();
    });

    child.stderr?.on('data', (data: Buffer | string) => {
      stderrOutput += data.toString();
    });

    child.on('error', (err) => {
      if (cancelled) return;
      failure = new Error(
        `Sandbox Error: Failed to spawn read_file for '${filePath}': ${err.message}`,
      );
      ended = true;
      wake();
    });

    child.on('close', (code) => {
      if (cancelled) {
        ended = true;
        wake();
        return;
      }
      if (code !== 0) {
        failure = buildSandboxReadError(filePath, code, stderrOutput);
      }
      ended = true;
      wake();
    });

    try {
      while (true) {
        while (queue.length > 0) {
          yield queue.shift()!;
        }
        if (failure) {
          throw failure;
        }
        if (ended) {
          return;
        }
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
    } finally {
      cancelled = true;
      if (!ended && typeof child.kill === 'function') {
        child.kill();
      }
      prepared.cleanup?.();
    }
  }

  async readBinaryHead(filePath: string, maxBytes: number): Promise<Buffer> {
    if (maxBytes <= 0) {
      return Buffer.alloc(0);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of this.streamSandboxRead(filePath)) {
      const remaining = maxBytes - total;
      if (chunk.length >= remaining) {
        chunks.push(chunk.subarray(0, remaining));
        total = maxBytes;
        break;
      }
      chunks.push(chunk);
      total += chunk.length;
    }
    return Buffer.concat(chunks, total);
  }

  async readBinaryFile(filePath: string, maxBytes?: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of this.streamSandboxRead(filePath)) {
      total += chunk.length;
      if (maxBytes !== undefined && total > maxBytes) {
        const err = new Error(
          `File size exceeds maximum readable byte limit (${maxBytes} bytes): ${filePath}`,
        ) as NodeJS.ErrnoException;
        err.code = 'FILE_TOO_LARGE';
        throw err;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }

  async readTextFile(filePath: string): Promise<string> {
    const buffer = await this.readBinaryFile(filePath);
    return buffer.toString('utf8');
  }

  async readTextRange(
    filePath: string,
    options: ReadTextRangeOptions = {},
  ): Promise<ReadTextRangeResult> {
    return streamTextRangeFromBytes(this.streamSandboxRead(filePath), options);
  }

  async writeTextFile(filePath: string, content: string): Promise<void> {
    const safePath = this.sanitizeAndValidatePath(filePath, 'write');
    const prepared = await this.sandboxManager.prepareCommand({
      command: '__write',
      args: [safePath],
      cwd: this.cwd,
      env: process.env,
      policy: {
        allowedPaths: [safePath],
        additionalPermissions: {
          fileSystem: {
            write: [safePath],
          },
        },
      },
    });

    try {
      return await new Promise((resolve, reject) => {
        // Direct spawn is necessary here for streaming large file contents.

        const child = spawn(prepared.program, prepared.args, {
          cwd: this.cwd,
          env: prepared.env,
        });

        child.stdin?.on('error', (err) => {
          // Silently ignore EPIPE errors on stdin, they will be caught by the process error/close listeners
          if (isNodeError(err) && err.code === 'EPIPE') {
            return;
          }
          debugLogger.error(
            `Sandbox Error: stdin error for '${filePath}': ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });

        child.stdin?.write(content);
        child.stdin?.end();

        let error = '';
        child.stderr?.on('data', (data) => {
          error += data.toString();
        });

        child.on('close', (code) => {
          if (code === 0) {
            resolve();
          } else {
            reject(
              new Error(
                `Sandbox Error: write_file failed for '${filePath}'. Exit code ${code}. ${error ? 'Details: ' + error : ''}`,
              ),
            );
          }
        });

        child.on('error', (err) => {
          reject(
            new Error(
              `Sandbox Error: Failed to spawn write_file for '${filePath}': ${err.message}`,
            ),
          );
        });
      });
    } finally {
      prepared.cleanup?.();
    }
  }
}
