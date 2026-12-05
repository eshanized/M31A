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

  it('requires network permission before granting credentials in a sandbox', () => {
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

  it('enables Git credential helpers only after a read grant for Git credentials', () => {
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

  it('recognizes a parent directory read grant for GitHub CLI credentials', () => {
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

  it('forwards the SSH agent only when its socket path is explicitly granted', () => {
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

  it('allows credentials when a parent directory grant contains the config', () => {
    expect(
      resolveShellCredentialAccess({
        commandRoots: ['gh'],
        permissionSources: [grants([`${HOME}/.config`])],
        sandboxEnabled: true,
        homeDirectory: HOME,
      }).allowGitCredentialHelpers,
    ).toBe(true);
  });

  it('does not treat an unrelated sibling directory as a credential grant', () => {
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

  it('allows SSH-agent forwarding in an unsandboxed session with an absolute socket', () => {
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
