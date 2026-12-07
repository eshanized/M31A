import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yargs from 'yargs';
import {
  GATEWAY_AUTH_SECRET_ACCOUNT,
  MemoryRemoteSecretStore,
  RemoteGatewayServer,
  RemoteStateStore,
  TELEGRAM_BOT_TOKEN_ACCOUNT,
  createRemoteLockInfo,
  remoteLockPath,
  tryAcquireRemoteLock,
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

describe('m31a remote CLI command', () => {
  let dataDir: string;
  let workspaceDir: string;
  let secretStore: MemoryRemoteSecretStore;
  const servers: RemoteGatewayServer[] = [];

  beforeEach(() => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-remote-cli-'));
    workspaceDir = mkdtempSync(join(TEST_ROOT, 'm31a-remote-cli-ws-'));
    secretStore = new MemoryRemoteSecretStore();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const s of servers.splice(0)) {
      await s.stop();
    }
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('manages workspaces, pairing codes, configuration, status, start, stop, and doctor', async () => {
    // Empty workspaces list & usage errors
    const bufWsEmpty = createBufferIo();
    expect(
      await runRemoteCommand(['workspaces', 'list'], bufWsEmpty.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(bufWsEmpty.out.join('\n')).toContain('No workspaces configured');

    const bufWsAddUsage = createBufferIo();
    expect(
      await runRemoteCommand(['workspaces', 'add'], bufWsAddUsage.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);

    const bufWsAddBad = createBufferIo();
    expect(
      await runRemoteCommand(
        ['workspaces', 'add', join(workspaceDir, 'nope')],
        bufWsAddBad.io,
        { dataDir, secretStore },
      ),
    ).toBe(1);

    const bufWsRmUsage = createBufferIo();
    expect(
      await runRemoteCommand(['workspaces', 'remove'], bufWsRmUsage.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);

    const bufWsRmMissing = createBufferIo();
    expect(
      await runRemoteCommand(
        ['workspaces', 'remove', 'nope'],
        bufWsRmMissing.io,
        {
          dataDir,
          secretStore,
        },
      ),
    ).toBe(1);

    const bufWsUnknown = createBufferIo();
    expect(
      await runRemoteCommand(['workspaces', 'bogus'], bufWsUnknown.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);

    // Valid workspace add/list
    const buf1 = createBufferIo();
    expect(
      await runRemoteCommand(
        ['workspaces', 'add', 'app', workspaceDir],
        buf1.io,
        {
          dataDir,
          secretStore,
        },
      ),
    ).toBe(0);
    expect(buf1.out.join('\n')).toContain('Added workspace "app"');

    const bufList = createBufferIo();
    expect(
      await runRemoteCommand(['workspaces', 'list'], bufList.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(bufList.out.join('\n')).toContain('app');

    // Pairing: generate, list empty/non-empty, revoke specific/missing/all
    const bufPairListEmpty = createBufferIo();
    expect(
      await runRemoteCommand(['pair'], bufPairListEmpty.io, {
        dataDir,
        secretStore,
        list: true,
      }),
    ).toBe(0);
    expect(bufPairListEmpty.out.join('\n')).toContain(
      'No paired Telegram users',
    );

    const bufPair = createBufferIo();
    expect(
      await runRemoteCommand(['pair'], bufPair.io, {
        dataDir,
        secretStore,
        ttlSeconds: 120,
      }),
    ).toBe(0);
    expect(bufPair.out.join('\n')).toMatch(/\/pair [0-9a-f]{32}/);

    // Config: show-secret (generates), rotate-secret, set-bot-token, clear-bot-token, set, unknown
    const bufShowSecret = createBufferIo();
    expect(
      await runRemoteCommand(['config', 'show-secret'], bufShowSecret.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(bufShowSecret.out.join('\n')).toContain('Generated new gateway');

    const bufSecret = createBufferIo();
    expect(
      await runRemoteCommand(['config', 'rotate-secret'], bufSecret.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(
      await secretStore.getSecret(GATEWAY_AUTH_SECRET_ACCOUNT),
    ).toBeTruthy();

    const bufBadBot = createBufferIo();
    expect(
      await runRemoteCommand(['config', 'set-bot-token', 'bad'], bufBadBot.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);

    const bufBot = createBufferIo();
    expect(
      await runRemoteCommand(['config', 'set-bot-token'], bufBot.io, {
        dataDir,
        secretStore,
        botToken: '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
      }),
    ).toBe(0);
    expect(await secretStore.getSecret(TELEGRAM_BOT_TOKEN_ACCOUNT)).toBe(
      '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
    );

    const bufCfg = createBufferIo();
    expect(
      await runRemoteCommand(['config', 'set'], bufCfg.io, {
        dataDir,
        secretStore,
        host: '127.0.0.1',
        publicUrl: 'https://remote.example.com',
        port: 41234,
        approvalTimeoutMs: 10_000,
        maxConcurrentTasks: 3,
        notificationIntervalMs: 1500,
        notifications: true,
        botToken: '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
      }),
    ).toBe(0);
    const store = new RemoteStateStore(dataDir);
    expect(store.getConfig().publicUrl).toBe('https://remote.example.com');
    expect(store.getConfig().port).toBe(41234);

    // Config validation errors
    expect(
      await runRemoteCommand(['config', 'set'], createBufferIo().io, {
        dataDir,
        secretStore,
        botToken: 'bad',
      }),
    ).toBe(1);
    expect(
      await runRemoteCommand(['config', 'set'], createBufferIo().io, {
        dataDir,
        secretStore,
        publicUrl: 'http://insecure.example.com',
      }),
    ).toBe(1);
    expect(
      await runRemoteCommand(['config', 'set'], createBufferIo().io, {
        dataDir,
        secretStore,
        maxConcurrentTasks: 99,
      }),
    ).toBe(1);
    expect(
      await runRemoteCommand(['config', 'unknown'], createBufferIo().io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);

    // Doctor with missing/valid items
    const bufDoctorWarn = createBufferIo();
    await runRemoteCommand(['doctor'], bufDoctorWarn.io, {
      dataDir,
      secretStore,
    });
    expect(bufDoctorWarn.out.join('\n')).toContain(
      'Public HTTPS URL configured',
    );

    expect(
      await runRemoteCommand(
        ['config', 'clear-bot-token'],
        createBufferIo().io,
        {
          dataDir,
          secretStore,
        },
      ),
    ).toBe(0);

    const emptyStoreDir = mkdtempSync(join(TEST_ROOT, 'm31a-doc-empty-'));
    try {
      store.updateConfig((c) => ({
        ...c,
        publicUrl: undefined,
        workspaces: [],
      }));
      const docEmpty = createBufferIo();
      expect(
        await runRemoteCommand(['doctor'], docEmpty.io, {
          dataDir: emptyStoreDir,
          secretStore: new MemoryRemoteSecretStore(),
        }),
      ).toBe(1);
      expect(docEmpty.out.join('\n')).toContain('Gateway auth secret missing');
    } finally {
      rmSync(emptyStoreDir, { recursive: true, force: true });
    }

    // Status JSON & text when stopped
    const bufStatus = createBufferIo();
    expect(
      await runRemoteCommand(['status'], bufStatus.io, {
        dataDir,
        secretStore,
        json: true,
      }),
    ).toBe(0);
    const parsedStatus = JSON.parse(bufStatus.out.join('\n')) as Record<
      string,
      unknown
    >;
    expect(parsedStatus['running']).toBe(false);

    const bufStatusText = createBufferIo();
    expect(
      await runRemoteCommand(['status'], bufStatusText.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(bufStatusText.out.join('\n')).toContain(
      'remote gateway: not running',
    );

    // Stop when not running
    const bufStopIdle = createBufferIo();
    expect(
      await runRemoteCommand(['stop'], bufStopIdle.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(bufStopIdle.out.join('\n')).toContain('not running');

    // Pair list & revoke
    store.upsertPairedUser({
      telegramUserId: 777,
      chatId: 777,
      pairedAt: Date.now(),
      label: 'Alice',
    });
    const bufPairList = createBufferIo();
    expect(
      await runRemoteCommand(['pair'], bufPairList.io, {
        dataDir,
        secretStore,
        list: true,
      }),
    ).toBe(0);
    expect(bufPairList.out.join('\n')).toContain('Alice');

    expect(
      await runRemoteCommand(['pair'], createBufferIo().io, {
        dataDir,
        secretStore,
        revoke: '999',
      }),
    ).toBe(1);
    expect(
      await runRemoteCommand(['pair'], createBufferIo().io, {
        dataDir,
        secretStore,
        revoke: '777',
      }),
    ).toBe(0);
    expect(store.isPairedUser(777)).toBe(false);

    store.upsertPairedUser({
      telegramUserId: 888,
      chatId: 888,
      pairedAt: Date.now(),
    });
    expect(
      await runRemoteCommand(['pair'], createBufferIo().io, {
        dataDir,
        secretStore,
        revoke: 'all',
      }),
    ).toBe(0);

    // Unknown command
    expect(
      await runRemoteCommand(['bogus'], createBufferIo().io, {
        dataDir,
        secretStore,
      }),
    ).toBe(1);

    // Re-add workspace before remove test
    await runRemoteCommand(
      ['workspaces', 'add', 'app', workspaceDir],
      createBufferIo().io,
      {
        dataDir,
        secretStore,
      },
    );
    // Remove workspace
    const bufRm = createBufferIo();
    expect(
      await runRemoteCommand(['workspaces', 'remove', 'app'], bufRm.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
  });

  it('covers in-process start, running status probe, already-running check, stop error/success, and yargs builder', async () => {
    const startIo = createBufferIo();
    // Pre-start using RemoteGatewayServer to test discovery + status + already running
    await secretStore.setSecret(
      GATEWAY_AUTH_SECRET_ACCOUNT,
      'test-secret-0123456789abcdef',
    );
    const server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      secretStore,
      gatewaySecret: 'test-secret-0123456789abcdef',
    });
    servers.push(server);
    const runtime = await server.start();

    const alreadyIo = createBufferIo();
    expect(
      await runRemoteCommand(['start'], alreadyIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(alreadyIo.out.join('\n')).toContain('already running');

    // Status when running (both live fetch and failed fetch)
    const liveStatusIo = createBufferIo();
    expect(
      await runRemoteCommand(['status'], liveStatusIo.io, {
        dataDir,
        secretStore,
      }),
    ).toBe(0);
    expect(liveStatusIo.out.join('\n')).toContain(
      `running at ${runtime.endpoint}`,
    );

    const brokenStatusIo = createBufferIo();
    expect(
      await runRemoteCommand(['status'], brokenStatusIo.io, {
        dataDir,
        secretStore,
        fetchImpl: vi.fn().mockRejectedValue(new Error('timeout')),
      }),
    ).toBe(0);

    // Doctor when running
    const docRunningIo = createBufferIo();
    await runRemoteCommand(['doctor'], docRunningIo.io, {
      dataDir,
      secretStore,
    });
    expect(docRunningIo.out.join('\n')).toContain('Gateway daemon running');

    await server.stop();
    servers.pop();

    // Start inProcess with fresh generated secret
    const freshDir = mkdtempSync(join(TEST_ROOT, 'm31a-inproc-'));
    try {
      const freshSecrets = new MemoryRemoteSecretStore();
      expect(
        await runRemoteCommand(['start'], startIo.io, {
          dataDir: freshDir,
          port: 0,
          inProcess: true,
          secretStore: freshSecrets,
        }),
      ).toBe(0);
      expect(startIo.out.join('\n')).toContain('Generated a new gateway');
      expect(startIo.out.join('\n')).toContain('remote gateway listening');
    } finally {
      rmSync(freshDir, { recursive: true, force: true });
    }

    // Stop when kill throws EPERM
    const lockDir = mkdtempSync(join(TEST_ROOT, 'm31a-stop-'));
    try {
      const lPath = remoteLockPath(lockDir);
      tryAcquireRemoteLock(lPath, createRemoteLockInfo({ pid: 999999 }));
      writeFileSync(
        lPath,
        JSON.stringify(createRemoteLockInfo({ pid: 999999 })),
      );
      let call = 0;
      vi.spyOn(process, 'kill').mockImplementation(() => {
        call += 1;
        if (call === 1) {
          const err = new Error('EPERM') as NodeJS.ErrnoException;
          err.code = 'EPERM';
          throw err;
        }
        throw new Error('kill failed');
      });
      const stopErrIo = createBufferIo();
      expect(
        await runRemoteCommand(['stop'], stopErrIo.io, {
          dataDir: lockDir,
          secretStore,
        }),
      ).toBe(1);
      expect(stopErrIo.err.join('\n')).toContain('failed to stop');
    } finally {
      rmSync(lockDir, { recursive: true, force: true });
    }

    // Yargs builder & handler invocation
    const parser = yargs([]).command(remoteCommand);
    await parser.parseAsync([
      'remote',
      'status',
      '--data-dir',
      dataDir,
      '--json',
    ]);
  });
});
