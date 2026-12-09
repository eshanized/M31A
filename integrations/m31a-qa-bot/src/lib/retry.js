/**
 * Bounded retry for transient network failures.
 *
 * The previous bot died on single-attempt socket errors
 * (`write ETIMEDOUT`, `other side closed`) while minting a GitHub App
 * installation token from a serverless function. Every network call in
 * this bot goes through {@link withRetry} so one transient socket
 * failure can no longer abort a whole review.
 */

const RETRYABLE_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EPIPE',
]);

const RETRYABLE_MESSAGES = [
  'socket hang up',
  'other side closed',
  'timed out',
  'timeout',
  'network',
  'etimedout',
  'econnreset',
  'econnrefused',
  'eai_again',
  'enetunreach',
  'epipe',
];

/**
 * Whether an error looks like a transient network/5xx failure that is
 * worth retrying (bounded), as opposed to a deterministic 4xx.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isRetryableError(error) {
  if (!error || typeof error !== 'object') return false;
  const status = error.status ?? error.statusCode;
  if (typeof status === 'number') {
    return status === 429 || status >= 500;
  }
  const code = error.code ?? error.cause?.code;
  if (typeof code === 'string' && RETRYABLE_CODES.has(code)) return true;
  const message = String(
    error.message ?? error.cause?.message ?? '',
  ).toLowerCase();
  if (RETRYABLE_CODES.has(String(code ?? ''))) return true;
  return RETRYABLE_MESSAGES.some((fragment) => message.includes(fragment));
}

export const defaultSleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fn` until it succeeds, throws a non-retryable error, or the
 * attempt budget is exhausted. Backoff is exponential with jitter;
 * `sleep` is injectable for tests.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ attempts?: number, baseDelayMs?: number, sleep?: (ms: number) => Promise<void>, shouldRetry?: (error: unknown) => boolean, onRetry?: (error: unknown, attempt: number) => void }} [options]
 * @returns {Promise<T>}
 */
export async function withRetry(fn, options = {}) {
  const attempts = options.attempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 250;
  const sleep = options.sleep ?? defaultSleep;
  const shouldRetry = options.shouldRetry ?? isRetryableError;

  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !shouldRetry(error)) {
        throw error;
      }
      options.onRetry?.(error, attempt);
      const jitter = Math.floor(Math.random() * 100);
      await sleep(baseDelayMs * 2 ** (attempt - 1) + jitter);
    }
  }
  throw lastError;
}
