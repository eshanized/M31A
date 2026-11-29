/** Deterministic scheduler: `tick(now)` triggers exactly the due schedules. */
import type {
  ExecutionRecord,
  ScheduleRecord,
  ScheduleStore,
} from './store.js';

export interface ScheduleRunnerOptions {
  clock?: () => Date;
}

export class ScheduleRunner {
  private timer?: NodeJS.Timeout;
  private readonly clock: () => Date;

  constructor(
    private readonly store: ScheduleStore,
    options: ScheduleRunnerOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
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

  /** Trigger every due schedule once and return the produced executions. */
  tick(now: Date | number = this.now()): ExecutionRecord[] {
    return this.due(now)
      .map((schedule) => this.store.trigger(schedule.id))
      .filter(
        (execution): execution is ExecutionRecord => execution !== undefined,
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
