import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScheduleStore } from './store.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('JSON schedule store', () => {
  let dataDir: string;
  let now: Date;
  let store: ScheduleStore;

  beforeEach(() => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-schedules-'));
    now = new Date('2026-01-01T00:00:00.000Z');
    store = new ScheduleStore(dataDir, { clock: () => new Date(now) });
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('creates, lists, persists and deletes schedules', () => {
    const created = store.create({
      name: 'nightly',
      cronPattern: '*/5 * * * *',
      prompt: 'check builds',
      tags: ['ci'],
    });
    expect(created.enabled).toBe(true);
    expect(created.mode).toBe('yolo');
    expect(created.tags).toEqual(['ci']);
    expect(created.nextRunAt).toBe(new Date('2026-01-01T00:05:00Z').getTime());

    expect(store.list().map((s) => s.name)).toEqual(['nightly']);
    expect(store.get(created.id)?.prompt).toBe('check builds');

    const reloaded = new ScheduleStore(dataDir, { clock: () => new Date(now) });
    expect(reloaded.get(created.id)?.cronPattern).toBe('*/5 * * * *');

    expect(() =>
      store.create({ name: '', cronPattern: '* * * * *', prompt: 'x' }),
    ).toThrow(/name/);
    expect(() =>
      store.create({ name: 'x', cronPattern: 'nope', prompt: 'x' }),
    ).toThrow(/5 fields/);
    expect(store.delete(created.id)).toBe(true);
    expect(store.delete(created.id)).toBe(false);
    expect(new ScheduleStore(dataDir).list()).toHaveLength(0);
  });

  it('pauses and resumes schedules', () => {
    const schedule = store.create({
      name: 'weekday',
      cronPattern: '0 9 * * 1-5',
      prompt: 'standup',
    });
    const paused = store.pause(schedule.id);
    expect(paused?.enabled).toBe(false);
    expect(store.upcoming()).toHaveLength(0);

    now = new Date('2026-01-02T12:00:00Z');
    const resumed = store.resume(schedule.id);
    expect(resumed?.enabled).toBe(true);
    // nextRunAt was in the past relative to the resumed clock, so recomputed.
    expect(resumed!.nextRunAt).toBeGreaterThan(now.getTime());
  });

  it('triggers a schedule, records an execution and advances the next run', () => {
    const schedule = store.create({
      name: 'poll',
      cronPattern: '*/5 * * * *',
      prompt: 'poll once',
    });
    const first = store.trigger(schedule.id);
    expect(first?.status).toBe('triggered');
    expect(first?.triggeredAt).toBe(now.getTime());
    expect(store.get(schedule.id)?.runCount).toBe(1);
    expect(store.get(schedule.id)?.lastRunAt).toBe(now.getTime());

    now = new Date('2026-01-01T00:06:00Z');
    const second = store.trigger(schedule.id);
    expect(second?.id).not.toBe(first?.id);
    expect(store.get(schedule.id)?.nextRunAt).toBe(
      new Date('2026-01-01T00:10:00Z').getTime(),
    );

    expect(store.listExecutions({ scheduleId: schedule.id })).toHaveLength(2);
    expect(store.listExecutions({ limit: 1 })[0]?.id).toBe(second?.id);
    expect(store.trigger('missing')).toBeUndefined();

    const persisted = new ScheduleStore(dataDir);
    expect(persisted.get(schedule.id)?.runCount).toBe(2);
    expect(persisted.listExecutions()).toHaveLength(2);
  });
});
