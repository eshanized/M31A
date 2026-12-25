import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const mockPlatform = vi.hoisted(() => vi.fn<() => NodeJS.Platform>());
const mockSpawn = vi.hoisted(() => vi.fn());
const mockSpawnSync = vi.hoisted(() => vi.fn());

vi.mock('node:os', async (importOriginal) => {
  const actualOs = await importOriginal<typeof import('node:os')>();
  return {
    ...actualOs,
    default: {
      ...actualOs,
      platform: mockPlatform,
    },
    platform: mockPlatform,
  };
});

vi.mock('node:child_process', () => ({
  spawn: mockSpawn,
  spawnSync: mockSpawnSync,
}));

import {
  CommandParseCache,
  getActiveCommandParseCache,
  runWithCommandParseCache,
} from './shell-parse-cache.js';
import {
  getCommandName,
  getCommandRootAsync,
  getCommandRoots,
  getCommandRootsAsync,
  hasRedirection,
  hasRedirectionAsync,
  initializeShellParsers,
  isInteractiveM31aCommand,
  isInteractiveM31aCommandAsync,
  isKnownInteractiveM31aCommandSync,
  parseCommandDetails,
  parseCommandDetailsAsync,
  splitCommands,
  splitCommandsAsync,
} from './shell-utils.js';
import {
  isBuildOrTestCommandAsync,
  isRemoteContentCommandAsync,
} from './untrustedContextTracker.js';

interface FakeChildOptions {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  emitError?: Error;
  delayMs?: number;
  signal?: AbortSignal;
}

function createFakeChildProcess(options: FakeChildOptions) {
  const emitter = new EventEmitter();
  const stdoutStream = new PassThrough();
  const stderrStream = new PassThrough();
  const proc = Object.assign(emitter, {
    stdout: stdoutStream,
    stderr: stderrStream,
    pid: 4242,
    kill: () => true,
  });

  const delay = options.delayMs ?? 5;
  const timer = setTimeout(() => {
    if (options.emitError) {
      emitter.emit('error', options.emitError);
      return;
    }
    if (options.stderr) {
      stderrStream.write(options.stderr);
    }
    stderrStream.end();
    if (options.stdout !== undefined) {
      stdoutStream.write(options.stdout);
    }
    stdoutStream.end();
    emitter.emit('close', options.exitCode ?? 0);
  }, delay);

  if (options.signal) {
    const onAbort = () => {
      clearTimeout(timer);
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      emitter.emit('error', abortErr);
    };
    if (options.signal.aborted) {
      queueMicrotask(onAbort);
    } else {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  return proc;
}

describe('CommandParseCache and async PowerShell parsing (#30249)', () => {
  beforeAll(async () => {
    mockPlatform.mockReturnValue('linux');
    await initializeShellParsers();
  });

  beforeEach(() => {
    mockPlatform.mockReturnValue('win32');
    vi.stubEnv(
      'ComSpec',
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
    mockSpawn.mockReset();
    mockSpawnSync.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  describe('CommandParseCache scoping', () => {
    it('isolates independent scopes while sharing nested runWithCommandParseCache scopes', () => {
      expect(getActiveCommandParseCache()).toBeUndefined();

      let firstScopeCache: CommandParseCache | undefined;
      runWithCommandParseCache((outerCache) => {
        firstScopeCache = outerCache;
        expect(getActiveCommandParseCache()).toBe(outerCache);
        outerCache.setCompleted('powershell.exe', 'Get-ChildItem', {
          details: [
            { name: 'Get-ChildItem', text: 'Get-ChildItem', startIndex: 0 },
          ],
          hasError: false,
        });

        runWithCommandParseCache((innerCache) => {
          expect(innerCache).toBe(outerCache);
          expect(
            innerCache.getCompleted('powershell.exe', 'Get-ChildItem'),
          ).toBeDefined();
        });
      });

      expect(getActiveCommandParseCache()).toBeUndefined();

      runWithCommandParseCache((secondScopeCache) => {
        expect(secondScopeCache).not.toBe(firstScopeCache);
        expect(
          secondScopeCache.getCompleted('powershell.exe', 'Get-ChildItem'),
        ).toBeUndefined();
      });
    });

    it('separates entries by executable and exact command string', () => {
      const cache = new CommandParseCache();
      cache.setCompleted('pwsh.exe', 'Get-Date', {
        details: [{ name: 'Get-Date', text: 'Get-Date', startIndex: 0 }],
        hasError: false,
      });

      expect(cache.getCompleted('pwsh.exe', 'Get-Date')).toBeDefined();
      expect(cache.getCompleted('powershell.exe', 'Get-Date')).toBeUndefined();
      expect(cache.getCompleted('pwsh.exe', 'Get-Date ')).toBeUndefined();
    });
  });

  describe('Async PowerShell AST parsing and cache reuse', () => {
    it('parses pipelines via async spawn without calling spawnSync and reuses cached results across sync and async helpers', async () => {
      const cmd =
        'Get-ChildItem | Sort-Object LastWriteTime -Descending | Select-Object -First 5 Name';
      mockSpawn.mockImplementation(() =>
        createFakeChildProcess({
          stdout: JSON.stringify({
            success: true,
            commands: [
              {
                name: 'Get-ChildItem',
                text: 'Get-ChildItem',
                startIndex: 0,
                args: [],
              },
              {
                name: 'Sort-Object',
                text: 'Sort-Object LastWriteTime -Descending',
                startIndex: 16,
                args: ['LastWriteTime', '-Descending'],
              },
              {
                name: 'Select-Object',
                text: 'Select-Object -First 5 Name',
                startIndex: 56,
                args: ['-First', '5', 'Name'],
              },
            ],
            commandAstCount: 3,
            emittedCommandCount: 3,
            skippedCommandCount: 0,
            coveredCommandCount: 0,
            invokeMemberAstCount: 0,
            emittedInvokeMemberCount: 0,
            isComplete: true,
            hasRedirection: false,
            hasCommandSubstitution: false,
          }),
        }),
      );

      await runWithCommandParseCache(async () => {
        const parsed = await parseCommandDetailsAsync(cmd);
        expect(parsed).toEqual({
          details: [
            {
              name: 'Get-ChildItem',
              text: 'Get-ChildItem',
              startIndex: 0,
              args: [],
            },
            {
              name: 'Sort-Object',
              text: 'Sort-Object LastWriteTime -Descending',
              startIndex: 16,
              args: ['LastWriteTime', '-Descending'],
            },
            {
              name: 'Select-Object',
              text: 'Select-Object -First 5 Name',
              startIndex: 56,
              args: ['-First', '5', 'Name'],
            },
          ],
          hasError: false,
          isComplete: true,
          hasRedirection: false,
          hasCommandSubstitution: false,
        });

        // Subsequent async and sync helpers inside the same scope reuse the cached parse
        expect(await getCommandRootAsync(cmd)).toBe('Get-ChildItem');
        expect(await getCommandRootsAsync(cmd)).toEqual([
          'Get-ChildItem',
          'Sort-Object',
          'Select-Object',
        ]);
        expect(await splitCommandsAsync(cmd)).toEqual([
          'Get-ChildItem',
          'Sort-Object LastWriteTime -Descending',
          'Select-Object -First 5 Name',
        ]);
        expect(getCommandRoots(cmd)).toEqual([
          'Get-ChildItem',
          'Sort-Object',
          'Select-Object',
        ]);
        expect(splitCommands(cmd)).toEqual([
          'Get-ChildItem',
          'Sort-Object LastWriteTime -Descending',
          'Select-Object -First 5 Name',
        ]);
        expect(parseCommandDetails(cmd)?.details).toHaveLength(3);
        expect(isInteractiveM31aCommand(cmd)).toBe(false);
        expect(await isInteractiveM31aCommandAsync(cmd)).toBe(false);
        expect(await isBuildOrTestCommandAsync(cmd)).toBe(false);
        expect(await isRemoteContentCommandAsync(cmd)).toBe(false);
      });

      expect(mockSpawn).toHaveBeenCalledTimes(1);
      expect(mockSpawnSync).not.toHaveBeenCalled();
      expect(mockSpawn).toHaveBeenCalledWith(
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        expect.arrayContaining([
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
        ]),
        expect.objectContaining({
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        }),
      );
    });

    it('deduplicates concurrent in-flight async parses within the same cache scope', async () => {
      const cmd = 'Write-Output "a -> b"';
      mockSpawn.mockImplementation(() =>
        createFakeChildProcess({
          delayMs: 30,
          stdout: JSON.stringify({
            success: true,
            commands: {
              name: 'Write-Output',
              text: 'Write-Output "a -> b"',
              startIndex: 0,
              args: ['"a -> b"'],
            },
            commandAstCount: 1,
            emittedCommandCount: 1,
            skippedCommandCount: 0,
            coveredCommandCount: 0,
            invokeMemberAstCount: 0,
            emittedInvokeMemberCount: 0,
            isComplete: true,
            hasRedirection: false,
            hasCommandSubstitution: false,
          }),
        }),
      );

      await runWithCommandParseCache(async () => {
        const [details, roots, redirected] = await Promise.all([
          parseCommandDetailsAsync(cmd),
          getCommandRootsAsync(cmd),
          hasRedirectionAsync(cmd),
        ]);

        expect(details?.hasError).toBe(false);
        expect(roots).toEqual(['Write-Output']);
        expect(redirected).toBe(false);
        expect(hasRedirection(cmd)).toBe(false);
      });

      expect(mockSpawn).toHaveBeenCalledTimes(1);
      expect(mockSpawnSync).not.toHaveBeenCalled();
    });

    it('handles empty input without spawning PowerShell', async () => {
      const result = await parseCommandDetailsAsync('   ');
      expect(result).toEqual({
        details: [],
        hasError: true,
        isComplete: false,
      });
      expect(await getCommandRootsAsync('')).toEqual([]);
      expect(await hasRedirectionAsync('Get-ChildItem')).toBe(false);
      expect(mockSpawn).not.toHaveBeenCalled();
      expect(mockSpawnSync).not.toHaveBeenCalled();
    });

    it('falls back to Bash parser for simple commands when PowerShell spawn errors or exits non-zero', async () => {
      mockSpawn.mockImplementationOnce(() =>
        createFakeChildProcess({
          emitError: new Error('ENOENT'),
        }),
      );

      const fromSpawnError = await getCommandRootsAsync('git status && npm ci');
      expect(fromSpawnError).toEqual(['git', 'npm']);

      mockSpawn.mockImplementationOnce(() =>
        createFakeChildProcess({
          exitCode: 1,
          stderr: 'ConstrainedLanguage error',
        }),
      );

      const fromNonZero = await splitCommandsAsync('echo hello | cat');
      expect(fromNonZero).toEqual(['echo hello', 'cat']);
    });

    it('does not fall back to Bash parser when allowBashFallback is false (async)', async () => {
      mockSpawn.mockImplementation(() =>
        createFakeChildProcess({
          emitError: new Error('ENOENT'),
        }),
      );

      // Default behaviour is unchanged: Bash fallback still applies.
      const defaultResult = await parseCommandDetailsAsync('echo hello');
      expect(defaultResult?.hasError).toBe(false);
      expect(defaultResult?.details[0]?.name).toBe('echo');

      expect(
        await parseCommandDetailsAsync('echo hello', undefined, undefined, {
          allowBashFallback: false,
        }),
      ).toEqual({ details: [], hasError: true, isComplete: false });
      expect(
        await getCommandRootsAsync('echo hello', undefined, undefined, {
          allowBashFallback: false,
        }),
      ).toEqual([]);
      expect(
        await splitCommandsAsync('echo hello', undefined, undefined, {
          allowBashFallback: false,
        }),
      ).toEqual([]);
    });

    it('still parses via PowerShell when allowBashFallback is false and PowerShell succeeds', async () => {
      mockSpawn.mockImplementation(() =>
        createFakeChildProcess({
          stdout: JSON.stringify({
            success: true,
            commands: [
              { name: 'echo', text: 'echo hello', startIndex: 0, args: [] },
            ],
            commandAstCount: 1,
            emittedCommandCount: 1,
            skippedCommandCount: 0,
            coveredCommandCount: 0,
            invokeMemberAstCount: 0,
            emittedInvokeMemberCount: 0,
            isComplete: true,
            hasRedirection: false,
            hasCommandSubstitution: false,
          }),
        }),
      );

      const result = await parseCommandDetailsAsync(
        'echo hello',
        undefined,
        undefined,
        { allowBashFallback: false },
      );
      expect(result?.hasError).toBe(false);
      expect(result?.details[0]?.name).toBe('echo');
      expect(result?.isComplete).toBe(true);
    });

    // Issue #326: a truncated-but-successful parser payload (success:true,
    // one of two commands present) must surface as incomplete at the
    // shell-utils layer, not as a successful single-command parse. The
    // length checks against split/roots derivations cannot detect this
    // because they derive from the same truncated details.
    it('marks a truncated-but-successful PowerShell payload incomplete', async () => {
      mockSpawn.mockImplementation(() =>
        createFakeChildProcess({
          stdout: JSON.stringify({
            success: true,
            commands: [
              {
                name: 'Get-ChildItem',
                text: 'Get-ChildItem',
                startIndex: 0,
                args: [],
              },
            ],
            commandAstCount: 2,
            emittedCommandCount: 1,
            skippedCommandCount: 1,
            coveredCommandCount: 0,
            invokeMemberAstCount: 0,
            emittedInvokeMemberCount: 0,
            isComplete: false,
            hasRedirection: false,
            hasCommandSubstitution: false,
          }),
        }),
      );

      const result = await parseCommandDetailsAsync(
        'Get-ChildItem; & $evil',
        undefined,
        undefined,
        { allowBashFallback: false },
      );
      expect(result?.details.map((d) => d.name)).toEqual(['Get-ChildItem']);
      expect(result?.isComplete).toBe(false);
      expect(result?.hasError).toBe(true);
      expect(
        await getCommandRootsAsync(
          'Get-ChildItem; & $evil',
          undefined,
          undefined,
          { allowBashFallback: false },
        ),
      ).toEqual([]);
    });

    it('does not fall back to Bash parser when allowBashFallback is false (sync)', () => {
      mockSpawnSync.mockImplementation(() => ({
        error: new Error('ENOENT powershell.exe'),
        stdout: Buffer.from(''),
        stderr: Buffer.from(''),
        status: 1,
      }));

      const defaultResult = parseCommandDetails('echo hello');
      expect(defaultResult?.hasError).toBe(false);
      expect(defaultResult?.details[0]?.name).toBe('echo');

      expect(
        parseCommandDetails('echo hello', undefined, {
          allowBashFallback: false,
        }),
      ).toEqual({ details: [], hasError: true, isComplete: false });
      expect(
        getCommandRoots('echo hello', undefined, {
          allowBashFallback: false,
        }),
      ).toEqual([]);
      expect(
        splitCommands('echo hello', undefined, {
          allowBashFallback: false,
        }),
      ).toEqual([]);
    });

    it('never falls back to Bash parser when PowerShell command substitution is detected', async () => {
      mockSpawn.mockImplementation(() =>
        createFakeChildProcess({
          stdout: JSON.stringify({ success: false }),
        }),
      );

      const subExprResult = await parseCommandDetailsAsync(
        'Write-Output @(Get-Process)',
      );
      expect(subExprResult).toEqual({
        details: [],
        hasError: true,
        isComplete: false,
      });

      const bareParenResult = await parseCommandDetailsAsync(
        'Write-Output (whoami)',
      );
      expect(bareParenResult).toEqual({
        details: [],
        hasError: true,
        isComplete: false,
      });
    });

    it('falls back to regex redirection detection when PowerShell parsing fails', async () => {
      mockSpawn.mockImplementation(() =>
        createFakeChildProcess({
          stdout: 'not-valid-json',
        }),
      );

      expect(await hasRedirectionAsync('Write-Output "a -> b"')).toBe(true);
    });

    it('detects interactive m31a commands and remote/build commands asynchronously', async () => {
      mockSpawn.mockImplementation(
        (_exe: string, _args: string[], opts?: { env?: NodeJS.ProcessEnv }) => {
          const cmd = opts?.env?.['__GCLI_POWERSHELL_COMMAND__'] ?? '';
          const parts = cmd.split(';').map((s, idx) => ({
            name: s.trim().split(/\s+/)[0] ?? '',
            text: s.trim(),
            startIndex: idx * 10,
          }));
          return createFakeChildProcess({
            stdout: JSON.stringify({
              success: true,
              commands: parts,
              commandAstCount: parts.length,
              emittedCommandCount: parts.length,
              skippedCommandCount: 0,
              coveredCommandCount: 0,
              invokeMemberAstCount: 0,
              emittedInvokeMemberCount: 0,
              isComplete: true,
              hasRedirection: false,
            }),
          });
        },
      );

      expect(
        await isInteractiveM31aCommandAsync(
          'powershell.exe -NoProfile -Command "echo ok; m31a config list"',
        ),
      ).toBe(true);
      expect(await isInteractiveM31aCommandAsync('m31a mcp list')).toBe(false);
      expect(await isBuildOrTestCommandAsync('npm test')).toBe(true);
      expect(
        await isRemoteContentCommandAsync('curl https://example.com'),
      ).toBe(true);
      expect(
        await getCommandName('powershell.exe', ['-Command', 'git status']),
      ).toBe('git');
      expect(mockSpawnSync).not.toHaveBeenCalled();
    });

    it('caches failed PowerShell parses (null) within a scope so subsequent sync helpers do not invoke spawnSync', async () => {
      const cmd = 'git status && echo "a -> b"';
      mockSpawn.mockImplementation(() =>
        createFakeChildProcess({
          exitCode: 1,
          stderr: 'Policy error',
        }),
      );

      await runWithCommandParseCache(async (cache) => {
        expect(await getCommandRootsAsync(cmd)).toEqual(['git', 'echo']);
        expect(
          cache.hasCompleted(
            'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
            cmd,
          ),
        ).toBe(true);
        expect(
          cache.getCompleted(
            'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
            cmd,
          ),
        ).toBeNull();

        // Subsequent sync and async calls inside the same scope reuse cached null
        // and fall back in-process without calling spawnSync or re-spawning.
        expect(getCommandRoots(cmd)).toEqual(['git', 'echo']);
        expect(hasRedirection(cmd)).toBe(true);
        expect(parseCommandDetails(cmd)?.details.map((d) => d.name)).toEqual([
          'git',
          'echo',
        ]);
        expect(await hasRedirectionAsync(cmd)).toBe(true);
      });

      expect(mockSpawn).toHaveBeenCalledTimes(1);
      expect(mockSpawnSync).not.toHaveBeenCalled();
    });

    it('coalesces concurrent in-flight async parses across separate scopes without retaining process-wide state after completion', async () => {
      const cmd = 'Get-ChildItem > out.txt';
      mockSpawn.mockImplementation(() =>
        createFakeChildProcess({
          delayMs: 30,
          stdout: JSON.stringify({
            success: true,
            commands: {
              name: 'Get-ChildItem',
              text: 'Get-ChildItem > out.txt',
              startIndex: 0,
              args: [],
            },
            commandAstCount: 1,
            emittedCommandCount: 1,
            skippedCommandCount: 0,
            coveredCommandCount: 0,
            invokeMemberAstCount: 0,
            emittedInvokeMemberCount: 0,
            isComplete: true,
            hasRedirection: true,
            hasCommandSubstitution: false,
          }),
        }),
      );

      // Simulate Scheduler (inside CommandParseCache) and UI hook (outside cache)
      // requesting the exact same command parse concurrently.
      const [schedulerParsed, uiRedirected] = await Promise.all([
        runWithCommandParseCache(() => parseCommandDetailsAsync(cmd)),
        hasRedirectionAsync(cmd),
      ]);

      expect(schedulerParsed?.hasRedirection).toBe(true);
      expect(uiRedirected).toBe(true);
      expect(mockSpawn).toHaveBeenCalledTimes(1);

      // Once settled, global in-flight map is empty, so a later parse in a new
      // scope spawns fresh rather than reading stale process-wide state.
      await runWithCommandParseCache(() => parseCommandDetailsAsync(cmd));
      expect(mockSpawn).toHaveBeenCalledTimes(2);
      expect(mockSpawnSync).not.toHaveBeenCalled();
    });

    it('short-circuits non-m31a and obvious interactive m31a commands without spawning and disambiguates ambiguous commands asynchronously', async () => {
      expect(isKnownInteractiveM31aCommandSync('dir')).toBe(false);
      expect(isKnownInteractiveM31aCommandSync('Get-ChildItem')).toBe(false);
      expect(isInteractiveM31aCommand('Get-ChildItem')).toBe(false);
      expect(await isInteractiveM31aCommandAsync('Get-ChildItem')).toBe(false);
      expect(
        isKnownInteractiveM31aCommandSync(
          'm31a config set default-model nvidia/nemotron-3-ultra-550b-a55b -y',
        ),
      ).toBe(true);
      expect(
        isInteractiveM31aCommand(
          'powershell.exe -NoProfile -Command "echo ok; m31a"',
        ),
      ).toBe(true);
      expect(mockSpawn).not.toHaveBeenCalled();
      expect(mockSpawnSync).not.toHaveBeenCalled();

      // Ambiguous commands containing m..3..1..a return undefined from sync fast check
      expect(
        isKnownInteractiveM31aCommandSync('Get-Content m31a.txt'),
      ).toBeUndefined();

      mockSpawn.mockImplementationOnce(() =>
        createFakeChildProcess({
          stdout: JSON.stringify({
            success: true,
            commands: [
              {
                name: 'Get-Content',
                text: 'Get-Content m31a.txt',
                startIndex: 0,
                args: ['m31a.txt'],
              },
            ],
            commandAstCount: 1,
            emittedCommandCount: 1,
            skippedCommandCount: 0,
            coveredCommandCount: 0,
            invokeMemberAstCount: 0,
            emittedInvokeMemberCount: 0,
            isComplete: true,
            hasRedirection: false,
          }),
        }),
      );
      expect(await isInteractiveM31aCommandAsync('Get-Content m31a.txt')).toBe(
        false,
      );

      mockSpawn.mockImplementationOnce(() =>
        createFakeChildProcess({
          stdout: JSON.stringify({
            success: true,
            commands: [
              {
                name: 'Get-Item',
                text: 'Get-Item foo',
                startIndex: 0,
                args: ['foo'],
              },
              {
                name: 'm31a',
                text: 'm31a',
                startIndex: 31,
                args: [],
              },
            ],
            commandAstCount: 2,
            emittedCommandCount: 2,
            skippedCommandCount: 0,
            coveredCommandCount: 0,
            invokeMemberAstCount: 0,
            emittedInvokeMemberCount: 0,
            isComplete: true,
            hasRedirection: false,
          }),
        }),
      );
      expect(
        await isInteractiveM31aCommandAsync(
          'Get-Item foo | ForEach-Object { m31a }',
        ),
      ).toBe(true);
      expect(mockSpawn).toHaveBeenCalledTimes(2);
      expect(mockSpawnSync).not.toHaveBeenCalled();
    });

    it('propagates AbortSignal to spawn and avoids caching null when aborted', async () => {
      const cmd = 'Get-ChildItem > aborted.txt';
      const preAborted = new AbortController();
      preAborted.abort();

      await runWithCommandParseCache(async (cache) => {
        expect(
          await parseCommandDetailsAsync(cmd, cache, preAborted.signal),
        ).toBeNull();
        expect(await hasRedirectionAsync(cmd, cache, preAborted.signal)).toBe(
          false,
        );
        expect(mockSpawn).not.toHaveBeenCalled();
        expect(
          cache.hasCompleted(
            'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
            cmd,
          ),
        ).toBe(false);
      });

      const inFlightAbort = new AbortController();
      mockSpawn.mockImplementationOnce(
        (_exe: string, _args: string[], opts?: { signal?: AbortSignal }) =>
          createFakeChildProcess({
            delayMs: 100,
            signal: opts?.signal,
            stdout: JSON.stringify({ success: true, commands: [] }),
          }),
      );

      await runWithCommandParseCache(async (cache) => {
        const pending = parseCommandDetailsAsync(
          cmd,
          cache,
          inFlightAbort.signal,
        );
        inFlightAbort.abort();
        expect(await pending).toBeNull();
        expect(mockSpawn).toHaveBeenCalledTimes(1);
        expect(mockSpawn).toHaveBeenLastCalledWith(
          'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          expect.any(Array),
          expect.objectContaining({ signal: inFlightAbort.signal }),
        );
        // Aborted parse must not poison the cache with null
        expect(
          cache.hasCompleted(
            'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
            cmd,
          ),
        ).toBe(false);

        // Subsequent un-aborted parse in the same cache succeeds cleanly
        mockSpawn.mockImplementationOnce(() =>
          createFakeChildProcess({
            stdout: JSON.stringify({
              success: true,
              commands: [
                {
                  name: 'Get-ChildItem',
                  text: cmd,
                  startIndex: 0,
                  args: [],
                },
              ],
              commandAstCount: 1,
              emittedCommandCount: 1,
              skippedCommandCount: 0,
              coveredCommandCount: 0,
              invokeMemberAstCount: 0,
              emittedInvokeMemberCount: 0,
              isComplete: true,
              hasRedirection: true,
            }),
          }),
        );
        expect(await hasRedirectionAsync(cmd, cache)).toBe(true);
        expect(mockSpawn).toHaveBeenCalledTimes(2);
      });

      expect(mockSpawnSync).not.toHaveBeenCalled();
    });

    it('runs isKnownInteractiveM31aCommandSync in linear time on adversarial non-matching input and handles multiline subsequences', () => {
      // Adversarial input that triggers O(N^3) backtracking on /m[\s\S]*3[\s\S]*1[\s\S]*a/i
      const adversarial =
        'm'.repeat(10_000) + '3'.repeat(10_000) + '1'.repeat(10_000);

      const start = performance.now();
      expect(isKnownInteractiveM31aCommandSync(adversarial)).toBe(false);
      const elapsedMs = performance.now() - start;
      expect(elapsedMs).toBeLessThan(200);

      // Multiline subsequence (e.g. PowerShell backtick-newline continuation) must still be considered a candidate
      expect(
        isKnownInteractiveM31aCommandSync('Write-Output "m`\n3`\n1`\na"'),
      ).toBeUndefined();
      // Non-candidate multiline command returns false immediately
      expect(
        isKnownInteractiveM31aCommandSync('Get-ChildItem\nSort-Object Name'),
      ).toBe(false);
      // Direct interactive invocation still returns true synchronously
      expect(isKnownInteractiveM31aCommandSync('M31A config list')).toBe(true);
      expect(mockSpawn).not.toHaveBeenCalled();
      expect(mockSpawnSync).not.toHaveBeenCalled();
    });
  });
});
