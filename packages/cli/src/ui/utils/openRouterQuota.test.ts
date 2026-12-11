import { describe, expect, it } from 'vitest';
import {
  countRecentOpenRouterRequests,
  formatOpenRouterMoney,
  formatOpenRouterResetCountdown,
  formatOpenRouterServerReset,
  getNextOpenRouterUtcReset,
  hasOpenRouterKeyUsage,
  isOfficialOpenRouterBaseUrl,
  isOpenRouterFreeModel,
  parseOpenRouterCurrentKey,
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

  it('parses key-level usage and budget fields alongside the daily quota', () => {
    const parsed = parseOpenRouterCurrentKey({
      data: {
        label: 'my-key',
        usage: 12.5,
        limit: 20,
        limit_remaining: 7.5,
        limit_reset: '2027-01-01T00:00:00Z',
        usage_daily: 1.25,
        usage_weekly: 3.5,
        usage_monthly: 9.75,
        byok_usage: 0.5,
        byok_usage_daily: 0.1,
        byok_usage_weekly: 0.2,
        byok_usage_monthly: 0.3,
        expires_at: '2027-06-01T00:00:00Z',
        is_free_tier: false,
        is_management_key: true,
        free_model_daily_requests: { used: 38, limit: 50, remaining: 12 },
      },
    });
    expect(parsed?.dailyQuota).toEqual({
      used: 38,
      limit: 50,
      remaining: 12,
    });
    expect(parsed?.keyUsage).toEqual({
      label: 'my-key',
      usage: 12.5,
      limit: 20,
      limitRemaining: 7.5,
      limitReset: '2027-01-01T00:00:00Z',
      usageDaily: 1.25,
      usageWeekly: 3.5,
      usageMonthly: 9.75,
      byokUsage: 0.5,
      byokUsageDaily: 0.1,
      byokUsageWeekly: 0.2,
      byokUsageMonthly: 0.3,
      expiresAt: '2027-06-01T00:00:00Z',
      isFreeTier: false,
      isManagementKey: true,
    });
    expect(parsed && hasOpenRouterKeyUsage(parsed.keyUsage)).toBe(true);
    expect(formatOpenRouterMoney(12.5)).toBe('$12.50');
  });

  it('preserves explicit null limit/expiry as not configured, not zero', () => {
    const parsed = parseOpenRouterCurrentKey({
      data: { usage: 3, limit: null, limit_remaining: null, expires_at: null },
    });
    expect(parsed?.dailyQuota).toBeUndefined();
    expect(parsed?.keyUsage.limit).toBeNull();
    expect(parsed?.keyUsage.limitRemaining).toBeNull();
    expect(parsed?.keyUsage.expiresAt).toBeNull();
    expect(parsed?.keyUsage.usage).toBe(3);
  });

  it('leaves missing or invalid key fields unavailable instead of inventing values', () => {
    const parsed = parseOpenRouterCurrentKey({
      data: {
        usage: -1,
        limit: '20',
        limit_remaining: Number.NaN,
        usage_daily: 'x',
        expires_at: 42,
      },
    });
    expect(parsed?.keyUsage.usage).toBeUndefined();
    expect(parsed?.keyUsage.limit).toBeUndefined();
    expect(parsed?.keyUsage.limitRemaining).toBeUndefined();
    expect(parsed?.keyUsage.usageDaily).toBeUndefined();
    expect(parsed?.keyUsage.expiresAt).toBeUndefined();
    expect(parsed && hasOpenRouterKeyUsage(parsed.keyUsage)).toBe(false);
    expect(parseOpenRouterCurrentKey(null)).toBeUndefined();
    expect(parseOpenRouterCurrentKey({ data: 'nope' })).toBeUndefined();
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
