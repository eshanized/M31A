import path from 'node:path';
import type { SandboxPermissions } from '../services/sandboxManager.js';
import { normalizeCommand } from '../utils/shell-utils.js';

const GIT_CREDENTIAL_COMMANDS = new Set(['git', 'gh']);
const SSH_CREDENTIAL_COMMANDS = new Set(['git', 'ssh', 'scp', 'sftp']);

export interface ShellCredentialAccessInput {
  commandRoots: string[];
  permissionSources: Array<SandboxPermissions | undefined>;
  sandboxEnabled: boolean;
  homeDirectory: string;
  sshAuthSocket?: string;
}

export interface ShellCredentialAccess {
  allowGitCredentialHelpers: boolean;
  allowSshCredentials: boolean;
  allowSshAgent: boolean;
}

function isPathGranted(grantedPath: string, requestedPath: string): boolean {
  const relativePath = path.relative(
    path.resolve(grantedPath),
    path.resolve(requestedPath),
  );

  return (
    relativePath === '' ||
    (relativePath !== '..' &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath))
  );
}

/**
 * Determines which host credential mechanisms a shell command may use.
 *
 * In an unsandboxed session the user has already chosen host execution. In a
 * sandboxed session, credential helpers and SSH agent forwarding require both
 * network permission and an explicit read grant for the relevant credential
 * configuration or socket path.
 */
export function resolveShellCredentialAccess(
  input: ShellCredentialAccessInput,
): ShellCredentialAccess {
  const roots = new Set(input.commandRoots.map(normalizeCommand));
  const usesGitCredentials = [...roots].some((root) =>
    GIT_CREDENTIAL_COMMANDS.has(root),
  );
  const usesSshCredentials = [...roots].some((root) =>
    SSH_CREDENTIAL_COMMANDS.has(root),
  );

  if (!usesGitCredentials && !usesSshCredentials) {
    return {
      allowGitCredentialHelpers: false,
      allowSshCredentials: false,
      allowSshAgent: false,
    };
  }

  const networkAllowed =
    !input.sandboxEnabled ||
    input.permissionSources.some((permissions) => permissions?.network === true);

  if (!networkAllowed) {
    return {
      allowGitCredentialHelpers: false,
      allowSshCredentials: false,
      allowSshAgent: false,
    };
  }

  const readPaths = input.permissionSources.flatMap(
    (permissions) => permissions?.fileSystem?.read ?? [],
  );
  const isGranted = (requestedPath: string): boolean =>
    readPaths.some((grantedPath) =>
      isPathGranted(grantedPath, requestedPath),
    );
  const home = path.resolve(input.homeDirectory);

  const gitCredentialPaths = [
    path.join(home, '.gitconfig'),
    path.join(home, '.git-credentials'),
    path.join(home, '.config', 'gh'),
    path.join(home, '.config', 'git'),
  ];
  const sshConfigPath = path.join(home, '.ssh');
  const allowGitCredentialHelpers =
    usesGitCredentials &&
    (!input.sandboxEnabled || gitCredentialPaths.some(isGranted));
  const allowSshCredentials =
    usesSshCredentials &&
    (!input.sandboxEnabled ||
      isGranted(sshConfigPath) ||
      (!!input.sshAuthSocket && isGranted(input.sshAuthSocket)));
  const hasAbsoluteSshSocket =
    !!input.sshAuthSocket && path.isAbsolute(input.sshAuthSocket);
  const allowSshAgent =
    allowSshCredentials &&
    hasAbsoluteSshSocket &&
    (!input.sandboxEnabled || isGranted(input.sshAuthSocket!));

  return {
    allowGitCredentialHelpers,
    allowSshCredentials,
    allowSshAgent,
  };
}
