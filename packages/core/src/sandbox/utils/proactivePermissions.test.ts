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
      expect(isNetworkReliantCommand('claude')).toBe(true);
      expect(isNetworkReliantCommand('codex')).toBe(true);
      expect(isNetworkReliantCommand('gemini')).toBe(true);
      expect(isNetworkReliantCommand('opencode')).toBe(true);
      expect(isNetworkReliantCommand('aider')).toBe(true);
    });

    it('should return true for network-heavy node subcommands', () => {
      expect(isNetworkReliantCommand('npm', 'install')).toBe(true);
      expect(isNetworkReliantCommand('yarn', 'add')).toBe(true);
      expect(isNetworkReliantCommand('bun', '')).toBe(true);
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

    it(
      'should request read-only configuration for common external coding CLIs',
      async () => {
        vi.mocked(fs.promises.access).mockResolvedValue(undefined);
        const xdgConfigHome =
          process.env['XDG_CONFIG_HOME'] &&
          path.isAbsolute(process.env['XDG_CONFIG_HOME'])
            ? process.env['XDG_CONFIG_HOME']
            : path.join(homeDir, '.config');

        const gh = await getProactiveToolSuggestions('gh');
        const ghConfig = path.join(xdgConfigHome, 'gh');
        expect(gh?.fileSystem?.read).toContain(ghConfig);
        expect(gh?.fileSystem?.write).toContain(ghConfig);

        const claude = await getProactiveToolSuggestions('claude');
        expect(claude?.fileSystem?.read).toContain(
          path.join(homeDir, '.claude', 'settings.json'),
        );
        expect(claude?.fileSystem?.write).toContain(
          path.join(homeDir, '.claude.json'),
        );
        expect(claude?.fileSystem?.write).toContain(
          path.join(homeDir, '.claude', 'projects'),
        );

        const codex = await getProactiveToolSuggestions('codex');
        expect(codex?.fileSystem?.read).toContain(path.join(homeDir, '.codex'));
        expect(codex?.fileSystem?.write).toContain(
          path.join(homeDir, '.codex'),
        );

        const gemini = await getProactiveToolSuggestions('gemini');
        expect(gemini?.fileSystem?.read).toContain(
          path.join(homeDir, '.gemini', 'settings.json'),
        );
        expect(gemini?.fileSystem?.read).toContain(
          path.join(homeDir, '.gemini', 'oauth_creds.json'),
        );
        expect(gemini?.fileSystem?.write).toContain(
          path.join(homeDir, '.gemini', 'oauth_creds.json'),
        );
        expect(gemini?.fileSystem?.write).toContain(
          path.join(homeDir, '.gemini', 'tmp'),
        );

        const opencode = await getProactiveToolSuggestions('opencode');
        expect(opencode?.fileSystem?.read).toContain(
          path.join(xdgConfigHome, 'opencode'),
        );
        const xdgDataHome =
          process.env['XDG_DATA_HOME'] &&
          path.isAbsolute(process.env['XDG_DATA_HOME'])
            ? process.env['XDG_DATA_HOME']
            : path.join(homeDir, '.local', 'share');
        expect(opencode?.fileSystem?.write).toContain(
          path.join(xdgDataHome, 'opencode'),
        );

        const aider = await getProactiveToolSuggestions('aider');
        expect(aider?.fileSystem?.read).toContain(
          path.join(homeDir, '.aider.conf.yml'),
        );
      },
    );

    it(
      'should honor custom environment paths for external CLI state',
      async () => {
        vi.mocked(fs.promises.access).mockResolvedValue(undefined);
        const environment: NodeJS.ProcessEnv = {
          HOME: '/custom/home',
          CODEX_HOME: '/data/codex-profile',
          CLAUDE_CONFIG_DIR: '/data/claude-profile',
          GEMINI_CLI_HOME: '/data/gemini-home',
          GH_CONFIG_DIR: '/data/github-cli',
          XDG_CONFIG_HOME: '/data/xdg-config',
          XDG_DATA_HOME: '/data/xdg-data',
          SSH_AUTH_SOCK: '/run/custom/ssh-agent.sock',
        };

        const codex = await getProactiveToolSuggestions('codex', environment);
        expect(codex?.fileSystem?.write).toContain('/data/codex-profile');

        const claude = await getProactiveToolSuggestions('claude', environment);
        expect(claude?.fileSystem?.read).toContain(
          '/data/claude-profile/settings.json',
        );
        expect(claude?.fileSystem?.write).toContain(
          '/custom/home/.claude.json',
        );

        const gemini = await getProactiveToolSuggestions('gemini', environment);
        expect(gemini?.fileSystem?.read).toContain(
          '/data/gemini-home/.gemini/settings.json',
        );

        const gh = await getProactiveToolSuggestions('gh', environment);
        expect(gh?.fileSystem?.read).toContain('/data/github-cli');

        const opencode = await getProactiveToolSuggestions(
          'opencode',
          environment,
        );
        expect(opencode?.fileSystem?.read).toContain(
          '/data/xdg-config/opencode',
        );
        expect(opencode?.fileSystem?.write).toContain(
          '/data/xdg-data/opencode',
        );

        const git = await getProactiveToolSuggestions('git', environment);
        expect(git?.fileSystem?.read).toContain(
          '/run/custom/ssh-agent.sock',
        );
      },
    );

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
    });
  });
});
