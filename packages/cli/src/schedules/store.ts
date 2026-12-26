/** JSON-backed cron schedule and execution store. */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { nextRunAfter, parseCron } from './cron.js';

export type ScheduleMode = 'yolo' | 'act' | 'plan';
export type ExecutionStatus = 'triggered' | 'running' | 'succeeded' | 'failed';

export interface ScheduleInput {
  name: string;
  cronPattern: string;
  prompt: string;
  enabled?: boolean;
  workspaceRoot?: string;
  mode?: ScheduleMode;
  tags?: string[];
  provider?: string;
  model?: string;
}

export interface ScheduleRecord {
  id: string;
  name: string;
  cronPattern: string;
  prompt: string;
  enabled: boolean;
  workspaceRoot: string;
  mode: ScheduleMode;
  tags: string[];
  provider?: string;
  model?: string;
  createdAt: number;
  nextRunAt: number;
  lastRunAt?: number;
  runCount: number;
}

export interface ExecutionRecord {
  id: string;
  scheduleId: string;
  status: ExecutionStatus;
  triggeredAt: number;
  startedAt?: number;
  endedAt?: number;
  error?: string;
}

interface PersistedState {
  version: 1;
  schedules: ScheduleRecord[];
  executions: ExecutionRecord[];
}

export interface ScheduleStoreOptions {
  /** Injectable clock for deterministic tests. */
  clock?: () => Date;
  fileName?: string;
}

interface ListExecutionsOptions {
  scheduleId?: string;
  limit?: number;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function cloneSchedule(record: ScheduleRecord): ScheduleRecord {
  return { ...record, tags: [...record.tags] };
}

function cloneExecution(record: ExecutionRecord): ExecutionRecord {
  return { ...record };
}

export class ScheduleStore {
  readonly filePath: string;
  private state: PersistedState = { version: 1, schedules: [], executions: [] };
  private corrupt = false;
  private readonly clock: () => Date;

  constructor(dataDir: string, options: ScheduleStoreOptions = {}) {
    this.filePath = join(
      resolve(dataDir),
      'schedules',
      options.fileName ?? 'schedules.json',
    );
    this.clock = options.clock ?? (() => new Date());
    this.load();
  }

  private now(): Date {
    return this.clock();
  }

  /** Reload state from disk if the store file exists so multi-process updates stay visible. */
  reload(): void {
    this.load();
  }

  private load(): void {
    if (!existsSync(this.filePath)) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (
        !isRecord(parsed) ||
        parsed['version'] !== 1 ||
        !Array.isArray(parsed['schedules']) ||
        !Array.isArray(parsed['executions'])
      ) {
        return;
      }
      this.state = {
        version: 1,
        schedules: parsed['schedules'].filter(
          (value): value is ScheduleRecord =>
            isRecord(value) &&
            isString(value['id']) &&
            isString(value['cronPattern']) &&
            isNumber(value['nextRunAt']) &&
            Array.isArray(value['tags']),
        ),
        executions: parsed['executions'].filter(
          (value): value is ExecutionRecord =>
            isRecord(value) &&
            isString(value['id']) &&
            isString(value['scheduleId']) &&
            isNumber(value['triggeredAt']),
        ),
      };
      this.corrupt = false;
    } catch {
      // A corrupt file must not crash read paths OR be silently overwritten
      // on the next mutation.
      this.corrupt = true;
      this.state = { version: 1, schedules: [], executions: [] };
    }
  }

  private persist(): void {
    if (this.corrupt) {
      throw new Error(
        `Refusing to overwrite corrupt schedule store at ${this.filePath}; inspect or restore it first.`,
      );
    }
    const MAX_EXECUTIONS = 500;
    if (this.state.executions.length > MAX_EXECUTIONS) {
      this.state.executions = this.state.executions.slice(-MAX_EXECUTIONS);
    }
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tempPath, `${JSON.stringify(this.state, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      renameSync(tempPath, this.filePath);
    } catch (error) {
      try {
        rmSync(tempPath, { force: true });
      } catch {
        // Best-effort cleanup
      }
      throw error;
    }
  }

  private find(id: string): ScheduleRecord | undefined {
    return this.state.schedules.find((record) => record.id === id);
  }

  create(input: ScheduleInput): ScheduleRecord {
    this.reload();
    const name = input.name.trim();
    const prompt = input.prompt.trim();
    if (!name) {
      throw new Error('schedule name is required');
    }
    if (!prompt) {
      throw new Error('schedule prompt is required');
    }
    const cron = parseCron(input.cronPattern);
    const createdAt = this.now().getTime();
    const record: ScheduleRecord = {
      id: randomUUID(),
      name,
      cronPattern: cron.source,
      prompt,
      enabled: input.enabled ?? true,
      workspaceRoot: input.workspaceRoot ?? process.cwd(),
      mode: input.mode ?? 'yolo',
      tags: [...(input.tags ?? [])],
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      createdAt,
      nextRunAt: nextRunAfter(cron, createdAt).getTime(),
      runCount: 0,
    };
    this.state.schedules.push(record);
    this.persist();
    return cloneSchedule(record);
  }

  list(): ScheduleRecord[] {
    this.reload();
    return this.state.schedules.map(cloneSchedule);
  }

  get(id: string): ScheduleRecord | undefined {
    this.reload();
    const record = this.find(id);
    return record ? cloneSchedule(record) : undefined;
  }

  delete(id: string): boolean {
    this.reload();
    const before = this.state.schedules.length;
    this.state.schedules = this.state.schedules.filter(
      (record) => record.id !== id,
    );
    if (this.state.schedules.length === before) {
      return false;
    }
    this.persist();
    return true;
  }

  setEnabled(id: string, enabled: boolean): ScheduleRecord | undefined {
    this.reload();
    const record = this.find(id);
    if (!record) {
      return undefined;
    }
    record.enabled = enabled;
    const now = this.now().getTime();
    if (enabled && record.nextRunAt <= now) {
      record.nextRunAt = nextRunAfter(
        parseCron(record.cronPattern),
        now,
      ).getTime();
    }
    this.persist();
    return cloneSchedule(record);
  }

  pause(id: string): ScheduleRecord | undefined {
    return this.setEnabled(id, false);
  }

  resume(id: string): ScheduleRecord | undefined {
    return this.setEnabled(id, true);
  }

  /** Create an execution and advance the schedule's next run deterministically. */
  trigger(id: string): ExecutionRecord | undefined {
    this.reload();
    const record = this.find(id);
    if (!record) {
      return undefined;
    }
    const triggeredAt = this.now().getTime();
    const execution: ExecutionRecord = {
      id: randomUUID(),
      scheduleId: id,
      status: 'triggered',
      triggeredAt,
    };
    record.lastRunAt = triggeredAt;
    record.runCount += 1;
    record.nextRunAt = nextRunAfter(
      parseCron(record.cronPattern),
      triggeredAt,
    ).getTime();
    this.state.executions.push(execution);
    this.persist();
    return cloneExecution(execution);
  }

  updateExecution(
    id: string,
    patch: Partial<
      Pick<ExecutionRecord, 'status' | 'startedAt' | 'endedAt' | 'error'>
    >,
  ): ExecutionRecord | undefined {
    this.reload();
    const execution = this.state.executions.find((record) => record.id === id);
    if (!execution) {
      return undefined;
    }
    Object.assign(execution, patch);
    this.persist();
    return cloneExecution(execution);
  }

  listExecutions(options: ListExecutionsOptions = {}): ExecutionRecord[] {
    this.reload();
    const records = this.state.executions
      .filter(
        (record) =>
          options.scheduleId === undefined ||
          record.scheduleId === options.scheduleId,
      )
      .sort((a, b) => b.triggeredAt - a.triggeredAt);
    const limit = options.limit;
    if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
      return [];
    }
    return (limit === undefined ? records : records.slice(0, limit)).map(
      cloneExecution,
    );
  }

  upcoming(limit = 10): ScheduleRecord[] {
    if (!Number.isFinite(limit) || limit <= 0) {
      return [];
    }
    this.reload();
    return this.state.schedules
      .filter((record) => record.enabled)
      .sort((a, b) => a.nextRunAt - b.nextRunAt)
      .slice(0, limit)
      .map(cloneSchedule);
  }
}
