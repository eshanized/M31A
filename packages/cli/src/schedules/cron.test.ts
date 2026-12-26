import { describe, expect, it } from 'vitest';
import { nextRunAfterPattern, parseCron } from './cron.js';

describe('cron parsing and deterministic next-run', () => {
  it('parses steps, ranges, lists and day-of-week aliases', () => {
    const cron = parseCron('*/15 0 1,15 * 1-5');
    expect(cron.minutes).toEqual([0, 15, 30, 45]);
    expect(cron.hours).toEqual([0]);
    expect(cron.daysOfMonth).toEqual([1, 15]);
    expect(cron.months).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(cron.daysOfWeek).toEqual([1, 2, 3, 4, 5]);
    expect(parseCron('0 0 * * 7').daysOfWeek).toEqual([0]);
    expect(parseCron('0 0 ? * *').domWildcard).toBe(true);
  });

  it('rejects malformed expressions', () => {
    expect(() => parseCron('* * * *')).toThrow(/5 fields/);
    expect(() => parseCron('60 * * * *')).toThrow(/outside/);
    expect(() => parseCron('*/0 * * * *')).toThrow(/step/);
    expect(() => parseCron('5-1 * * * *')).toThrow(/range/);
  });

  it('computes the next strictly-future run in UTC', () => {
    expect(
      nextRunAfterPattern(
        '*/15 * * * *',
        new Date('2026-01-01T00:01:00Z'),
      ).toISOString(),
    ).toBe('2026-01-01T00:15:00.000Z');
    expect(
      nextRunAfterPattern(
        '0 9 * * 1-5',
        new Date('2026-01-02T10:00:00Z'),
      ).toISOString(),
    ).toBe('2026-01-05T09:00:00.000Z');
    expect(
      nextRunAfterPattern(
        '0 0 1 * *',
        new Date('2026-01-15T12:00:00Z'),
      ).toISOString(),
    ).toBe('2026-02-01T00:00:00.000Z');
    expect(
      nextRunAfterPattern(
        '0 0 * * 0',
        new Date('2026-01-02T00:00:00Z'),
      ).toISOString(),
    ).toBe('2026-01-04T00:00:00.000Z');
  });

  it('throws for an expression that can never match', () => {
    expect(() =>
      nextRunAfterPattern('0 0 31 2 *', new Date('2026-01-01T00:00:00Z')),
    ).toThrow(/no upcoming run/);
  });

  it('rejects out-of-bounds huge ranges without stack overflow (BLINDCHECK-0012)', () => {
    expect(() => parseCron('0-2000000 * * * *')).toThrow(/outside/);
  });

  it('computes upcoming leap-day schedules (BLINDCHECK-0012)', () => {
    expect(
      nextRunAfterPattern(
        '0 0 29 2 *',
        new Date('2024-03-01T00:00:00Z'),
      ).toISOString(),
    ).toBe('2028-02-29T00:00:00.000Z');
  });
});
