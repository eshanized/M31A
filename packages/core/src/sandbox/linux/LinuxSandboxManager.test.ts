import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  LinuxSandboxManager,
  resolveRuntimeExecutableForSandbox,
} from './LinuxSandboxManager.js';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    default: {
      // @ts-expect-error - Property 'default' does not exist on type 'typeof import("node:fs")'
      ...actual.default,
      existsSync: vi.fn(() => true),
      realpathSync: vi.fn((p) => p.toString()),
      statSync: vi.fn(() => ({ isDirectory: () => true }) as fs.Stats),
      mkdirSync: vi.fn(),
      mkdtempSync: vi.fn((prefix: string) => prefix + 'mocked'),
      openSync: vi.fn(),
      closeSync: vi.fn(),
      writeFileSync: vi.fn(),
      readdirSync: vi.fn(() => []),
      chmodSync: vi.fn(),
      unlinkSync: vi.fn(),
      rmSync: vi.fn(),
    },
    existsSync: vi.fn(() => true),
    realpathSync: vi.fn((p) => p.toString()),
    statSync: vi.fn(() => ({ isDirectory: () => true }) as fs.Stats),
    mkdirSync: vi.fn(),
    mkdtempSync: vi.fn((prefix: string) => prefix + 'mocked'),
    openSync: vi.fn(),
    closeSync: vi.fn(),
    writeFileSync: vi.fn(),
    readdirSync: vi.fn(() => []),
    chmodSync: vi.fn(),
    unlinkSync: vi.fn(),
    rmSync: vi.fn(),
  };
});

vi.mock('../../utils/shell-utils.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../utils/shell-utils.js')>();
  return {
    ...actual,
    spawnAsync: vi.fn(() =>
      Promise.resolve({ status: 0, stdout: Buffer.from('') }),
    ),
    initializeShellParsers: vi.fn(),
    isStrictlyApproved: vi.fn().mockResolvedValue(true),
  };
});

describe('LinuxSandboxManager', () => {
  const workspace = '/home/user/workspace';
  let manager: LinuxSandboxManager;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.realpathSync).mockImplementation((p) => p.toString());
    manager = new LinuxSandboxManager({ workspace });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('prepareCommand', () => {
    it('wraps the command and arguments correctly using a temporary file', async () => {
      const result = await manager.prepareCommand({
        command: 'ls',
        args: ['-la'],
        cwd: workspace,
        env: { PATH: '/usr/bin' },
      });

      expect(result.program).toBe('sh');
      expect(result.args[0]).toBe('-c');
      expect(result.args[1]).toContain(
        'exec bwrap --args 8 "$@" 8< "$args_path" 9< "$bpf_path"',
      );
      expect(result.args[result.args.length - 3]).toBe('--');
      expect(result.args[result.args.length - 2]).toBe('ls');
      expect(result.args[result.args.length - 1]).toBe('-la');
      expect(result.env['PATH']).toBe('/usr/bin');
    });

    it('cleans up the temporary arguments file', async () => {
      const result = await manager.prepareCommand({
        command: 'ls',
        args: [],
        cwd: workspace,
        env: {},
      });

      expect(result.cleanup).toBeDefined();
      result.cleanup!();

      expect(fs.unlinkSync).toHaveBeenCalled();
      const unlinkCall = vi.mocked(fs.unlinkSync).mock.calls[0];
      expect(unlinkCall[0]).toMatch(/m31a-bwrap-args-.*\.args$/);
    });

    it('translates virtual commands', async () => {
      const readResult = await manager.prepareCommand({
        command: '__read',
        args: [path.join(workspace, 'file.txt')],
        cwd: workspace,
        env: {},
      });
      // Length is 8: ['-c', '...', '_', bpf, args, '--', '/bin/cat', file]
      expect(readResult.args[readResult.args.length - 2]).toBe('/bin/cat');

      const writeResult = await manager.prepareCommand({
        command: '__write',
        args: [path.join(workspace, 'file.txt')],
        cwd: workspace,
        env: {},
      });
      // Length is 11: ['-c', '...', '_', bpf, args, '--', '/bin/sh', '-c', '...', '_', file]
      expect(writeResult.args[writeResult.args.length - 5]).toBe('/bin/sh');
      expect(writeResult.args[writeResult.args.length - 1]).toBe(
        path.join(workspace, 'file.txt'),
      );
    });

    it('supports read-only metadata virtual commands without workspace write', async () => {
      expect(manager.supportsVirtualCommand('__glob')).toBe(true);
      expect(manager.supportsVirtualCommand('__stat')).toBe(true);
      expect(manager.supportsVirtualCommand('__lstat')).toBe(true);
      expect(manager.supportsVirtualCommand('__readdir')).toBe(true);

      const statResult = await manager.prepareCommand({
        command: '__stat',
        args: [path.join(workspace, 'file.txt')],
        cwd: workspace,
        env: {},
      });
      expect(statResult.args).toContain('stat');
      expect(statResult.args[statResult.args.length - 2]).toBe(
        path.join(workspace, 'file.txt'),
      );

      const readdirResult = await manager.prepareCommand({
        command: '__readdir',
        args: [workspace],
        cwd: workspace,
        env: {},
      });
      expect(readdirResult.args[readdirResult.args.length - 1]).toBe(workspace);

      const writtenCalls = vi
        .mocked(fs.writeFileSync)
        .mock.calls.filter(([p]) => String(p).endsWith('.args'));
      const lastCall = writtenCalls[writtenCalls.length - 1];
      const bwrapArgsStr = lastCall ? String(lastCall[1]) : '';
      expect(bwrapArgsStr).toContain(
        `--ro-bind-try\0${workspace}\0${workspace}`,
      );
      expect(bwrapArgsStr).not.toContain(
        `--bind-try\0${workspace}\0${workspace}`,
      );
    });

    it('does not treat regex pipe containing git as a git command', async () => {
      const writeManager = new LinuxSandboxManager({
        workspace,
        modeConfig: { readonly: false },
      });
      const result = await writeManager.prepareCommand({
        command: '/usr/bin/rg',
        args: ['--regexp', 'foo|git', workspace],
        cwd: workspace,
        env: {},
      });
      expect(result.args[result.args.length - 4]).toBe('/usr/bin/rg');
      const writtenContent = vi
        .mocked(fs.writeFileSync)
        .mock.calls.find(([p]) => String(p).endsWith('.args'))?.[1];
      const bwrapArgsStr = writtenContent ? writtenContent.toString() : '';
      expect(bwrapArgsStr).not.toContain(`--bind-try\0${workspace}/.git`);
    });

    it('allows virtual commands targeting includeDirectories', async () => {
      const includeDir = '/opt/tools';
      const testFile = path.join(includeDir, 'tool.sh');
      const customManager = new LinuxSandboxManager({
        workspace,
        includeDirectories: [includeDir],
      });

      const result = await customManager.prepareCommand({
        command: '__read',
        args: [testFile],
        cwd: workspace,
        env: {},
      });

      expect(result.args[result.args.length - 2]).toBe('/bin/cat');
      expect(result.args[result.args.length - 1]).toBe(testFile);
    });

    it('rejects overrides in plan mode', async () => {
      const customManager = new LinuxSandboxManager({
        workspace,
        modeConfig: { allowOverrides: false },
      });
      await expect(
        customManager.prepareCommand({
          command: 'ls',
          args: [],
          cwd: workspace,
          env: {},
          policy: { networkAccess: true },
        }),
      ).rejects.toThrow(/Cannot override/);
    });

    it('does not let fileSystem.read permissions authorize __write', async () => {
      const outsideFile = '/tmp/outside-read-only/file.txt';
      await expect(
        manager.prepareCommand({
          command: '__write',
          args: [outsideFile],
          cwd: workspace,
          env: {},
          policy: {
            additionalPermissions: {
              fileSystem: {
                read: [outsideFile],
              },
            },
          },
        }),
      ).rejects.toThrow(/Path traversal or unauthorized access attempt/);
    });
  });

  describe('resolveRuntimeExecutableForSandbox', () => {
    const runtimeDir = '/tmp/m31a-runtime-2.7.1-user';
    const bundledRg = `${runtimeDir}/vendor/ripgrep/rg-linux-x64`;

    it('returns canonical path for a regular file inside moduleDir under /tmp', () => {
      vi.mocked(fs.statSync).mockReturnValue({
        isDirectory: () => false,
        isFile: () => true,
      } as fs.Stats);

      expect(resolveRuntimeExecutableForSandbox(bundledRg, runtimeDir)).toBe(
        bundledRg,
      );
    });

    it('rejects arbitrary /tmp executables outside moduleDir', () => {
      vi.mocked(fs.statSync).mockReturnValue({
        isDirectory: () => false,
        isFile: () => true,
      } as fs.Stats);

      expect(
        resolveRuntimeExecutableForSandbox('/tmp/evil/rg', runtimeDir),
      ).toBeUndefined();
    });

    it('rejects symlinks inside moduleDir that resolve outside moduleDir', () => {
      vi.mocked(fs.realpathSync).mockImplementation((p) => {
        if (p.toString() === bundledRg) return '/tmp/outside/rg';
        return p.toString();
      });
      vi.mocked(fs.statSync).mockReturnValue({
        isDirectory: () => false,
        isFile: () => true,
      } as fs.Stats);

      expect(
        resolveRuntimeExecutableForSandbox(bundledRg, runtimeDir),
      ).toBeUndefined();
    });

    it('rejects non-file targets and files owned by a different uid', () => {
      vi.mocked(fs.statSync).mockReturnValue({
        isDirectory: () => true,
        isFile: () => false,
      } as fs.Stats);
      expect(
        resolveRuntimeExecutableForSandbox(bundledRg, runtimeDir),
      ).toBeUndefined();

      if (typeof process.getuid === 'function') {
        vi.mocked(fs.statSync).mockReturnValue({
          isDirectory: () => false,
          isFile: () => true,
          uid: process.getuid() + 1,
        } as fs.Stats);
        expect(
          resolveRuntimeExecutableForSandbox(bundledRg, runtimeDir),
        ).toBeUndefined();
      }
    });
  });
});
