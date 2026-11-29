/**
 * `m31a hub <status|start|stop|ensure>` command and handlers.
 */
import type { CommandModule, Argv } from 'yargs';
import process from 'node:process';
import {
  discoverHub,
  ensureHubServer,
  hubLockPath,
  isProcessAlive,
  readHubLock,
  resolveHubDataDir,
  HubServer,
} from '../hub/index.js';

export interface HubCommandIo {
  writeln(text?: string): void;
  writeErr(text: string): void;
}

export interface HubCommandOptions {
  dataDir?: string;
  port?: number;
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
      const server = new HubServer({ dataDir, port: options.port });
      const runtime = await server.start();
      io.writeln(`hub listening on ${runtime.endpoint}`);
      return 0;
    }
    case 'ensure': {
      const ensured = await ensureHubServer({ dataDir, port: options.port });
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

function readArgs(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return typeof value === 'string' ? [value] : [];
}

export const hubCommand: CommandModule = {
  command: 'hub [args..]',
  describe: 'Manage the local background hub daemon.',
  builder: (yargs: Argv) =>
    yargs.positional('args', {
      describe: 'subcommand (status, start, stop, ensure)',
      type: 'string',
    }),
  handler: async (argv) => {
    const result = await runHubCommand(readArgs(argv['args']), {
      writeln: (text) => process.stdout.write(`${text ?? ''}\n`),
      writeErr: (text) => process.stderr.write(`${text}\n`),
    });
    if (result !== 0) process.exitCode = result;
  },
};
