import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiError } from '@m31a/genai';
import {
  retryWithBackoff,
  RetryExhaustedError,
  DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_RETRY_BACKOFF_SCHEDULE_MS,
  DEFAULT_MAX_RETRY_DELAY_MS,
  createRetryCoordinator,
  parseRateLimitDelayMs,
  extractSafeRateLimitHeaders,
  redactSensitiveErrorText,
  resolveRetryPolicy,
  getConfigRetryContext,
  computeScheduledDelayMs,
} from './retry.js';
import { debugLogger } from './debugLogger.js';

describe('Centralized Rate-Limit-Aware Retry Policy (Issue #133)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T00:00:00.000Z'));
    vi.spyOn(debugLogger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('defaults to 10 retries (11 total attempts) and exact progressive capped schedule [10s, 30s, 60s, 120s, 240s, 300s...]', async () => {
    expect(DEFAULT_MAX_RETRIES).toBe(10);
    expect(DEFAULT_MAX_ATTEMPTS).toBe(11);
    expect(DEFAULT_RETRY_BACKOFF_SCHEDULE_MS).toEqual([
      10_000, 30_000, 60_000, 120_000, 240_000,
    ]);
    expect(DEFAULT_MAX_RETRY_DELAY_MS).toBe(300_000);

    const delays: number[] = [];
    const fn = vi
      .fn()
      .mockRejectedValue(
        new ApiError({ message: 'Rate limited', status: 429 }),
      );
    const coordinator = createRetryCoordinator();

    const promise = retryWithBackoff(fn, {
      provider: 'nvidia-nim',
      jitterRatio: 0,
      coordinator,
      onRetry: (_attempt, _err, delayMs) => {
        delays.push(delayMs);
      },
    });

    await Promise.all([
      expect(promise).rejects.toThrow(RetryExhaustedError),
      vi.runAllTimersAsync(),
    ]);

    expect(fn).toHaveBeenCalledTimes(11);
    expect(delays).toEqual([
      10_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000,
      300_000, 300_000,
    ]);
  });

  it('never exceeds maxDelayMs after jitter on the initialDelayMs path', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999999);
    const policy = resolveRetryPolicy('nvidia-nim', {
      initialDelayMs: 1000,
      maxDelayMs: 2000,
      jitterRatio: 0.2,
    });
    expect(computeScheduledDelayMs(2, policy)).toBeLessThanOrEqual(2000);
  });

  it('waits 10s before attempt 2 and 30s before attempt 3 when jitter is neutral', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const delays: number[] = [];
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls <= 2) {
        throw new ApiError({ message: 'Too Many Requests', status: 429 });
      }
      return 'ok';
    });

    const promise = retryWithBackoff(fn, {
      provider: 'nvidia-nim',
      coordinator: createRetryCoordinator(),
      onRetry: (_attempt, _err, delayMs) => delays.push(delayMs),
    });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledTimes(3);

    await expect(promise).resolves.toBe('ok');
    expect(delays).toEqual([10_000, 30_000]);
  });

  it('respects valid Retry-After numeric seconds and HTTP-date headers over default schedule', async () => {
    const delays: number[] = [];
    // Account for the 2s wait on attempt 1 so attempt 2 observes 45s remaining.
    const targetDate = new Date(Date.now() + 47_000).toUTCString();
    const fn = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({
          message: 'Rate limited 1',
          status: 429,
          headers: { 'retry-after': '2' },
        }),
      )
      .mockRejectedValueOnce(
        new ApiError({
          message: 'Rate limited 2',
          status: 429,
          headers: { 'retry-after': targetDate },
        }),
      )
      .mockRejectedValueOnce(
        new ApiError({
          message: 'Rate limited 3 (invalid header falls back)',
          status: 429,
          headers: { 'retry-after': 'not-a-valid-date' },
        }),
      )
      .mockResolvedValueOnce('ok');

    const promise = retryWithBackoff(fn, {
      provider: 'openai-chat',
      jitterRatio: 0,
      coordinator: createRetryCoordinator(),
      onRetry: (_attempt, _err, delayMs) => delays.push(delayMs),
    });

    await vi.runAllTimersAsync();
    await expect(promise).resolves.toBe('ok');

    expect(delays).toEqual([2_000, 45_000, 60_000]);
  });

  it('parses provider-specific rate-limit reset headers for Anthropic and OpenAI/NIM', () => {
    const now = new Date('2026-12-04T00:00:00.000Z').getTime();

    const anthropic = parseRateLimitDelayMs(
      new ApiError({
        message: 'Overloaded',
        status: 429,
        headers: {
          'anthropic-ratelimit-requests-reset': '2026-12-04T00:00:25.000Z',
          'anthropic-ratelimit-tokens-reset': '2026-12-04T00:01:10.000Z',
        },
      }),
      'anthropic',
      now,
    );
    expect(anthropic).toEqual({
      delayMs: 70_000,
      source: 'anthropic-ratelimit-tokens-reset',
    });

    const openai = parseRateLimitDelayMs(
      new ApiError({
        message: 'TPM limit',
        status: 429,
        headers: {
          'x-ratelimit-reset-requests': '1s',
          'x-ratelimit-reset-tokens': '1m15s',
        },
      }),
      'openai-responses',
      now,
    );
    expect(openai).toEqual({
      delayMs: 75_000,
      source: 'x-ratelimit-reset-tokens',
    });

    const epochReset = parseRateLimitDelayMs(
      {
        status: 429,
        headers: {
          'x-ratelimit-reset': String(Math.floor(now / 1000) + 18),
        },
      },
      'nvidia-nim',
      now,
    );
    expect(epochReset).toEqual({
      delayMs: 18_000,
      source: 'x-ratelimit-reset',
    });
  });

  it.each([400, 401, 403, 404, 422, 501, 505])(
    'does not retry permanent HTTP status %d',
    async (status) => {
      const err = new ApiError({ message: `HTTP ${status}`, status });
      const fn = vi.fn().mockRejectedValue(err);

      await expect(
        retryWithBackoff(fn, {
          provider: 'nvidia-nim',
          coordinator: createRetryCoordinator(),
        }),
      ).rejects.toMatchObject({ message: `HTTP ${status}` });
      expect(fn).toHaveBeenCalledTimes(1);
    },
  );

  it.each([408, 429, 500, 502, 503, 504])(
    'retries transient HTTP status %d',
    async (status) => {
      const fn = vi
        .fn()
        .mockRejectedValueOnce(
          new ApiError({ message: `HTTP ${status}`, status }),
        )
        .mockResolvedValueOnce('recovered');

      const promise = retryWithBackoff(fn, {
        provider: 'nvidia-nim',
        jitterRatio: 0,
        coordinator: createRetryCoordinator(),
      });

      await vi.runAllTimersAsync();
      await expect(promise).resolves.toBe('recovered');
      expect(fn).toHaveBeenCalledTimes(2);
    },
  );

  it('retries TimeoutError and Anthropic 529 overloaded responses', async () => {
    const timeoutErr = new DOMException('Request timed out', 'TimeoutError');
    const overloadedErr = new ApiError({ message: 'Overloaded', status: 529 });
    const fn = vi
      .fn()
      .mockRejectedValueOnce(timeoutErr)
      .mockRejectedValueOnce(overloadedErr)
      .mockResolvedValueOnce('ok');

    const promise = retryWithBackoff(fn, {
      provider: 'anthropic',
      jitterRatio: 0,
      coordinator: createRetryCoordinator(),
    });

    await vi.runAllTimersAsync();
    await expect(promise).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('preserves safety for non-idempotent operations by skipping ambiguous 5xx/timeout retries', async () => {
    const err500 = new ApiError({ message: 'Internal Error', status: 500 });
    const fn500 = vi.fn().mockRejectedValue(err500);

    await expect(
      retryWithBackoff(fn500, {
        provider: 'openai-chat',
        idempotent: false,
        coordinator: createRetryCoordinator(),
      }),
    ).rejects.toBe(err500);
    expect(fn500).toHaveBeenCalledTimes(1);

    // Pre-connect or explicit 429 rate-limit rejections remain safely retryable.
    const fn429 = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({ message: 'Rate limited', status: 429 }),
      )
      .mockResolvedValueOnce('ok');

    const p429 = retryWithBackoff(fn429, {
      provider: 'openai-chat',
      idempotent: false,
      jitterRatio: 0,
      coordinator: createRetryCoordinator(),
    });
    await vi.runAllTimersAsync();
    await expect(p429).resolves.toBe('ok');
    expect(fn429).toHaveBeenCalledTimes(2);
  });

  it('interrupts pending backoff wait promptly on cancellation', async () => {
    const controller = new AbortController();
    const fn = vi
      .fn()
      .mockRejectedValue(new ApiError({ message: 'Rate limit', status: 429 }));

    const promise = retryWithBackoff(fn, {
      provider: 'nvidia-nim',
      jitterRatio: 0,
      signal: controller.signal,
      coordinator: createRetryCoordinator(),
    });

    await vi.advanceTimersByTimeAsync(2_000);
    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('logs retry attempts with provider, attempt, delay, and category without leaking secrets', async () => {
    const warnSpy = vi.mocked(debugLogger.warn);
    const fn = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({
          message:
            'Auth failed upstream Bearer super-secret-token nvapi-1234567890abcdef x-api-key=sk-ant-secretvalue123 https://api.example.com?api_key=mysecretkey',
          status: 429,
          headers: {
            'retry-after': '5',
          },
        }),
      )
      .mockRejectedValueOnce(
        new ApiError({
          message:
            'Authorization: Bearer topsecret123 sk-proj-abcdefghij123456',
          status: 503,
        }),
      );

    const promise = retryWithBackoff(fn, {
      provider: 'anthropic',
      maxRetries: 1,
      jitterRatio: 0,
      coordinator: createRetryCoordinator(),
    });

    const caughtPromise = promise.catch((err) => err);
    await vi.runAllTimersAsync();
    const caught = await caughtPromise;

    expect(caught).toBeInstanceOf(RetryExhaustedError);
    const exhausted = caught as RetryExhaustedError;
    expect(exhausted.provider).toBe('anthropic');
    expect(exhausted.attempts).toBe(2);
    expect(exhausted.maxAttempts).toBe(2);
    expect(exhausted.category).toBe('server_error');
    expect(exhausted.status).toBe(503);
    expect(exhausted.message).not.toContain('topsecret123');
    expect(exhausted.message).not.toContain('sk-proj-abcdefghij123456');

    const logOutput = warnSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logOutput).toContain('provider=anthropic');
    expect(logOutput).toContain('attempt=1/2');
    expect(logOutput).toContain('delayMs=5000');
    expect(logOutput).toContain('category=rate_limit');
    expect(logOutput).not.toContain('super-secret-token');
    expect(logOutput).not.toContain('nvapi-1234567890abcdef');
    expect(logOutput).not.toContain('sk-ant-secretvalue123');
    expect(logOutput).not.toContain('mysecretkey');
    expect(logOutput).not.toContain('topsecret123');
    expect(logOutput).not.toContain('sk-proj-abcdefghij123456');
  });

  it('extracts only rate-limit headers and strips auth/cookie headers', () => {
    const headers = new Headers({
      Authorization: 'Bearer secret-jwt',
      'x-api-key': 'secret-key',
      'Set-Cookie': 'session=secret',
      'Retry-After': '12',
      'X-RateLimit-Limit': '100',
      'X-RateLimit-Remaining': '95',
      'X-RateLimit-Reset': '30',
    });

    expect(extractSafeRateLimitHeaders(headers)).toEqual({
      'retry-after': '12',
      'x-ratelimit-limit': '100',
      'x-ratelimit-remaining': '95',
      'x-ratelimit-reset': '30',
    });

    expect(
      redactSensitiveErrorText(
        'Bearer abc.def.ghi nvapi-abcdef12345678 x-goog-api-key:AIzaSyABCDEF1234567890abcd',
      ),
    ).not.toMatch(/abc\.def\.ghi|nvapi-abcdef|AIzaSy/);
  });

  it('resets retry state after a successful request and bounds concurrent retries', async () => {
    const coordinator = createRetryCoordinator();

    // First call fails once then succeeds -> failure count must reset to 0.
    const flakey = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({
          message: 'Rate limited',
          status: 429,
          headers: { 'retry-after': '5' },
        }),
      )
      .mockResolvedValueOnce('done');

    const flakeyPromise = retryWithBackoff(flakey, {
      provider: 'nvidia-nim',
      jitterRatio: 0,
      coordinator,
    });

    await vi.advanceTimersByTimeAsync(1);
    expect(coordinator.getConsecutiveFailures('nvidia-nim')).toBe(1);
    expect(coordinator.getCooldownRemainingMs('nvidia-nim')).toBeGreaterThan(0);

    await vi.runAllTimersAsync();
    await expect(flakeyPromise).resolves.toBe('done');
    expect(coordinator.getConsecutiveFailures('nvidia-nim')).toBe(0);
    expect(coordinator.getCooldownRemainingMs('nvidia-nim')).toBe(0);

    // Bounded concurrency: maxConcurrentRequests=2 caps in-flight executions to 2.
    let inFlight = 0;
    let maxObserved = 0;
    const resolvers: Array<() => void> = [];
    const slowCall = () =>
      new Promise<string>((resolve) => {
        inFlight += 1;
        maxObserved = Math.max(maxObserved, inFlight);
        resolvers.push(() => {
          inFlight -= 1;
          resolve('ok');
        });
      });

    const p1 = retryWithBackoff(slowCall, {
      provider: 'nvidia-nim',
      maxConcurrentRequests: 2,
      coordinator,
    });
    const p2 = retryWithBackoff(slowCall, {
      provider: 'nvidia-nim',
      maxConcurrentRequests: 2,
      coordinator,
    });
    const p3 = retryWithBackoff(slowCall, {
      provider: 'nvidia-nim',
      maxConcurrentRequests: 2,
      coordinator,
    });

    await Promise.resolve();
    expect(maxObserved).toBe(2);
    expect(resolvers).toHaveLength(2);

    resolvers.shift()!();
    for (let i = 0; i < 5 && resolvers.length < 2; i++) {
      await Promise.resolve();
    }
    expect(resolvers).toHaveLength(2);

    resolvers.shift()!();
    resolvers.shift()!();
    await expect(Promise.all([p1, p2, p3])).resolves.toEqual([
      'ok',
      'ok',
      'ok',
    ]);
  });

  it('merges protocol defaults and custom provider retryPolicy overrides', () => {
    const resolved = resolveRetryPolicy('anthropic', {
      maxRetries: 4,
      maxDelayMs: 60_000,
    });
    expect(resolved.maxRetries).toBe(4);
    expect(resolved.maxAttempts).toBe(5);
    expect(resolved.maxDelayMs).toBe(60_000);
    expect(resolved.extraRetryableStatuses.has(529)).toBe(true);

    const ctx = getConfigRetryContext({
      getContentGeneratorConfig: () => ({
        provider: 'my-claude',
        providerConfig: {
          id: 'my-claude',
          protocol: 'anthropic',
          retryPolicy: { maxRetries: 6 },
        },
      }),
    });
    expect(ctx.provider).toBe('my-claude');
    expect(ctx.providerPolicy?.maxRetries).toBe(6);
    expect(ctx.providerPolicy?.extraRetryableStatuses).toEqual([529]);
  });
});
