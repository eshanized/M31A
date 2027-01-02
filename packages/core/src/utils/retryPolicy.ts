/**
 * Centralized rate-limit-aware retry policy, header parsing, safe logging,
 * bounded concurrency coordination, and structured exhaustion errors.
 */

import { createAbortError } from './delay.js';
import { getErrorStatus } from './httpErrors.js';

/** Default number of retries after the initial attempt (11 total attempts). */
export const DEFAULT_MAX_RETRIES = 10;

/** Default total attempts (initial attempt + DEFAULT_MAX_RETRIES). */
export const DEFAULT_MAX_ATTEMPTS = DEFAULT_MAX_RETRIES + 1;

/**
 * Progressive backoff schedule (ms) before attempts 2..6, then capped at
 * DEFAULT_MAX_RETRY_DELAY_MS (300s) for attempts 7..11.
 */
export const DEFAULT_RETRY_BACKOFF_SCHEDULE_MS: readonly number[] = [
  10_000, 30_000, 60_000, 120_000, 240_000,
];

/** Default cap on per-attempt retry delay (300 seconds / 5 minutes). */
export const DEFAULT_MAX_RETRY_DELAY_MS = 300_000;

/** Default symmetric jitter ratio (±20%) applied to scheduled delays. */
export const DEFAULT_JITTER_RATIO = 0.2;

/** Default maximum concurrent active requests per provider. */
export const DEFAULT_MAX_CONCURRENT_RETRIES = 8;

export type RetryFailureCategory =
  | 'rate_limit'
  | 'server_error'
  | 'timeout'
  | 'network_error'
  | 'invalid_content'
  | 'unknown';

export interface ProviderRetryPolicyConfig {
  /** Maximum retries after the initial attempt (e.g. 10 => 11 attempts). */
  maxRetries?: number;
  /** Maximum total attempts (initial + retries). Overrides maxRetries if set. */
  maxAttempts?: number;
  /** Explicit per-attempt backoff schedule in milliseconds. */
  backoffScheduleMs?: readonly number[];
  /** Explicit initial delay for doubling exponential backoff (legacy callers). */
  initialDelayMs?: number;
  /** Maximum delay in milliseconds for any single retry wait. */
  maxDelayMs?: number;
  /** Jitter ratio in [0, 1]. 0 disables jitter for deterministic waits. */
  jitterRatio?: number;
  /** Whether provider Retry-After / reset headers override default delays. */
  respectRetryAfter?: boolean;
  /** Provider-specific rate-limit reset header names in priority order. */
  rateLimitResetHeaders?: readonly string[];
  /** Maximum concurrent requests allowed per provider (<= 0 disables limit). */
  maxConcurrentRequests?: number;
  /** Extra HTTP status codes treated as retryable for this provider. */
  extraRetryableStatuses?: readonly number[];
}

export interface ResolvedRetryPolicy {
  provider: string;
  maxAttempts: number;
  maxRetries: number;
  backoffScheduleMs: readonly number[];
  initialDelayMs?: number;
  maxDelayMs: number;
  jitterRatio: number;
  respectRetryAfter: boolean;
  rateLimitResetHeaders: readonly string[];
  maxConcurrentRequests: number;
  extraRetryableStatuses: ReadonlySet<number>;
}

const DEFAULT_RESET_HEADERS: readonly string[] = [
  'x-ratelimit-reset-requests',
  'x-ratelimit-reset-tokens',
  'x-ratelimit-reset',
  'ratelimit-reset',
];

const ANTHROPIC_RESET_HEADERS: readonly string[] = [
  'anthropic-ratelimit-requests-reset',
  'anthropic-ratelimit-tokens-reset',
  'anthropic-ratelimit-input-tokens-reset',
  'anthropic-ratelimit-output-tokens-reset',
  ...DEFAULT_RESET_HEADERS,
];

/** Built-in provider overrides aligned with each provider's wire contract. */
export const DEFAULT_PROVIDER_RETRY_POLICIES: Readonly<
  Record<string, ProviderRetryPolicyConfig>
> = {
  'nvidia-nim': {
    maxRetries: DEFAULT_MAX_RETRIES,
    maxDelayMs: DEFAULT_MAX_RETRY_DELAY_MS,
    rateLimitResetHeaders: DEFAULT_RESET_HEADERS,
  },
  'openai-chat': {
    maxRetries: DEFAULT_MAX_RETRIES,
    maxDelayMs: DEFAULT_MAX_RETRY_DELAY_MS,
    rateLimitResetHeaders: DEFAULT_RESET_HEADERS,
  },
  'openai-responses': {
    maxRetries: DEFAULT_MAX_RETRIES,
    maxDelayMs: DEFAULT_MAX_RETRY_DELAY_MS,
    rateLimitResetHeaders: DEFAULT_RESET_HEADERS,
  },
  anthropic: {
    maxRetries: DEFAULT_MAX_RETRIES,
    maxDelayMs: DEFAULT_MAX_RETRY_DELAY_MS,
    rateLimitResetHeaders: ANTHROPIC_RESET_HEADERS,
    extraRetryableStatuses: [529],
  },
  'web-fetch': {
    maxRetries: DEFAULT_MAX_RETRIES,
    maxDelayMs: DEFAULT_MAX_RETRY_DELAY_MS,
    rateLimitResetHeaders: ['x-ratelimit-reset', 'ratelimit-reset'],
  },
};

/** Whitelisted headers extracted from HTTP responses (never auth/cookies). */
const SAFE_RATE_LIMIT_HEADER_SET = new Set<string>([
  'retry-after',
  'retry-after-ms',
  'ratelimit-reset',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-reset-requests',
  'x-ratelimit-reset-tokens',
  'anthropic-ratelimit-requests-reset',
  'anthropic-ratelimit-tokens-reset',
  'anthropic-ratelimit-input-tokens-reset',
  'anthropic-ratelimit-output-tokens-reset',
]);

function normalizeProviderKey(provider?: string): string {
  const trimmed = provider?.trim().toLowerCase();
  return trimmed || 'default';
}

/**
 * Resolves the effective retry policy for `provider`, merging built-in defaults,
 * provider-specific overrides, and per-call options.
 */
export function resolveRetryPolicy(
  provider?: string,
  ...overrides: Array<ProviderRetryPolicyConfig | undefined>
): ResolvedRetryPolicy {
  const providerKey = normalizeProviderKey(provider);
  const builtin = DEFAULT_PROVIDER_RETRY_POLICIES[providerKey];
  const layers = [builtin, ...overrides].filter(
    (layer): layer is ProviderRetryPolicyConfig => layer !== undefined,
  );

  let maxAttempts = DEFAULT_MAX_ATTEMPTS;
  let backoffScheduleMs = DEFAULT_RETRY_BACKOFF_SCHEDULE_MS;
  let initialDelayMs: number | undefined;
  let maxDelayMs = DEFAULT_MAX_RETRY_DELAY_MS;
  let jitterRatio = DEFAULT_JITTER_RATIO;
  let respectRetryAfter = true;
  let rateLimitResetHeaders = DEFAULT_RESET_HEADERS;
  let maxConcurrentRequests = DEFAULT_MAX_CONCURRENT_RETRIES;
  const extraStatuses = new Set<number>();

  for (const layer of layers) {
    if (layer.maxAttempts !== undefined) {
      if (Number.isFinite(layer.maxAttempts)) {
        maxAttempts = Math.max(1, Math.floor(layer.maxAttempts));
      }
    } else if (layer.maxRetries !== undefined) {
      if (Number.isFinite(layer.maxRetries)) {
        maxAttempts = Math.max(1, Math.floor(layer.maxRetries) + 1);
      }
    }
    if (layer.backoffScheduleMs !== undefined) {
      backoffScheduleMs = layer.backoffScheduleMs;
    }
    if (
      layer.initialDelayMs !== undefined &&
      Number.isFinite(layer.initialDelayMs)
    ) {
      initialDelayMs = Math.max(0, layer.initialDelayMs);
    }
    if (layer.maxDelayMs !== undefined && Number.isFinite(layer.maxDelayMs)) {
      maxDelayMs = Math.max(0, layer.maxDelayMs);
    }
    if (layer.jitterRatio !== undefined && Number.isFinite(layer.jitterRatio)) {
      jitterRatio = Math.min(1, Math.max(0, layer.jitterRatio));
    }
    if (layer.respectRetryAfter !== undefined) {
      respectRetryAfter = layer.respectRetryAfter;
    }
    if (layer.rateLimitResetHeaders !== undefined) {
      rateLimitResetHeaders = layer.rateLimitResetHeaders;
    }
    if (layer.maxConcurrentRequests !== undefined) {
      maxConcurrentRequests = layer.maxConcurrentRequests;
    }
    if (layer.extraRetryableStatuses) {
      for (const status of layer.extraRetryableStatuses) {
        extraStatuses.add(status);
      }
    }
  }

  return {
    provider: providerKey,
    maxAttempts,
    maxRetries: Math.max(0, maxAttempts - 1),
    backoffScheduleMs,
    initialDelayMs,
    maxDelayMs,
    jitterRatio,
    respectRetryAfter,
    rateLimitResetHeaders,
    maxConcurrentRequests,
    extraRetryableStatuses: extraStatuses,
  };
}

function isHeadersInstance(value: unknown): value is Headers {
  return (
    typeof Headers !== 'undefined' &&
    value instanceof Headers &&
    typeof value.forEach === 'function'
  );
}

/**
 * Extracts only rate-limit and Retry-After headers from a Headers object or
 * header map, excluding credentials, cookies, and unrelated request data.
 */
export function extractSafeRateLimitHeaders(
  headers: unknown,
): Record<string, string> | undefined {
  if (!headers || typeof headers !== 'object') {
    return undefined;
  }

  const extracted: Record<string, string> = {};
  if (isHeadersInstance(headers)) {
    headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (SAFE_RATE_LIMIT_HEADER_SET.has(lower) && val.trim()) {
        extracted[lower] = val.trim();
      }
    });
  } else if (!Array.isArray(headers)) {
    for (const [key, rawVal] of Object.entries(headers)) {
      const lower = key.toLowerCase();
      if (!SAFE_RATE_LIMIT_HEADER_SET.has(lower)) {
        continue;
      }
      let val: string | undefined;
      if (typeof rawVal === 'string') {
        val = rawVal.trim();
      } else if (Array.isArray(rawVal)) {
        const first: unknown = rawVal[0];
        if (typeof first === 'string') {
          val = first.trim();
        }
      }
      if (val) {
        extracted[lower] = val;
      }
    }
  }

  return Object.keys(extracted).length > 0 ? extracted : undefined;
}

function parsePureNumeric(value: string): number | undefined {
  if (!/^\d+(?:\.\d+)?$/.test(value)) {
    return undefined;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

function parseDurationExpressionMs(raw: string): number | undefined {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return undefined;
  }
  const tokenPattern = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  let totalMs = 0;
  let matchedLength = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(trimmed)) !== null) {
    if (match.index !== matchedLength) {
      return undefined;
    }
    matchedLength += match[0].length;
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) {
      return undefined;
    }
    const unit = match[2];
    if (unit === 'ms') totalMs += amount;
    else if (unit === 's') totalMs += amount * 1000;
    else if (unit === 'm') totalMs += amount * 60_000;
    else if (unit === 'h') totalMs += amount * 3_600_000;
  }
  if (matchedLength === 0 || matchedLength !== trimmed.length) {
    return undefined;
  }
  return Math.round(totalMs);
}

/**
 * Parses an HTTP `Retry-After` header (delta seconds or HTTP-date) into ms.
 */
export function parseRetryAfterValueMs(
  rawValue: string | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (!rawValue) {
    return undefined;
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return undefined;
  }
  const seconds = parsePureNumeric(trimmed);
  if (seconds !== undefined) {
    return Math.round(seconds * 1000);
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return Math.max(0, parsedDateMs - nowMs);
  }
  return undefined;
}

/**
 * Parses a rate-limit reset header value (epoch seconds, delta seconds,
 * OpenAI duration strings like `2m30s`, or RFC 3339 timestamps) into ms.
 */
export function parseRateLimitResetValueMs(
  rawValue: string | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (!rawValue) {
    return undefined;
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return undefined;
  }

  const numeric = parsePureNumeric(trimmed);
  if (numeric !== undefined) {
    // Values >= 1e9 are Unix epoch timestamps in seconds; smaller values are deltas.
    if (numeric >= 1_000_000_000) {
      return Math.max(0, Math.round(numeric * 1000 - nowMs));
    }
    return Math.round(numeric * 1000);
  }

  const durationMs = parseDurationExpressionMs(trimmed);
  if (durationMs !== undefined) {
    return durationMs;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return Math.max(0, parsedDateMs - nowMs);
  }

  return undefined;
}

function readHeadersFromError(
  errorOrHeaders: unknown,
): Record<string, string> | undefined {
  if (!errorOrHeaders || typeof errorOrHeaders !== 'object') {
    return undefined;
  }
  if (isHeadersInstance(errorOrHeaders)) {
    return extractSafeRateLimitHeaders(errorOrHeaders);
  }
  if ('headers' in errorOrHeaders) {
    const direct = extractSafeRateLimitHeaders(
      (errorOrHeaders as { headers?: unknown }).headers,
    );
    if (direct) return direct;
  }
  if ('response' in errorOrHeaders) {
    const resp: unknown = errorOrHeaders.response;
    if (typeof resp === 'object' && resp !== null && 'headers' in resp) {
      const nested = extractSafeRateLimitHeaders(resp.headers);
      if (nested) return nested;
    }
  }
  return extractSafeRateLimitHeaders(errorOrHeaders);
}

export interface ParsedRateLimitDelay {
  delayMs: number;
  source: string;
}

/**
 * Resolves a provider-directed retry delay from `retryAfterMs`, `Retry-After`,
 * `Retry-After-Ms`, or provider-specific rate-limit reset headers.
 */
export function parseRateLimitDelayMs(
  errorOrHeaders: unknown,
  provider?: string,
  nowMs: number = Date.now(),
  resetHeadersOverride?: readonly string[],
): ParsedRateLimitDelay | undefined {
  if (
    errorOrHeaders &&
    typeof errorOrHeaders === 'object' &&
    'retryAfterMs' in errorOrHeaders
  ) {
    const explicit = (errorOrHeaders as { retryAfterMs?: unknown })
      .retryAfterMs;
    if (
      typeof explicit === 'number' &&
      Number.isFinite(explicit) &&
      explicit >= 0
    ) {
      return { delayMs: Math.round(explicit), source: 'retryAfterMs' };
    }
  }

  const headers = readHeadersFromError(errorOrHeaders);
  if (!headers) {
    return undefined;
  }

  const retryAfterMsHeader = headers['retry-after-ms'];
  if (retryAfterMsHeader !== undefined) {
    const parsed = parsePureNumeric(retryAfterMsHeader);
    if (parsed !== undefined) {
      return { delayMs: Math.round(parsed), source: 'retry-after-ms' };
    }
  }

  const retryAfterHeader = headers['retry-after'];
  if (retryAfterHeader !== undefined) {
    const parsed = parseRetryAfterValueMs(retryAfterHeader, nowMs);
    if (parsed !== undefined) {
      return { delayMs: parsed, source: 'retry-after' };
    }
  }

  const policy = resolveRetryPolicy(provider);
  const candidateHeaders = resetHeadersOverride ?? [
    ...policy.rateLimitResetHeaders,
    ...ANTHROPIC_RESET_HEADERS,
  ];
  const seen = new Set<string>();
  let best: ParsedRateLimitDelay | undefined;

  for (const headerName of candidateHeaders) {
    const key = headerName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const parsed = parseRateLimitResetValueMs(headers[key], nowMs);
    if (parsed !== undefined && (!best || parsed > best.delayMs)) {
      best = { delayMs: parsed, source: key };
    }
  }

  return best;
}

/**
 * Computes the scheduled backoff delay for `attempt` (1-based retry index:
 * 1 => delay before 2nd attempt, 2 => delay before 3rd attempt, ...).
 */
export function computeScheduledDelayMs(
  attempt: number,
  policy: Pick<
    ResolvedRetryPolicy,
    'backoffScheduleMs' | 'initialDelayMs' | 'maxDelayMs' | 'jitterRatio'
  >,
): number {
  const index = Math.max(0, attempt - 1);
  let baseDelay: number;

  if (policy.initialDelayMs !== undefined) {
    baseDelay = Math.min(
      policy.maxDelayMs,
      Math.max(0, policy.initialDelayMs * 2 ** index),
    );
  } else {
    const schedule =
      policy.backoffScheduleMs.length > 0
        ? policy.backoffScheduleMs
        : DEFAULT_RETRY_BACKOFF_SCHEDULE_MS;
    const rawStep =
      index < schedule.length ? schedule[index] : policy.maxDelayMs;
    baseDelay = Math.min(policy.maxDelayMs, Math.max(0, rawStep));
  }

  if (policy.jitterRatio <= 0 || baseDelay <= 0) {
    return baseDelay;
  }

  const jitter = baseDelay * policy.jitterRatio * (Math.random() * 2 - 1);
  const withJitter = Math.max(0, baseDelay + jitter);
  return Math.min(policy.maxDelayMs, withJitter);
}

/**
 * Applies optional positive-only jitter to a provider-directed wait so we never
 * retry earlier than the provider's Retry-After / reset deadline.
 */
export function applyProviderDelayJitter(
  providerDelayMs: number,
  maxDelayMs: number,
  jitterRatio: number,
): number {
  const clampedBase = Math.max(0, providerDelayMs);
  if (jitterRatio <= 0 || clampedBase <= 0) {
    return Math.min(maxDelayMs, clampedBase);
  }
  const positiveRatio = Math.min(0.2, jitterRatio);
  const jitter = clampedBase * positiveRatio * Math.random();
  return Math.min(maxDelayMs, clampedBase + jitter);
}

/**
 * Categorizes a failure into a safe retry category for logs and structured errors.
 */
export function categorizeRetryFailure(error: unknown): RetryFailureCategory {
  if (error === 'Invalid content') {
    return 'invalid_content';
  }

  const status = getErrorStatus(error);
  if (status === 429) {
    return 'rate_limit';
  }
  if (status === 408 || status === 504) {
    return 'timeout';
  }
  if (status !== undefined && status >= 500 && status < 600) {
    return 'server_error';
  }

  if (error instanceof Error) {
    if (error.name === 'TimeoutError') {
      return 'timeout';
    }
    const lower = error.message.toLowerCase();
    if (lower.includes('invalid content')) {
      return 'invalid_content';
    }
    if (lower.includes('timeout') || lower.includes('timed out')) {
      return 'timeout';
    }
    if (lower.includes('429') || lower.includes('rate limit')) {
      return 'rate_limit';
    }
    if (
      lower.includes('fetch failed') ||
      lower.includes('incomplete json segment')
    ) {
      return 'network_error';
    }
  }

  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') {
      if (
        code === 'ETIMEDOUT' ||
        code === 'UND_ERR_HEADERS_TIMEOUT' ||
        code === 'UND_ERR_BODY_TIMEOUT' ||
        code === 'UND_ERR_CONNECT_TIMEOUT'
      ) {
        return 'timeout';
      }
      if (
        code.startsWith('E') ||
        code.startsWith('ERR_') ||
        code.startsWith('UND_ERR_')
      ) {
        return 'network_error';
      }
    }
  }

  return 'unknown';
}

const SENSITIVE_TEXT_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]'],
  [
    /\b(?:nvapi|sk|pk|xai|ghp|gho|ghu|ghs|glpat)-[A-Za-z0-9_-]{8,}\b/gi,
    '[REDACTED]',
  ],
  [/\bgsk_[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]'],
  [/\bfai_[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]'],
  [
    /([?&](?:api[_-]?key|key|token|access_token|secret|password|auth)=)[^&\s]+/gi,
    '$1[REDACTED]',
  ],
  [
    /((?:authorization|x-api-key|x-goog-api-key|proxy-authorization|cookie|set-cookie|api[_-]?key|token|secret)\s*[:=]\s*["']?)[^\s"',;]+/gi,
    '$1[REDACTED]',
  ],
];

/**
 * Removes credentials, API keys, auth headers, and query-string tokens from
 * arbitrary error text before logging or surfacing errors.
 */
export function redactSensitiveErrorText(text: string): string {
  let sanitized = text;
  for (const [pattern, replacement] of SENSITIVE_TEXT_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized;
}

export function formatSafeErrorReason(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message || error.name
      : typeof error === 'string'
        ? error
        : 'Unknown error';
  return redactSensitiveErrorText(raw);
}

export interface RetryLogContext {
  provider: string;
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  category: RetryFailureCategory;
  reason: string;
  status?: number;
  delaySource?: string;
}

export function formatRetryLogMessage(ctx: RetryLogContext): string {
  const statusPart = ctx.status !== undefined ? ` status=${ctx.status}` : '';
  const sourcePart = ctx.delaySource ? ` source=${ctx.delaySource}` : '';
  return (
    `Retry scheduled: provider=${ctx.provider} attempt=${ctx.attempt}/${ctx.maxAttempts} ` +
    `delayMs=${Math.round(ctx.delayMs)} category=${ctx.category}${statusPart}${sourcePart} ` +
    `reason=${redactSensitiveErrorText(ctx.reason)}`
  );
}

/**
 * Structured error returned when the retry budget is exhausted for a transient failure.
 */
export class RetryExhaustedError extends Error {
  readonly provider: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly category: RetryFailureCategory;
  readonly reason: string;
  readonly status?: number;

  constructor(options: {
    provider: string;
    attempts: number;
    maxAttempts: number;
    category: RetryFailureCategory;
    reason: string;
    status?: number;
    cause?: unknown;
  }) {
    const safeReason = redactSensitiveErrorText(options.reason);
    super(
      `Retry budget exhausted for provider "${options.provider}" after ${options.attempts} attempt(s) [${options.category}]: ${safeReason}`,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'RetryExhaustedError';
    this.provider = options.provider;
    this.attempts = options.attempts;
    this.maxAttempts = options.maxAttempts;
    this.category = options.category;
    this.reason = safeReason;
    this.status = options.status;
  }
}

interface ProviderRuntimeState {
  activeCount: number;
  waitQueue: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    cleanup: () => void;
  }>;
  cooldownUntilMs: number;
  consecutiveFailures: number;
}

/**
 * Coordinates bounded concurrency and rate-limit cooldown state per provider
 * to prevent retry storms across concurrent callers.
 */
export class RetryCoordinator {
  private readonly providers = new Map<string, ProviderRuntimeState>();

  private getState(provider: string): ProviderRuntimeState {
    const key = normalizeProviderKey(provider);
    let state = this.providers.get(key);
    if (!state) {
      state = {
        activeCount: 0,
        waitQueue: [],
        cooldownUntilMs: 0,
        consecutiveFailures: 0,
      };
      this.providers.set(key, state);
    }
    return state;
  }

  /**
   * Acquires a concurrency slot for `provider`. Returns a release callback.
   */
  async acquireSlot(
    provider: string,
    maxConcurrent: number,
    signal?: AbortSignal,
  ): Promise<() => void> {
    if (signal?.aborted) {
      throw createAbortError();
    }

    if (maxConcurrent <= 0 || !Number.isFinite(maxConcurrent)) {
      return () => {};
    }

    const state = this.getState(provider);
    if (state.activeCount < maxConcurrent) {
      state.activeCount += 1;
      return this.createReleaser(state);
    }

    await new Promise<void>((resolve, reject) => {
      const entry: ProviderRuntimeState['waitQueue'][number] = {
        resolve: () => {
          entry.cleanup();
          resolve();
        },
        reject: (err: Error) => {
          entry.cleanup();
          reject(err);
        },
        cleanup: () => {
          signal?.removeEventListener('abort', onAbort);
        },
      };

      const onAbort = () => {
        const idx = state.waitQueue.indexOf(entry);
        if (idx !== -1) {
          state.waitQueue.splice(idx, 1);
        }
        entry.reject(createAbortError());
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      state.waitQueue.push(entry);
    });

    state.activeCount += 1;
    return this.createReleaser(state);
  }

  private createReleaser(state: ProviderRuntimeState): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.activeCount = Math.max(0, state.activeCount - 1);
      const next = state.waitQueue.shift();
      if (next) {
        next.resolve();
      }
    };
  }

  recordRateLimitCooldown(
    provider: string,
    delayMs: number,
    nowMs: number = Date.now(),
  ): void {
    const state = this.getState(provider);
    state.consecutiveFailures += 1;
    const until = nowMs + Math.max(0, delayMs);
    if (until > state.cooldownUntilMs) {
      state.cooldownUntilMs = until;
    }
  }

  recordFailure(provider: string): void {
    const state = this.getState(provider);
    state.consecutiveFailures += 1;
  }

  getCooldownRemainingMs(provider: string, nowMs: number = Date.now()): number {
    const state = this.providers.get(normalizeProviderKey(provider));
    if (!state) return 0;
    return Math.max(0, state.cooldownUntilMs - nowMs);
  }

  getConsecutiveFailures(provider: string): number {
    return (
      this.providers.get(normalizeProviderKey(provider))?.consecutiveFailures ??
      0
    );
  }

  getActiveCount(provider: string): number {
    return this.providers.get(normalizeProviderKey(provider))?.activeCount ?? 0;
  }

  /** Resets consecutive retry and cooldown state after a successful request. */
  recordSuccess(provider: string): void {
    const state = this.providers.get(normalizeProviderKey(provider));
    if (!state) return;
    state.consecutiveFailures = 0;
    state.cooldownUntilMs = 0;
  }

  reset(): void {
    this.providers.clear();
  }
}

export const defaultRetryCoordinator = new RetryCoordinator();

export function createRetryCoordinator(): RetryCoordinator {
  return new RetryCoordinator();
}

export interface ConfigRetryContext {
  provider?: string;
  providerPolicy?: ProviderRetryPolicyConfig;
}

interface ConfigLikeForRetry {
  getProvider?: () => string | undefined;
  getProviderConfig?: () => unknown;
  getContentGeneratorConfig?: () =>
    | {
        provider?: string;
        providerConfig?: {
          id?: string;
          protocol?: string;
          retryPolicy?: ProviderRetryPolicyConfig;
        };
      }
    | undefined;
}

/**
 * Extracts normalized provider identifier and provider-level retry policy
 * overrides from a Config-like object (tolerating partial test mocks).
 */
export function getConfigRetryContext(
  config: ConfigLikeForRetry | undefined,
): ConfigRetryContext {
  if (!config) {
    return {};
  }
  const cgConfig = config.getContentGeneratorConfig?.();
  const saved = config.getProviderConfig?.();
  const savedObj =
    typeof saved === 'object' && saved !== null
      ? (saved as {
          id?: string;
          protocol?: string;
          retryPolicy?: ProviderRetryPolicyConfig;
        })
      : undefined;

  const providerConfig = cgConfig?.providerConfig ?? savedObj;
  const provider =
    cgConfig?.provider ?? config.getProvider?.() ?? providerConfig?.id;
  const protocolDefaults = providerConfig?.protocol
    ? DEFAULT_PROVIDER_RETRY_POLICIES[providerConfig.protocol]
    : undefined;
  const providerPolicy =
    protocolDefaults || providerConfig?.retryPolicy
      ? {
          ...protocolDefaults,
          ...providerConfig?.retryPolicy,
        }
      : undefined;

  return {
    ...(provider ? { provider } : {}),
    ...(providerPolicy ? { providerPolicy } : {}),
  };
}
