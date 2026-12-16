import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createShellEnvironmentResolver,
  mergeShellExecutionEnvironment,
  mergePathEntries,
  parseLoginShellPath,
  type LoginShellSpawn,
} from './shellEnvironmentService.js';

const MARKER = '__M31A_LOGIN_SHELL_PATH__=';

function createChild(withStdout = true) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough | null;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = withStdout ? new PassThrough() : null;
  child.kill = vi.fn().mockReturnValue(true);
  return child as unknown as ChildProcess & {
    stdout: PassThrough | null;
    kill: ReturnType<typeof vi.fn>;
  };
}

function createResolver(
  spawn: LoginShellSpawn,
  options: {
    platform?: NodeJS.Platform;
    timeoutMs?: number;
    getUserShell?: () => string | undefined;
  } = {},
) {
  return createShellEnvironmentResolver({
    platform: options.platform ?? 'linux',
    spawn,
    timeoutMs: options.timeoutMs ?? 100,
    getUserShell: options.getUserShell,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('mergeShellExecutionEnvironment', () => {
  it('merges explicit overrides over the inherited host environment', () => {
    const inherited = {
      PATH: '/usr/bin',
      SHELL: '/bin/zsh',
      SSH_AUTH_SOCK: '/run/user/1000/ssh-agent.sock',
    };
    expect(
      mergeShellExecutionEnvironment(inherited, {
        PATH: '/custom/bin',
        GH_TOKEN: 'explicit-token',
      }),
    ).toEqual({
      PATH: '/custom/bin',
      SHELL: '/bin/zsh',
      SSH_AUTH_SOCK: '/run/user/1000/ssh-agent.sock',
      GH_TOKEN: 'explicit-token',
    });
  });

  it('returns a fresh environment when no overrides are provided', () => {
    const inherited = { PATH: '/usr/bin' };
    const result = mergeShellExecutionEnvironment(inherited);
    expect(result).toEqual(inherited);
    expect(result).not.toBe(inherited);
  });
});

describe('mergePathEntries', () => {
  it('puts login-shell entries first and removes exact duplicates', () => {
    expect(
      mergePathEntries('/login/bin:/shared/bin', '/app/bin:/shared/bin', ':'),
    ).toBe('/login/bin:/shared/bin:/app/bin');
  });

  it('can de-duplicate case-insensitively for Windows-style paths', () => {
    expect(
      mergePathEntries(
        'C:\\Tools;C:\\Windows',
        'c:\\tools;D:\\Apps',
        ';',
        true,
      ),
    ).toBe('C:\\Tools;C:\\Windows;D:\\Apps');
  });

  it('keeps case-sensitive path entries', () => {
    expect(mergePathEntries('/Bin:/bin', undefined, ':')).toBe('/Bin:/bin');
  });

  it('drops empty path entries', () => {
    expect(mergePathEntries('::', ':', ':')).toBeUndefined();
    expect(mergePathEntries(undefined, undefined, ':')).toBeUndefined();
  });
});

describe('parseLoginShellPath', () => {
  it('extracts the marked PATH while ignoring shell startup output', () => {
    expect(
      parseLoginShellPath(`startup banner\n${MARKER}/usr/local/bin:/usr/bin\n`),
    ).toBe('/usr/local/bin:/usr/bin');
  });

  it('uses the last marker', () => {
    expect(
      parseLoginShellPath(`${MARKER}/wrong/bin\n${MARKER}/right/bin\n`),
    ).toBe('/right/bin');
  });

  it('returns undefined without a valid marker', () => {
    expect(parseLoginShellPath('ordinary shell output')).toBeUndefined();
    expect(parseLoginShellPath(`${MARKER}\n`)).toBeUndefined();
  });
});

describe('createShellEnvironmentResolver', () => {
  it('probes bash and imports only PATH', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const env: NodeJS.ProcessEnv = {
      SHELL: '/bin/bash',
      PATH: '/app/bin:/usr/bin',
      API_TOKEN: 'existing-process-value',
      UNSET_PROFILE_INPUT: undefined,
    };
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);

    const resultPromise = resolver(env);
    expect(spawn).toHaveBeenCalledWith(
      '/bin/bash',
      ['-i', '-l', '-c', expect.stringContaining(MARKER)],
      expect.objectContaining({ env, stdio: ['ignore', 'pipe', 'ignore'] }),
    );
    expect(spawn.mock.calls[0]?.[1]?.[3]).toContain('"$PATH"');

    child.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/opt/homebrew/bin:/usr/bin:/app/bin\n`),
    );
    child.emit('close', 0, null);
    const result = await resultPromise;

    expect(result['PATH']).toBe('/opt/homebrew/bin:/usr/bin:/app/bin');
    expect(result['API_TOKEN']).toBe(env['API_TOKEN']);
    expect(env['PATH']).toBe('/app/bin:/usr/bin');
    expect(Object.keys(result)).toEqual(Object.keys(env));
    expect(result['UNSET_PROFILE_INPUT']).toBeUndefined();
  });

  it('uses fish-specific PATH syntax', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const promise = resolver({
      SHELL: '/usr/local/bin/fish',
      PATH: '/usr/bin',
    });

    expect(spawn.mock.calls[0]?.[1]?.[3]).toContain('string join');
    child.stdout?.emit('data', `${MARKER}/home/user/.local/bin:/usr/bin\n`);
    child.emit('close', 0, null);
    await expect(promise).resolves.toMatchObject({
      PATH: '/home/user/.local/bin:/usr/bin',
    });
  });

  it('uses zsh interactive login flags', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const promise = resolver({ SHELL: '/bin/zsh', PATH: '/usr/bin' });

    expect(spawn.mock.calls[0]?.[1]?.slice(0, 3)).toEqual(['-i', '-l', '-c']);
    child.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/login/zsh/bin:/usr/bin\n`),
    );
    child.emit('close', 0, null);
    await expect(promise).resolves.toMatchObject({
      PATH: '/login/zsh/bin:/usr/bin',
    });
  });

  it('uses generic login-shell flags for other POSIX shells', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const promise = resolver({ SHELL: '/bin/tcsh', PATH: '/usr/bin' });

    expect(spawn.mock.calls[0]?.[1]).toEqual([
      '-l',
      '-c',
      expect.stringContaining(MARKER),
    ]);
    child.stdout?.emit('data', Buffer.from(`${MARKER}/custom/bin:/usr/bin\n`));
    child.emit('close', 0, null);
    await expect(promise).resolves.toMatchObject({
      PATH: '/custom/bin:/usr/bin',
    });
  });

  it('uses the account login shell when SHELL is missing', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const getUserShell = vi.fn(() => '/usr/bin/zsh');
    const resolver = createResolver(spawn as unknown as LoginShellSpawn, {
      getUserShell,
    });
    const promise = resolver({ PATH: '/usr/bin' });

    expect(getUserShell).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledWith(
      '/usr/bin/zsh',
      expect.arrayContaining(['-i', '-l', '-c']),
      expect.any(Object),
    );
    child.stdout?.emit('data', Buffer.from(`${MARKER}/login/zsh:/usr/bin\n`));
    child.emit('close', 0, null);
    await expect(promise).resolves.toMatchObject({
      PATH: '/login/zsh:/usr/bin',
    });
  });

  it('uses the platform fallback when the account login shell lookup throws', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const getUserShell = vi.fn(() => {
      throw new Error('account lookup failed');
    });
    const resolver = createResolver(spawn as unknown as LoginShellSpawn, {
      getUserShell,
    });
    const promise = resolver({ PATH: '/usr/bin' });

    expect(spawn).toHaveBeenCalledWith(
      '/bin/bash',
      expect.any(Array),
      expect.any(Object),
    );
    child.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/usr/local/bin:/usr/bin\n`),
    );
    child.emit('close', 0, null);
    await expect(promise).resolves.toMatchObject({
      PATH: '/usr/local/bin:/usr/bin',
    });
  });

  it('defaults to zsh on macOS when SHELL is empty', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn, {
      platform: 'darwin',
      getUserShell: () => undefined,
    });
    const promise = resolver({ SHELL: '  ', PATH: '/usr/bin' });

    expect(spawn).toHaveBeenCalledWith(
      '/bin/zsh',
      expect.any(Array),
      expect.any(Object),
    );
    child.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/opt/homebrew/bin:/usr/bin\n`),
    );
    child.emit('close', 0, null);
    await expect(promise).resolves.toMatchObject({
      PATH: '/opt/homebrew/bin:/usr/bin',
    });
  });

  it('does not probe on Windows', async () => {
    const spawn = vi.fn();
    const getUserShell = vi.fn(() => '/bin/zsh');
    const resolver = createResolver(spawn as unknown as LoginShellSpawn, {
      platform: 'win32',
      getUserShell,
    });
    const env = { PATH: 'C:\\Windows\\System32' };

    await expect(resolver(env)).resolves.toEqual(env);
    expect(spawn).not.toHaveBeenCalled();
    expect(getUserShell).not.toHaveBeenCalled();
  });

  it('supports opting out of login-shell PATH discovery', async () => {
    const spawn = vi.fn();
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env = {
      SHELL: '/bin/bash',
      PATH: '/app/bin',
      M31A_SKIP_LOGIN_SHELL_PATH: '1',
    };

    await expect(resolver(env)).resolves.toEqual(env);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('falls back when the marker is missing', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const promise = resolver({ SHELL: '/bin/bash', PATH: '/app/bin' });

    child.stdout?.emit('data', Buffer.from('ordinary startup output'));
    child.emit('close', 1, null);
    await expect(promise).resolves.toMatchObject({ PATH: '/app/bin' });
  });

  it('keeps PATH absent when neither source has one and memoizes that result', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env: NodeJS.ProcessEnv = { SHELL: '/bin/bash' };
    const promise = resolver(env);

    child.emit('close', 0, null);
    const result = await promise;
    expect(result).not.toHaveProperty('PATH');
    await expect(resolver(env)).resolves.not.toHaveProperty('PATH');
    expect(spawn).toHaveBeenCalledOnce();
  });

  it('falls back when stdout is unavailable', async () => {
    const child = createChild(false);
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const promise = resolver({ SHELL: '/bin/bash', PATH: '/app/bin' });

    child.emit('close', 0, null);
    await expect(promise).resolves.toMatchObject({ PATH: '/app/bin' });
  });

  it('falls back when spawning the shell throws synchronously', async () => {
    const spawn = vi.fn(() => {
      throw new Error('spawn failure');
    });
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    await expect(
      resolver({ SHELL: '/bin/bash', PATH: '/app/bin' }),
    ).resolves.toMatchObject({ PATH: '/app/bin' });
  });

  it('falls back when the shell emits an error', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const promise = resolver({ SHELL: '/bin/bash', PATH: '/app/bin' });

    child.emit('error', new Error('ENOENT'));
    await expect(promise).resolves.toMatchObject({ PATH: '/app/bin' });
  });

  it('ignores errors after close', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const promise = resolver({ SHELL: '/bin/bash', PATH: '/app/bin' });

    child.stdout?.emit('data', Buffer.from(`${MARKER}/login/bin:/app/bin\n`));
    child.emit('close', 0, null);
    child.emit('error', new Error('late error'));
    await expect(promise).resolves.toMatchObject({
      PATH: '/login/bin:/app/bin',
    });
  });

  it('terminates a shell that exceeds the probe timeout', async () => {
    vi.useFakeTimers();
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createShellEnvironmentResolver({
      platform: 'linux',
      spawn: spawn as unknown as LoginShellSpawn,
      timeoutMs: 25,
    });
    const promise = resolver({ SHELL: '/bin/bash', PATH: '/app/bin' });

    await vi.advanceTimersByTimeAsync(25);
    await expect(promise).resolves.toMatchObject({ PATH: '/app/bin' });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('resolves fallback if timeout kill throws', async () => {
    vi.useFakeTimers();
    const child = createChild();
    child.kill.mockImplementation(() => {
      throw new Error('already exited');
    });
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createShellEnvironmentResolver({
      platform: 'linux',
      spawn: spawn as unknown as LoginShellSpawn,
      timeoutMs: 10,
    });
    const promise = resolver({ SHELL: '/bin/bash', PATH: '/app/bin' });

    await vi.advanceTimersByTimeAsync(10);
    await expect(promise).resolves.toMatchObject({ PATH: '/app/bin' });
  });

  it('reuses equivalent snapshots and refreshes after environment changes', async () => {
    const children = [createChild(), createChild()];
    const spawn = vi.fn(() => children.shift()!);
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env: NodeJS.ProcessEnv = { SHELL: '/bin/bash', PATH: '/app/bin' };

    const firstPromise = resolver(env);
    const concurrentPromise = resolver(env);
    expect(spawn).toHaveBeenCalledTimes(1);
    const firstChild = spawn.mock.results[0]?.value as ReturnType<
      typeof createChild
    >;
    firstChild.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/login/bin:/app/bin\n`),
    );
    firstChild.emit('close', 0, null);

    const first = await firstPromise;
    const concurrent = await concurrentPromise;
    expect(first).toEqual(concurrent);
    expect(first).not.toBe(concurrent);
    const copiedBeforeUpdate = await resolver({ ...env });
    expect(copiedBeforeUpdate).toEqual(first);
    expect(spawn).toHaveBeenCalledTimes(1);

    env['GH_TOKEN'] = 'fresh-token';
    const updatedPromise = resolver(env);
    expect(spawn).toHaveBeenCalledTimes(2);
    const updatedChild = spawn.mock.results[1]?.value as ReturnType<
      typeof createChild
    >;
    updatedChild.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/login/bin:/app/bin\n`),
    );
    updatedChild.emit('close', 0, null);
    const afterEnvironmentUpdate = await updatedPromise;
    expect(afterEnvironmentUpdate['GH_TOKEN']).toBe('fresh-token');
    const copiedEnvironment = await resolver({ ...env });
    expect(copiedEnvironment['GH_TOKEN']).toBe('fresh-token');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('refreshes cache when PATH changes', async () => {
    const children = [createChild(), createChild()];
    const spawn = vi.fn(() => children.shift()!);
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env: NodeJS.ProcessEnv = { SHELL: '/bin/bash', PATH: '/app/bin' };

    const firstPromise = resolver(env);
    const firstChild = spawn.mock.results[0]?.value as ReturnType<
      typeof createChild
    >;
    firstChild.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/login/bin:/app/bin\n`),
    );
    firstChild.emit('close', 0, null);
    await firstPromise;

    env['PATH'] = '/app/bin:/new/bin';
    const secondPromise = resolver(env);
    const secondChild = spawn.mock.results[1]?.value as ReturnType<
      typeof createChild
    >;
    secondChild.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/new-login/bin:/app/bin:/new/bin\n`),
    );
    secondChild.emit('close', 0, null);

    await expect(secondPromise).resolves.toMatchObject({
      PATH: '/new-login/bin:/app/bin:/new/bin',
    });
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('refreshes the cache when a PATH manager setting changes', async () => {
    const children = [createChild(), createChild()];
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) =>
        children.shift()!,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env: NodeJS.ProcessEnv = {
      SHELL: '/bin/bash',
      PATH: '/app/bin',
      NVM_DIR: '/home/tester/.nvm',
    };

    const firstPromise = resolver(env);
    const firstChild = spawn.mock.results[0]?.value as ReturnType<
      typeof createChild
    >;
    firstChild.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/nvm/bin:/app/bin\n`),
    );
    firstChild.emit('close', 0, null);
    await firstPromise;

    env['NVM_DIR'] = '/opt/nvm';
    const secondPromise = resolver(env);
    const secondChild = spawn.mock.results[1]?.value as ReturnType<
      typeof createChild
    >;
    secondChild.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/opt/nvm/bin:/app/bin\n`),
    );
    secondChild.emit('close', 0, null);

    await expect(secondPromise).resolves.toMatchObject({
      PATH: '/opt/nvm/bin:/app/bin',
    });
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('evicts the least recently used environment snapshot', async () => {
    const children = Array.from({ length: 18 }, () => createChild());
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) =>
        children.shift()!,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const environments = Array.from({ length: 17 }, (_, index) => ({
      SHELL: '/bin/bash',
      PATH: `/app/bin/${index}`,
    }));

    for (const [index, env] of environments.entries()) {
      const promise = resolver(env);
      const child = spawn.mock.results[index]?.value as ReturnType<
        typeof createChild
      >;
      child.stdout?.emit(
        'data',
        Buffer.from(`${MARKER}/login/${index}:/app/bin/${index}\n`),
      );
      child.emit('close', 0, null);
      await promise;
    }

    const evictedEnvironment = { ...environments[0] };
    const evictedPromise = resolver(evictedEnvironment);
    const evictedChild = spawn.mock.results[17]?.value as ReturnType<
      typeof createChild
    >;
    evictedChild.stdout?.emit(
      'data',
      Buffer.from(`${MARKER}/login/0:/app/bin/0\n`),
    );
    evictedChild.emit('close', 0, null);
    await evictedPromise;

    expect(spawn).toHaveBeenCalledTimes(18);
  });

  it('aborting the sole caller stops and evicts its probe', async () => {
    const firstChild = createChild();
    const retryChild = createChild();
    const spawn = vi
      .fn()
      .mockReturnValueOnce(firstChild)
      .mockReturnValueOnce(retryChild);
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env = { SHELL: '/bin/bash', PATH: '/app/bin' };
    const controller = new AbortController();

    const pending = resolver(env, controller.signal);
    expect(spawn).toHaveBeenCalledOnce();

    controller.abort();

    await expect(pending).resolves.toEqual(env);
    expect(firstChild.kill).toHaveBeenCalledWith('SIGTERM');

    // An aborted probe must not poison the cache for the next command.
    const retry = resolver(env);
    expect(spawn).toHaveBeenCalledTimes(2);
    retryChild.emit('close', 0, null);
    await expect(retry).resolves.toEqual(env);
  });

  it('preserves a shared probe for active callers', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env = { SHELL: '/bin/bash', PATH: '/app/bin' };
    const controller = new AbortController();

    const cancelledCaller = resolver(env, controller.signal);
    const activeCaller = resolver(env);
    expect(spawn).toHaveBeenCalledOnce();

    controller.abort();

    await expect(cancelledCaller).resolves.toEqual(env);
    expect(child.kill).not.toHaveBeenCalled();

    child.stdout?.emit('data', Buffer.from(`${MARKER}/login/bin:/app/bin\n`));
    child.emit('close', 0, null);
    await expect(activeCaller).resolves.toMatchObject({
      PATH: '/login/bin:/app/bin',
    });
  });

  it('skips shell discovery when the signal is already aborted', async () => {
    const spawn = vi.fn();
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env = { SHELL: '/bin/bash', PATH: '/app/bin' };
    const controller = new AbortController();
    controller.abort();

    await expect(resolver(env, controller.signal)).resolves.toEqual(env);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('cancels a newly created probe when the signal aborts before registration', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const controller = new AbortController();
    const resolver = createResolver(spawn as unknown as LoginShellSpawn, {
      getUserShell: () => {
        controller.abort();
        return '/bin/bash';
      },
    });
    const env = { SHELL: '/bin/bash', PATH: '/app/bin' };

    await expect(resolver(env, controller.signal)).resolves.toEqual(env);
    expect(spawn).toHaveBeenCalledOnce();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('handles cancellation during abort-listener registration', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env = { SHELL: '/bin/bash', PATH: '/app/bin' };
    const controller = new AbortController();
    const signal = controller.signal;
    const addEventListener = signal.addEventListener.bind(signal);

    vi.spyOn(signal, 'addEventListener').mockImplementation(
      (type, listener, options) => {
        addEventListener(type, listener, options);
        controller.abort();
      },
    );

    await expect(resolver(env, signal)).resolves.toEqual(env);
    expect(spawn).toHaveBeenCalledOnce();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('releases an abortable consumer when PATH merging rejects', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    let pathReads = 0;
    const env = { SHELL: '/bin/bash' } as NodeJS.ProcessEnv;

    Object.defineProperty(env, 'PATH', {
      configurable: true,
      enumerable: true,
      get: () => {
        pathReads += 1;
        if (pathReads > 1) {
          throw new Error('PATH became unavailable during resolution');
        }
        return '/app/bin';
      },
    });

    const controller = new AbortController();
    const pending = resolver(env, controller.signal);
    child.emit('close', 0, null);

    await expect(pending).rejects.toThrow(
      'PATH became unavailable during resolution',
    );
  });

  it('resolves an active signal caller when the login shell probe completes', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env = { SHELL: '/bin/bash', PATH: '/app/bin' };
    const controller = new AbortController();
    const pending = resolver(env, controller.signal);

    child.stdout?.emit('data', Buffer.from(`${MARKER}/login/bin:/app/bin\n`));
    child.emit('close', 0, null);

    await expect(pending).resolves.toMatchObject({
      PATH: '/login/bin:/app/bin',
    });
  });

  it('returns the original environment when a signalled probe finds no PATH', async () => {
    const child = createChild();
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const resolver = createResolver(spawn as unknown as LoginShellSpawn);
    const env: NodeJS.ProcessEnv = { SHELL: '/bin/bash' };
    const controller = new AbortController();
    const pending = resolver(env, controller.signal);

    child.emit('close', 0, null);

    await expect(pending).resolves.toEqual(env);
  });

  it('handles a probe abort during listener registration and a failed kill', async () => {
    const child = createChild();
    child.kill.mockImplementation(() => {
      throw new Error('The probe process has already exited');
    });
    const spawn = vi.fn(
      (_file: string, _args: string[], _options: SpawnOptions) => child,
    );
    const NativeAbortController = globalThis.AbortController;

    class AbortDuringRegistrationController extends NativeAbortController {
      constructor() {
        super();
        const addEventListener = this.signal.addEventListener.bind(this.signal);
        vi.spyOn(this.signal, 'addEventListener').mockImplementation(
          (type, listener, options) => {
            addEventListener(type, listener, options);
            this.abort();
          },
        );
      }
    }

    vi.stubGlobal('AbortController', AbortDuringRegistrationController);
    try {
      const resolver = createResolver(spawn as unknown as LoginShellSpawn);
      const env = { SHELL: '/bin/bash', PATH: '/app/bin' };

      await expect(resolver(env)).resolves.toEqual(env);
      expect(spawn).toHaveBeenCalledOnce();
      expect(child.kill).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('skips spawning when the shared probe signal is already aborted', async () => {
    const spawn = vi.fn();
    const NativeAbortController = globalThis.AbortController;

    class PreAbortedAbortController extends NativeAbortController {
      constructor() {
        super();
        this.abort();
      }
    }

    vi.stubGlobal('AbortController', PreAbortedAbortController);
    try {
      const resolver = createResolver(spawn as unknown as LoginShellSpawn);
      const env = { SHELL: '/bin/bash', PATH: '/app/bin' };

      await expect(resolver(env)).resolves.toEqual(env);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses default resolver options and process.env', async () => {
    const previousSkip = process.env['M31A_SKIP_LOGIN_SHELL_PATH'];
    process.env['M31A_SKIP_LOGIN_SHELL_PATH'] = '1';
    try {
      const resolver = createShellEnvironmentResolver();
      const result = await resolver();
      expect(result['PATH']).toBe(process.env['PATH']);
    } finally {
      if (previousSkip === undefined) {
        delete process.env['M31A_SKIP_LOGIN_SHELL_PATH'];
      } else {
        process.env['M31A_SKIP_LOGIN_SHELL_PATH'] = previousSkip;
      }
    }
  });
});
