/**
 * `m31a schedule <create|list|delete|trigger|tick>` command and handlers.
 */
import type { CommandModule, Argv } from 'yargs';
import process from 'node:process';
import { resolveHubDataDir } from '../hub/index.js';
import { ScheduleRunner, ScheduleStore } from '../schedules/index.js';

export interface ScheduleCommandIo {
  writeln(text?: string): void;
  writeErr(text: string): void;
}

export interface ScheduleCommandOptions {
  dataDir?: string;
  store?: ScheduleStore;
}

export async function runScheduleCommand(
  args: string[],
  io: ScheduleCommandIo,
  options: ScheduleCommandOptions = {},
): Promise<number> {
  const store =
    options.store ?? new ScheduleStore(options.dataDir ?? resolveHubDataDir());
  const action = args[0] ?? 'list';

  switch (action) {
    case 'create': {
      const [name, cronPattern, ...promptParts] = args.slice(1);
      const prompt = promptParts.join(' ');
      if (!name || !cronPattern || !prompt.trim()) {
        io.writeErr('usage: schedule create <name> <cron> <prompt...>');
        return 1;
      }
      try {
        const created = store.create({ name, cronPattern, prompt });
        io.writeln(`created ${created.id} (${created.cronPattern})`);
        io.writeln(`next run: ${new Date(created.nextRunAt).toISOString()}`);
        return 0;
      } catch (error) {
        io.writeErr(error instanceof Error ? error.message : String(error));
        return 1;
      }
    }
    case 'list':
      for (const schedule of store.list()) {
        io.writeln(
          `${schedule.id} ${schedule.name} [${schedule.cronPattern}] ${schedule.enabled ? 'enabled' : 'paused'}`,
        );
      }
      return 0;
    case 'delete': {
      const id = args[1];
      if (!id || !store.delete(id)) {
        io.writeErr(`schedule "${id ?? ''}" not found`);
        return 1;
      }
      io.writeln(`deleted ${id}`);
      return 0;
    }
    case 'trigger': {
      const id = args[1];
      const execution = id ? store.trigger(id) : undefined;
      if (!execution) {
        io.writeErr(`schedule "${id ?? ''}" not found`);
        return 1;
      }
      io.writeln(`triggered ${execution.id}`);
      return 0;
    }
    case 'tick': {
      const executions = new ScheduleRunner(store).tick();
      io.writeln(`triggered ${executions.length} due schedule(s)`);
      return 0;
    }
    default:
      io.writeErr('usage: schedule <create|list|delete|trigger|tick>');
      return 1;
  }
}

function readArgs(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return typeof value === 'string' ? [value] : [];
}

export const scheduleCommand: CommandModule = {
  command: 'schedule [args..]',
  describe: 'Create and manage scheduled agent runs.',
  builder: (yargs: Argv) =>
    yargs.positional('args', {
      describe: 'subcommand and arguments',
      type: 'string',
    }),
  handler: async (argv) => {
    const result = await runScheduleCommand(readArgs(argv['args']), {
      writeln: (text) => process.stdout.write(`${text ?? ''}\n`),
      writeErr: (text) => process.stderr.write(`${text}\n`),
    });
    if (result !== 0) process.exitCode = result;
  },
};
