import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yargs from 'yargs';

const mocks = vi.hoisted(() => ({
  spawnBehavior: 'succeed_delayed' as 'succeed_delayed' | 'never_discover',
  promptAnswer: { token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef' } as unknown,
  promptQueue: [] as unknown[],
  authError: null as string | null,
  trustState: undefined as boolean | undefined,
  selectedAuthType: 'nvidia-nim' as string,
  writeToStdout: vi.fn(),
  writeToStderr: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn((_cmd: string, args: string[]) => {
      const ddIdx = args.indexOf('--data-dir');
      const dataDir = ddIdx >= 0 ? args[ddIdx + 1] : undefined;
      if (mocks.spawnBehavior === 'succeed_delayed' && dataDir) {
        const lockFile = join(dataDir, 'gateway.lock.json');
        writeFileSync(
          lockFile,
          JSON.stringify({
            claimId: 'daemon-claim-1',
            pid: process.pid,
            host: '127.0.0.1',
            port: 39441,
            startedAt: Date.now(),
          }),
        );
      }
      return { unref: vi.fn() };
    }),
  };
});

vi.mock('prompts', () => ({
  default: vi.fn(async () =>
    mocks.promptQueue.length > 0
      ? mocks.promptQueue.shift()
      : mocks.promptAnswer,
  ),
}));

vi.mock('../config/auth.js', () => ({
  validateAuthMethod: vi.fn(async () => mocks.authError),
}));

vi.mock('../config/trustedFolders.js', () => ({
  isWorkspaceTrusted: vi.fn(() => ({ isTrusted: mocks.trustState })),
}));

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    writeToStdout: (...args: unknown[]) => {
      mocks.writeToStdout(...args);
      return true;
    },
    writeToStderr: (...args: unknown[]) => {
      mocks.writeToStderr(...args);
      return true;
    },
  };
});

vi.mock('../config/settings.js', () => ({
  loadSettings: vi.fn(() => ({
    merged: {
      security: {
        auth: {
          selectedType: mocks.selectedAuthType,
        },
      },
    },
  })),
}));

import {
  MemoryRemoteSecretStore,
  RemoteStateStore,
  buildWorkspaceEntry,
  createRemoteLockInfo,
  remoteLockPath,
} from '../remote/index.js';
import { remoteCommand, runRemoteCommand } from './remote.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

function createBufferIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      writeln: (text = '') => out.push(text),
      writeErr: (text: string) => err.push(text),
    },
  };
}

describe('m31a remote daemon, prompts, doctor trust/auth, and yargs wiring', () => {
  let dataDir: string;
  let workspaceDir: string;
  let secretStore: MemoryRemoteSecretStore;
  const origArgv1 = process.argv[1];
  const origIsTTY = process.stdin.isTTY;

  beforeEach(() => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-remote-daemon-'));
    workspaceDir = mkdtempSync(join(TEST_ROOT, 'm31a-remote-daemon-ws-'));
    secretStore = new MemoryRemoteSecretStore();
    mocks.spawnBehavior = 'succeed_delayed';
    mocks.promptAnswer = { token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef' };
    mocks.authError = null;
    mocks.trustState = undefined;
    mocks.selectedAuthType = 'nvidia-nim';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.argv[1] = origArgv1;
    Object.defineProperty(process.stdin, 'isTTY', {
      value: origIsTTY,
      configurable: true,
    });
    process.exitCode = undefined;
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('covers detached daemon start, already-running check, timeout failure, foreground SIGINT shutdown, and stop polling', async () => {
    // 1. Missing argv[1] fails daemon spawn
    process.argv[1] = '';
    const noEntryIo = createBufferIo();
    expect(
      await runRemoteCommand(['start'], noEntryIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);
    expect(noEntryIo.err.join('\n')).toContain('failed to start');

    // 2. Detached daemon start succeeds (with explicit host & port)
    process.argv[1] = '/mock/cli.js';
    const okIo = createBufferIo();
    expect(
      await runRemoteCommand(['start'], okIo.io, {
        dataDir,
        host: '127.0.0.1',
        port: 39441,
        secretStore,
      }),
    ).toBe(0);
    expect(okIo.out.join('\n')).toContain('remote gateway started at');

    // 3. Starting again when lock is alive exits cleanly with already running message
    const dupIo = createBufferIo();
    expect(
      await runRemoteCommand(['start'], dupIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(dupIo.out.join('\n')).toContain('already running');

    // 4. Detached daemon timeout when lock file is never created
    rmSync(remoteLockPath(dataDir), { force: true });
    mocks.spawnBehavior = 'never_discover';
    vi.useFakeTimers();
    const timeoutIo = createBufferIo();
    const timeoutPromise = runRemoteCommand(['start'], timeoutIo.io, {
      dataDir,
      secretStore,
    });
    await vi.advanceTimersByTimeAsync(6500);
    expect(await timeoutPromise).toBe(1);
    expect(timeoutIo.err.join('\n')).toContain('failed to start');
    vi.useRealTimers();

    // 5. Foreground mode binds & shuts down cleanly on SIGINT
    const fgIo = createBufferIo();
    const fgPromise = runRemoteCommand(['start'], fgIo.io, {
      dataDir,
      port: 0,
      foreground: true,
      secretStore,
    });
    await new Promise((r) => setTimeout(r, 40));
    process.emit('SIGINT', 'SIGINT');
    expect(await fgPromise).toBe(0);
    expect(fgIo.out.join('\n')).toContain('remote gateway listening on');

    // 6. Stop polling waits while pid stays alive for 1 poll, then exits
    const lockFile = remoteLockPath(dataDir);
    writeFileSync(
      lockFile,
      JSON.stringify(createRemoteLockInfo({ pid: 777777 })),
    );
    let killChecks = 0;
    vi.spyOn(process, 'kill').mockImplementation((_pid, sig) => {
      if (sig === 'SIGTERM') {
        return true;
      }
      killChecks += 1;
      if (killChecks <= 2) {
        return true;
      }
      const err = new Error('ESRCH') as NodeJS.ErrnoException;
      err.code = 'ESRCH';
      throw err;
    });
    const stopIo = createBufferIo();
    expect(
      await runRemoteCommand(['stop'], stopIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(stopIo.out.join('\n')).toContain('sent SIGTERM to remote gateway');
  });

  it('covers pair options, TTY bot-token prompts, config error catches, doctor failure/trust branches, and yargs error exitCode', async () => {
    // Pair --ttl and --revoke (both non-numeric string and boolean)
    const store = new RemoteStateStore(dataDir);
    store.upsertPairedUser({ telegramUserId: 11, chatId: 11, pairedAt: 100 });
    store.upsertWorkspace(buildWorkspaceEntry({ path: workspaceDir }));

    const pairDefaultIo = createBufferIo();
    expect(
      await runRemoteCommand(['pair'], pairDefaultIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);

    const pairTtlIo = createBufferIo();
    expect(
      await runRemoteCommand(['pair'], pairTtlIo.io, {
        dataDir,
        secretStore,
        ttlSeconds: 45,
      }),
    ).toBe(0);

    const revokeNonNumericIo = createBufferIo();
    expect(
      await runRemoteCommand(['pair'], revokeNonNumericIo.io, {
        dataDir,
        secretStore,
        revoke: 'all',
      }),
    ).toBe(0);
    expect(revokeNonNumericIo.out.join('\n')).toContain('Revoked 1 paired');

    expect(
      await runRemoteCommand(['pair'], revokeNonNumericIo.io, {
        dataDir,
        secretStore,
        revoke: true,
      }),
    ).toBe(0);

    // Interactive TTY set-bot-token prompt (valid & invalid non-string)
    Object.defineProperty(process.stdin, 'isTTY', {
      value: true,
      configurable: true,
    });
    const ttyValidIo = createBufferIo();
    expect(
      await runRemoteCommand(['config', 'set-bot-token'], ttyValidIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);

    mocks.promptAnswer = null;
    const ttyInvalidIo = createBufferIo();
    expect(
      await runRemoteCommand(['config', 'set-bot-token'], ttyInvalidIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);

    // config set updateConfig catch for Error and non-Error
    const updateSpy = vi
      .spyOn(RemoteStateStore.prototype, 'updateConfig')
      .mockImplementationOnce(() => {
        throw new Error('disk write blocked');
      })
      .mockImplementationOnce(() => {
        throw 'non-error-write-fail' as unknown as Error;
      });
    const cfgErrIo = createBufferIo();
    expect(
      await runRemoteCommand(['config', 'set'], cfgErrIo.io, {
        dataDir,
        secretStore,
        port: 41000,
      }),
    ).toBe(1);
    expect(
      await runRemoteCommand(['config', 'set'], cfgErrIo.io, {
        dataDir,
        secretStore,
        port: 41000,
      }),
    ).toBe(1);
    expect(cfgErrIo.err.join('\n')).toContain('disk write blocked');
    expect(cfgErrIo.err.join('\n')).toContain('non-error-write-fail');
    updateSpy.mockRestore();

    // Doctor: missing secret & bot token, http:// non-https url, authError, empty selectedType fallback, untrusted & unspecified workspace trust
    await secretStore.deleteSecret('telegram-bot-token');
    store.updateConfig((c) => ({ ...c, publicUrl: 'http://insecure.local' }));
    mocks.selectedAuthType = '';
    mocks.authError = 'Missing NVIDIA_API_KEY';
    mocks.trustState = false;
    const docFailIo = createBufferIo();
    expect(
      await runRemoteCommand(['doctor'], docFailIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);
    const docText = docFailIo.out.join('\n');
    expect(docText).toContain('Public URL must use https://');
    expect(docText).toContain('Missing NVIDIA_API_KEY');
    expect(docText).toContain('trust: untrusted');

    mocks.trustState = true;
    store.upsertPairedUser({ telegramUserId: 22, chatId: 22, pairedAt: 200 });
    const docTrustedIo = createBufferIo();
    expect(
      await runRemoteCommand(['doctor'], docTrustedIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);
    expect(docTrustedIo.out.join('\n')).toContain('trust: trusted');
    expect(docTrustedIo.out.join('\n')).toContain('Paired Telegram user(s): 1');

    mocks.trustState = undefined;
    mocks.authError = null;
    const docUnspecIo = createBufferIo();
    expect(
      await runRemoteCommand(['doctor'], docUnspecIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);
    expect(docUnspecIo.out.join('\n')).toContain('trust: unspecified');

    // Yargs handler: error command sets process.exitCode & writes stderr; boolean --notifications & --revoke branches
    mocks.writeToStderr.mockClear();
    mocks.writeToStdout.mockClear();
    await remoteCommand.handler?.({
      _: ['remote'],
      $0: 'm31a',
      args: ['pair'],
      'data-dir': dataDir,
      revoke: true,
    } as never);
    const parser = yargs([]).command(remoteCommand);
    await parser.parseAsync([
      'remote',
      'config',
      'set',
      '--data-dir',
      dataDir,
      '--notifications',
      'false',
    ]);
    await parser.parseAsync([
      'remote',
      'pair',
      '--data-dir',
      dataDir,
      '--revoke',
      'all',
    ]);
    await parser.parseAsync([
      'remote',
      'pair',
      '--data-dir',
      dataDir,
      '--revoke',
    ]);
    await parser.parseAsync(['remote', 'bogus', '--data-dir', dataDir]);
    expect(process.exitCode).toBe(1);
    expect(mocks.writeToStderr).toHaveBeenCalled();
    expect(mocks.writeToStdout).toHaveBeenCalled();
  });

  it('covers config set --cloud-url, doctor cloud relay mode, and m31a remote connect lifecycle', async () => {
    const cloudDir = mkdtempSync(join(TEST_ROOT, 'm31a-cli-connect-cloud-'));
    const connectDir = mkdtempSync(join(TEST_ROOT, 'm31a-cli-connect-gw-'));
    let stopCloud: (() => Promise<void>) | undefined;
    try {
      const badCfgIo = createBufferIo();
      expect(
        await runRemoteCommand(['config', 'set'], badCfgIo.io, {
          dataDir: connectDir,
          secretStore,
          cloudUrl: 'ftp://invalid-cloud',
        }),
      ).toBe(1);

      expect(
        await runRemoteCommand(['config', 'set'], badCfgIo.io, {
          dataDir: connectDir,
          secretStore,
          cloudUrl: 'http://127.0.0.1:8787',
        }),
      ).toBe(0);

      await secretStore.setSecret(
        'gateway-auth-secret',
        'secret-val-1234567890',
      );
      const docCloudIo = createBufferIo();
      await runRemoteCommand(['doctor'], docCloudIo.io, {
        dataDir: connectDir,
        secretStore,
      });
      expect(docCloudIo.out.join('\n')).toContain('Using M31A Cloud Relay');

      const badConnectIo = createBufferIo();
      expect(
        await runRemoteCommand(['connect'], badConnectIo.io, {
          dataDir: connectDir,
          secretStore,
          cloudUrl: 'ftp://invalid-cloud',
        }),
      ).toBe(1);

      const cloudModPath = new URL(
        '../../../../integrations/remote-cloud/src/server.js',
        import.meta.url,
      ).href;
      const { createRemoteCloudServer } = (await import(cloudModPath)) as {
        createRemoteCloudServer: (opts: {
          dataDir: string;
          host: string;
          port: number;
          botUsername: string;
        }) => {
          start(): Promise<{ endpoint: string }>;
          stop(): Promise<void>;
        };
      };
      const cloud = createRemoteCloudServer({
        dataDir: cloudDir,
        host: '127.0.0.1',
        port: 0,
        botUsername: 'ConnectTestBot',
      });
      const cloudInfo = await cloud.start();
      stopCloud = () => cloud.stop();

      const connectIo = createBufferIo();
      const connectPromise = runRemoteCommand(['connect'], connectIo.io, {
        dataDir: connectDir,
        port: 0,
        cloudUrl: cloudInfo.endpoint,
        secretStore,
      });
      for (let i = 0; i < 60; i += 1) {
        if (connectIo.out.join('\n').includes('/pair gw_')) {
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      process.emit('SIGINT', 'SIGINT');
      expect(await connectPromise).toBe(0);
      const output = connectIo.out.join('\n');
      expect(output).toContain('Registered current workspace');
      expect(output).toContain('https://t.me/ConnectTestBot?start=pair_gw_');
      expect(output).toContain('/pair gw_');
    } finally {
      if (stopCloud) {
        await stopCloud();
      }
      rmSync(cloudDir, { recursive: true, force: true });
      rmSync(connectDir, { recursive: true, force: true });
    }
  });

  it('guides users through m31a remote setup (serverless + relay) and rejects connect/start --cloud without a cloud URL', async () => {
    const setupDir = mkdtempSync(join(TEST_ROOT, 'm31a-setup-'));
    const tgDir = mkdtempSync(join(TEST_ROOT, 'm31a-tgdir-'));
    try {
      mkdirSync(join(tgDir, 'tgcloud', 'lib'), { recursive: true });

      // status hint when unconfigured
      const uncfgIo = createBufferIo();
      expect(
        await runRemoteCommand(['status'], uncfgIo.io, {
          dataDir: setupDir,
          secretStore,
        }),
      ).toBe(0);
      expect(uncfgIo.out.join('\n')).toContain('m31a remote setup');

      // connect & start --cloud require explicit self-hosted cloudUrl
      const noCloudIo = createBufferIo();
      expect(
        await runRemoteCommand(['connect'], noCloudIo.io, {
          dataDir: setupDir,
          secretStore,
        }),
      ).toBe(1);
      expect(noCloudIo.err.join('\n')).toContain('m31a remote setup');
      expect(
        await runRemoteCommand(['start'], noCloudIo.io, {
          dataDir: setupDir,
          secretStore,
          inProcess: true,
          cloud: true,
        }),
      ).toBe(1);

      // Non-interactive serverless setup writes tgcloud/lib/config.js directly
      const serverlessIo = createBufferIo();
      expect(
        await runRemoteCommand(['setup'], serverlessIo.io, {
          dataDir: setupDir,
          secretStore,
          mode: 'serverless',
          botToken: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
          publicUrl: 'https://my-tunnel.trycloudflare.com',
          tgcloudDir: tgDir,
          yes: true,
        }),
      ).toBe(0);
      const writtenCfg = readFileSync(
        join(tgDir, 'tgcloud', 'lib', 'config.js'),
        'utf8',
      );
      expect(writtenCfg).toContain('https://my-tunnel.trycloudflare.com');
      expect(serverlessIo.out.join('\n')).toContain('/pair ');

      // Non-interactive relay setup saves cloudUrl
      const relaySetupDir = mkdtempSync(join(TEST_ROOT, 'm31a-setup-relay-'));
      try {
        const relayIo = createBufferIo();
        expect(
          await runRemoteCommand(['setup'], relayIo.io, {
            dataDir: relaySetupDir,
            secretStore,
            mode: 'relay',
            cloudUrl: 'https://my-vps-relay.example.com',
            yes: true,
          }),
        ).toBe(0);
        expect(relayIo.out.join('\n')).toContain('m31a remote connect');
        const stIo = createBufferIo();
        await runRemoteCommand(['status'], stIo.io, {
          dataDir: relaySetupDir,
          secretStore,
        });
        expect(stIo.out.join('\n')).toContain('cloud relay url:');

        // Error validations inside setup
        const badTokIo = createBufferIo();
        expect(
          await runRemoteCommand(['setup'], badTokIo.io, {
            dataDir: relaySetupDir,
            secretStore,
            mode: 'serverless',
            botToken: 'bad-token',
            yes: true,
          }),
        ).toBe(1);
        const badPubIo = createBufferIo();
        expect(
          await runRemoteCommand(['setup'], badPubIo.io, {
            dataDir: relaySetupDir,
            secretStore,
            mode: 'serverless',
            botToken: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
            publicUrl: 'http://not-https.example.com',
            yes: true,
          }),
        ).toBe(1);
        const badRelayIo = createBufferIo();
        expect(
          await runRemoteCommand(['setup'], badRelayIo.io, {
            dataDir: relaySetupDir,
            secretStore,
            mode: 'relay',
            cloudUrl: 'ftp://bad',
            yes: true,
          }),
        ).toBe(1);

        // Interactive TTY setup prompt paths
        Object.defineProperty(process.stdin, 'isTTY', {
          value: true,
          configurable: true,
        });
        const ttyDir = mkdtempSync(join(TEST_ROOT, 'm31a-setup-tty-'));
        try {
          mocks.promptQueue.push(
            { ok: false }, // skip adding cwd workspace
            { mode: 'relay' }, // pick relay
            { value: 'https://tty-relay.example.com' },
          );
          const ttyRelayIo = createBufferIo();
          expect(
            await runRemoteCommand(['setup'], ttyRelayIo.io, {
              dataDir: ttyDir,
              secretStore: new MemoryRemoteSecretStore(),
            }),
          ).toBe(0);

          mocks.promptQueue.push(
            { ok: true }, // add cwd workspace
            { mode: 'serverless' },
            { value: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef' },
            { value: 'https://tty-tunnel.example.com' },
            { write: false }, // skip overwriting tgcloud/lib/config.js
          );
          const ttyServerlessIo = createBufferIo();
          expect(
            await runRemoteCommand(['setup'], ttyServerlessIo.io, {
              dataDir: ttyDir,
              tgcloudDir: tgDir,
              secretStore: new MemoryRemoteSecretStore(),
            }),
          ).toBe(0);
        } finally {
          rmSync(ttyDir, { recursive: true, force: true });
        }

        // yargs setup flag parsing
        mocks.writeToStdout.mockClear();
        const parser = yargs([]).command(remoteCommand);
        await parser.parseAsync([
          'remote',
          'setup',
          '--data-dir',
          relaySetupDir,
          '--mode',
          'relay',
          '--cloud-url',
          'https://yargs-relay.example.com',
          '--yes',
        ]);
        expect(mocks.writeToStdout).toHaveBeenCalled();
      } finally {
        rmSync(relaySetupDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(setupDir, { recursive: true, force: true });
      rmSync(tgDir, { recursive: true, force: true });
    }
  });
});
