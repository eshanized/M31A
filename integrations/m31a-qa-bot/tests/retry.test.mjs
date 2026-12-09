import { describe, it, expect, vi } from 'vitest';
import { withRetry, isRetryableError } from '../src/lib/retry.js';

const noSleep = async () => {};

describe('isRetryableError', () => {
  it('classifies transient network errors as retryable', () => {
    expect(
      isRetryableError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })),
    ).toBe(true);
    expect(
      isRetryableError(
        new Error('write ETIMEDOUT', { cause: { code: 'ECONNRESET' } }),
      ),
    ).toBe(true);
    expect(isRetryableError(new Error('socket hang up'))).toBe(true);
    expect(isRetryableError(new Error('other side closed'))).toBe(true);
    expect(isRetryableError(new Error('getaddrinfo EAI_AGAIN'))).toBe(true);
  });

  it('classifies 5xx and 429 as retryable, other 4xx as not', () => {
    expect(
      isRetryableError(Object.assign(new Error('x'), { status: 503 })),
    ).toBe(true);
    expect(
      isRetryableError(Object.assign(new Error('x'), { status: 429 })),
    ).toBe(true);
    expect(
      isRetryableError(Object.assign(new Error('x'), { status: 400 })),
    ).toBe(false);
    expect(
      isRetryableError(Object.assign(new Error('x'), { status: 401 })),
    ).toBe(false);
    expect(isRetryableError(new Error('plain assertion failure'))).toBe(false);
    expect(isRetryableError(undefined)).toBe(false);
  });
});

describe('withRetry', () => {
  it('succeeds after transient failures', async () => {
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 3) {
        throw Object.assign(new Error('write ETIMEDOUT'), {
          code: 'ETIMEDOUT',
        });
      }
      return 'ok';
    });
    await expect(withRetry(fn, { sleep: noSleep })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('throws non-retryable errors immediately', async () => {
    const fn = vi.fn(async () => {
      throw Object.assign(new Error('bad request'), { status: 400 });
    });
    await expect(withRetry(fn, { sleep: noSleep })).rejects.toThrow(
      'bad request',
    );
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('exhausts the attempt budget and throws the last error', async () => {
    const fn = vi.fn(async () => {
      throw Object.assign(new Error('still down'), { code: 'ECONNRESET' });
    });
    await expect(
      withRetry(fn, { sleep: noSleep, attempts: 3 }),
    ).rejects.toThrow('still down');
    expect(fn).toHaveBeenCalledTimes(3);
  });
});
