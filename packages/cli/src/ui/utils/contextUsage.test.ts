import { describe, it, expect, vi } from 'vitest';
import {
  formatContextUsage,
  getContextUsage,
  getContextUsagePercentage,
  isContextUsageHigh,
} from './contextUsage.js';

// Mirror the real tokenLimit contract (see packages/core tokenLimits):
// a finite positive override wins, otherwise the model/default limit.
// Special model names simulate unusable runtime-registered limits.
vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    tokenLimit: (model: string, override?: number) => {
      if (model === 'nan-model') {
        return Number.NaN;
      }
      if (model === 'infinite-model') {
        return Number.POSITIVE_INFINITY;
      }
      if (model === 'zero-model') {
        return 0;
      }
      if (
        typeof override === 'number' &&
        Number.isFinite(override) &&
        override > 0
      ) {
        return Math.floor(override);
      }
      return 10000;
    },
  };
});

describe('getContextUsage', () => {
  it('derives used, total, remaining, and percentage from the override', () => {
    expect(getContextUsage(42000, 'some-model', 128000)).toEqual({
      used: 42000,
      total: 128000,
      remaining: 86000,
      percentage: 42000 / 128000,
    });
  });

  it('reports zero usage with the full capacity remaining', () => {
    expect(getContextUsage(0, 'some-model', 128000)).toEqual({
      used: 0,
      total: 128000,
      remaining: 128000,
      percentage: 0,
    });
  });

  it('clamps remaining to zero at exact capacity', () => {
    const usage = getContextUsage(128000, 'some-model', 128000);
    expect(usage.remaining).toBe(0);
    expect(usage.percentage).toBe(1);
  });

  it('clamps remaining to zero and keeps percentage above 1 over capacity', () => {
    const usage = getContextUsage(150000, 'some-model', 100000);
    expect(usage.remaining).toBe(0);
    expect(usage.percentage).toBe(1.5);
  });

  it('honors the context-window override over the model limit', () => {
    expect(getContextUsage(5000, 'some-model', 20000).total).toBe(20000);
    expect(getContextUsage(5000, 'some-model').total).toBe(10000);
  });

  it.each([0, -10, Number.NaN, Number.POSITIVE_INFINITY])(
    'falls back to the model limit for invalid override %s',
    (override) => {
      expect(getContextUsage(5000, 'some-model', override).total).toBe(10000);
    },
  );

  it.each([undefined, ''])(
    'has no total for missing model (%s) instead of a fabricated one',
    (model) => {
      expect(getContextUsage(5000, model)).toEqual({
        used: 5000,
        total: null,
        remaining: null,
        percentage: 0,
      });
    },
  );

  it.each(['nan-model', 'infinite-model', 'zero-model'])(
    'has no total for unusable limit from %s',
    (model) => {
      const usage = getContextUsage(5000, model);
      expect(usage.total).toBeNull();
      expect(usage.remaining).toBeNull();
      expect(usage.percentage).toBe(0);
    },
  );

  it.each([Number.NaN, -100, Number.POSITIVE_INFINITY])(
    'treats invalid prompt token count %s as zero usage',
    (promptTokenCount) => {
      const usage = getContextUsage(promptTokenCount, 'some-model');
      expect(usage.used).toBe(0);
      expect(usage.percentage).toBe(0);
      expect(usage.remaining).toBe(10000);
    },
  );
});

describe('getContextUsagePercentage', () => {
  it('keeps legacy percentage behavior', () => {
    expect(getContextUsagePercentage(5000, 'some-model')).toBe(0.5);
    expect(getContextUsagePercentage(15000, 'some-model')).toBe(1.5);
    expect(getContextUsagePercentage(5000, undefined)).toBe(0);
    expect(getContextUsagePercentage(5000, 'nan-model')).toBe(0);
  });
});

describe('isContextUsageHigh', () => {
  it('keeps the default 0.6 threshold behavior', () => {
    expect(isContextUsageHigh(7000, 'some-model')).toBe(true);
    expect(isContextUsageHigh(5000, 'some-model')).toBe(false);
    expect(isContextUsageHigh(5000, 'some-model', 0.4)).toBe(true);
  });
});

describe('formatContextUsage', () => {
  const usage = getContextUsage(42000, 'some-model', 128000);

  it('shows used, total, percentage, and remaining when wide', () => {
    expect(formatContextUsage(usage, 100)).toBe('42k / 128k (33%) 86k left');
  });

  it.each([
    [25, '42k / 128k (33%) 86k left'],
    [24, '42k / 128k (33%)'],
    [16, '42k / 128k (33%)'],
    [15, '42k/128k'],
    [8, '42k/128k'],
    [7, '33%'],
    [0, '33%'],
    [Number.NaN, '33%'],
  ])('degrades by available width %s to %s', (width, expected) => {
    expect(formatContextUsage(usage, width)).toBe(expected);
  });

  it('shows the bare percentage when absolute figures are disabled', () => {
    expect(formatContextUsage(usage, 100, { showAbsolute: false })).toBe('33%');
    expect(
      formatContextUsage(usage, 100, {
        showAbsolute: false,
        fullLabel: true,
      }),
    ).toBe('33% used');
  });

  it('shows only the percentage when the total is unknown', () => {
    const unknown = getContextUsage(5000, undefined);
    expect(formatContextUsage(unknown, 100)).toBe('0%');
    expect(formatContextUsage(unknown, 100, { fullLabel: true })).toBe(
      '0% used',
    );
  });

  it('never renders negative, NaN, or infinite values', () => {
    const over = getContextUsage(150000, 'some-model', 100000);
    expect(formatContextUsage(over, 100)).toBe('150k / 100k (150%) 0 left');

    const invalid = getContextUsage(Number.NaN, 'nan-model');
    const text = formatContextUsage(invalid, 100, { fullLabel: true });
    expect(text).toBe('0% used');
    expect(text).not.toMatch(/nan|∞|-/i);
  });

  it('formats small counts and boundaries compactly', () => {
    const boundary = getContextUsage(999, 'some-model', 1000);
    expect(formatContextUsage(boundary, 100)).toBe('999 / 1k (100%) 1 left');
    const zero = getContextUsage(0, 'some-model', 128000);
    expect(formatContextUsage(zero, 100)).toBe('0 / 128k (0%) 128k left');
  });
});
