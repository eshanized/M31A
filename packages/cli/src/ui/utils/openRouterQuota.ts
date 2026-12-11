/**
 * OpenRouter free-model quota helpers used by the sidebar.
 *
 * Daily usage is sourced from OpenRouter's current-key endpoint. Per-minute
 * usage is explicitly local/observed and must not be presented as account-wide.
 */
export const OPENROUTER_FREE_REQUESTS_PER_MINUTE = 20;
export const OPENROUTER_QUOTA_REFRESH_INTERVAL_MS = 60_000;
export const OPENROUTER_REQUEST_WINDOW_MS = 60_000;

export interface OpenRouterDailyQuota {
  used: number;
  limit: number;
  remaining: number;
}

export interface OpenRouterServerRateLimit {
  limit?: number;
  remaining?: number;
  reset?: string;
  retryAfter?: string;
}

/**
 * Key-level fields from OpenRouter's current-key response (`GET /key`).
 * Every field is optional: a field that the API does not return stays
 * `undefined` (unavailable) and must never be fabricated as zero. Fields the
 * API explicitly returns as `null` (spending limit / expiry) stay `null` so
 * the UI can distinguish "not configured" from "unavailable".
 */
export interface OpenRouterKeyUsage {
  label?: string;
  usage?: number;
  limit?: number | null;
  limitRemaining?: number | null;
  limitReset?: string;
  usageDaily?: number;
  usageWeekly?: number;
  usageMonthly?: number;
  byokUsage?: number;
  byokUsageDaily?: number;
  byokUsageWeekly?: number;
  byokUsageMonthly?: number;
  expiresAt?: string | null;
  isFreeTier?: boolean;
  isManagementKey?: boolean;
}

export interface OpenRouterCurrentKey {
  /** Free-model daily allowance; undefined when the API omits/invalidates it. */
  dailyQuota?: OpenRouterDailyQuota;
  keyUsage: OpenRouterKeyUsage;
}

export function hasOpenRouterKeyUsage(keyUsage: OpenRouterKeyUsage): boolean {
  return Object.values(keyUsage).some((value) => value !== undefined);
}

export function formatOpenRouterMoney(value: number): string {
  return '$' + value.toFixed(2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonNegativeInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return undefined;
  }
  return value;
}

export function parseOpenRouterDailyQuota(
  payload: unknown,
): OpenRouterDailyQuota | undefined {
  if (!isRecord(payload) || !isRecord(payload['data'])) return undefined;
  return parseDailyQuota(payload['data']);
}

function parseDailyQuota(
  data: Record<string, unknown>,
): OpenRouterDailyQuota | undefined {
  const quota = data['free_model_daily_requests'];
  if (!isRecord(quota)) return undefined;

  const used = nonNegativeInteger(quota['used']);
  const limit = nonNegativeInteger(quota['limit']);
  const remaining = nonNegativeInteger(quota['remaining']);
  if (
    used === undefined ||
    limit === undefined ||
    limit === 0 ||
    remaining === undefined
  ) {
    return undefined;
  }

  return { used, limit, remaining: Math.min(remaining, limit) };
}

function nonNegativeNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return value;
}

function nullableNonNegativeNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  return nonNegativeNumber(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0
    ? value
    : undefined;
}

function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return nonEmptyString(value);
}

function booleanField(
  record: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value = record[key];
  return typeof value === 'boolean' ? value : undefined;
}

function parseKeyUsage(data: Record<string, unknown>): OpenRouterKeyUsage {
  const keyUsage: OpenRouterKeyUsage = {};
  const label = nonEmptyString(data['label']);
  if (label !== undefined) keyUsage.label = label;
  const usage = nonNegativeNumber(data['usage']);
  if (usage !== undefined) keyUsage.usage = usage;
  if ('limit' in data) {
    const limit = nullableNonNegativeNumber(data['limit']);
    if (limit !== undefined) keyUsage.limit = limit;
  }
  if ('limit_remaining' in data) {
    const limitRemaining = nullableNonNegativeNumber(data['limit_remaining']);
    if (limitRemaining !== undefined) keyUsage.limitRemaining = limitRemaining;
  }
  const limitReset = nonEmptyString(data['limit_reset']);
  if (limitReset !== undefined) keyUsage.limitReset = limitReset;
  const usageDaily = nonNegativeNumber(data['usage_daily']);
  if (usageDaily !== undefined) keyUsage.usageDaily = usageDaily;
  const usageWeekly = nonNegativeNumber(data['usage_weekly']);
  if (usageWeekly !== undefined) keyUsage.usageWeekly = usageWeekly;
  const usageMonthly = nonNegativeNumber(data['usage_monthly']);
  if (usageMonthly !== undefined) keyUsage.usageMonthly = usageMonthly;
  const byokUsage = nonNegativeNumber(data['byok_usage']);
  if (byokUsage !== undefined) keyUsage.byokUsage = byokUsage;
  const byokUsageDaily = nonNegativeNumber(data['byok_usage_daily']);
  if (byokUsageDaily !== undefined) keyUsage.byokUsageDaily = byokUsageDaily;
  const byokUsageWeekly = nonNegativeNumber(data['byok_usage_weekly']);
  if (byokUsageWeekly !== undefined) keyUsage.byokUsageWeekly = byokUsageWeekly;
  const byokUsageMonthly = nonNegativeNumber(data['byok_usage_monthly']);
  if (byokUsageMonthly !== undefined)
    keyUsage.byokUsageMonthly = byokUsageMonthly;
  if ('expires_at' in data) {
    const expiresAt = nullableString(data['expires_at']);
    if (expiresAt !== undefined) keyUsage.expiresAt = expiresAt;
  }
  const isFreeTier = booleanField(data, 'is_free_tier');
  if (isFreeTier !== undefined) keyUsage.isFreeTier = isFreeTier;
  const isManagementKey = booleanField(data, 'is_management_key');
  if (isManagementKey !== undefined) keyUsage.isManagementKey = isManagementKey;
  return keyUsage;
}

/**
 * Parses a current-key response into the free-model daily allowance (when
 * usable) and whatever key-level usage/budget fields the API returned.
 * Returns undefined only when the payload is not a current-key response at
 * all; individual missing/invalid fields degrade to unavailable rather than
 * discarding the fields that are present.
 */
export function parseOpenRouterCurrentKey(
  payload: unknown,
): OpenRouterCurrentKey | undefined {
  if (!isRecord(payload) || !isRecord(payload['data'])) return undefined;
  const data = payload['data'];
  return {
    dailyQuota: parseDailyQuota(data),
    keyUsage: parseKeyUsage(data),
  };
}

export function isOpenRouterFreeModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  return normalized === 'openrouter/free' || normalized.endsWith(':free');
}

export function isOfficialOpenRouterBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'openrouter.ai' &&
      parsed.port === '' &&
      parsed.pathname.replace(/\/+$/, '') === '/api/v1'
    );
  } catch {
    return false;
  }
}

export function getNextOpenRouterUtcReset(now = Date.now()): number {
  const date = new Date(now);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
  );
}

export function formatOpenRouterResetCountdown(
  resetAt: number,
  now = Date.now(),
): string {
  const seconds = Math.max(0, Math.ceil((resetAt - now) / 1000));
  if (seconds === 0) return 'now';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return hours + 'h ' + minutes + 'm';
  if (minutes > 0) return minutes + 'm';
  return '<1m';
}

export function countRecentOpenRouterRequests(
  timestamps: readonly number[],
  now = Date.now(),
): number {
  const cutoff = now - OPENROUTER_REQUEST_WINDOW_MS;
  return timestamps.filter(
    (timestamp) => timestamp > cutoff && timestamp <= now,
  ).length;
}

export function formatOpenRouterServerReset(
  rawReset: string | undefined,
): string | undefined {
  if (!rawReset) return undefined;
  const numeric = Number(rawReset);
  const timestamp = Number.isFinite(numeric)
    ? numeric < 10_000_000_000
      ? numeric * 1000
      : numeric
    : Date.parse(rawReset);
  if (!Number.isFinite(timestamp)) return rawReset;
  const formatted = new Date(timestamp).toLocaleTimeString('en-GB', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return formatted + ' UTC';
}
