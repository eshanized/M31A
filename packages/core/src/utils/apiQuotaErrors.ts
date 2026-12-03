import {
  parseStructuredApiError,
  type ErrorInfo,
  type StructuredApiError,
  type QuotaFailure,
  type RetryInfo,
  type StructuredApiErrorDetail,
} from './apiErrors.js';
import { getErrorStatus, ModelNotFoundError } from './httpErrors.js';

function isQuotaFailure(d: StructuredApiErrorDetail): d is QuotaFailure {
  return 'violations' in d && Array.isArray(d.violations);
}

function isErrorInfo(d: StructuredApiErrorDetail): d is ErrorInfo {
  return 'reason' in d && typeof d.reason === 'string';
}

function isRetryInfo(d: StructuredApiErrorDetail): d is RetryInfo {
  return 'retryDelay' in d && typeof d.retryDelay === 'string';
}

/**
 * A non-retryable error indicating a hard quota limit has been reached (e.g., daily limit).
 */
export class TerminalQuotaError extends Error {
  retryDelayMs?: number;
  reason?: string;
  status?: number;

  constructor(
    message: string,
    override readonly cause?: StructuredApiError,
    retryDelaySeconds?: number,
    reason?: string,
  ) {
    super(message);
    this.name = 'TerminalQuotaError';
    this.status = cause?.code;
    this.retryDelayMs = retryDelaySeconds
      ? retryDelaySeconds * 1000
      : undefined;
    this.reason = reason;
  }
}

/**
 * A retryable error indicating a temporary quota issue (e.g., per-minute limit).
 */
export class RetryableQuotaError extends Error {
  retryDelayMs?: number;
  status?: number;

  constructor(
    message: string,
    override readonly cause?: StructuredApiError,
    retryDelaySeconds?: number,
  ) {
    super(message);
    this.name = 'RetryableQuotaError';
    this.status = cause?.code;
    this.retryDelayMs = retryDelaySeconds
      ? retryDelaySeconds * 1000
      : undefined;
  }
}

/**
 * Parses a duration string (e.g., "34.074824224s", "60s", "900ms") and returns the time in seconds.
 * @param duration The duration string to parse.
 * @returns The duration in seconds, or null if parsing fails.
 */
function parseDurationInSeconds(duration: string): number | null {
  if (duration.endsWith('ms')) {
    const milliseconds = parseFloat(duration.slice(0, -2));
    return isNaN(milliseconds) ? null : milliseconds / 1000;
  }
  if (duration.endsWith('s')) {
    const seconds = parseFloat(duration.slice(0, -1));
    return isNaN(seconds) ? null : seconds;
  }
  return null;
}

/**
 * Maximum retry delay (in seconds) before a retryable error is treated as terminal.
 * If the server suggests waiting longer than this, the user is effectively locked out,
 * so we trigger the fallback/credits flow instead of silently waiting.
 */
const MAX_RETRYABLE_DELAY_SECONDS = 300; // 5 minutes

/**
 * Analyzes a caught error and classifies it as a specific error type if applicable.
 *
 * Classification logic:
 * - 404 errors are classified as `ModelNotFoundError`.
 * - 429 or 499 errors are classified as either `TerminalQuotaError` or `RetryableQuotaError`:
 *   - If the error indicates a daily limit (in QuotaFailure), it's a `TerminalQuotaError`.
 *   - If the error has a retry delay, it's a `RetryableQuotaError`.
 *   - If the error indicates a per-minute limit, it's a `RetryableQuotaError`.
 *   - If the error message contains the phrase "Please retry in X[s|ms]", it's a `RetryableQuotaError`.
 *   - A project spending cap (monthly or otherwise) is a `TerminalQuotaError`, even when `details` is empty.
 * - 503 errors are classified as `RetryableQuotaError`.
 *
 * @param error The error to classify.
 * @returns A classified error or the original `unknown` error.
 */
export function classifyStructuredApiError(error: unknown): unknown {
  if (
    error instanceof TerminalQuotaError ||
    error instanceof RetryableQuotaError ||
    (typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      (error.name === 'TerminalQuotaError' ||
        error.name === 'RetryableQuotaError'))
  ) {
    return error;
  }

  const apiError = parseStructuredApiError(error);
  const status = apiError?.code ?? getErrorStatus(error);
  const errorMessage = apiError?.message || extractErrorMessage(error);

  if (status === 404) {
    const message = errorMessage.trim() || 'Model not found';
    return new ModelNotFoundError(message, status);
  }

  // Universal limit: 0 check (moved outside and before the fallback block)
  const lowerMessage = errorMessage.toLowerCase();
  if (
    (status === 429 || status === 499 || status === 503) &&
    /limit:\s*0(?!\d|\.\d)/.test(lowerMessage)
  ) {
    const cause = apiError ?? {
      code: status ?? 429,
      message: errorMessage,
      details: [],
    };
    return new TerminalQuotaError(errorMessage, cause);
  }

  // A spending cap is an account limit, not transient capacity. Empty `details`
  // used to fall through to RetryableQuotaError and loop as "high demand".
  if (
    (status === 400 || status === 429 || status === 499) &&
    isSpendingCapMessage(errorMessage)
  ) {
    const cause = apiError ?? {
      code: status,
      message: errorMessage,
      details: [],
    };
    return new TerminalQuotaError(errorMessage, cause);
  }

  if (
    !apiError ||
    (apiError.code !== 429 && apiError.code !== 499 && apiError.code !== 503) ||
    apiError.details.length === 0
  ) {
    // Fallback: try to parse the error message for a retry delay
    const match = errorMessage.match(/Please retry in ([0-9.]+(?:ms|s))/);
    if (match?.[1]) {
      const retryDelaySeconds = parseDurationInSeconds(match[1]);
      if (retryDelaySeconds !== null) {
        const cause = apiError ?? {
          code: status ?? 429,
          message: errorMessage,
          details: [],
        };
        if (retryDelaySeconds > MAX_RETRYABLE_DELAY_SECONDS) {
          return new TerminalQuotaError(errorMessage, cause, retryDelaySeconds);
        }
        return new RetryableQuotaError(errorMessage, cause, retryDelaySeconds);
      }
    } else if (status === 429 || status === 499 || status === 503) {
      const cause = apiError ?? {
        code: status,
        message: errorMessage,
        details: [],
      };

      // If the error message indicates capacity exhaustion, classify as TerminalQuotaError
      if (
        /exhausted your capacity|capacity exceeded|MODEL_CAPACITY_EXHAUSTED/i.test(
          errorMessage,
        )
      ) {
        return new TerminalQuotaError(errorMessage, cause);
      }

      // Fallback: assume it is a temporary rate limit and retry.
      return new RetryableQuotaError(errorMessage, cause);
    }

    return error; // Not a retryable error we can handle with structured details or a parsable retry message.
  }

  const quotaFailure = apiError.details.find(isQuotaFailure);

  const errorInfo = apiError.details.find(isErrorInfo);

  const retryInfo = apiError.details.find(isRetryInfo);

  // 1. Check for long-term limits in QuotaFailure or ErrorInfo
  if (quotaFailure) {
    for (const violation of quotaFailure.violations) {
      const quotaId = violation.quotaId ?? '';
      if (quotaId.includes('PerDay') || quotaId.includes('Daily')) {
        return new TerminalQuotaError(
          `You have exhausted your daily quota on this model.`,
          apiError,
        );
      }
    }
  }
  let delaySeconds;

  if (retryInfo?.retryDelay) {
    const parsedDelay = parseDurationInSeconds(retryInfo.retryDelay);
    if (parsedDelay) {
      delaySeconds = parsedDelay;
    }
  }

  if (errorInfo) {
    // Always treat capacity exhaustion as terminal error to trigger immediate model fallback
    if (
      errorInfo.reason === 'MODEL_CAPACITY_EXHAUSTED' ||
      errorInfo.reason === 'MODEL_CAPACITY_EXCEEDED'
    ) {
      return new TerminalQuotaError(
        apiError.message,
        apiError,
        delaySeconds,
        errorInfo.reason,
      );
    }
  }

  // 2. Check for delays in RetryInfo
  if (retryInfo?.retryDelay && delaySeconds) {
    if (delaySeconds > MAX_RETRYABLE_DELAY_SECONDS) {
      return new TerminalQuotaError(
        `${apiError.message}\nSuggested retry after ${retryInfo.retryDelay}.`,
        apiError,
        delaySeconds,
      );
    }
    return new RetryableQuotaError(
      `${apiError.message}\nSuggested retry after ${retryInfo.retryDelay}.`,
      apiError,
      delaySeconds,
    );
  }

  // 3. Check for short-term limits in QuotaFailure or ErrorInfo
  if (quotaFailure) {
    for (const violation of quotaFailure.violations) {
      const quotaId = violation.quotaId ?? '';
      if (quotaId.includes('PerMinute')) {
        return new RetryableQuotaError(
          `${apiError.message}\nSuggested retry after 60s.`,
          apiError,
          60,
        );
      }
    }
  }

  if (errorInfo) {
    const quotaLimit = errorInfo.metadata?.['quota_limit'] ?? '';
    if (quotaLimit.includes('PerMinute')) {
      return new RetryableQuotaError(
        `${errorInfo.reason}\nSuggested retry after 60s.`,
        apiError,
        60,
      );
    }
  }

  // If the error message indicates capacity exhaustion, classify as TerminalQuotaError
  if (
    /exhausted your capacity|capacity exceeded|MODEL_CAPACITY_EXHAUSTED/i.test(
      errorMessage,
    )
  ) {
    return new TerminalQuotaError(errorMessage, apiError);
  }

  // If we reached this point, the status is 429, 499, or 503 and we have details,
  // but no specific violation was matched. We return a generic retryable error.
  return new RetryableQuotaError(errorMessage, apiError);
}

/** True when the API text is a project spending cap, not a short rate limit. */
export function isSpendingCapMessage(message: string): boolean {
  return /\b(spending|spend)\s+cap\b/i.test(message);
}

function extractErrorMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const msg = (error as { message: unknown }).message;
    if (typeof msg === 'string') {
      return msg;
    }
  }
  return '';
}
