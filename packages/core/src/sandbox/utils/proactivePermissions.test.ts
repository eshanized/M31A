import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getProactiveToolSuggestions,
  isNetworkReliantCommand,
} from './proactivePermissions.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

vi.mock('node:os');
vi.mock('node:fs', () => ({
  default: {
    promises: {
      access: vi.fn(),
    },
    constants: {
      F_OK: 0,
    },
  },
  promises: {
    access: vi.fn(),
  },
  constants: {
    F_OK: 0,
  },
}));

describe('proactivePermissions', () => {
  const homeDir = '/Users/testuser';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(os.homedir).mockReturnValue(homeDir);
    vi.mocked(os.platform).mockReturnValue('darwin');
  });

  describe('isNetworkReliantCommand', () => {
    it('should return true for always-network tools', () => {
      expect(isNetworkReliantCommand('ssh')).toBe(true);
      expect(isNetworkReliantCommand('git')).toBe(true);
      expect(isNetworkReliantCommand('curl')).toBe(true);
      expect(isNetworkReliantCommand('gh')).toBe(true);
    });

    it('should return true for network-heavy node subcommands', () => {
      expect(isNetworkReliantCommand('npm', 'install')).toBe(true);
      expect(isNetworkReliantCommand('yarn', 'add')).toBe(true);
      expect(isNetworkReliantCommand('bun', '')).toBe(true);
      expect(isNetworkReliantCommand('pnpm', '')).toBe(true);
      expect(isNetworkReliantCommand('yarn', '')).toBe(true);
      expect(isNetworkReliantCommand('npm')).toBe(false);
    });

    it('should return false for local node subcommands', () => {
      expect(isNetworkReliantCommand('npm', 'test')).toBe(false);
      expect(isNetworkReliantCommand('yarn', 'run')).toBe(false);
    });

    it('should return false for unknown tools', () => {
      expect(isNetworkReliantCommand('ls')).toBe(false);
    });
  });

  describe('getProactiveToolSuggestions', () => {
    it('should return undefined for unknown tools', async () => {
      expect(await getProactiveToolSuggestions('ls')).toBeUndefined();
      expect(await getProactiveToolSuggestions('node')).toBeUndefined();
    });

    it('should return permissions for npm if paths exist', async () => {
      vi.mocked(fs.promises.access).mockImplementation(
        (p: fs.PathLike, _mode?: number) => {
          const pathStr = p.toString();
          if (
            pathStr === path.join(homeDir, '.npm') ||
            pathStr === path.join(homeDir, '.cache') ||
            pathStr === path.join(homeDir, '.npmrc')
          ) {
            return Promise.resolve();
          }
          return Promise.reject(new Error('ENOENT'));
        },
      );

      const permissions = await getProactiveToolSuggestions('npm');
      expect(permissions).toBeDefined();
      expect(permissions?.network).toBe(true);
      // .npmrc should be read-only
      expect(permissions?.fileSystem?.read).toContain(
        path.join(homeDir, '.npmrc'),
      );
      expect(permissions?.fileSystem?.write).not.toContain(
        path.join(homeDir, '.npmrc'),
      );
      // .npm should be read-write
      expect(permissions?.fileSystem?.read).toContain(
        path.join(homeDir, '.npm'),
      );
      expect(permissions?.fileSystem?.write).toContain(
        path.join(homeDir, '.npm'),
      );
      // .cache should be read-write
      expect(permissions?.fileSystem?.write).toContain(
        path.join(homeDir, '.cache'),
      );
      // should NOT contain .ssh or .gitconfig for npm
      expect(permissions?.fileSystem?.read).not.toContain(
        path.join(homeDir, '.ssh'),
      );
    });

    it('should grant network access and suggest primary cache paths even if they do not exist', async () => {
      vi.mocked(fs.promises.access).mockRejectedValue(new Error('ENOENT'));
      const permissions = await getProactiveToolSuggestions('npm');
      expect(permissions).toBeDefined();
      expect(permissions?.network).toBe(true);
      expect(permissions?.fileSystem?.write).toContain(
        path.join(homeDir, '.npm'),
      );
      // .cache is optional and should NOT be included if it doesn't exist
      expect(permissions?.fileSystem?.write).not.toContain(
        path.join(homeDir, '.cache'),
      );
    });

    it('should suggest .ssh and .gitconfig only for git', async () => {
      const xdgConfigHome =
        process.env['XDG_CONFIG_HOME'] &&
        path.isAbsolute(process.env['XDG_CONFIG_HOME'])
          ? process.env['XDG_CONFIG_HOME']
          : path.join(homeDir, '.config');
      const ghConfig = path.join(xdgConfigHome, 'gh');

      vi.mocked(fs.promises.access).mockImplementation(
        (p: fs.PathLike, _mode?: number) => {
          const pathStr = p.toString();
          if (
            pathStr === path.join(homeDir, '.ssh') ||
            pathStr === path.join(homeDir, '.gitconfig') ||
            pathStr === ghConfig
          ) {
            return Promise.resolve();
          }
          return Promise.reject(new Error('ENOENT'));
        },
      );

      const permissions = await getProactiveToolSuggestions('git');
      expect(permissions?.network).toBe(true);
      expect(permissions?.fileSystem?.read).toContain(
        path.join(homeDir, '.ssh'),
      );
      expect(permissions?.fileSystem?.read).toContain(
        path.join(homeDir, '.gitconfig'),
      );
      expect(permissions?.fileSystem?.read).toContain(
        path.join(homeDir, '.git-credentials'),
      );
      expect(permissions?.fileSystem?.write).toContain(
        path.join(homeDir, '.git-credentials'),
      );
      expect(permissions?.fileSystem?.read).toContain(ghConfig);
    });

    it('should honor custom GitHub CLI and SSH paths in the execution environment', async () => {
      vi.mocked(fs.promises.access).mockResolvedValue(undefined);
      const environment: NodeJS.ProcessEnv = {
        HOME: '/custom/home',
        GH_CONFIG_DIR: path.resolve('/data/github-cli'),
        XDG_CONFIG_HOME: '/data/xdg-config',
        GIT_CONFIG_GLOBAL: path.resolve('/data/gitconfig'),
        SSH_AUTH_SOCK: path.resolve('/run/custom/ssh-agent.sock'),
      };
      const gh = await getProactiveToolSuggestions('gh', environment);
      expect(gh?.fileSystem?.read).toContain(path.resolve('/data/github-cli'));
      expect(gh?.fileSystem?.write).toContain(path.resolve('/data/github-cli'));
      const git = await getProactiveToolSuggestions('git', environment);
      expect(git?.fileSystem?.read).toContain(path.resolve('/data/gitconfig'));
      expect(git?.fileSystem?.read).toContain(
        path.resolve('/run/custom/ssh-agent.sock'),
      );
      expect(git?.fileSystem?.read).toContain(
        path.resolve('/data/xdg-config/gh'),
      );
    });

    it('should suggest .ssh but NOT .gitconfig for ssh', async () => {
      vi.mocked(fs.promises.access).mockImplementation(
        (p: fs.PathLike, _mode?: number) => {
          const pathStr = p.toString();
          if (pathStr === path.join(homeDir, '.ssh')) {
            return Promise.resolve();
          }
          return Promise.reject(new Error('ENOENT'));
        },
      );

      const permissions = await getProactiveToolSuggestions('ssh');
      expect(permissions?.network).toBe(true);
      expect(permissions?.fileSystem?.read).toContain(
        path.join(homeDir, '.ssh'),
      );
      expect(permissions?.fileSystem?.read).not.toContain(
        path.join(homeDir, '.gitconfig'),
      );
    });

    it('should handle Windows specific paths', async () => {
      vi.mocked(os.platform).mockReturnValue('win32');
      const appData = 'C:\\Users\\testuser\\AppData\\Roaming';
      vi.stubEnv('AppData', appData);

      vi.mocked(fs.promises.access).mockImplementation(
        (p: fs.PathLike, _mode?: number) => {
          const pathStr = p.toString();
          if (pathStr === path.join(appData, 'npm')) {
            return Promise.resolve();
          }
          return Promise.reject(new Error('ENOENT'));
        },
      );

      const permissions = await getProactiveToolSuggestions('npm.exe');
      expect(permissions).toBeDefined();
      expect(permissions?.fileSystem?.read).toContain(
        path.join(appData, 'npm'),
      );

      vi.unstubAllEnvs();
    });

    it('should include bun, pnpm, and yarn specific paths', async () => {
      vi.mocked(fs.promises.access).mockResolvedValue(undefined);

      const bun = await getProactiveToolSuggestions('bun');
      expect(bun?.fileSystem?.read).toContain(path.join(homeDir, '.bun'));
      expect(bun?.fileSystem?.read).not.toContain(path.join(homeDir, '.yarn'));

      const yarn = await getProactiveToolSuggestions('yarn');
      expect(yarn?.fileSystem?.read).toContain(path.join(homeDir, '.yarn'));

      const pnpm = await getProactiveToolSuggestions('pnpm');
      expect(pnpm?.fileSystem?.read).toContain(
        path.join(homeDir, '.pnpm-store'),
      );
      expect(pnpm?.fileSystem?.read).toContain(
        path.join(homeDir, '.config', 'pnpm'),
      );
    });

    it('returns network-only permissions for generic network commands', async () => {
      expect(await getProactiveToolSuggestions('curl')).toEqual({
        fileSystem: undefined,
        network: true,
      });
      expect(await getProactiveToolSuggestions('wget')).toEqual({
        fileSystem: undefined,
        network: true,
      });
    });

    it('suggests SSH paths for scp and sftp without Git configuration', async () => {
      vi.mocked(fs.promises.access).mockResolvedValue(undefined);
      for (const command of ['scp', 'sftp']) {
        const permissions = await getProactiveToolSuggestions(command);
        expect(permissions?.network).toBe(true);
        expect(permissions?.fileSystem?.read).toContain(
          path.join(homeDir, '.ssh'),
        );
        expect(permissions?.fileSystem?.read).not.toContain(
          path.join(homeDir, '.gitconfig'),
        );
      }
    });

    it('includes absolute SSH_AUTH_SOCK for ssh commands and ignores relative values', async () => {
      vi.mocked(fs.promises.access).mockResolvedValue(undefined);
      const absoluteSock = '/tmp/ssh-agent.sock';
      const sshWithSock = await getProactiveToolSuggestions('ssh', {
        HOME: homeDir,
        SSH_AUTH_SOCK: absoluteSock,
      });
      expect(sshWithSock?.network).toBe(true);
      expect(sshWithSock?.fileSystem?.read).toContain(
        path.join(homeDir, '.ssh'),
      );
      expect(sshWithSock?.fileSystem?.read).toContain(absoluteSock);

      const sshWithRelativeSock = await getProactiveToolSuggestions('ssh', {
        HOME: homeDir,
        SSH_AUTH_SOCK: 'relative/ssh-agent.sock',
      });
      expect(sshWithRelativeSock?.fileSystem?.read).not.toContain(
        'relative/ssh-agent.sock',
      );
    });

    it('supports Windows package-manager and GitHub CLI paths', async () => {
      vi.mocked(os.platform).mockReturnValue('win32');
      const appData = 'C:\\Users\\testuser\\AppData\\Roaming';
      const localAppData = 'C:\\Users\\testuser\\AppData\\Local';
      const environment: NodeJS.ProcessEnv = {
        HOME: homeDir,
        AppData: appData,
        LocalAppData: localAppData,
      };
      vi.mocked(fs.promises.access).mockResolvedValue(undefined);
      const npm = await getProactiveToolSuggestions('npx.exe', environment);
      expect(npm?.fileSystem?.write).toContain(path.join(appData, 'npm'));
      expect(npm?.fileSystem?.write).toContain(path.join(appData, 'npm-cache'));
      expect(npm?.fileSystem?.write).toContain(
        path.join(localAppData, 'npm-cache'),
      );
      const gh = await getProactiveToolSuggestions('gh.exe', environment);
      expect(gh?.fileSystem?.write).toContain(path.join(appData, 'GitHub CLI'));
    });

    it('uses USERPROFILE and ignores relative config overrides', async () => {
      vi.mocked(fs.promises.access).mockResolvedValue(undefined);
      const environment: NodeJS.ProcessEnv = {
        USERPROFILE: homeDir,
        XDG_CONFIG_HOME: 'relative/config',
        GH_CONFIG_DIR: 'relative/gh',
      };
      const gh = await getProactiveToolSuggestions('gh', environment);
      expect(gh?.fileSystem?.read).toContain(
        path.join(homeDir, '.config', 'git'),
      );
      expect(gh?.fileSystem?.write).toContain(
        path.join(homeDir, '.config', 'gh'),
      );
    });

    it('does not create special permission profiles for AI coding CLIs', async () => {
      for (const command of [
        'claude',
        'codex',
        'gemini',
        'opencode',
        'aider',
        'agy',
      ]) {
        expect(isNetworkReliantCommand(command)).toBe(false);
        expect(await getProactiveToolSuggestions(command)).toBeUndefined();
      }
    });

    it('falls back to the OS home for environment snapshots without a home value', async () => {
      vi.mocked(fs.promises.access).mockResolvedValue(undefined);
      const environment: NodeJS.ProcessEnv = {
        GIT_CONFIG_GLOBAL: 'relative/gitconfig',
        SSH_AUTH_SOCK: 'relative/ssh-agent.sock',
      };

      const permissions = await getProactiveToolSuggestions('git', environment);
      expect(permissions?.fileSystem?.read).toContain(
        path.join(homeDir, '.gitconfig'),
      );
      expect(permissions?.fileSystem?.read).not.toContain('relative/gitconfig');
      expect(permissions?.fileSystem?.read).not.toContain(
        'relative/ssh-agent.sock',
      );
    });

    it('does not assume Windows optional application-data paths exist', async () => {
      vi.mocked(os.platform).mockReturnValue('win32');
      vi.mocked(fs.promises.access).mockResolvedValue(undefined);
      const environment: NodeJS.ProcessEnv = { HOME: homeDir };

      const npm = await getProactiveToolSuggestions('npm', environment);
      const gh = await getProactiveToolSuggestions('gh', environment);

      expect(npm?.fileSystem?.write).not.toContain(
        path.join(homeDir, 'AppData', 'Roaming', 'npm'),
      );
      expect(gh?.fileSystem?.write).not.toContain(
        path.join(homeDir, 'AppData', 'Roaming', 'GitHub CLI'),
      );
    });
  });
});
