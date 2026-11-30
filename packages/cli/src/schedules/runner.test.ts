import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScheduleRunner } from './runner.js';
import { ScheduleStore } from './store.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('deterministic schedule runner', () => {
  let dataDir: string;
  let now: Date;
  let store: ScheduleStore;
  let runner: ScheduleRunner;

  beforeEach(() => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-runner-'));
    now = new Date('2026-01-01T00:00:00.000Z');
    store = new ScheduleStore(dataDir, { clock: () => new Date(now) });
    runner = new ScheduleRunner(store, { clock: () => new Date(now) });
  });

  afterEach(() => {
    runner.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('triggers exactly the due schedules on each tick', () => {
    const frequent = store.create({
      name: 'frequent',
      cronPattern: '*/5 * * * *',
      prompt: 'frequent',
    });
    const daily = store.create({
      name: 'daily',
      cronPattern: '0 0 * * *',
      prompt: 'daily',
    });

    now = new Date('2026-01-01T00:10:00Z');
    expect(runner.due(now).map((s) => s.id)).toEqual([frequent.id]);
    expect(runner.tick(now)).toHaveLength(1);
    expect(runner.tick(now)).toHaveLength(0);
    expect(store.get(frequent.id)?.nextRunAt).toBe(
      new Date('2026-01-01T00:15:00Z').getTime(),
    );

    now = new Date('2026-01-02T00:00:00Z');
    expect(runner.due(now).map((s) => s.id)).toContain(daily.id);
    expect(runner.tick(now)).toHaveLength(2);
  });

  it('ignores paused schedules', () => {
    const schedule = store.create({
      name: 'paused',
      cronPattern: '* * * * *',
      prompt: 'paused',
    });
    store.pause(schedule.id);
    now = new Date('2026-01-01T01:00:00Z');
    expect(runner.due(now)).toHaveLength(0);
    expect(runner.tick(now)).toHaveLength(0);
  });

  it('executes due schedules via injected executor and records succeeded/failed states', async () => {
    const ok = store.create({
      name: 'ok-job',
      cronPattern: '*/5 * * * *',
      prompt: 'say ok',
    });
    const fail = store.create({
      name: 'fail-job',
      cronPattern: '*/5 * * * *',
      prompt: 'fail now',
    });

    const execRunner = new ScheduleRunner(store, {
      clock: () => new Date(now),
      executor: async (schedule) => {
        if (schedule.id === fail.id) {
          throw new Error('boom');
        }
      },
    });

    now = new Date('2026-01-01T00:10:00Z');
    const results = await execRunner.runDue(now);
    expect(results).toHaveLength(2);
    const okExec = results.find((e) => e.scheduleId === ok.id);
    const failExec = results.find((e) => e.scheduleId === fail.id);
    expect(okExec?.status).toBe('succeeded');
    expect(failExec?.status).toBe('failed');
    expect(failExec?.error).toBe('boom');
  });
});
