import { describe, expect, it } from 'vitest';
import {
  countRecentOpenRouterRequests,
  formatOpenRouterResetCountdown,
  formatOpenRouterServerReset,
  getNextOpenRouterUtcReset,
  isOfficialOpenRouterBaseUrl,
  isOpenRouterFreeModel,
  parseOpenRouterDailyQuota,
} from './openRouterQuota.js';

describe('OpenRouter sidebar quota helpers', () => {
  it('parses daily usage and respects the API-reported limit', () => {
    expect(
      parseOpenRouterDailyQuota({
        data: {
          free_model_daily_requests: {
            used: 38,
            limit: 1000,
            remaining: 962,
          },
        },
      }),
    ).toEqual({ used: 38, limit: 1000, remaining: 962 });
  });

  it('rejects missing, malformed, and invalid quota fields', () => {
    expect(parseOpenRouterDailyQuota(null)).toBeUndefined();
    expect(parseOpenRouterDailyQuota({ data: {} })).toBeUndefined();
    expect(
      parseOpenRouterDailyQuota({
        data: {
          free_model_daily_requests: {
            used: -1,
            limit: 50,
            remaining: 51,
          },
        },
      }),
    ).toBeUndefined();
    expect(
      parseOpenRouterDailyQuota({
        data: {
          free_model_daily_requests: {
            used: 10,
            limit: 0,
            remaining: 0,
          },
        },
      }),
    ).toBeUndefined();
  });

  it('recognizes free variants and the automatic free router only', () => {
    expect(isOpenRouterFreeModel('deepseek/deepseek-r1:free')).toBe(true);
    expect(isOpenRouterFreeModel('openrouter/free')).toBe(true);
    expect(isOpenRouterFreeModel('openai/gpt-4.1')).toBe(false);
    expect(isOpenRouterFreeModel('deepseek/deepseek-r1')).toBe(false);
  });

  it('allows credentials only for the official OpenRouter API base URL', () => {
    expect(isOfficialOpenRouterBaseUrl('https://openrouter.ai/api/v1')).toBe(
      true,
    );
    expect(isOfficialOpenRouterBaseUrl('https://openrouter.ai/api/v1/')).toBe(
      true,
    );
    expect(isOfficialOpenRouterBaseUrl('http://openrouter.ai/api/v1')).toBe(
      false,
    );
    expect(isOfficialOpenRouterBaseUrl('https://proxy.example/api/v1')).toBe(
      false,
    );
    expect(
      isOfficialOpenRouterBaseUrl('https://openrouter.ai.evil.example/api/v1'),
    ).toBe(false);
  });

  it('calculates the next UTC reset at midnight', () => {
    const now = Date.UTC(2026, 11, 10, 18, 15, 0);
    expect(getNextOpenRouterUtcReset(now)).toBe(
      Date.UTC(2026, 11, 11, 0, 0, 0),
    );
    expect(
      formatOpenRouterResetCountdown(Date.UTC(2026, 11, 11, 0, 0, 0), now),
    ).toBe('5h 45m');
  });

  it('counts only timestamps in the rolling 60-second window', () => {
    const now = 100_000;
    expect(
      countRecentOpenRouterRequests(
        [39_999, 40_000, 70_000, 100_000, 100_001],
        now,
      ),
    ).toBe(2);
  });

  it('formats server-provided reset timestamps as UTC', () => {
    expect(formatOpenRouterServerReset('2026-12-11T00:00:00Z')).toBe(
      '00:00 UTC',
    );
    expect(formatOpenRouterServerReset(undefined)).toBeUndefined();
  });
});
