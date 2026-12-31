import { describe, it, expect } from 'vitest';
import {
  classifyRetryError,
  isTransientRetryError,
  isTerminalRetryError,
} from './retryErrorClassification.js';

describe('classifyRetryError', () => {
  it('classifies credential rejections as auth', () => {
    expect(classifyRetryError({ status: 401 })).toBe('auth');
    expect(classifyRetryError({ statusCode: 403, message: 'Forbidden' })).toBe(
      'auth',
    );
  });

  it('finds auth status through nested causes and JSON payloads', () => {
    const error = {
      message: 'request failed',
      cause: { responseBody: '{"status":401,"message":"bad token"}' },
    };
    expect(classifyRetryError(error)).toBe('auth');
  });

  it('classifies overflow messages with invalid-request statuses', () => {
    expect(
      classifyRetryError({ status: 400, message: 'context length exceeded' }),
    ).toBe('context_window_exceeded');
    expect(
      classifyRetryError({
        status: 413,
        message: 'Too many tokens in prompt. Reduce the length of the messages',
      }),
    ).toBe('context_window_exceeded');
    expect(classifyRetryError({ code: 'context_length_exceeded' })).toBe(
      'context_window_exceeded',
    );
  });

  it('does not mistake rate limits for context overflow', () => {
    expect(
      classifyRetryError({
        status: 429,
        message: 'context length exceeded: tokens per minute rate limit',
      }),
    ).toBe('transient');
    expect(
      classifyRetryError({ message: 'rate limit reached for requests' }),
    ).toBe('transient');
  });

  it('honors an explicit retryable === false flag over transient status', () => {
    expect(
      classifyRetryError({ status: 429, retryable: false, message: 'limit' }),
    ).toBe('non_retryable');
    // Nested structured error objects (e.g. { error: { retryable: false } }).
    expect(
      classifyRetryError({
        status: 503,
        cause: { retryable: false },
        message: 'service unavailable',
      }),
    ).toBe('non_retryable');
    // retryable: true / absent keeps normal status-based behavior.
    expect(classifyRetryError({ status: 429, retryable: true })).toBe(
      'transient',
    );
    expect(classifyRetryError({ status: 503 })).toBe('transient');
  });

  it('classifies upstream shared-pool rate limits as non-retryable', () => {
    // Flattened ApiError message after the generator surfaces metadata.raw.
    expect(
      classifyRetryError({
        status: 429,
        message:
          'OpenRouter stream error 429: Provider returned error: ' +
          'prime-intellect/intellect-4:free is temporarily rate-limited upstream.',
      }),
    ).toBe('non_retryable');
    // Raw gateway payload shape: cause nested under error.metadata.raw.
    expect(
      classifyRetryError({
        error: {
          message: 'Provider returned error',
          code: 429,
          metadata: {
            raw: 'some/model:free is temporarily rate-limited upstream. Please retry shortly.',
            provider_error_code: 'rate_limited',
            limit_source: 'upstream_provider_shared_pool',
          },
        },
      }),
    ).toBe('non_retryable');
  });

  it('does not let an echoed overflow string turn a 5xx into a client error', () => {
    expect(
      classifyRetryError({
        status: 503,
        message: 'upstream said context length exceeded',
      }),
    ).toBe('transient');
  });

  it('classifies transient statuses and network codes', () => {
    for (const status of [408, 409, 425, 429, 499, 500, 503, 529]) {
      expect(classifyRetryError({ status })).toBe('transient');
    }
    expect(classifyRetryError({ code: 'ECONNRESET' })).toBe('transient');
    expect(
      classifyRetryError({ code: 'ERR_SSL_SSLV3_ALERT_BAD_RECORD_MAC' }),
    ).toBe('transient');
    expect(classifyRetryError(new Error('fetch failed'))).toBe('transient');
    expect(classifyRetryError({ message: 'Provider returned error' })).toBe(
      'transient',
    );
  });

  it('classifies other client errors and blocked codes as non-retryable', () => {
    expect(classifyRetryError({ status: 400, message: 'Bad request' })).toBe(
      'non_retryable',
    );
    expect(
      classifyRetryError({ status: 422, message: 'invalid tool schema' }),
    ).toBe('non_retryable');
    expect(classifyRetryError({ code: 'CERT_HAS_EXPIRED' })).toBe(
      'non_retryable',
    );
    expect(classifyRetryError('something unexpected')).toBe('non_retryable');
  });

  it('is pure: stable across calls, does not mutate input, tolerates cycles', () => {
    const error: Record<string, unknown> = {
      status: 503,
      messages: ['service unavailable'],
    };
    error['self'] = error;
    const before = JSON.stringify({ status: error['status'] });

    expect(classifyRetryError(error)).toBe(classifyRetryError(error));
    expect(JSON.stringify({ status: error['status'] })).toBe(before);
    expect(isTransientRetryError(error)).toBe(true);
    expect(isTerminalRetryError(error)).toBe(false);
    expect(
      isTerminalRetryError({ status: 400, message: 'context window' }),
    ).toBe(true);
  });
});
