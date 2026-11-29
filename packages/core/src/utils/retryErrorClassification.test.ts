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
