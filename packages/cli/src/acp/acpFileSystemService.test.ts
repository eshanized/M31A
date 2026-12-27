import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type Mocked,
} from 'vitest';
import { AcpFileSystemService } from './acpFileSystemService.js';
import type { AgentSideConnection } from '@agentclientprotocol/sdk';
import type { FileSystemService } from '@m31a/core';
import os from 'node:os';

vi.mock('node:os', () => ({
  default: {
    homedir: vi.fn(),
  },
}));

describe('AcpFileSystemService', () => {
  let mockConnection: Mocked<AgentSideConnection>;
  let mockFallback: Mocked<FileSystemService>;
  let service: AcpFileSystemService;

  beforeEach(() => {
    mockConnection = {
      requestPermission: vi.fn(),
      sessionUpdate: vi.fn(),
      writeTextFile: vi.fn(),
      readTextFile: vi.fn(),
    } as unknown as Mocked<AgentSideConnection>;
    mockFallback = {
      readTextFile: vi.fn(),
      writeTextFile: vi.fn(),
    };
    vi.mocked(os.homedir).mockReturnValue('/home/user');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('readTextFile', () => {
    it.each([
      {
        capability: true,
        path: '/path/to/file',
        desc: 'connection if capability exists and file is inside root',
        setup: () => {
          mockConnection.readTextFile.mockResolvedValue({ content: 'content' });
        },
        verify: () => {
          expect(mockConnection.readTextFile).toHaveBeenCalledWith({
            path: '/path/to/file',
            sessionId: 'session-1',
          });
          expect(mockFallback.readTextFile).not.toHaveBeenCalled();
        },
      },
      {
        capability: false,
        path: '/path/to/file',
        desc: 'fallback if capability missing',
        setup: () => {
          mockFallback.readTextFile.mockResolvedValue('content');
        },
        verify: () => {
          expect(mockFallback.readTextFile).toHaveBeenCalledWith(
            '/path/to/file',
          );
          expect(mockConnection.readTextFile).not.toHaveBeenCalled();
        },
      },
      {
        capability: true,
        path: '/outside/file',
        desc: 'fallback if capability exists but file is outside root',
        setup: () => {
          mockFallback.readTextFile.mockResolvedValue('content');
        },
        verify: () => {
          expect(mockFallback.readTextFile).toHaveBeenCalledWith(
            '/outside/file',
          );
          expect(mockConnection.readTextFile).not.toHaveBeenCalled();
        },
      },
      {
        capability: true,
        path: '/home/user/.m31a/tmp/file.md',
        root: '/home/user',
        desc: 'fallback if file is inside global m31a dir, even if root overlaps',
        setup: () => {
          mockFallback.readTextFile.mockResolvedValue('content');
        },
        verify: () => {
          expect(mockFallback.readTextFile).toHaveBeenCalledWith(
            '/home/user/.m31a/tmp/file.md',
          );
          expect(mockConnection.readTextFile).not.toHaveBeenCalled();
        },
      },
    ])(
      'should use $desc',
      async ({ capability, path, root, setup, verify }) => {
        service = new AcpFileSystemService(
          mockConnection,
          'session-1',
          { readTextFile: capability, writeTextFile: true },
          mockFallback,
          root || '/path/to',
        );
        setup();

        const result = await service.readTextFile(path);

        expect(result).toBe('content');
        verify();
      },
    );

    it('should throw normalized ENOENT error when readTextFile encounters "Resource not found"', async () => {
      service = new AcpFileSystemService(
        mockConnection,
        'session-1',
        { readTextFile: true, writeTextFile: true },
        mockFallback,
        '/path/to',
      );
      mockConnection.readTextFile.mockRejectedValue(
        new Error('Resource not found for document'),
      );

      await expect(
        service.readTextFile('/path/to/missing'),
      ).rejects.toMatchObject({
        code: 'ENOENT',
        message: 'Resource not found for document',
      });
    });
  });

  describe('writeTextFile', () => {
    it.each([
      {
        capability: true,
        path: '/path/to/file',
        desc: 'connection if capability exists and file is inside root',
        verify: () => {
          expect(mockConnection.writeTextFile).toHaveBeenCalledWith({
            path: '/path/to/file',
            content: 'content',
            sessionId: 'session-1',
          });
          expect(mockFallback.writeTextFile).not.toHaveBeenCalled();
        },
      },
      {
        capability: false,
        path: '/path/to/file',
        desc: 'fallback if capability missing',
        verify: () => {
          expect(mockFallback.writeTextFile).toHaveBeenCalledWith(
            '/path/to/file',
            'content',
          );
          expect(mockConnection.writeTextFile).not.toHaveBeenCalled();
        },
      },
      {
        capability: true,
        path: '/outside/file',
        desc: 'fallback if capability exists but file is outside root',
        verify: () => {
          expect(mockFallback.writeTextFile).toHaveBeenCalledWith(
            '/outside/file',
            'content',
          );
          expect(mockConnection.writeTextFile).not.toHaveBeenCalled();
        },
      },
      {
        capability: true,
        path: '/home/user/.m31a/tmp/file.md',
        root: '/home/user',
        desc: 'fallback if file is inside global m31a dir, even if root overlaps',
        verify: () => {
          expect(mockFallback.writeTextFile).toHaveBeenCalledWith(
            '/home/user/.m31a/tmp/file.md',
            'content',
          );
          expect(mockConnection.writeTextFile).not.toHaveBeenCalled();
        },
      },
    ])('should use $desc', async ({ capability, path, root, verify }) => {
      service = new AcpFileSystemService(
        mockConnection,
        'session-1',
        { writeTextFile: capability, readTextFile: true },
        mockFallback,
        root || '/path/to',
      );

      await service.writeTextFile(path, 'content');

      verify();
    });

    it('should throw normalized ENOENT error when writeTextFile encounters "Resource not found"', async () => {
      service = new AcpFileSystemService(
        mockConnection,
        'session-1',
        { readTextFile: true, writeTextFile: true },
        mockFallback,
        '/path/to',
      );
      mockConnection.writeTextFile.mockRejectedValue(
        new Error('Resource not found for directory'),
      );

      await expect(
        service.writeTextFile('/path/to/missing', 'content'),
      ).rejects.toMatchObject({
        code: 'ENOENT',
        message: 'Resource not found for directory',
      });
    });
  });

  describe('Windows path casing', () => {
    beforeEach(() => {
      vi.stubGlobal(
        'process',
        Object.create(process, {
          platform: { get: () => 'win32' },
        }),
      );
      vi.mocked(os.homedir).mockReturnValue('C:\\Users\\user');
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('should use ACP connection when in-root file path differs in drive/folder casing on Windows', async () => {
      service = new AcpFileSystemService(
        mockConnection,
        'session-1',
        { readTextFile: true, writeTextFile: true },
        mockFallback,
        'c:\\Users\\user\\project',
      );
      mockConnection.readTextFile.mockResolvedValue({ content: 'ide-content' });

      const readResult = await service.readTextFile(
        'C:\\Users\\user\\project\\src\\index.ts',
      );
      expect(readResult).toBe('ide-content');
      expect(mockConnection.readTextFile).toHaveBeenCalledWith({
        path: 'C:\\Users\\user\\project\\src\\index.ts',
        sessionId: 'session-1',
      });
      expect(mockFallback.readTextFile).not.toHaveBeenCalled();

      await service.writeTextFile(
        'C:\\USERS\\user\\project\\src\\index.ts',
        'updated',
      );
      expect(mockConnection.writeTextFile).toHaveBeenCalledWith({
        path: 'C:\\USERS\\user\\project\\src\\index.ts',
        content: 'updated',
        sessionId: 'session-1',
      });
      expect(mockFallback.writeTextFile).not.toHaveBeenCalled();
    });

    it('should use fallback for global .m31a files on Windows even when homedir casing differs', async () => {
      service = new AcpFileSystemService(
        mockConnection,
        'session-1',
        { readTextFile: true, writeTextFile: true },
        mockFallback,
        'c:\\Users\\user',
      );
      mockFallback.readTextFile.mockResolvedValue('native-settings');

      const result = await service.readTextFile(
        'c:\\Users\\user\\.m31a\\settings.json',
      );

      expect(result).toBe('native-settings');
      expect(mockFallback.readTextFile).toHaveBeenCalledWith(
        'c:\\Users\\user\\.m31a\\settings.json',
      );
      expect(mockConnection.readTextFile).not.toHaveBeenCalled();
    });
  });

  describe('capabilities and extended read methods', () => {
    it('reports text-only capabilities for in-root ACP files and delegates out-of-root to fallback', () => {
      const fullFallback: FileSystemService = {
        ...mockFallback,
        getCapabilities: () => ({ text: true, binary: true, stat: true }),
      };
      service = new AcpFileSystemService(
        mockConnection,
        'session-1',
        { readTextFile: true, writeTextFile: true },
        fullFallback,
        '/path/to',
      );

      expect(service.getCapabilities('/path/to/remote.ts')).toEqual({
        text: true,
        binary: false,
        stat: false,
        readdir: false,
        mkdir: false,
        glob: false,
        delete: false,
        realpath: false,
        write: true,
        execute: false,
      });
      expect(service.getCapabilities('/outside/local.png')).toEqual({
        text: true,
        binary: true,
        stat: true,
        readdir: false,
        mkdir: false,
        glob: false,
        delete: false,
        realpath: false,
        write: true,
        execute: false,
      });
    });

    it('rejects stat, directory, glob, delete, realpath, and binary operations explicitly for in-root ACP files without calling fallback', async () => {
      const fullFallback: FileSystemService = {
        ...mockFallback,
        stat: vi.fn(),
        lstat: vi.fn(),
        exists: vi.fn(),
        readDir: vi.fn(),
        mkdir: vi.fn(),
        glob: vi.fn(),
        deleteFile: vi.fn(),
        resolveRealPath: vi.fn(),
        readBinaryFile: vi.fn(),
        readBinaryHead: vi.fn(),
      };
      service = new AcpFileSystemService(
        mockConnection,
        'session-1',
        { readTextFile: true, writeTextFile: true },
        fullFallback,
        '/path/to',
      );

      await expect(service.stat('/path/to/file.ts')).rejects.toMatchObject({
        code: 'ENOTSUP',
        message: expect.stringContaining('does not support stat'),
      });
      await expect(service.lstat('/path/to/file.ts')).rejects.toMatchObject({
        code: 'ENOTSUP',
      });
      await expect(service.exists('/path/to/file.ts')).rejects.toMatchObject({
        code: 'ENOTSUP',
      });
      await expect(service.readDir('/path/to')).rejects.toMatchObject({
        code: 'ENOTSUP',
      });
      await expect(service.mkdir('/path/to/newdir')).rejects.toMatchObject({
        code: 'ENOTSUP',
      });
      await expect(
        service.glob('**/*', { cwd: '/path/to' }),
      ).rejects.toMatchObject({
        code: 'ENOTSUP',
      });
      await expect(
        service.deleteFile('/path/to/file.ts'),
      ).rejects.toMatchObject({
        code: 'ENOTSUP',
      });
      await expect(
        service.resolveRealPath('/path/to/file.ts'),
      ).rejects.toMatchObject({
        code: 'ENOTSUP',
      });
      await expect(service.readBinaryFile('/path/to/img.png')).rejects.toThrow(
        'does not support binary reads',
      );
      await expect(
        service.readBinaryHead('/path/to/img.png', 64),
      ).rejects.toThrow('does not support binary reads');
      expect(fullFallback.stat).not.toHaveBeenCalled();
      expect(fullFallback.lstat).not.toHaveBeenCalled();
      expect(fullFallback.exists).not.toHaveBeenCalled();
      expect(fullFallback.readDir).not.toHaveBeenCalled();
      expect(fullFallback.mkdir).not.toHaveBeenCalled();
      expect(fullFallback.glob).not.toHaveBeenCalled();
      expect(fullFallback.deleteFile).not.toHaveBeenCalled();
      expect(fullFallback.resolveRealPath).not.toHaveBeenCalled();
      expect(fullFallback.readBinaryFile).not.toHaveBeenCalled();
      expect(fullFallback.readBinaryHead).not.toHaveBeenCalled();
    });

    it('slices lines in readTextRange via ACP connection for in-root files', async () => {
      service = new AcpFileSystemService(
        mockConnection,
        'session-1',
        { readTextFile: true, writeTextFile: true },
        mockFallback,
        '/path/to',
      );
      mockConnection.readTextFile.mockResolvedValue({
        content: 'line1\nline2\nline3\nline4',
      });

      const result = await service.readTextRange('/path/to/remote.txt', {
        startLine: 2,
        endLine: 3,
      });

      expect(result.lines).toEqual(['line2', 'line3']);
      expect(result.startLine).toBe(2);
      expect(result.endLine).toBe(3);
      expect(result.totalLineCount).toBe(4);
      expect(mockFallback.readTextFile).not.toHaveBeenCalled();
    });

    it('uses ACP client terminal for authorized read-only glob discovery when enabled', async () => {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const fsPromises = await import('node:fs/promises');
      const realOs = await vi.importActual<typeof import('node:os')>('node:os');
      const pathMod = await import('node:path');
      const execFileAsync = promisify(execFile);

      const tmpDir = await fsPromises.realpath(
        await fsPromises.mkdtemp(
          pathMod.join(realOs.tmpdir(), 'm31a-acp-term-'),
        ),
      );
      try {
        const target = pathMod.join(tmpDir, 'hello.ts');
        await fsPromises.writeFile(target, 'export const hi = true;');
        await fsPromises.writeFile(pathMod.join(tmpDir, 'ignore.md'), 'md');

        const release = vi.fn().mockResolvedValue(undefined);
        const kill = vi.fn().mockResolvedValue(undefined);
        let runPromise:
          Promise<{ exitCode: number; output: string }> | undefined;
        const createTerminal = vi.fn(
          async (params: {
            command: string;
            args?: string[];
            cwd?: string | null;
          }) => {
            runPromise = execFileAsync(params.command, params.args ?? [], {
              cwd: params.cwd ?? tmpDir,
            }).then(
              ({ stdout }) => ({ exitCode: 0, output: stdout }),
              (err: { code?: number; stdout?: string; stderr?: string }) => ({
                exitCode: typeof err.code === 'number' ? err.code : 1,
                output: err.stderr || err.stdout || '',
              }),
            );
            return {
              id: 'term-1',
              waitForExit: async () => ({
                exitCode: (await runPromise!).exitCode,
              }),
              currentOutput: async () => ({
                output: (await runPromise!).output,
                truncated: false,
              }),
              kill,
              release,
            };
          },
        );
        const authorizeTerminalDiscovery = vi.fn().mockResolvedValue(true);
        const fullFallback: FileSystemService = {
          ...mockFallback,
          glob: vi.fn(),
        };

        const acpConn = Object.assign(Object.create(null), mockConnection, {
          createTerminal,
        }) as Mocked<AgentSideConnection>;

        service = new AcpFileSystemService(
          acpConn,
          'session-1',
          { readTextFile: true, writeTextFile: true },
          fullFallback,
          tmpDir,
          {
            terminal: true,
            authorizeTerminalDiscovery,
            terminalNodeCommand: process.execPath,
          },
        );

        expect(service.getCapabilities(tmpDir).glob).toBe(true);
        const matches = await service.glob('**/*.ts', {
          cwd: tmpDir,
          dot: true,
          nocase: false,
          nodir: true,
          follow: false,
        });

        expect(authorizeTerminalDiscovery).toHaveBeenCalledTimes(1);
        expect(createTerminal).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledTimes(1);
        expect(fullFallback.glob).not.toHaveBeenCalled();
        expect(matches.map((m) => m.fullPath)).toEqual([target]);

        // Denied authorization never calls createTerminal or fallback
        authorizeTerminalDiscovery.mockResolvedValueOnce(false);
        await expect(
          service.glob('**/*.ts', { cwd: tmpDir }),
        ).rejects.toMatchObject({ code: 'EACCES' });
        expect(createTerminal).toHaveBeenCalledTimes(1);
        expect(fullFallback.glob).not.toHaveBeenCalled();

        // Cancellation kills and releases the terminal
        const abortController = new AbortController();
        createTerminal.mockImplementationOnce(async () => ({
          id: 'term-2',
          waitForExit: () =>
            new Promise((resolve) => {
              setTimeout(() => resolve({ exitCode: 0 }), 5000);
            }),
          currentOutput: async () => ({ output: '', truncated: false }),
          kill,
          release,
        }));
        const pending = service.glob('**/*.ts', {
          cwd: tmpDir,
          signal: abortController.signal,
        });
        setImmediate(() => abortController.abort());
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(kill).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledTimes(2);
      } finally {
        await fsPromises.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it('keeps glob unsupported when client advertises terminal without authorization callback', async () => {
      const createTerminal = vi.fn();
      const acpConn = Object.assign(Object.create(null), mockConnection, {
        createTerminal,
      }) as Mocked<AgentSideConnection>;
      service = new AcpFileSystemService(
        acpConn,
        'session-1',
        { readTextFile: true, writeTextFile: true },
        mockFallback,
        '/path/to',
        { terminal: true },
      );
      expect(service.getCapabilities('/path/to').glob).toBe(false);
      await expect(
        service.glob('**/*', { cwd: '/path/to' }),
      ).rejects.toMatchObject({ code: 'ENOTSUP' });
      expect(createTerminal).not.toHaveBeenCalled();
    });

    it('reports backend truncation metadata and enforces execution timeout in ACP terminal glob', async () => {
      const kill = vi.fn().mockResolvedValue(undefined);
      const release = vi.fn().mockResolvedValue(undefined);
      const createTerminal = vi
        .fn()
        .mockResolvedValueOnce({
          id: 'term-trunc',
          waitForExit: async () => ({ exitCode: 0 }),
          currentOutput: async () => ({
            output: JSON.stringify({
              entries: [{ fullPath: '/path/to/a.ts', mtimeMs: 100 }],
              truncated: true,
            }),
            truncated: false,
          }),
          kill,
          release,
        })
        .mockResolvedValueOnce({
          id: 'term-slow',
          waitForExit: () => new Promise(() => {}),
          currentOutput: async () => ({ output: '', truncated: false }),
          kill,
          release,
        });
      const acpConn = Object.assign(Object.create(null), mockConnection, {
        createTerminal,
      }) as Mocked<AgentSideConnection>;
      service = new AcpFileSystemService(
        acpConn,
        'session-1',
        { readTextFile: true, writeTextFile: true },
        mockFallback,
        '/path/to',
        {
          terminal: true,
          authorizeTerminalDiscovery: vi.fn().mockResolvedValue(true),
        },
      );

      const onResultMetadata = vi.fn();
      const entries = await service.glob('**/*.ts', {
        cwd: '/path/to',
        onResultMetadata,
      });
      expect(entries).toEqual([{ fullPath: '/path/to/a.ts', mtimeMs: 100 }]);
      expect(onResultMetadata).toHaveBeenCalledWith({ truncated: true });

      await expect(
        service.glob('**/*.ts', { cwd: '/path/to', timeoutMs: 25 }),
      ).rejects.toMatchObject({ code: 'ETIMEDOUT' });
      expect(kill).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(2);
    });
  });
});
