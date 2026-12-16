import { createHash } from 'node:crypto';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { userInfo } from 'node:os';
import path from 'node:path';

const LOGIN_SHELL_PATH_MARKER = '__M31A_LOGIN_SHELL_PATH__=';
const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const MAX_PROBE_OUTPUT_LENGTH = 64 * 1024;
const MAX_ENVIRONMENT_CACHE_ENTRIES = 16;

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
  const snapshot = Object.keys(env)
    .sort()
    .map((name) => [name, env[name] ?? null]);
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
  signal: AbortSignal,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(undefined);
      return;
    }

    let child: ChildProcess;
    try {
      child = spawnShell(shellPath, getLoginShellArgs(shellPath), {
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      resolve(undefined);
      return;
    }

    let settled = false;
    let output = '';
    let onAbort: (() => void) | undefined;
    const timeout = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // The child may already have exited while the timeout callback queued.
      }
      finish();
    }, timeoutMs);

    const finish = (value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve(value);
    };

    onAbort = () => {
      if (settled) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // The child may already have exited while cancellation was delivered.
      }
      finish();
    };

    child.stdout?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      output = (output + text).slice(-MAX_PROBE_OUTPUT_LENGTH);
    });

    child.once('error', () => finish());
    child.once('close', () => finish(parseLoginShellPath(output)));

    signal.addEventListener('abort', onAbort, { once: true });
    // Close the small race between the initial check and listener registration.
    if (signal.aborted) {
      onAbort();
    }
  });
}

/**
 * Resolves a GUI-launched process's login-shell PATH without importing shell
 * startup credentials or arbitrary environment variables. Results are cached
 * per environment snapshot so any shell profile input change refreshes it.
 */
interface CachedShellEnvironmentProbe {
  promise: Promise<string | undefined>;
  controller: AbortController;
  consumers: number;
  settled: boolean;
}

export function createShellEnvironmentResolver(
  options: ShellEnvironmentResolverOptions = {},
): (
  env?: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) => Promise<NodeJS.ProcessEnv> {
  const cache = new Map<string, CachedShellEnvironmentProbe>();

  return async (env: NodeJS.ProcessEnv = process.env, signal?: AbortSignal) => {
    if (signal?.aborted) {
      return { ...env };
    }

    const platform = options.platform ?? process.platform;
    let accountShell: string | null | undefined;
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
    let entry = cache.get(cacheKey);
    if (entry) {
      // Refresh insertion order to keep the small cache least-recently-used.
      cache.delete(cacheKey);
      cache.set(cacheKey, entry);
    } else {
      const controller = new AbortController();
      const spawnShell = options.spawn ?? nodeSpawn;
      const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
      const promise = (async (): Promise<string | undefined> => {
        if (platform === 'win32' || env['M31A_SKIP_LOGIN_SHELL_PATH'] === '1') {
          return env['PATH'];
        }

        const discoveredPath = await probeLoginShellPath(
          shellPath,
          env,
          spawnShell,
          timeoutMs,
          controller.signal,
        );
        // The discovered PATH comes from a POSIX login shell and is
        // ':'-separated regardless of host OS; merging with the host
        // delimiter would corrupt it on Windows hosts running tests or
        // cross-platform resolution. (win32 platform returns above.)
        return mergePathEntries(discoveredPath, env['PATH'], ':');
      })();

      const createdEntry: CachedShellEnvironmentProbe = {
        promise,
        controller,
        consumers: 0,
        settled: false,
      };
      entry = createdEntry;
      cache.set(cacheKey, createdEntry);
      void promise.then(
        () => {
          createdEntry.settled = true;
        },
        () => {
          createdEntry.settled = true;
        },
      );
      if (cache.size > MAX_ENVIRONMENT_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) {
          cache.delete(oldestKey);
        }
      }
    }

    entry.consumers += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      entry.consumers = Math.max(0, entry.consumers - 1);
      if (entry.consumers === 0 && !entry.settled) {
        // Do not leave an aborted in-flight result in the cache. A later
        // command must be able to start a fresh login-shell probe.
        if (cache.get(cacheKey) === entry) {
          cache.delete(cacheKey);
        }
        entry.controller.abort();
      }
    };

    if (signal?.aborted) {
      release();
      return { ...env };
    }

    if (!signal) {
      try {
        const resolvedPath = await entry.promise;
        return resolvedPath ? { ...env, PATH: resolvedPath } : { ...env };
      } finally {
        release();
      }
    }

    return new Promise<NodeJS.ProcessEnv>((resolve, reject) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort);
        release();
        resolve({ ...env });
      };

      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }

      entry.promise.then(
        (resolvedPath) => {
          signal.removeEventListener('abort', onAbort);
          release();
          resolve(resolvedPath ? { ...env, PATH: resolvedPath } : { ...env });
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          release();
          reject(error);
        },
      );
    });
  };
}

export const resolveShellEnvironment = createShellEnvironmentResolver();
