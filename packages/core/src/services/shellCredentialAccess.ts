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
  environment?: NodeJS.ProcessEnv;
  sshAuthSocket?: string;
}

export interface ShellCredentialAccess {
  allowGitCredentialHelpers: boolean;
  allowSshCredentials: boolean;
  allowSshAgent: boolean;
}

function isWindowsPath(value: string): boolean {
  return /^[a-z]:[\\/]/i.test(value) || value.startsWith('\\\\');
}

function getPathApi(...values: string[]): typeof path {
  return values.some(isWindowsPath) ? path.win32 : path;
}

function isPathGranted(grantedPath: string, requestedPath: string): boolean {
  const pathApi = getPathApi(grantedPath, requestedPath);
  const relativePath = pathApi.relative(
    pathApi.resolve(grantedPath),
    pathApi.resolve(requestedPath),
  );

  return (
    relativePath === '' ||
    (!relativePath.startsWith(`..${pathApi.sep}`) &&
      relativePath !== '..' &&
      !pathApi.isAbsolute(relativePath))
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
    input.permissionSources.some(
      (permissions) => permissions?.network === true,
    );

  if (!networkAllowed) {
    return {
      allowGitCredentialHelpers: false,
      allowSshCredentials: false,
      allowSshAgent: false,
    };
  }

  // A write grant is mounted read/write by the sandbox and therefore also
  // permits reading the same path for credential helpers.
  const readPaths = input.permissionSources.flatMap((permissions) => [
    ...(permissions?.fileSystem?.read ?? []),
    ...(permissions?.fileSystem?.write ?? []),
  ]);
  const isGranted = (requestedPath: string): boolean =>
    readPaths.some((grantedPath) => isPathGranted(grantedPath, requestedPath));
  const pathApi = getPathApi(input.homeDirectory);
  const home = pathApi.resolve(input.homeDirectory);

  const environment = input.environment ?? {};
  const xdgConfigHome =
    environment['XDG_CONFIG_HOME'] &&
    pathApi.isAbsolute(environment['XDG_CONFIG_HOME'])
      ? pathApi.resolve(environment['XDG_CONFIG_HOME'])
      : pathApi.join(home, '.config');
  const gitCredentialPaths = [
    pathApi.join(home, '.gitconfig'),
    pathApi.join(home, '.git-credentials'),
    pathApi.join(xdgConfigHome, 'gh'),
    pathApi.join(xdgConfigHome, 'git'),
  ];
  const customGitConfig = environment['GIT_CONFIG_GLOBAL'];
  if (customGitConfig && pathApi.isAbsolute(customGitConfig)) {
    gitCredentialPaths.push(pathApi.resolve(customGitConfig));
  }
  const customGhConfig = environment['GH_CONFIG_DIR'];
  if (customGhConfig && pathApi.isAbsolute(customGhConfig)) {
    gitCredentialPaths.push(pathApi.resolve(customGhConfig));
  }
  const sshConfigPath = pathApi.join(home, '.ssh');
  const allowGitCredentialHelpers =
    usesGitCredentials &&
    (!input.sandboxEnabled || gitCredentialPaths.some(isGranted));
  const allowSshCredentials =
    usesSshCredentials &&
    (!input.sandboxEnabled ||
      isGranted(sshConfigPath) ||
      (!!input.sshAuthSocket && isGranted(input.sshAuthSocket)));
  const hasAbsoluteSshSocket =
    !!input.sshAuthSocket &&
    getPathApi(input.homeDirectory, input.sshAuthSocket).isAbsolute(
      input.sshAuthSocket,
    );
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
