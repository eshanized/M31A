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
  const quota = payload['data']['free_model_daily_requests'];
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
