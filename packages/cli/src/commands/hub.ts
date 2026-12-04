/**
 * `m31a hub <status|start|stop|ensure>` command and handlers.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import type { CommandModule, Argv } from 'yargs';
import {
  discoverHub,
  ensureHubServer,
  hubLockPath,
  isProcessAlive,
  readHubLock,
  resolveHubDataDir,
  HubServer,
} from '../hub/index.js';
import { ConnectorStore } from '../connectors/index.js';
import {
  createCliScheduleExecutor,
  ScheduleRunner,
  ScheduleStore,
} from '../schedules/index.js';

export interface HubCommandIo {
  writeln(text?: string): void;
  writeErr(text: string): void;
}

export interface HubCommandOptions {
  dataDir?: string;
  port?: number;
  host?: string;
  foreground?: boolean;
  /** Used by unit tests to start in-process without blocking on signals. */
  inProcess?: boolean;
}

async function spawnDetachedHub(options: {
  dataDir: string;
  port?: number;
  host?: string;
}): Promise<boolean> {
  const entryScript = process.argv[1];
  if (!entryScript) {
    return false;
  }
  const logDir = join(options.dataDir, 'logs');
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const logFd = openSync(join(logDir, 'hub.log'), 'a', 0o600);
  const args = [
    entryScript,
    'hub',
    'start',
    '--foreground',
    '--data-dir',
    options.dataDir,
    ...(options.port !== undefined ? ['--port', String(options.port)] : []),
    ...(options.host ? ['--host', options.host] : []),
  ];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: {
      ...process.env,
      M31A_NO_RELAUNCH: 'true',
    },
  });
  child.unref();

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (discoverHub({ dataDir: options.dataDir })) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return Boolean(discoverHub({ dataDir: options.dataDir }));
}

export async function runHubCommand(
  args: string[],
  io: HubCommandIo,
  options: HubCommandOptions = {},
): Promise<number> {
  const action = args[0] ?? 'status';
  const dataDir = resolveHubDataDir(options.dataDir);

  switch (action) {
    case 'status': {
      const discovery = discoverHub({ dataDir });
      io.writeln(
        discovery
          ? `hub running at ${discovery.endpoint} (pid ${discovery.info.pid})`
          : 'hub not running',
      );
      return 0;
    }
    case 'start': {
      if (!options.foreground && !options.inProcess) {
        const existing = discoverHub({ dataDir });
        if (existing) {
          io.writeln(
            `hub already running at ${existing.endpoint} (pid ${existing.info.pid})`,
          );
          return 0;
        }
        const started = await spawnDetachedHub({
          dataDir,
          port: options.port,
          host: options.host,
        });
        const discovered = discoverHub({ dataDir });
        if (!started || !discovered) {
          io.writeErr('failed to start background hub daemon');
          return 1;
        }
        io.writeln(
          `hub started at ${discovered.endpoint} (pid ${discovered.info.pid})`,
        );
        return 0;
      }

      const authToken = randomBytes(24).toString('hex');
      const scheduleRunner = new ScheduleRunner(new ScheduleStore(dataDir), {
        executor: createCliScheduleExecutor(),
      });
      const connectorStore = new ConnectorStore(dataDir);
      const server = new HubServer({
        dataDir,
        port: options.port,
        host: options.host,
        authToken,
        scheduleRunner,
        connectors: () => connectorStore.toRegistry(),
      });
      const runtime = await server.start();
      io.writeln(`hub listening on ${runtime.endpoint}`);
      if (options.foreground) {
        await new Promise<void>((resolve) => {
          const shutdown = () => {
            process.off('SIGINT', shutdown);
            process.off('SIGTERM', shutdown);
            void server.stop().finally(resolve);
          };
          process.on('SIGINT', shutdown);
          process.on('SIGTERM', shutdown);
        });
      }
      return 0;
    }
    case 'ensure': {
      const existing = discoverHub({ dataDir });
      if (existing) {
        io.writeln(`found hub at ${existing.endpoint}`);
        return 0;
      }
      if (!options.inProcess) {
        const started = await spawnDetachedHub({
          dataDir,
          port: options.port,
          host: options.host,
        });
        const discovered = discoverHub({ dataDir });
        if (!started || !discovered) {
          io.writeErr('failed to start background hub daemon');
          return 1;
        }
        io.writeln(`started hub at ${discovered.endpoint}`);
        return 0;
      }
      const ensured = await ensureHubServer({
        dataDir,
        port: options.port,
        host: options.host,
      });
      io.writeln(
        `${ensured.started ? 'started' : 'found'} hub at ${ensured.discovery.endpoint}`,
      );
      return 0;
    }
    case 'stop': {
      const info = readHubLock(hubLockPath(dataDir));
      if (!info || !isProcessAlive(info.pid)) {
        io.writeln('hub not running');
        return 0;
      }
      try {
        process.kill(info.pid, 'SIGTERM');
      } catch (error) {
        io.writeErr(`failed to stop hub pid ${info.pid}: ${String(error)}`);
        return 1;
      }
      io.writeln(`sent SIGTERM to hub pid ${info.pid}`);
      return 0;
    }
    default:
      io.writeErr('usage: hub <status|start|stop|ensure>');
      return 1;
  }
}

import { readNumberOption, readStringArgs, readStringOption } from './utils.js';

export const hubCommand: CommandModule = {
  command: 'hub [args..]',
  describe: 'Manage the local background hub daemon.',
  builder: (yargs: Argv) =>
    yargs
      .positional('args', {
        describe: 'subcommand (status, start, stop, ensure)',
        type: 'string',
      })
      .option('data-dir', {
        type: 'string',
        description: 'Hub data directory override.',
      })
      .option('port', {
        type: 'number',
        description: 'Hub TCP port.',
      })
      .option('host', {
        type: 'string',
        description: 'Hub bind host.',
      })
      .option('foreground', {
        type: 'boolean',
        default: false,
        description: 'Run the hub server in the foreground.',
      }),
  handler: async (argv) => {
    const result = await runHubCommand(
      readStringArgs(argv['args']),
      {
        writeln: (text) => process.stdout.write(`${text ?? ''}\n`),
        writeErr: (text) => process.stderr.write(`${text}\n`),
      },
      {
        dataDir: readStringOption(argv, 'data-dir'),
        port: readNumberOption(argv, 'port'),
        host: readStringOption(argv, 'host'),
        foreground: Boolean(argv['foreground']),
      },
    );
    if (result !== 0) process.exitCode = result;
  },
};
