import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { type SandboxPermissions } from '../../services/sandboxManager.js';
import { normalizeCommand } from '../../utils/shell-utils.js';

const NETWORK_RELIANT_TOOLS = new Set([
  'npm',
  'npx',
  'yarn',
  'pnpm',
  'bun',
  'git',
  'gh',
  'claude',
  'codex',
  'gemini',
  'opencode',
  'aider',
  'ssh',
  'scp',
  'sftp',
  'curl',
  'wget',
]);

const NODE_ECOSYSTEM_TOOLS = new Set(['npm', 'npx', 'yarn', 'pnpm', 'bun']);

const NETWORK_HEAVY_SUBCOMMANDS = new Set([
  'install',
  'i',
  'ci',
  'update',
  'up',
  'publish',
  'add',
  'remove',
  'outdated',
  'audit',
]);

/**
 * Returns true if the command or subcommand is known to be network-reliant.
 */
export function isNetworkReliantCommand(
  commandName: string,
  subCommand?: string,
): boolean {
  const normalizedCommand = normalizeCommand(commandName);
  if (!NETWORK_RELIANT_TOOLS.has(normalizedCommand)) {
    return false;
  }

  // Node ecosystem tools only need network for specific subcommands
  if (NODE_ECOSYSTEM_TOOLS.has(normalizedCommand)) {
    // Bare yarn/bun/pnpm is an alias for install
    if (
      !subCommand &&
      (normalizedCommand === 'yarn' ||
        normalizedCommand === 'bun' ||
        normalizedCommand === 'pnpm')
    ) {
      return true;
    }

    return (
      !!subCommand && NETWORK_HEAVY_SUBCOMMANDS.has(subCommand.toLowerCase())
    );
  }

  // Other tools (ssh, git, curl, coding assistants, etc.) use the network.
  return true;
}

function getAbsoluteOverride(
  environment: NodeJS.ProcessEnv,
  name: string,
  fallback: string,
): string {
  const value = environment[name];
  return value && path.isAbsolute(value) ? path.resolve(value) : fallback;
}

/**
 * Returns suggested additional permissions for network-reliant tools.
 *
 * Sensitive settings and credentials are requested read-only where possible.
 * Directories that contain mutable session state are requested read-write.
 * These paths are not mounted until the user approves the sandbox expansion.
 */
export async function getProactiveToolSuggestions(
  commandName: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<SandboxPermissions | undefined> {
  const normalizedCommand = normalizeCommand(commandName);
  if (!NETWORK_RELIANT_TOOLS.has(normalizedCommand)) {
    return undefined;
  }

  // Config.env is commonly a snapshot, rather than process.env itself. Use
  // its HOME when supplied so custom execution environments get matching
  // credential mounts; preserve os.homedir() for callers using process.env.
  const home =
    environment === process.env
      ? os.homedir()
      : environment['HOME'] ||
        environment['USERPROFILE'] ||
        os.homedir();
  const xdgConfigHome = getAbsoluteOverride(
    environment,
    'XDG_CONFIG_HOME',
    path.join(home, '.config'),
  );
  const xdgDataHome = getAbsoluteOverride(
    environment,
    'XDG_DATA_HOME',
    path.join(home, '.local', 'share'),
  );

  const readOnlyPaths: string[] = [];
  const primaryCachePaths: string[] = [];
  const optionalCachePaths: string[] = [];

  if (normalizedCommand === 'npm' || normalizedCommand === 'npx') {
    readOnlyPaths.push(path.join(home, '.npmrc'));
    primaryCachePaths.push(path.join(home, '.npm'));
    optionalCachePaths.push(path.join(home, '.node-gyp'));
    optionalCachePaths.push(path.join(home, '.cache'));
  } else if (normalizedCommand === 'yarn') {
    readOnlyPaths.push(path.join(home, '.yarnrc'));
    readOnlyPaths.push(path.join(home, '.yarnrc.yml'));
    primaryCachePaths.push(path.join(home, '.yarn'));
    primaryCachePaths.push(path.join(home, '.config', 'yarn'));
    optionalCachePaths.push(path.join(home, '.cache'));
  } else if (normalizedCommand === 'pnpm') {
    readOnlyPaths.push(path.join(home, '.npmrc'));
    primaryCachePaths.push(path.join(home, '.pnpm-store'));
    primaryCachePaths.push(path.join(home, '.config', 'pnpm'));
    optionalCachePaths.push(path.join(home, '.cache'));
  } else if (normalizedCommand === 'bun') {
    readOnlyPaths.push(path.join(home, '.bunfig.toml'));
    primaryCachePaths.push(path.join(home, '.bun'));
    optionalCachePaths.push(path.join(home, '.cache'));
  } else if (normalizedCommand === 'git') {
    readOnlyPaths.push(path.join(home, '.ssh'));
    readOnlyPaths.push(path.join(home, '.gitconfig'));
    primaryCachePaths.push(path.join(home, '.git-credentials'));
    readOnlyPaths.push(path.join(xdgConfigHome, 'gh'));
    readOnlyPaths.push(path.join(xdgConfigHome, 'git'));
    const globalGitConfig = environment['GIT_CONFIG_GLOBAL'];
    if (globalGitConfig && path.isAbsolute(globalGitConfig)) {
      readOnlyPaths.push(path.resolve(globalGitConfig));
    }
    const sshAuthSocket = environment['SSH_AUTH_SOCK'];
    if (sshAuthSocket && path.isAbsolute(sshAuthSocket)) {
      readOnlyPaths.push(sshAuthSocket);
    }
    optionalCachePaths.push(path.join(home, '.cache'));
  } else if (normalizedCommand === 'gh') {
    const ghConfig = getAbsoluteOverride(
      environment,
      'GH_CONFIG_DIR',
      path.join(xdgConfigHome, 'gh'),
    );
    primaryCachePaths.push(ghConfig);
    readOnlyPaths.push(path.join(xdgConfigHome, 'git'));
    optionalCachePaths.push(path.join(home, '.cache'));
  } else if (normalizedCommand === 'claude') {
    const claudeConfig = getAbsoluteOverride(
      environment,
      'CLAUDE_CONFIG_DIR',
      path.join(home, '.claude'),
    );
    readOnlyPaths.push(path.join(claudeConfig, 'settings.json'));
    readOnlyPaths.push(path.join(claudeConfig, 'settings.local.json'));
    // Claude Code stores account and per-project state in this home file.
    primaryCachePaths.push(path.join(home, '.claude.json'));
    for (const directory of [
      'projects',
      'file-history',
      'todos',
      'plans',
      'tasks',
      'shell-snapshots',
      'debug',
      'statsig',
      'plugins',
      'backups',
    ]) {
      primaryCachePaths.push(path.join(claudeConfig, directory));
    }
  } else if (normalizedCommand === 'codex') {
    const codexHome = getAbsoluteOverride(
      environment,
      'CODEX_HOME',
      path.join(home, '.codex'),
    );
    // Codex stores config, auth, sessions, logs and SQLite-backed state under
    // CODEX_HOME. The user explicitly approves this directory as mutable state.
    primaryCachePaths.push(codexHome);
  } else if (normalizedCommand === 'gemini') {
    const geminiHome = getAbsoluteOverride(
      environment,
      'GEMINI_CLI_HOME',
      home,
    );
    const geminiConfig = path.join(geminiHome, '.gemini');
    readOnlyPaths.push(path.join(geminiConfig, 'settings.json'));
    primaryCachePaths.push(path.join(geminiConfig, 'oauth_creds.json'));
    for (const directory of ['history', 'tmp', 'extensions', 'skills']) {
      primaryCachePaths.push(path.join(geminiConfig, directory));
    }
  } else if (normalizedCommand === 'opencode') {
    const opencodeConfig = getAbsoluteOverride(
      environment,
      'OPENCODE_CONFIG_DIR',
      path.join(xdgConfigHome, 'opencode'),
    );
    const opencodeData = getAbsoluteOverride(
      environment,
      'OPENCODE_DATA_DIR',
      path.join(xdgDataHome, 'opencode'),
    );
    readOnlyPaths.push(opencodeConfig);
    // OpenCode stores auth.json, its database, logs and snapshots in this
    // directory, so the CLI needs write access after explicit approval.
    primaryCachePaths.push(opencodeData);
  } else if (normalizedCommand === 'aider') {
    readOnlyPaths.push(path.join(home, '.aider.conf.yml'));
    readOnlyPaths.push(path.join(home, '.aider.model.settings.yml'));
    readOnlyPaths.push(path.join(xdgConfigHome, 'aider'));
    const aiderConfig = environment['AIDER_CONFIG_FILE'];
    if (aiderConfig && path.isAbsolute(aiderConfig)) {
      readOnlyPaths.push(path.resolve(aiderConfig));
    }
    optionalCachePaths.push(path.join(home, '.cache', 'aider'));
  } else if (
    normalizedCommand === 'ssh' ||
    normalizedCommand === 'scp' ||
    normalizedCommand === 'sftp'
  ) {
    readOnlyPaths.push(path.join(home, '.ssh'));
    const sshAuthSocket = environment['SSH_AUTH_SOCK'];
    if (sshAuthSocket && path.isAbsolute(sshAuthSocket)) {
      readOnlyPaths.push(sshAuthSocket);
    }
  }

  // Windows specific paths
  if (os.platform() === 'win32') {
    const appData = environment['AppData'];
    const localAppData = environment['LocalAppData'];
    if (normalizedCommand === 'npm' || normalizedCommand === 'npx') {
      if (appData) {
        primaryCachePaths.push(path.join(appData, 'npm'));
        optionalCachePaths.push(path.join(appData, 'npm-cache'));
      }
      if (localAppData) {
        optionalCachePaths.push(path.join(localAppData, 'npm-cache'));
      }
    } else if (normalizedCommand === 'gh' && appData) {
      primaryCachePaths.push(path.join(appData, 'GitHub CLI'));
    }
  }

  const finalReadOnly: string[] = [];
  const finalReadWrite: string[] = [];

  const checkExists = async (targetPath: string): Promise<boolean> => {
    try {
      await fs.promises.access(targetPath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  };

  const readOnlyChecks = await Promise.all(
    readOnlyPaths.map(async (targetPath) => ({
      path: targetPath,
      exists: await checkExists(targetPath),
    })),
  );
  for (const { path: targetPath, exists } of readOnlyChecks) {
    if (exists) {
      finalReadOnly.push(targetPath);
    }
  }

  for (const cachePath of primaryCachePaths) {
    finalReadWrite.push(cachePath);
  }

  const optionalChecks = await Promise.all(
    optionalCachePaths.map(async (targetPath) => ({
      path: targetPath,
      exists: await checkExists(targetPath),
    })),
  );
  for (const { path: targetPath, exists } of optionalChecks) {
    if (exists) {
      finalReadWrite.push(targetPath);
    }
  }

  return {
    fileSystem:
      finalReadOnly.length > 0 || finalReadWrite.length > 0
        ? {
            read: [...finalReadOnly, ...finalReadWrite],
            write: finalReadWrite,
          }
        : undefined,
    network: true,
  };
}
