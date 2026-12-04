/**
 * `m31a schedule <create|list|pause|resume|delete|trigger|tick|executions>` command and handlers.
 */
import type { CommandModule, Argv } from 'yargs';
import process from 'node:process';
import { resolveHubDataDir } from '../hub/index.js';
import {
  createCliScheduleExecutor,
  ScheduleRunner,
  ScheduleStore,
  type ScheduleMode,
} from '../schedules/index.js';

export interface ScheduleCommandIo {
  writeln(text?: string): void;
  writeErr(text: string): void;
}

export interface ScheduleCommandOptions {
  dataDir?: string;
  store?: ScheduleStore;
  workspaceRoot?: string;
  mode?: ScheduleMode;
  provider?: string;
  model?: string;
  runDueNow?: boolean;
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
        const created = store.create({
          name,
          cronPattern,
          prompt,
          workspaceRoot: options.workspaceRoot,
          mode: options.mode,
          provider: options.provider,
          model: options.model,
        });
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
    case 'pause':
    case 'resume': {
      const id = args[1];
      const updated = id
        ? action === 'pause'
          ? store.pause(id)
          : store.resume(id)
        : undefined;
      if (!updated) {
        io.writeErr(`schedule "${id ?? ''}" not found`);
        return 1;
      }
      io.writeln(`${action}d ${updated.id}`);
      return 0;
    }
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
      const runner = new ScheduleRunner(
        store,
        options.runDueNow ? { executor: createCliScheduleExecutor() } : {},
      );
      const executions = options.runDueNow
        ? await runner.runDue()
        : runner.tick();
      io.writeln(`triggered ${executions.length} due schedule(s)`);
      return 0;
    }
    case 'executions': {
      const scheduleId = args[1];
      const list = store.listExecutions({ scheduleId, limit: 20 });
      for (const exec of list) {
        io.writeln(
          `${exec.id} schedule=${exec.scheduleId} status=${exec.status} at=${new Date(exec.triggeredAt).toISOString()}${exec.error ? ` error=${exec.error}` : ''}`,
        );
      }
      return 0;
    }
    default:
      io.writeErr(
        'usage: schedule <create|list|pause|resume|delete|trigger|tick|executions>',
      );
      return 1;
  }
}

import { readStringArgs, readStringOption } from './utils.js';

export const scheduleCommand: CommandModule = {
  command: 'schedule [args..]',
  describe: 'Create and manage scheduled agent runs.',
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
      .option('workspace', {
        type: 'string',
        description: 'Workspace root for scheduled runs.',
      })
      .option('mode', {
        type: 'string',
        choices: ['yolo', 'act', 'plan'],
        description: 'Approval mode for scheduled runs.',
      })
      .option('provider', {
        type: 'string',
        description: 'Provider override for scheduled runs.',
      })
      .option('model', {
        type: 'string',
        description: 'Model override for scheduled runs.',
      })
      .option('run', {
        type: 'boolean',
        default: true,
        description:
          'Execute due schedules on `schedule tick` (pass --no-run to only record triggers).',
      }),
  handler: async (argv) => {
    const mode =
      argv['mode'] === 'yolo' ||
      argv['mode'] === 'act' ||
      argv['mode'] === 'plan'
        ? argv['mode']
        : undefined;
    const result = await runScheduleCommand(
      readStringArgs(argv['args']),
      {
        writeln: (text) => process.stdout.write(`${text ?? ''}\n`),
        writeErr: (text) => process.stderr.write(`${text}\n`),
      },
      {
        dataDir: readStringOption(argv, 'data-dir'),
        workspaceRoot: readStringOption(argv, 'workspace'),
        mode,
        provider: readStringOption(argv, 'provider'),
        model: readStringOption(argv, 'model'),
        runDueNow: Boolean(argv['run']),
      },
    );
    if (result !== 0) process.exitCode = result;
  },
};
