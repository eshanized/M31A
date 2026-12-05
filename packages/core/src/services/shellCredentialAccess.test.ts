import { describe, expect, it } from 'vitest';
import type { SandboxPermissions } from '../services/sandboxManager.js';
import { resolveShellCredentialAccess } from './shellCredentialAccess.js';

const HOME = '/home/tester';
const GIT_CONFIG = `${HOME}/.gitconfig`;
const GH_CONFIG = `${HOME}/.config/gh`;
const SSH_CONFIG = `${HOME}/.ssh`;
const SSH_SOCKET = '/run/user/1000/ssh-agent.sock';

function grants(
  read: string[] = [],
  network = true,
): SandboxPermissions {
  return {
    network,
    fileSystem: { read, write: [] },
  };
}

describe('resolveShellCredentialAccess', () => {
  it('handles grants with no filesystem section', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [{ network: true } as SandboxPermissions],
        sandboxEnabled: true,
        homeDirectory: HOME,
      }),
    ).toEqual({
      allowGitCredentialHelpers: false,
      allowSshCredentials: false,
      allowSshAgent: false,
    });
  });

  it('handles read-only filesystem grants without a write list', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [
          {
            network: true,
            fileSystem: { read: [GIT_CONFIG] },
          } as SandboxPermissions,
        ],
        sandboxEnabled: true,
        homeDirectory: HOME,
      }).allowGitCredentialHelpers,
    ).toBe(true);
  });

  it('does not enable credential access for unrelated commands', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['npm'],
        permissionSources: [grants([GIT_CONFIG, SSH_CONFIG])],
        sandboxEnabled: true,
        homeDirectory: HOME,
        sshAuthSocket: SSH_SOCKET,
      }),
    ).toEqual({
      allowGitCredentialHelpers: false,
      allowSshCredentials: false,
      allowSshAgent: false,
    });
  });

  it('enables host Git credentials when sandboxing is disabled', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [],
        sandboxEnabled: false,
        homeDirectory: HOME,
        sshAuthSocket: SSH_SOCKET,
      }),
    ).toEqual({
      allowGitCredentialHelpers: true,
      allowSshCredentials: true,
      allowSshAgent: true,
    });
  });

  it('requires network permission in a sandbox', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [grants([GIT_CONFIG, SSH_CONFIG], false)],
        sandboxEnabled: true,
        homeDirectory: HOME,
        sshAuthSocket: SSH_SOCKET,
      }),
    ).toEqual({
      allowGitCredentialHelpers: false,
      allowSshCredentials: false,
      allowSshAgent: false,
    });
  });

  it('enables Git helpers after a read grant', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [grants([GIT_CONFIG])],
        sandboxEnabled: true,
        homeDirectory: HOME,
      }),
    ).toEqual({
      allowGitCredentialHelpers: true,
      allowSshCredentials: false,
      allowSshAgent: false,
    });
  });

  it('recognizes a parent config-directory grant', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['gh'],
        permissionSources: [grants([`${HOME}/.config`])],
        sandboxEnabled: true,
        homeDirectory: HOME,
      }),
    ).toEqual({
      allowGitCredentialHelpers: true,
      allowSshCredentials: false,
      allowSshAgent: false,
    });
  });

  it('enables SSH key access after the .ssh directory is approved', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['ssh'],
        permissionSources: [grants([SSH_CONFIG])],
        sandboxEnabled: true,
        homeDirectory: HOME,
      }),
    ).toEqual({
      allowGitCredentialHelpers: false,
      allowSshCredentials: true,
      allowSshAgent: false,
    });
  });

  it('forwards SSH agent only for an approved socket', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [grants([GIT_CONFIG, SSH_CONFIG, SSH_SOCKET])],
        sandboxEnabled: true,
        homeDirectory: HOME,
        sshAuthSocket: SSH_SOCKET,
      }),
    ).toEqual({
      allowGitCredentialHelpers: true,
      allowSshCredentials: true,
      allowSshAgent: true,
    });
  });

  it('does not forward a relative SSH socket path', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['ssh'],
        permissionSources: [grants([SSH_CONFIG, 'relative/agent.sock'])],
        sandboxEnabled: true,
        homeDirectory: HOME,
        sshAuthSocket: 'relative/agent.sock',
      }),
    ).toEqual({
      allowGitCredentialHelpers: false,
      allowSshCredentials: true,
      allowSshAgent: false,
    });
  });

  it('allows a parent-directory credential grant', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['gh'],
        permissionSources: [grants([`${HOME}/.config`])],
        sandboxEnabled: true,
        homeDirectory: HOME,
      }).allowGitCredentialHelpers,
    ).toBe(true);
  });

  it('rejects unrelated sibling path grants', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [grants([`${HOME}/.config-old`])],
        sandboxEnabled: true,
        homeDirectory: HOME,
      }).allowGitCredentialHelpers,
    ).toBe(false);
  });

  it('compares Windows drive paths with Windows path semantics', () => {
    const home = 'C:\\Users\\tester';
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [
          grants(['D:\\Users\\tester\\.gitconfig']),
        ],
        sandboxEnabled: true,
        homeDirectory: home,
      }).allowGitCredentialHelpers,
    ).toBe(false);
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [
          grants(['C:\\Users\\tester\\.gitconfig']),
        ],
        sandboxEnabled: true,
        homeDirectory: home,
      }).allowGitCredentialHelpers,
    ).toBe(true);
  });

  it('honors custom Git and GitHub credential paths', () => {
    const environment = {
      HOME: HOME,
      XDG_CONFIG_HOME: '/custom/config',
      GH_CONFIG_DIR: '/custom/gh',
      GIT_CONFIG_GLOBAL: '/custom/gitconfig',
    };
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['gh'],
        permissionSources: [grants(['/custom/gh'])],
        sandboxEnabled: true,
        homeDirectory: HOME,
        environment,
      }).allowGitCredentialHelpers,
    ).toBe(true);

    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [grants(['/custom/gitconfig'])],
        sandboxEnabled: true,
        homeDirectory: HOME,
        environment,
      }).allowGitCredentialHelpers,
    ).toBe(true);
  });

  it(
    'accepts an approved SSH agent socket without a .ssh directory grant',
    () => {
      expect(
        resolveShellCredentialAccess({
          commandRoots: ['ssh'],
          permissionSources: [grants([SSH_SOCKET])],
          sandboxEnabled: true,
          homeDirectory: HOME,
          sshAuthSocket: SSH_SOCKET,
        }),
      ).toEqual({
        allowGitCredentialHelpers: false,
        allowSshCredentials: true,
        allowSshAgent: true,
      });
    },
  );

  it(
    'handles absent permission sources without granting credential access',
    () => {
      expect(
        resolveShellCredentialAccess({
          commandRoots: ['git'],
          permissionSources: [undefined],
          sandboxEnabled: true,
          homeDirectory: HOME,
        }),
      ).toEqual({
        allowGitCredentialHelpers: false,
        allowSshCredentials: false,
        allowSshAgent: false,
      });
    },
  );

  it('accepts explicit write grants for credential configuration', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [
          {
            network: true,
            fileSystem: {
              read: [],
              write: [GIT_CONFIG, SSH_CONFIG, SSH_SOCKET],
            },
          },
        ],
        sandboxEnabled: true,
        homeDirectory: HOME,
        sshAuthSocket: SSH_SOCKET,
      }),
    ).toEqual({
      allowGitCredentialHelpers: true,
      allowSshCredentials: true,
      allowSshAgent: true,
    });
  });

  it(
    'denies SSH credentials without an approved key, config or socket path',
    () => {
      expect(
        resolveShellCredentialAccess({
          commandRoots: ['ssh'],
          permissionSources: [grants()],
          sandboxEnabled: true,
          homeDirectory: HOME,
          sshAuthSocket: SSH_SOCKET,
        }),
      ).toEqual({
        allowGitCredentialHelpers: false,
        allowSshCredentials: false,
        allowSshAgent: false,
      });
    },
  );

  it(
    'does not treat a private-key file grant as a grant for the SSH directory',
    () => {
      expect(
        resolveShellCredentialAccess({
          commandRoots: ['ssh'],
          permissionSources: [grants([`${SSH_CONFIG}/id_ed25519`])],
          sandboxEnabled: true,
          homeDirectory: HOME,
        }).allowSshCredentials,
      ).toBe(false);
    },
  );

  it('ignores relative XDG and credential config overrides', () => {
    const environment = {
      XDG_CONFIG_HOME: 'relative/config',
      GH_CONFIG_DIR: 'relative/gh',
      GIT_CONFIG_GLOBAL: 'relative/gitconfig',
    };
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['gh'],
        permissionSources: [grants([GH_CONFIG])],
        sandboxEnabled: true,
        homeDirectory: HOME,
        environment,
      }).allowGitCredentialHelpers,
    ).toBe(true);
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [grants(['relative/gitconfig'])],
        sandboxEnabled: true,
        homeDirectory: HOME,
        environment,
      }).allowGitCredentialHelpers,
    ).toBe(false);
  });

  it('does not forward an SSH agent outside the granted SSH directory', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['ssh'],
        permissionSources: [grants([`${SSH_CONFIG}`])],
        sandboxEnabled: true,
        homeDirectory: HOME,
        sshAuthSocket: HOME,
      }).allowSshAgent,
    ).toBe(false);
  });

  it('recognizes UNC-style home paths', () => {
    const home = '\\\\server\\share\\tester';
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['git'],
        permissionSources: [grants([`${home}\\.gitconfig`])],
        sandboxEnabled: true,
        homeDirectory: home,
      }).allowGitCredentialHelpers,
    ).toBe(true);
  });

  it('allows host SSH-agent forwarding', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['scp'],
        permissionSources: [],
        sandboxEnabled: false,
        homeDirectory: HOME,
        sshAuthSocket: SSH_SOCKET,
      }).allowSshAgent,
    ).toBe(true);
  });
});
