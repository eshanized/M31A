/**
 * `m31a connect <list|add|remove|status|start|stop|send>` command and handlers.
 */
import type { CommandModule, Argv } from 'yargs';
import process from 'node:process';
import type { ConnectorRegistry } from '../connectors/index.js';
import {
  ConnectorStore,
  createDefaultConnectorRegistry,
} from '../connectors/index.js';
import { resolveHubDataDir } from '../hub/index.js';
import { readStringArgs, readStringOption } from './utils.js';

export interface ConnectCommandIo {
  writeln(text?: string): void;
  writeErr(text: string): void;
}

export interface ConnectCommandOptions {
  dataDir?: string;
  secret?: string;
  store?: ConnectorStore;
}

export async function runConnectCommand(
  args: string[],
  io: ConnectCommandIo,
  registry?: ConnectorRegistry,
  options: ConnectCommandOptions = {},
): Promise<number> {
  const store =
    options.store ?? new ConnectorStore(resolveHubDataDir(options.dataDir));
  const activeRegistry =
    registry ??
    (store.list().length > 0
      ? store.toRegistry()
      : createDefaultConnectorRegistry());
  const action = args[0] ?? 'list';

  switch (action) {
    case 'list':
      for (const connector of activeRegistry.list()) {
        const stored = store.get(connector.name);
        const suffix = stored ? ` (${stored.url})` : '';
        io.writeln(`${connector.name}: ${connector.description}${suffix}`);
      }
      return 0;
    case 'add': {
      const [, name, url] = args;
      if (!name || !url) {
        io.writeErr('usage: connect add <name> <url>');
        return 1;
      }
      try {
        const saved = store.upsert({ name, url, secret: options.secret });
        io.writeln(`saved connector "${saved.name}" -> ${saved.url}`);
        return 0;
      } catch (error) {
        io.writeErr(error instanceof Error ? error.message : String(error));
        return 1;
      }
    }
    case 'remove': {
      const name = args[1];
      if (!name || !store.remove(name)) {
        io.writeErr(`connector "${name ?? ''}" not found`);
        return 1;
      }
      io.writeln(`removed connector "${name}"`);
      return 0;
    }
    case 'status': {
      const name = args[1];
      if (name) {
        const connector = activeRegistry.get(name);
        if (!connector) {
          io.writeErr(`connector "${name}" not found`);
          return 1;
        }
        io.writeln(`${connector.name}: ${connector.status()}`);
        return 0;
      }
      for (const summary of activeRegistry.list()) {
        const connector = activeRegistry.get(summary.name);
        io.writeln(`${summary.name}: ${connector?.status() ?? 'stopped'}`);
      }
      return 0;
    }
    case 'start': {
      const targetName = args[1];
      const connector = targetName ? activeRegistry.get(targetName) : undefined;
      if (!connector || !targetName) {
        io.writeErr(`connector "${targetName ?? ''}" not found`);
        return 1;
      }
      if (!registry && !store.get(targetName)) {
        io.writeErr(
          `connector "${targetName}" is not configured; add it with "m31a connect add ${targetName} <url>"`,
        );
        return 1;
      }
      store.setEnabled(targetName, true);
      await connector.start(io);
      io.writeln(`${connector.name} started`);
      return 0;
    }
    case 'stop': {
      const targetName = args[1];
      const connector = targetName ? activeRegistry.get(targetName) : undefined;
      if (!connector || !targetName) {
        io.writeErr(`connector "${targetName ?? ''}" not found`);
        return 1;
      }
      if (!registry && !store.get(targetName)) {
        io.writeErr(
          `connector "${targetName}" is not configured; add it with "m31a connect add ${targetName} <url>"`,
        );
        return 1;
      }
      store.setEnabled(targetName, false);
      await connector.stop(io);
      io.writeln(`${connector.name} stopped`);
      return 0;
    }
    case 'send': {
      const connector = args[1] ? activeRegistry.get(args[1]) : undefined;
      const channel = args[2] ?? 'default';
      const text = args.slice(3).join(' ');
      if (!connector || !text) {
        io.writeErr('usage: connect send <connector> <channel> <text...>');
        return 1;
      }
      try {
        await connector.send({ channel, text });
        io.writeln(`sent via ${connector.name}`);
        return 0;
      } catch (error) {
        io.writeErr(error instanceof Error ? error.message : String(error));
        return 1;
      }
    }
    default:
      io.writeErr('usage: connect <list|add|remove|status|start|stop|send>');
      return 1;
  }
}

export const connectCommand: CommandModule = {
  command: 'connect [args..]',
  describe: 'Manage chat connectors (webhook bridge).',
  builder: (yargs: Argv) =>
    yargs
      .positional('args', {
        describe: 'subcommand and arguments',
        type: 'string',
      })
      .option('data-dir', {
        type: 'string',
        description: 'Hub data directory override.',
      })
      .option('secret', {
        type: 'string',
        description: 'Optional webhook HMAC/Bearer shared secret.',
      }),
  handler: async (argv) => {
    const result = await runConnectCommand(
      readStringArgs(argv['args']),
      {
        writeln: (text) => process.stdout.write(`${text ?? ''}\n`),
        writeErr: (text) => process.stderr.write(`${text}\n`),
      },
      undefined,
      {
        dataDir: readStringOption(argv, 'data-dir'),
        secret: readStringOption(argv, 'secret'),
      },
    );
    if (result !== 0) process.exitCode = result;
  },
};
