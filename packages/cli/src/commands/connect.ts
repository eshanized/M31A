/**
 * `m31a connect <list|start|stop|send>` command and handlers.
 */
import type { CommandModule, Argv } from 'yargs';
import process from 'node:process';
import type { ConnectorRegistry } from '../connectors/index.js';
import { createDefaultConnectorRegistry } from '../connectors/index.js';

function readArgs(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return typeof value === 'string' ? [value] : [];
}

export interface ConnectCommandIo {
  writeln(text?: string): void;
  writeErr(text: string): void;
}

export async function runConnectCommand(
  args: string[],
  io: ConnectCommandIo,
  registry: ConnectorRegistry,
): Promise<number> {
  const action = args[0] ?? 'list';

  switch (action) {
    case 'list':
      for (const connector of registry.list()) {
        io.writeln(`${connector.name}: ${connector.description}`);
      }
      return 0;
    case 'start': {
      const connector = args[1] ? registry.get(args[1]) : undefined;
      if (!connector) {
        io.writeErr(`connector "${args[1] ?? ''}" not found`);
        return 1;
      }
      await connector.start(io);
      io.writeln(`${connector.name} started`);
      return 0;
    }
    case 'stop': {
      const connector = args[1] ? registry.get(args[1]) : undefined;
      if (!connector) {
        io.writeErr(`connector "${args[1] ?? ''}" not found`);
        return 1;
      }
      await connector.stop(io);
      io.writeln(`${connector.name} stopped`);
      return 0;
    }
    case 'send': {
      const connector = args[1] ? registry.get(args[1]) : undefined;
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
      io.writeErr('usage: connect <list|start|stop|send>');
      return 1;
  }
}

export const connectCommand: CommandModule = {
  command: 'connect [args..]',
  describe: 'Manage chat connectors (webhook bridge).',
  builder: (yargs: Argv) =>
    yargs.positional('args', {
      describe: 'subcommand and arguments',
      type: 'string',
    }),
  handler: async (argv) => {
    const result = await runConnectCommand(
      readArgs(argv['args']),
      {
        writeln: (text) => process.stdout.write(`${text ?? ''}\n`),
        writeErr: (text) => process.stderr.write(`${text}\n`),
      },
      createDefaultConnectorRegistry(),
    );
    if (result !== 0) process.exitCode = result;
  },
};
