import { spawn } from 'node:child_process';
import path from 'node:path';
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
    const supportsVirtual =
      typeof this.sandboxManager.supportsVirtualCommand === 'function';
    const supportsGlob =
      supportsVirtual && this.sandboxManager.supportsVirtualCommand!('__glob');
    const supportsStat =
      supportsVirtual &&
      this.sandboxManager.supportsVirtualCommand!('__stat') &&
      this.sandboxManager.supportsVirtualCommand!('__lstat');
    const supportsReaddir =
      supportsVirtual &&
      this.sandboxManager.supportsVirtualCommand!('__readdir');
    return {
      text: true,
      binary: true,
      stat: supportsStat,
      readdir: supportsReaddir,
      mkdir: false,
      glob: supportsGlob,
      delete: false,
      realpath: false,
      write: true,
      execute: true,
    };
  }

  private async runReadOnlyJsonVirtualCommand(
    command: '__stat' | '__lstat' | '__readdir',
    targetPath: string,
    capability: 'stat' | 'readdir',
  ): Promise<object> {
    const supported =
      typeof this.sandboxManager.supportsVirtualCommand === 'function' &&
      this.sandboxManager.supportsVirtualCommand(command);
    if (!supported) {
      throw createUnsupportedCapabilityError(
        capability,
        targetPath,
        'Sandbox filesystem backend',
      );
    }

    const safePath = this.sanitizeAndValidatePath(targetPath, 'read');
    // `lstat` must inspect the link itself, not its target. Validation still
    // uses the canonical path, but the virtual command receives the original
    // lexical path so symlink metadata is preserved.
    const commandPath =
      command === '__lstat' ? path.resolve(targetPath) : safePath;
    const prepared = await this.sandboxManager.prepareCommand({
      command,
      args: [commandPath],
      cwd: this.cwd,
      env: process.env,
    });

    try {
      return await new Promise<object>((resolve, reject) => {
        let stdout = '';
        let stderr = '';
        const MAX_META_BYTES = 8 * 1024 * 1024;
        let stdoutBytes = 0;

        const child = spawn(prepared.program, prepared.args, {
          cwd: this.cwd,
          env: prepared.env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        child.stdout?.on('data', (data: Buffer | string) => {
          const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
          stdoutBytes += chunk.length;
          if (stdoutBytes > MAX_META_BYTES) {
            child.kill?.('SIGKILL');
            reject(
              new Error(
                `Sandbox Error: ${command} output exceeded maximum allowed size for '${safePath}'.`,
              ),
            );
            return;
          }
          stdout += chunk.toString('utf8');
        });

        child.stderr?.on('data', (data: Buffer | string) => {
          if (stderr.length < 4096) {
            stderr += data.toString();
          }
        });

        child.on('error', (err) => {
          reject(
            new Error(
              `Sandbox Error: Failed to spawn ${command} for '${safePath}': ${err.message}`,
            ),
          );
        });

        child.on('close', (code) => {
          if (code !== 0) {
            reject(
              new Error(
                `Sandbox Error: ${command} failed for '${safePath}'. Exit code ${code}.${stderr ? ` Details: ${stderr.trim()}` : ''}`,
              ),
            );
            return;
          }
          try {
            const parsed: unknown = JSON.parse(stdout.trim());
            if (
              !parsed ||
              typeof parsed !== 'object' ||
              Array.isArray(parsed)
            ) {
              throw new Error('Expected JSON object.');
            }
            resolve(parsed);
          } catch (err) {
            reject(
              new Error(
                `Sandbox Error: Failed to parse ${command} output for '${safePath}': ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
          }
        });
      });
    } finally {
      prepared.cleanup?.();
    }
  }

  private async statWithCommand(
    filePath: string,
    command: '__stat' | '__lstat',
  ): Promise<FileSystemStats> {
    interface SandboxStatPayload {
      exists?: boolean;
      code?: string;
      size?: number;
      isFile?: boolean;
      isDirectory?: boolean;
      isSymbolicLink?: boolean;
      mtimeMs?: number;
      dev?: number;
      ino?: number;
    }
    const isStatPayload = (value: object): value is SandboxStatPayload => {
      if (
        'exists' in value &&
        value.exists !== undefined &&
        typeof value.exists !== 'boolean'
      ) {
        return false;
      }
      if (
        'code' in value &&
        value.code !== undefined &&
        typeof value.code !== 'string'
      ) {
        return false;
      }
      if (
        'size' in value &&
        value.size !== undefined &&
        typeof value.size !== 'number'
      ) {
        return false;
      }
      if (
        'mtimeMs' in value &&
        value.mtimeMs !== undefined &&
        typeof value.mtimeMs !== 'number'
      ) {
        return false;
      }
      return true;
    };
    const raw = await this.runReadOnlyJsonVirtualCommand(
      command,
      filePath,
      'stat',
    );
    if (!isStatPayload(raw)) {
      throw new Error(
        `Sandbox Error: Invalid ${command} payload for '${filePath}'.`,
      );
    }
    const result = raw;
    if (result.exists === false) {
      const code = typeof result.code === 'string' ? result.code : 'ENOENT';
      const err = new Error(
        `${code}: no such file or directory, ${command === '__lstat' ? 'lstat' : 'stat'} '${filePath}'`,
      ) as NodeJS.ErrnoException;
      err.code = code;
      throw err;
    }
    const mtimeMs = typeof result.mtimeMs === 'number' ? result.mtimeMs : 0;
    return {
      size: typeof result.size === 'number' ? result.size : 0,
      isFile: Boolean(result.isFile),
      isDirectory: Boolean(result.isDirectory),
      isSymbolicLink: Boolean(result.isSymbolicLink),
      mtimeMs,
      mtime: new Date(mtimeMs),
      ...(typeof result.dev === 'number' ? { dev: result.dev } : {}),
      ...(typeof result.ino === 'number' ? { ino: result.ino } : {}),
    };
  }

  async stat(filePath: string): Promise<FileSystemStats> {
    return this.statWithCommand(filePath, '__stat');
  }

  async lstat(filePath: string): Promise<FileSystemStats> {
    return this.statWithCommand(filePath, '__lstat');
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await this.stat(filePath);
      return true;
    } catch (err) {
      if (
        isNodeError(err) &&
        (err.code === 'ENOENT' || err.code === 'ENOTDIR')
      ) {
        return false;
      }
      throw err;
    }
  }

  async readDir(dirPath: string): Promise<string[]> {
    interface SandboxReaddirPayload {
      exists?: boolean;
      code?: string;
      entries?: unknown[];
    }
    const isReaddirPayload = (
      value: object,
    ): value is SandboxReaddirPayload => {
      if (
        'exists' in value &&
        value.exists !== undefined &&
        typeof value.exists !== 'boolean'
      ) {
        return false;
      }
      if (
        'code' in value &&
        value.code !== undefined &&
        typeof value.code !== 'string'
      ) {
        return false;
      }
      if (
        'entries' in value &&
        value.entries !== undefined &&
        !Array.isArray(value.entries)
      ) {
        return false;
      }
      return true;
    };
    const raw = await this.runReadOnlyJsonVirtualCommand(
      '__readdir',
      dirPath,
      'readdir',
    );
    if (!isReaddirPayload(raw)) {
      throw new Error(
        `Sandbox Error: Invalid __readdir payload for '${dirPath}'.`,
      );
    }
    const result = raw;
    if (result.exists === false) {
      const code = typeof result.code === 'string' ? result.code : 'ENOENT';
      const err = new Error(
        `${code}: no such file or directory, scandir '${dirPath}'`,
      ) as NodeJS.ErrnoException;
      err.code = code;
      throw err;
    }
    if (!Array.isArray(result.entries)) {
      throw new Error(
        `Sandbox Error: Invalid __readdir output for '${dirPath}'.`,
      );
    }
    return result.entries.map((entry) => String(entry));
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
