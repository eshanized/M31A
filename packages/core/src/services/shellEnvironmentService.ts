import { createHash } from 'node:crypto';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { userInfo } from 'node:os';
import path from 'node:path';

const LOGIN_SHELL_PATH_MARKER = '__M31A_LOGIN_SHELL_PATH__=';
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const MAX_PROBE_OUTPUT_LENGTH = 64 * 1024;
const MAX_ENVIRONMENT_CACHE_ENTRIES = 16;
const PATH_AFFECTING_ENVIRONMENT_KEYS = [
  'PATH',
  'SHELL',
  'HOME',
  'USERPROFILE',
  'ZDOTDIR',
  'XDG_CONFIG_HOME',
  'M31A_SKIP_LOGIN_SHELL_PATH',
  'BASH_ENV',
  'ENV',
  'NVM_DIR',
  'NVM_BIN',
  'FNM_DIR',
  'FNM_MULTISHELL_PATH',
  'VOLTA_HOME',
  'ASDF_DATA_DIR',
  'MISE_DATA_DIR',
  'BUN_INSTALL',
  'CARGO_HOME',
  'GOPATH',
  'HOMEBREW_PREFIX',
] as const;

export type LoginShellSpawn = typeof nodeSpawn;

export interface ShellEnvironmentResolverOptions {
  platform?: NodeJS.Platform;
  spawn?: LoginShellSpawn;
  timeoutMs?: number;
  /** Account login shell override, primarily for deterministic tests. */
  getUserShell?: () => string | undefined;
}

/**
 * Put login-shell PATH entries first, then retain the application PATH.
 * Empty entries are omitted because POSIX treats them as the current directory.
 */
export function mergePathEntries(
  preferredPath: string | undefined,
  fallbackPath: string | undefined,
  delimiter: string,
  caseInsensitive = false,
): string | undefined {
  const seen = new Set<string>();
  const entries: string[] = [];

  for (const value of [preferredPath, fallbackPath]) {
    if (!value) continue;
    for (const entry of value.split(delimiter)) {
      if (!entry) continue;
      const key = caseInsensitive ? entry.toLowerCase() : entry;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
    }
  }

  return entries.length > 0 ? entries.join(delimiter) : undefined;
}


/**
 * Config.env is an override set, not a complete process environment. Compose
 * it over the inherited host environment before resolving PATH or execution
 * permissions so partial overrides do not hide SHELL, PATH or agent sockets.
 */
export function mergeShellExecutionEnvironment(
  inherited: NodeJS.ProcessEnv,
  overrides?: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  return { ...inherited, ...overrides };
}

/** Extract only the PATH value printed by the login-shell probe. */
export function parseLoginShellPath(output: string): string | undefined {
  const markerIndex = output.lastIndexOf(LOGIN_SHELL_PATH_MARKER);
  if (markerIndex < 0) return undefined;

  const value = output
    .slice(markerIndex + LOGIN_SHELL_PATH_MARKER.length)
    .split(/\r?\n/, 1)[0]
    ?.trim();

  return value || undefined;
}

function createEnvironmentSnapshotKey(
  platform: NodeJS.Platform,
  shellPath: string,
  env: NodeJS.ProcessEnv,
): string {
  const snapshot = PATH_AFFECTING_ENVIRONMENT_KEYS.map((name) => [
    name,
    env[name] ?? null,
  ]);
  return createHash('sha256')
    .update(JSON.stringify([platform, shellPath, snapshot]))
    .digest('hex');
}

function getLoginShellCommand(shellPath: string): string {
  const shellName = path.basename(shellPath).toLowerCase();
  if (shellName === 'fish') {
    const marker = LOGIN_SHELL_PATH_MARKER;
    return `printf '\\n${marker}%s\\n' (string join ':' $PATH)`;
  }
  return `printf '\\n${LOGIN_SHELL_PATH_MARKER}%s\\n' "$PATH"`;
}

function getLoginShellArgs(shellPath: string): string[] {
  const shellName = path.basename(shellPath).toLowerCase();
  if (shellName === 'bash' || shellName === 'zsh' || shellName === 'fish') {
    return ['-i', '-l', '-c', getLoginShellCommand(shellPath)];
  }
  return ['-l', '-c', getLoginShellCommand(shellPath)];
}

function probeLoginShellPath(
  shellPath: string,
  env: NodeJS.ProcessEnv,
  spawnShell: LoginShellSpawn,
  timeoutMs: number,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let output = '';
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const finish = (value?: string) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      resolve(value);
    };

    let child: ChildProcess;
    try {
      child = spawnShell(shellPath, getLoginShellArgs(shellPath), {
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      finish();
      return;
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      output = (output + text).slice(-MAX_PROBE_OUTPUT_LENGTH);
    });

    child.once('error', () => finish());
    child.once('close', () => finish(parseLoginShellPath(output)));

    timeout = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // The child may already have exited while the timeout callback queued.
      }
      finish();
    }, timeoutMs);
  });
}

/**
 * Resolves a GUI-launched process's login-shell PATH without importing shell
 * startup credentials or arbitrary environment variables. Results are cached
 * per environment snapshot and refreshed when SHELL or PATH changes.
 */
export function createShellEnvironmentResolver(
  options: ShellEnvironmentResolverOptions = {},
): (env?: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv> {
  const cache = new Map<string, Promise<string | undefined>>();

  return async (env: NodeJS.ProcessEnv = process.env) => {
    const platform = options.platform ?? process.platform;
    let accountShell: string | undefined;
    if (platform !== 'win32') {
      try {
        accountShell = options.getUserShell
          ? options.getUserShell()
          : userInfo().shell;
      } catch {
        accountShell = undefined;
      }
    }
    const shellPath =
      env['SHELL']?.trim() ||
      accountShell?.trim() ||
      (platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    const cacheKey = createEnvironmentSnapshotKey(platform, shellPath, env);
    const cached = cache.get(cacheKey);
    if (cached) {
      // Refresh insertion order to keep the small cache least-recently-used.
      cache.delete(cacheKey);
      cache.set(cacheKey, cached);
      const resolvedPath = await cached;
      return resolvedPath ? { ...env, PATH: resolvedPath } : { ...env };
    }

    const spawnShell = options.spawn ?? nodeSpawn;
    const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const result = (async (): Promise<string | undefined> => {
      if (
        platform === 'win32' ||
        env['M31A_SKIP_LOGIN_SHELL_PATH'] === '1'
      ) {
        return env['PATH'];
      }

      const discoveredPath = await probeLoginShellPath(
        shellPath,
        env,
        spawnShell,
        timeoutMs,
      );
      return mergePathEntries(discoveredPath, env['PATH'], path.delimiter);
    })();

    cache.set(cacheKey, result);
    if (cache.size > MAX_ENVIRONMENT_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      cache.delete(oldestKey!);
    }
    const resolvedPath = await result;
    return resolvedPath ? { ...env, PATH: resolvedPath } : { ...env };
  };
}

export const resolveShellEnvironment = createShellEnvironmentResolver();
