/** Deterministic scheduler: `tick(now)` triggers and optionally executes due schedules. */
import { spawn } from 'node:child_process';
import { isSeaEnvironment } from '../utils/processUtils.js';
import type {
  ExecutionRecord,
  ScheduleRecord,
  ScheduleStore,
} from './store.js';

export type ScheduleExecutor = (
  schedule: ScheduleRecord,
  execution: ExecutionRecord,
) => Promise<void>;

export interface ScheduleRunnerOptions {
  clock?: () => Date;
  executor?: ScheduleExecutor;
}

/** Default executor spawning a non-interactive `m31a -p` run in the schedule workspace. */
export function createCliScheduleExecutor(): ScheduleExecutor {
  return (schedule) =>
    new Promise<void>((resolve, reject) => {
      const approvalMode =
        schedule.mode === 'plan'
          ? 'plan'
          : schedule.mode === 'act'
            ? 'auto_edit'
            : 'yolo';
      const entryScript = process.argv[1];
      const useSea = isSeaEnvironment();
      const cliArgs = [
        '-p',
        schedule.prompt,
        '--output-format',
        'json',
        '--approval-mode',
        approvalMode,
        ...(schedule.model ? ['--model', schedule.model] : []),
        ...(schedule.provider ? ['--provider', schedule.provider] : []),
      ];
      const args = useSea
        ? [process.execPath, ...cliArgs]
        : [
            ...(entryScript && entryScript !== process.execPath
              ? [entryScript]
              : []),
            ...cliArgs,
          ];
      const child = spawn(process.execPath, args, {
        cwd: schedule.workspaceRoot,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: {
          ...process.env,
          M31A_NO_RELAUNCH: 'true',
        },
      });
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (stderr.length < 4096) {
          stderr += chunk.toString();
        }
      });
      child.once('error', reject);
      child.once('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          const detail = stderr.trim();
          reject(
            new Error(
              `scheduled run exited with code ${code ?? 'null'}${detail ? `: ${detail}` : ''}`,
            ),
          );
        }
      });
    });
}

export class ScheduleRunner {
  private timer?: NodeJS.Timeout;
  private readonly clock: () => Date;
  private readonly executor?: ScheduleExecutor;
  private readonly activeSchedules = new Set<string>();

  constructor(
    private readonly store: ScheduleStore,
    options: ScheduleRunnerOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.executor = options.executor;
  }

  private now(): Date {
    return this.clock();
  }

  /** Enabled schedules whose next run is at or before `now`, soonest first. */
  due(now: Date | number = this.now()): ScheduleRecord[] {
    const threshold = now instanceof Date ? now.getTime() : now;
    return this.store
      .list()
      .filter((schedule) => schedule.enabled && schedule.nextRunAt <= threshold)
      .sort((a, b) => a.nextRunAt - b.nextRunAt);
  }

  private async runExecution(
    schedule: ScheduleRecord,
    execution: ExecutionRecord,
  ): Promise<void> {
    if (!this.executor) {
      return;
    }
    this.activeSchedules.add(schedule.id);
    this.store.updateExecution(execution.id, {
      status: 'running',
      startedAt: this.now().getTime(),
    });
    try {
      await this.executor(schedule, execution);
      this.store.updateExecution(execution.id, {
        status: 'succeeded',
        endedAt: this.now().getTime(),
      });
    } catch (error) {
      this.store.updateExecution(execution.id, {
        status: 'failed',
        endedAt: this.now().getTime(),
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.activeSchedules.delete(schedule.id);
    }
  }

  /** Trigger every due schedule once and return the produced executions. */
  tick(now: Date | number = this.now()): ExecutionRecord[] {
    const triggered: ExecutionRecord[] = [];
    for (const schedule of this.due(now)) {
      if (this.activeSchedules.has(schedule.id)) {
        continue;
      }
      const execution = this.store.trigger(schedule.id);
      if (execution) {
        triggered.push(execution);
        if (this.executor) {
          void this.runExecution(schedule, execution).catch(() => {
            // Errors are recorded on the execution record; prevent unhandled rejections.
          });
        }
      }
    }
    return triggered;
  }

  /** Trigger and await all due schedule executions deterministically. */
  async runDue(now: Date | number = this.now()): Promise<ExecutionRecord[]> {
    const pairs: Array<{
      schedule: ScheduleRecord;
      execution: ExecutionRecord;
    }> = [];
    for (const schedule of this.due(now)) {
      if (this.activeSchedules.has(schedule.id)) {
        continue;
      }
      const execution = this.store.trigger(schedule.id);
      if (execution) {
        pairs.push({ schedule, execution });
      }
    }
    await Promise.all(
      pairs.map(({ schedule, execution }) =>
        this.runExecution(schedule, execution),
      ),
    );
    return pairs.map(
      ({ execution }) =>
        this.store
          .listExecutions({ scheduleId: execution.scheduleId })
          .find((e) => e.id === execution.id) ?? execution,
    );
  }

  start(intervalMs = 60_000): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch {
        // A failed tick must not kill the daemon; the next interval retries.
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
