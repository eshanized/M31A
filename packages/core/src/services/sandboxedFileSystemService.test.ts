import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type Mock,
} from 'vitest';
import { SandboxedFileSystemService } from './sandboxedFileSystemService.js';
import type {
  SandboxManager,
  SandboxRequest,
  SandboxedCommand,
  GlobalSandboxOptions,
} from './sandboxManager.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { Writable } from 'node:stream';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
}));

class MockSandboxManager implements SandboxManager {
  prepareCommand = vi.fn(
    async (req: SandboxRequest): Promise<SandboxedCommand> => ({
      program: 'sandbox.exe',
      args: ['0', req.cwd, req.command, ...req.args],
      env: req.env || {},
    }),
  );

  isKnownSafeCommand(): boolean {
    return false;
  }

  isDangerousCommand(): boolean {
    return false;
  }

  parseDenials(): undefined {
    return undefined;
  }

  getWorkspace(): string {
    return path.resolve('/workspace');
  }

  getOptions(): GlobalSandboxOptions | undefined {
    return {
      workspace: path.resolve('/workspace'),
      includeDirectories: [path.resolve('/test/cwd')],
    };
  }
}

describe('SandboxedFileSystemService', () => {
  let sandboxManager: MockSandboxManager;
  let service: SandboxedFileSystemService;
  const cwd = path.resolve('/test/cwd');

  beforeEach(() => {
    sandboxManager = new MockSandboxManager();
    service = new SandboxedFileSystemService(sandboxManager, cwd);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should read an authorized external file without granting external writes', async () => {
    const externalFile = path.resolve('/external/shared-context.txt');
    service = new SandboxedFileSystemService(sandboxManager, cwd, () => null);

    const mockChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(mockChild, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    vi.mocked(spawn).mockReturnValue(mockChild);

    const readPromise = service.readTextFile(externalFile);
    setImmediate(() => {
      mockChild.stdout!.emit('data', Buffer.from('external content'));
      mockChild.emit('close', 0);
    });

    await expect(readPromise).resolves.toBe('external content');
    expect(sandboxManager.prepareCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        command: '__read',
        args: [externalFile],
        policy: { allowedPaths: [externalFile] },
      }),
    );
    await expect(
      service.writeTextFile(externalFile, 'must not be written'),
    ).rejects.toThrow('outside the workspace and not in allowed paths');
  });

  it('should read a file through the sandbox', async () => {
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(mockChild, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });

    vi.mocked(spawn).mockReturnValue(mockChild);

    const testFile = path.resolve('/test/cwd/file.txt');
    const readPromise = service.readTextFile(testFile);

    // Use setImmediate to ensure events are emitted after the promise starts executing
    setImmediate(() => {
      mockChild.stdout!.emit('data', Buffer.from('file content'));
      mockChild.emit('close', 0);
    });

    const content = await readPromise;
    expect(content).toBe('file content');
    expect(vi.mocked(sandboxManager.prepareCommand)).toHaveBeenCalledWith(
      expect.objectContaining({
        command: '__read',
        args: [testFile],
        policy: {
          allowedPaths: [testFile],
        },
      }),
    );
    expect(spawn).toHaveBeenCalledWith(
      'sandbox.exe',
      ['0', cwd, '__read', testFile],
      expect.any(Object),
    );
  });

  it('should write a file through the sandbox', async () => {
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    const mockStdin = new EventEmitter();
    Object.assign(mockStdin, {
      write: vi.fn(),
      end: vi.fn(),
    });
    Object.assign(mockChild, {
      stdin: mockStdin as unknown as Writable,
      stderr: new EventEmitter(),
    });

    vi.mocked(spawn).mockReturnValue(mockChild);

    const testFile = path.resolve('/test/cwd/file.txt');
    const writePromise = service.writeTextFile(testFile, 'new content');

    setImmediate(() => {
      mockChild.emit('close', 0);
    });

    await writePromise;
    expect(
      (mockStdin as unknown as { write: Mock }).write,
    ).toHaveBeenCalledWith('new content');
    expect((mockStdin as unknown as { end: Mock }).end).toHaveBeenCalled();
    expect(vi.mocked(sandboxManager.prepareCommand)).toHaveBeenCalledWith(
      expect.objectContaining({
        command: '__write',
        args: [testFile],
        policy: {
          allowedPaths: [testFile],
          additionalPermissions: {
            fileSystem: {
              write: [testFile],
            },
          },
        },
      }),
    );
    expect(spawn).toHaveBeenCalledWith(
      'sandbox.exe',
      ['0', cwd, '__write', testFile],
      expect.any(Object),
    );
  });

  it('should reject if sandbox command fails', async () => {
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(mockChild, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });

    vi.mocked(spawn).mockReturnValue(mockChild);

    const testFile = path.resolve('/test/cwd/file.txt');
    const readPromise = service.readTextFile(testFile);

    setImmediate(() => {
      mockChild.stderr!.emit('data', Buffer.from('access denied'));
      mockChild.emit('close', 1);
    });

    await expect(readPromise).rejects.toThrow(
      `Sandbox Error: read_file failed for '${testFile}'. Exit code 1. Details: access denied`,
    );
  });

  it('should set ENOENT code when file does not exist', async () => {
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(mockChild, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });

    vi.mocked(spawn).mockReturnValue(mockChild);

    const testFile = path.resolve('/test/cwd/missing.txt');
    const readPromise = service.readTextFile(testFile);

    setImmediate(() => {
      mockChild.stderr!.emit('data', Buffer.from('No such file or directory'));
      mockChild.emit('close', 1);
    });

    try {
      await readPromise;
      expect.fail('Should have rejected');
    } catch (err: unknown) {
      // @ts-expect-error - Checking message and code on unknown error
      expect(err.message).toContain('No such file or directory');
      // @ts-expect-error - Checking message and code on unknown error
      expect(err.code).toBe('ENOENT');
    }
  });

  it('should set ENOENT code when file does not exist on Windows', async () => {
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(mockChild, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });

    vi.mocked(spawn).mockReturnValue(mockChild);

    const testFile = path.resolve('/test/cwd/missing.txt');
    const readPromise = service.readTextFile(testFile);

    setImmediate(() => {
      mockChild.stderr!.emit(
        'data',
        Buffer.from('Could not find a part of the path'),
      );
      mockChild.emit('close', 1);
    });

    try {
      await readPromise;
      expect.fail('Should have rejected');
    } catch (err: unknown) {
      const error = err as { message: string; code?: string };
      expect(error.message).toContain('Could not find a part of the path');
      expect(error.code).toBe('ENOENT');
    }
  });

  it('should set EISDIR code when target is a directory', async () => {
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(mockChild, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    vi.mocked(spawn).mockReturnValue(mockChild);

    const dirPath = path.resolve('/test/cwd/subdir');
    const readPromise = service.readTextRange(dirPath);

    setImmediate(() => {
      mockChild.stderr!.emit(
        'data',
        Buffer.from('cat: subdir: Is a directory'),
      );
      mockChild.emit('close', 1);
    });

    await expect(readPromise).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('should stream readBinaryHead and stop reading after maxBytes', async () => {
    const kill = vi.fn(() => true);
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(mockChild, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill,
    });
    vi.mocked(spawn).mockReturnValue(mockChild);

    const testFile = path.resolve('/test/cwd/binary.bin');
    const headPromise = service.readBinaryHead(testFile, 4);

    setImmediate(() => {
      mockChild.stdout!.emit('data', Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
    });

    const head = await headPromise;
    expect(head).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(kill).toHaveBeenCalled();
  });

  it('should reject readBinaryFile with FILE_TOO_LARGE when maxBytes is exceeded', async () => {
    const kill = vi.fn(() => true);
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(mockChild, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill,
    });
    vi.mocked(spawn).mockReturnValue(mockChild);

    const testFile = path.resolve('/test/cwd/large.png');
    const readPromise = service.readBinaryFile(testFile, 10);

    setImmediate(() => {
      mockChild.stdout!.emit('data', Buffer.alloc(16, 0xab));
    });

    await expect(readPromise).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    expect(kill).toHaveBeenCalled();
  });

  it('should stream readTextRange through sandbox __read', async () => {
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(mockChild, {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    vi.mocked(spawn).mockReturnValue(mockChild);

    const testFile = path.resolve('/test/cwd/lines.txt');
    const rangePromise = service.readTextRange(testFile, {
      startLine: 2,
      endLine: 3,
    });

    setImmediate(() => {
      mockChild.stdout!.emit('data', Buffer.from('a\nb\nc\nd'));
      mockChild.emit('close', 0);
    });

    const result = await rangePromise;
    expect(result.lines).toEqual(['b', 'c']);
    expect(result.startLine).toBe(2);
    expect(result.endLine).toBe(3);
    expect(result.totalLineCount).toBe(4);
  });

  it('reports explicit capabilities and rejects unsupported operations with ENOTSUP', async () => {
    expect(service.getCapabilities()).toEqual({
      text: true,
      binary: true,
      stat: false,
      readdir: false,
      mkdir: false,
      glob: false,
      delete: false,
      realpath: false,
      write: true,
      execute: true,
    });

    const target = path.resolve('/test/cwd/file.txt');
    await expect(service.stat(target)).rejects.toMatchObject({
      code: 'ENOTSUP',
    });
    await expect(service.lstat(target)).rejects.toMatchObject({
      code: 'ENOTSUP',
    });
    await expect(service.exists(target)).rejects.toMatchObject({
      code: 'ENOTSUP',
    });
    await expect(service.readDir(cwd)).rejects.toMatchObject({
      code: 'ENOTSUP',
    });
    await expect(service.mkdir(path.join(cwd, 'nested'))).rejects.toMatchObject(
      {
        code: 'ENOTSUP',
      },
    );
    await expect(service.glob('**/*', { cwd })).rejects.toMatchObject({
      code: 'ENOTSUP',
    });
    await expect(service.deleteFile(target)).rejects.toMatchObject({
      code: 'ENOTSUP',
    });
    await expect(service.resolveRealPath(target)).rejects.toMatchObject({
      code: 'ENOTSUP',
    });
  });

  it('routes glob through __glob over stdin JSON when supported and supports cancellation', async () => {
    const mockChild = new EventEmitter() as unknown as ChildProcess;
    const written: string[] = [];
    const mockStdin = Object.assign(new EventEmitter(), {
      write: vi.fn((chunk: string) => {
        written.push(chunk);
      }),
      end: vi.fn(),
    });
    Object.assign(mockChild, {
      stdin: mockStdin as unknown as Writable,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(() => true),
    });

    const globCapableManager: SandboxManager = {
      prepareCommand: sandboxManager.prepareCommand,
      isKnownSafeCommand: () => false,
      isDangerousCommand: () => false,
      parseDenials: () => undefined,
      getWorkspace: () => path.resolve('/workspace'),
      getOptions: () => sandboxManager.getOptions(),
      supportsVirtualCommand: (cmd: string) =>
        cmd === '__read' || cmd === '__write' || cmd === '__glob',
    };
    const globService = new SandboxedFileSystemService(globCapableManager, cwd);
    expect(globService.getCapabilities().glob).toBe(true);

    vi.mocked(spawn).mockReturnValueOnce(mockChild);
    const matchedPath = path.resolve('/test/cwd/file.ts');
    const promise = globService.glob('**/*.ts', {
      cwd,
      dot: true,
      nocase: true,
      nodir: true,
      follow: false,
      maxEntries: 50,
    });

    setImmediate(() => {
      mockChild.stdout!.emit(
        'data',
        Buffer.from(
          JSON.stringify({
            entries: [{ fullPath: matchedPath, mtimeMs: 1234 }],
            truncated: false,
          }),
        ),
      );
      mockChild.emit('close', 0);
    });

    await expect(promise).resolves.toEqual([
      { fullPath: matchedPath, mtimeMs: 1234 },
    ]);
    expect(sandboxManager.prepareCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        command: '__glob',
        args: [cwd],
      }),
    );
    expect(sandboxManager.prepareCommand).toHaveBeenCalledWith(
      expect.not.objectContaining({ policy: expect.anything() }),
    );
    const payload = JSON.parse(written.join(''));
    expect(payload.rawPatterns).toEqual(['**/*.ts']);
    expect(payload.maxEntries).toBe(50);

    // Abort kills child process
    const abortChild = new EventEmitter() as unknown as ChildProcess;
    const abortKill = vi.fn(() => true);
    Object.assign(abortChild, {
      stdin: Object.assign(new EventEmitter(), {
        write: vi.fn(),
        end: vi.fn(),
      }),
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: abortKill,
    });
    vi.mocked(spawn).mockReturnValueOnce(abortChild);

    const controller = new AbortController();
    const abortedPromise = globService.glob('**/*.ts', {
      cwd,
      signal: controller.signal,
    });
    setImmediate(() => controller.abort());
    await expect(abortedPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(abortKill).toHaveBeenCalled();
  });

  it('reports backend truncation metadata and enforces execution timeout for glob', async () => {
    const globCapableManager: SandboxManager = {
      prepareCommand: sandboxManager.prepareCommand,
      isKnownSafeCommand: () => false,
      isDangerousCommand: () => false,
      parseDenials: () => undefined,
      getWorkspace: () => path.resolve('/workspace'),
      getOptions: () => sandboxManager.getOptions(),
      supportsVirtualCommand: (cmd: string) =>
        cmd === '__read' || cmd === '__write' || cmd === '__glob',
    };
    const globService = new SandboxedFileSystemService(globCapableManager, cwd);

    const truncatedChild = new EventEmitter() as unknown as ChildProcess;
    Object.assign(truncatedChild, {
      stdin: Object.assign(new EventEmitter(), {
        write: vi.fn(),
        end: vi.fn(),
      }),
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(() => true),
    });
    vi.mocked(spawn).mockReturnValueOnce(truncatedChild);

    const onResultMetadata = vi.fn();
    const matchedPath = path.resolve('/test/cwd/file.ts');
    const truncatedPromise = globService.glob('**/*.ts', {
      cwd,
      onResultMetadata,
    });
    setImmediate(() => {
      truncatedChild.stdout!.emit(
        'data',
        Buffer.from(
          JSON.stringify({
            entries: [{ fullPath: matchedPath, mtimeMs: 1234 }],
            truncated: true,
          }),
        ),
      );
      truncatedChild.emit('close', 0);
    });

    await expect(truncatedPromise).resolves.toEqual([
      { fullPath: matchedPath, mtimeMs: 1234 },
    ]);
    expect(onResultMetadata).toHaveBeenCalledWith({ truncated: true });

    const slowChild = new EventEmitter() as unknown as ChildProcess;
    const slowKill = vi.fn(() => true);
    Object.assign(slowChild, {
      stdin: Object.assign(new EventEmitter(), {
        write: vi.fn(),
        end: vi.fn(),
      }),
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: slowKill,
    });
    vi.mocked(spawn).mockReturnValueOnce(slowChild);

    await expect(
      globService.glob('**/*.ts', { cwd, timeoutMs: 25 }),
    ).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(slowKill).toHaveBeenCalledWith('SIGKILL');
  });

  it('supports stat, lstat, exists, and readDir via virtual commands without policy overrides', async () => {
    const metaSandboxManager: SandboxManager = Object.assign(
      new MockSandboxManager(),
      {
        supportsVirtualCommand: (cmd: string) =>
          cmd === '__read' ||
          cmd === '__write' ||
          cmd === '__glob' ||
          cmd === '__stat' ||
          cmd === '__lstat' ||
          cmd === '__readdir',
      },
    );
    const metaService = new SandboxedFileSystemService(metaSandboxManager, cwd);
    expect(metaService.getCapabilities()).toMatchObject({
      stat: true,
      readdir: true,
      glob: true,
    });

    const targetFile = path.resolve('/test/cwd/file.txt');
    const mockEmit = (payload: unknown) => {
      const child = new EventEmitter() as unknown as ChildProcess;
      Object.assign(child, {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: vi.fn(() => true),
      });
      vi.mocked(spawn).mockReturnValueOnce(child);
      setImmediate(() => {
        child.stdout!.emit('data', Buffer.from(JSON.stringify(payload)));
        child.emit('close', 0);
      });
    };

    mockEmit({
      exists: true,
      size: 42,
      isFile: true,
      isDirectory: false,
      isSymbolicLink: false,
      mtimeMs: 1000,
    });
    const stats = await metaService.stat(targetFile);
    expect(stats).toMatchObject({
      size: 42,
      isFile: true,
      isDirectory: false,
      isSymbolicLink: false,
      mtimeMs: 1000,
    });
    expect(metaSandboxManager.prepareCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        command: '__stat',
        args: [targetFile],
      }),
    );

    mockEmit({
      exists: true,
      size: 42,
      isFile: true,
      isDirectory: false,
      isSymbolicLink: true,
      mtimeMs: 1000,
    });
    const lstatResult = await metaService.lstat(targetFile);
    expect(lstatResult.isSymbolicLink).toBe(true);
    expect(metaSandboxManager.prepareCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({
        command: '__lstat',
        args: [targetFile],
      }),
    );

    mockEmit({ exists: false, code: 'ENOENT' });
    await expect(metaService.exists(targetFile)).resolves.toBe(false);

    mockEmit({ exists: true, entries: ['a.ts', 'sub'] });
    await expect(metaService.readDir(cwd)).resolves.toEqual(['a.ts', 'sub']);
    expect(metaSandboxManager.prepareCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({
        command: '__readdir',
        args: [cwd],
      }),
    );

    mockEmit({ exists: false, code: 'ENOENT' });
    await expect(metaService.readDir(cwd)).rejects.toMatchObject({
      code: 'ENOENT',
    });

    for (const [request] of vi.mocked(metaSandboxManager.prepareCommand).mock
      .calls) {
      expect(request).not.toHaveProperty('policy');
    }
  });

  it('requires both __stat and __lstat before advertising stat capability', () => {
    const statOnlyManager: SandboxManager = Object.assign(
      new MockSandboxManager(),
      {
        supportsVirtualCommand: (cmd: string) =>
          cmd === '__stat' || cmd === '__readdir',
      },
    );
    const statOnlyService = new SandboxedFileSystemService(
      statOnlyManager,
      cwd,
    );
    expect(statOnlyService.getCapabilities()).toMatchObject({
      stat: false,
      readdir: true,
    });
  });

  it.skipIf(process.platform === 'win32')(
    'passes the original symlink path to __lstat',
    async () => {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-lstat-'));
      try {
        const target = path.join(tempDir, 'target.txt');
        const link = path.join(tempDir, 'link.txt');
        await fs.writeFile(target, 'target');
        await fs.symlink(target, link);

        const linkManager: SandboxManager = Object.assign(
          new MockSandboxManager(),
          {
            getWorkspace: () => tempDir,
            getOptions: () => ({ workspace: tempDir, includeDirectories: [] }),
            supportsVirtualCommand: (cmd: string) =>
              cmd === '__read' ||
              cmd === '__write' ||
              cmd === '__glob' ||
              cmd === '__stat' ||
              cmd === '__lstat' ||
              cmd === '__readdir',
          },
        );
        const linkService = new SandboxedFileSystemService(
          linkManager,
          tempDir,
        );
        const child = new EventEmitter() as unknown as ChildProcess;
        Object.assign(child, {
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
          kill: vi.fn(() => true),
        });
        vi.mocked(spawn).mockReturnValueOnce(child);
        setImmediate(() => {
          child.stdout!.emit(
            'data',
            Buffer.from(
              JSON.stringify({
                exists: true,
                size: 6,
                isFile: true,
                isDirectory: false,
                isSymbolicLink: true,
                mtimeMs: 1000,
              }),
            ),
          );
          child.emit('close', 0);
        });

        const stats = await linkService.lstat(link);
        expect(stats.isSymbolicLink).toBe(true);
        expect(linkManager.prepareCommand).toHaveBeenCalledWith(
          expect.objectContaining({
            command: '__lstat',
            args: [link],
          }),
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    },
  );
});
