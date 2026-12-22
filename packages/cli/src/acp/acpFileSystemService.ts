import {
  createUnsupportedCapabilityError,
  getFileSystemCapabilities,
  isWithinRoot,
  sliceTextContent,
  type FileSystemGlobEntry,
  type FileSystemGlobOptions,
  type FileSystemService,
  type FileSystemStats,
  type ReadTextRangeOptions,
  type ReadTextRangeResult,
  type ResolvedFileSystemCapabilities,
} from '@m31a/core';
import type * as acp from '@agentclientprotocol/sdk';
import os from 'node:os';
import path from 'node:path';

/**
 * ACP client-based implementation of FileSystemService
 */
export class AcpFileSystemService implements FileSystemService {
  private readonly m31aDir = path.join(os.homedir(), '.m31a');

  constructor(
    private readonly connection: acp.AgentSideConnection,
    private readonly sessionId: string,
    private readonly capabilities: acp.FileSystemCapabilities,
    private readonly fallback: FileSystemService,
    private readonly root: string,
  ) {}

  private shouldUseFallback(filePath: string): boolean {
    // Files inside the global CLI directory must always use the native file system,
    // even if the user runs the CLI directly from their home directory (which
    // would make the IDE's project root overlap with the global directory).
    return (
      !isWithinRoot(filePath, this.root) || isWithinRoot(filePath, this.m31aDir)
    );
  }

  private normalizeFileSystemError(err: unknown): never {
    const errorMessage = err instanceof Error ? err.message : String(err);
    if (
      errorMessage.includes('Resource not found') ||
      errorMessage.includes('ENOENT') ||
      errorMessage.includes('does not exist') ||
      errorMessage.includes('No such file')
    ) {
      const newErr = new Error(errorMessage) as NodeJS.ErrnoException;
      newErr.code = 'ENOENT';
      throw newErr;
    }
    if (
      errorMessage.toLowerCase().includes('is a directory') ||
      errorMessage.includes('EISDIR')
    ) {
      const newErr = new Error(errorMessage) as NodeJS.ErrnoException;
      newErr.code = 'EISDIR';
      throw newErr;
    }
    throw err;
  }

  getCapabilities(filePath: string): ResolvedFileSystemCapabilities {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(filePath)) {
      return getFileSystemCapabilities(this.fallback, filePath);
    }
    return {
      text: true,
      binary: false,
      stat: false,
      readdir: false,
      mkdir: false,
      glob: false,
      delete: false,
      realpath: false,
      write: Boolean(this.capabilities.writeTextFile),
      execute: false,
    };
  }

  async stat(filePath: string): Promise<FileSystemStats> {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(filePath)) {
      if (typeof this.fallback.stat === 'function') {
        return this.fallback.stat(filePath);
      }
      throw createUnsupportedCapabilityError(
        'stat',
        filePath,
        'ACP fallback filesystem backend',
      );
    }
    const err = createUnsupportedCapabilityError(
      'stat',
      filePath,
      'ACP filesystem backend',
    );
    err.message = `ACP filesystem backend does not support stat for '${filePath}'.`;
    throw err;
  }

  async lstat(filePath: string): Promise<FileSystemStats> {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(filePath)) {
      if (typeof this.fallback.lstat === 'function') {
        return this.fallback.lstat(filePath);
      }
      throw createUnsupportedCapabilityError(
        'stat',
        filePath,
        'ACP fallback filesystem backend',
      );
    }
    const err = createUnsupportedCapabilityError(
      'stat',
      filePath,
      'ACP filesystem backend',
    );
    err.message = `ACP filesystem backend does not support stat for '${filePath}'.`;
    throw err;
  }

  async exists(filePath: string): Promise<boolean> {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(filePath)) {
      if (typeof this.fallback.exists === 'function') {
        return this.fallback.exists(filePath);
      }
      if (typeof this.fallback.stat === 'function') {
        try {
          await this.fallback.stat(filePath);
          return true;
        } catch {
          return false;
        }
      }
      throw createUnsupportedCapabilityError(
        'stat',
        filePath,
        'ACP fallback filesystem backend',
      );
    }
    throw createUnsupportedCapabilityError(
      'stat',
      filePath,
      'ACP filesystem backend',
    );
  }

  async readDir(dirPath: string): Promise<string[]> {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(dirPath)) {
      if (typeof this.fallback.readDir === 'function') {
        return this.fallback.readDir(dirPath);
      }
      throw createUnsupportedCapabilityError(
        'readdir',
        dirPath,
        'ACP fallback filesystem backend',
      );
    }
    throw createUnsupportedCapabilityError(
      'readdir',
      dirPath,
      'ACP filesystem backend',
    );
  }

  async mkdir(
    dirPath: string,
    options?: { recursive?: boolean },
  ): Promise<void> {
    if (!this.capabilities.writeTextFile || this.shouldUseFallback(dirPath)) {
      if (typeof this.fallback.mkdir === 'function') {
        return this.fallback.mkdir(dirPath, options);
      }
      throw createUnsupportedCapabilityError(
        'mkdir',
        dirPath,
        'ACP fallback filesystem backend',
      );
    }
    throw createUnsupportedCapabilityError(
      'mkdir',
      dirPath,
      'ACP filesystem backend',
    );
  }

  async glob(
    patterns: string | string[],
    options: FileSystemGlobOptions,
  ): Promise<FileSystemGlobEntry[]> {
    if (
      !this.capabilities.readTextFile ||
      this.shouldUseFallback(options.cwd)
    ) {
      if (typeof this.fallback.glob === 'function') {
        return this.fallback.glob(patterns, options);
      }
      throw createUnsupportedCapabilityError(
        'glob',
        options.cwd,
        'ACP fallback filesystem backend',
      );
    }
    throw createUnsupportedCapabilityError(
      'glob',
      options.cwd,
      'ACP filesystem backend',
    );
  }

  async deleteFile(filePath: string): Promise<void> {
    if (!this.capabilities.writeTextFile || this.shouldUseFallback(filePath)) {
      if (typeof this.fallback.deleteFile === 'function') {
        return this.fallback.deleteFile(filePath);
      }
      throw createUnsupportedCapabilityError(
        'delete',
        filePath,
        'ACP fallback filesystem backend',
      );
    }
    throw createUnsupportedCapabilityError(
      'delete',
      filePath,
      'ACP filesystem backend',
    );
  }

  async resolveRealPath(filePath: string): Promise<string> {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(filePath)) {
      if (typeof this.fallback.resolveRealPath === 'function') {
        return this.fallback.resolveRealPath(filePath);
      }
      throw createUnsupportedCapabilityError(
        'realpath',
        filePath,
        'ACP fallback filesystem backend',
      );
    }
    throw createUnsupportedCapabilityError(
      'realpath',
      filePath,
      'ACP filesystem backend',
    );
  }

  async readBinaryHead(filePath: string, maxBytes: number): Promise<Buffer> {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(filePath)) {
      if (typeof this.fallback.readBinaryHead === 'function') {
        return this.fallback.readBinaryHead(filePath, maxBytes);
      }
    }
    throw new Error(
      `ACP filesystem backend does not support binary reads for '${filePath}'.`,
    );
  }

  async readBinaryFile(filePath: string, maxBytes?: number): Promise<Buffer> {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(filePath)) {
      if (typeof this.fallback.readBinaryFile === 'function') {
        return this.fallback.readBinaryFile(filePath, maxBytes);
      }
    }
    throw new Error(
      `ACP filesystem backend does not support binary reads for '${filePath}'.`,
    );
  }

  async readTextRange(
    filePath: string,
    options: ReadTextRangeOptions = {},
  ): Promise<ReadTextRangeResult> {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(filePath)) {
      if (typeof this.fallback.readTextRange === 'function') {
        return this.fallback.readTextRange(filePath, options);
      }
      const fallbackContent = await this.fallback.readTextFile(filePath);
      return sliceTextContent(fallbackContent, options);
    }

    const content = await this.readTextFile(filePath);
    return sliceTextContent(content, options);
  }

  async readTextFile(filePath: string): Promise<string> {
    if (!this.capabilities.readTextFile || this.shouldUseFallback(filePath)) {
      return this.fallback.readTextFile(filePath);
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      const response = await this.connection.readTextFile({
        path: filePath,
        sessionId: this.sessionId,
      });

      const content: unknown = response.content;
      if (typeof content !== 'string') {
        throw new Error('content must be a string'); // replace with other response type formats when modified in the future
      }
      return content;
    } catch (err: unknown) {
      this.normalizeFileSystemError(err);
    }
  }

  async writeTextFile(filePath: string, content: string): Promise<void> {
    if (!this.capabilities.writeTextFile || this.shouldUseFallback(filePath)) {
      return this.fallback.writeTextFile(filePath, content);
    }

    try {
      await this.connection.writeTextFile({
        path: filePath,
        content,
        sessionId: this.sessionId,
      });
    } catch (err: unknown) {
      this.normalizeFileSystemError(err);
    }
  }
}
