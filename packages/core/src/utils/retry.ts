import { ApiError, type GenerateContentResponse } from '@m31a/genai';
import {
  TerminalQuotaError,
  RetryableQuotaError,
  classifyStructuredApiError,
} from './apiQuotaErrors.js';
import { delay, createAbortError } from './delay.js';
import { debugLogger } from './debugLogger.js';
import { getErrorStatus, ModelNotFoundError } from './httpErrors.js';
import type { RetryAvailabilityContext } from '../availability/modelPolicy.js';
import {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_RETRY_DELAY_MS,
  DEFAULT_RETRY_BACKOFF_SCHEDULE_MS,
  DEFAULT_JITTER_RATIO,
  DEFAULT_MAX_CONCURRENT_RETRIES,
  DEFAULT_PROVIDER_RETRY_POLICIES,
  RetryExhaustedError,
  RetryCoordinator,
  defaultRetryCoordinator,
  createRetryCoordinator,
  resolveRetryPolicy,
  parseRateLimitDelayMs,
  computeScheduledDelayMs,
  applyProviderDelayJitter,
  categorizeRetryFailure,
  formatSafeErrorReason,
  formatRetryLogMessage,
  redactSensitiveErrorText,
  extractSafeRateLimitHeaders,
  parseRetryAfterValueMs,
  parseRateLimitResetValueMs,
  getConfigRetryContext,
  type ProviderRetryPolicyConfig,
  type ResolvedRetryPolicy,
  type RetryFailureCategory,
  type ParsedRateLimitDelay,
  type RetryLogContext,
  type ConfigRetryContext,
} from './retryPolicy.js';

// Typed, provider-agnostic classification and layered retry budgets live in
// their own pure modules. Re-exported here so existing retry consumers have a
// single entry point.
export {
  classifyRetryError,
  isTransientRetryError,
  isTerminalRetryError,
  type RetryErrorClass,
} from './retryErrorClassification.js';
export {
  allocateRetryBudgets,
  boundedRequestAttempts,
  createRetryBudget,
  decideRecoveryNudge,
  hasVisibleContentInResponse,
  recoveryNudgeMessage,
  selectRetryLayer,
  RetryBudget,
  RETRY_LAYERS,
  DEFAULT_RETRY_BUDGET_CONFIG,
  MAX_TOKENS_NUDGE_MESSAGE,
  CONTEXT_WINDOW_COMPACTION_NUDGE_MESSAGE,
  type RetryBudgetConfig,
  type RetryBudgetSnapshot,
  type RetryLayer,
  type RetryLayerSelection,
  type RecoveryNudgeKind,
  type RecoveryNudgeSelection,
} from './retryBudgets.js';
export {
  DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_RETRY_BACKOFF_SCHEDULE_MS,
  DEFAULT_MAX_RETRY_DELAY_MS,
  DEFAULT_JITTER_RATIO,
  DEFAULT_MAX_CONCURRENT_RETRIES,
  DEFAULT_PROVIDER_RETRY_POLICIES,
  RetryExhaustedError,
  RetryCoordinator,
  defaultRetryCoordinator,
  createRetryCoordinator,
  resolveRetryPolicy,
  parseRateLimitDelayMs,
  computeScheduledDelayMs,
  applyProviderDelayJitter,
  categorizeRetryFailure,
  formatSafeErrorReason,
  formatRetryLogMessage,
  redactSensitiveErrorText,
  extractSafeRateLimitHeaders,
  parseRetryAfterValueMs,
  parseRateLimitResetValueMs,
  getConfigRetryContext,
  type ProviderRetryPolicyConfig,
  type ResolvedRetryPolicy,
  type RetryFailureCategory,
  type ParsedRateLimitDelay,
  type RetryLogContext,
  type ConfigRetryContext,
};

export type { RetryAvailabilityContext };

export interface RetryOptions {
  maxAttempts: number;
  maxRetries?: number;
  initialDelayMs?: number;
  maxDelayMs: number;
  backoffScheduleMs?: readonly number[];
  jitterRatio?: number;
  respectRetryAfter?: boolean;
  provider?: string;
  providerPolicy?: ProviderRetryPolicyConfig;
  idempotent?: boolean;
  maxConcurrentRequests?: number;
  coordinator?: RetryCoordinator;
  shouldRetryOnError: (error: Error, retryFetchErrors?: boolean) => boolean;
  shouldRetryOnContent?: (content: GenerateContentResponse) => boolean;
  onPersistent429?: (
    authType?: string,
    error?: unknown,
  ) => Promise<string | boolean | null>;
  authType?: string;
  retryFetchErrors?: boolean;
  signal?: AbortSignal;
  getAvailabilityContext?: () => RetryAvailabilityContext | undefined;
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
}

const PRE_CONNECT_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

const RETRYABLE_NETWORK_CODES = [
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'EPROTO', // Generic protocol error (often SSL-related)
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'ERR_STREAM_PREMATURE_CLOSE',
];

const NON_RETRYABLE_NETWORK_CODES = [
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'EHOSTDOWN',
  'EACCES',
  'EPERM',
  'ERR_INVALID_URL',
  'UND_ERR_INVALID_ARG',
  'UND_ERR_NOT_SUPPORTED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_UNTRUSTED',
];

const PERMANENT_HTTP_STATUSES = new Set([
  400, 401, 402, 403, 404, 405, 410, 413, 414, 415, 422, 501, 505, 511,
]);

// Node.js builds SSL error codes by prepending ERR_SSL_ to the uppercased
// OpenSSL reason string with spaces replaced by underscores (see
// TLSWrap::ClearOut in node/src/crypto/crypto_tls.cc). The reason string
// format varies by OpenSSL version (e.g. ERR_SSL_SSLV3_ALERT_BAD_RECORD_MAC
// on OpenSSL 1.x, ERR_SSL_SSL/TLS_ALERT_BAD_RECORD_MAC on OpenSSL 3.x), so
// match the stable suffix instead of enumerating every variant.
const RETRYABLE_SSL_ERROR_PATTERN = /^ERR_SSL_.*BAD_RECORD_MAC/i;

/**
 * Returns true if the error code should be retried: either an exact match
 * against RETRYABLE_NETWORK_CODES, or an SSL BAD_RECORD_MAC variant (the
 * OpenSSL reason-string portion of the code varies across OpenSSL versions).
 */
function isRetryableSslErrorCode(code: string): boolean {
  return (
    RETRYABLE_NETWORK_CODES.includes(code) ||
    RETRYABLE_SSL_ERROR_PATTERN.test(code)
  );
}

function getNetworkErrorCode(error: unknown): string | undefined {
  const getCode = (obj: unknown): string | undefined => {
    if (typeof obj !== 'object' || obj === null) {
      return undefined;
    }
    if ('code' in obj && typeof (obj as { code: unknown }).code === 'string') {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      return (obj as { code: string }).code;
    }
    return undefined;
  };

  const directCode = getCode(error);
  if (directCode) {
    return directCode;
  }

  // Traverse the cause chain to find error codes (SSL errors are often nested)
  let current: unknown = error;
  const maxDepth = 5; // Prevent infinite loops in case of circular references
  for (let depth = 0; depth < maxDepth; depth++) {
    if (
      typeof current !== 'object' ||
      current === null ||
      !('cause' in current)
    ) {
      break;
    }
    current = (current as { cause: unknown }).cause;
    const code = getCode(current);
    if (code) {
      return code;
    }
  }

  return undefined;
}

export const FETCH_FAILED_MESSAGE = 'fetch failed';
export const INCOMPLETE_JSON_MESSAGE = 'incomplete json segment';

/**
 * Categorizes an error for retry telemetry purposes.
 * Returns a safe string without PII.
 */
export function getRetryErrorType(error: unknown): string {
  if (error === 'Invalid content') {
    return 'INVALID_CONTENT';
  }

  const errorCode = getNetworkErrorCode(error);
  if (errorCode && isRetryableSslErrorCode(errorCode)) {
    return errorCode;
  }

  if (error instanceof Error) {
    if (error.name === 'TimeoutError') {
      return 'TIMEOUT';
    }
    const lowerMessage = error.message.toLowerCase();
    if (lowerMessage.includes(FETCH_FAILED_MESSAGE)) {
      return 'FETCH_FAILED';
    }
    if (lowerMessage.includes(INCOMPLETE_JSON_MESSAGE)) {
      return 'INCOMPLETE_JSON';
    }
  }

  const status = getErrorStatus(error);
  if (status !== undefined) {
    if (status === 429) return 'QUOTA_EXCEEDED';
    if (status === 408) return 'REQUEST_TIMEOUT';
    if (status >= 500 && status < 600) return 'SERVER_ERROR';
    return `HTTP_${status}`;
  }

  if (error instanceof Error) {
    return error.name;
  }

  return 'UNKNOWN';
}

export interface RetryPredicateOptions {
  idempotent?: boolean;
  extraRetryableStatuses?: ReadonlySet<number>;
}

function isTransientHttpStatus(
  status: number,
  options?: RetryPredicateOptions,
): boolean {
  if (PERMANENT_HTTP_STATUSES.has(status)) {
    return false;
  }
  if (options?.idempotent === false) {
    // For non-idempotent operations, only retry 429 (rejected before execution).
    return status === 429;
  }
  return (
    status === 408 ||
    status === 429 ||
    status === 499 ||
    (status >= 500 && status < 600) ||
    Boolean(options?.extraRetryableStatuses?.has(status))
  );
}

/**
 * Default predicate function to determine if a retry should be attempted.
 * Retries on 429, 408, 499, appropriate transient 5xx responses, and transient
 * network/timeout errors while rejecting permanent auth/validation failures.
 */
export function isRetryableError(
  error: Error | unknown,
  retryFetchErrors?: boolean,
  options?: RetryPredicateOptions,
): boolean {
  const idempotent = options?.idempotent !== false;

  if (error instanceof Error && error.name === 'AbortError') {
    return false;
  }

  // Check for common network error codes
  const errorCode = getNetworkErrorCode(error);
  if (errorCode) {
    if (NON_RETRYABLE_NETWORK_CODES.includes(errorCode)) {
      return false;
    }
    if (PRE_CONNECT_NETWORK_CODES.has(errorCode)) {
      return true;
    }
    if (isRetryableSslErrorCode(errorCode)) {
      return idempotent;
    }
  }

  if (error instanceof Error && error.name === 'TimeoutError') {
    return idempotent;
  }

  if (retryFetchErrors && error instanceof Error && idempotent) {
    const lowerMessage = error.message.toLowerCase();
    // Check for generic fetch failed message or incomplete JSON segment (common stream error)
    if (
      lowerMessage.includes(FETCH_FAILED_MESSAGE) ||
      lowerMessage.includes(INCOMPLETE_JSON_MESSAGE)
    ) {
      return true;
    }
  }

  // Priority check for ApiError
  if (error instanceof ApiError) {
    // An explicitly non-retryable ApiError (e.g. upstream shared-pool 429)
    // must fail fast regardless of its transient-looking status.
    if (error.retryable === false) {
      return false;
    }
    return isTransientHttpStatus(error.status, options);
  }

  // Check for status using helper (handles other error shapes)
  const status = getErrorStatus(error);
  if (status !== undefined) {
    return isTransientHttpStatus(status, options);
  }

  return false;
}

function buildExhaustedError(
  provider: string,
  attempts: number,
  maxAttempts: number,
  error: unknown,
  cause: unknown,
): RetryExhaustedError {
  return new RetryExhaustedError({
    provider,
    attempts,
    maxAttempts,
    category: categorizeRetryFailure(error),
    reason: formatSafeErrorReason(error),
    status: getErrorStatus(error),
    cause,
  });
}

/**
 * Retries a function using the centralized rate-limit-aware retry policy.
 * @param fn The asynchronous function to retry.
 * @param options Optional retry configuration.
 * @returns A promise that resolves with the result of the function if successful.
 * @throws RetryExhaustedError when the retry budget is exhausted for a retryable failure,
 * or the underlying permanent/abort error when retrying is disallowed.
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options?: Partial<RetryOptions>,
): Promise<T> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  if (options?.maxAttempts !== undefined && options.maxAttempts <= 0) {
    throw new Error('maxAttempts must be a positive number.');
  }

  if (options?.maxRetries !== undefined && options.maxRetries < 0) {
    throw new Error('maxRetries must be a non-negative number.');
  }

  const hasExplicitInitialDelay = options?.initialDelayMs != null;
  const hasExplicitJitter = options?.jitterRatio != null;

  const callPolicyOverride: ProviderRetryPolicyConfig = {
    ...(options?.maxAttempts != null
      ? { maxAttempts: options.maxAttempts }
      : {}),
    ...(options?.maxRetries != null ? { maxRetries: options.maxRetries } : {}),
    ...(options?.backoffScheduleMs != null
      ? { backoffScheduleMs: options.backoffScheduleMs }
      : {}),
    ...(options?.initialDelayMs != null
      ? { initialDelayMs: options.initialDelayMs }
      : {}),
    ...(options?.maxDelayMs != null ? { maxDelayMs: options.maxDelayMs } : {}),
    ...(options?.jitterRatio != null
      ? { jitterRatio: options.jitterRatio }
      : {}),
    ...(options?.respectRetryAfter != null
      ? { respectRetryAfter: options.respectRetryAfter }
      : {}),
    ...(options?.maxConcurrentRequests != null
      ? { maxConcurrentRequests: options.maxConcurrentRequests }
      : {}),
  };

  const policy = resolveRetryPolicy(
    options?.provider,
    options?.providerPolicy,
    callPolicyOverride,
  );
  // Preserve legacy ±30% jitter when callers specify initialDelayMs without jitterRatio.
  const effectiveJitterRatio =
    hasExplicitInitialDelay && !hasExplicitJitter ? 0.3 : policy.jitterRatio;

  const customShouldRetry = options?.shouldRetryOnError;
  const shouldRetryOnContent = options?.shouldRetryOnContent;
  const onPersistent429 = options?.onPersistent429;
  const authType = options?.authType;
  const retryFetchErrors = options?.retryFetchErrors;
  const signal = options?.signal;
  const getAvailabilityContext = options?.getAvailabilityContext;
  const onRetry = options?.onRetry;
  const idempotent = options?.idempotent ?? true;
  const coordinator = options?.coordinator ?? defaultRetryCoordinator;

  const getCurrentMaxAttempts = () =>
    getAvailabilityContext?.()?.policy.maxAttempts ?? policy.maxAttempts;

  let attempt = 0;
  let capacityAttempts = 0;
  const MAX_SILENT_CAPACITY_ATTEMPTS = 3;
  const throwIfAborted = () => {
    if (signal?.aborted) {
      throw createAbortError();
    }
  };

  const isErrorRetryable = (err: unknown): boolean => {
    if (customShouldRetry) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      return customShouldRetry(err as Error, retryFetchErrors);
    }
    return isRetryableError(err, retryFetchErrors, {
      idempotent,
      extraRetryableStatuses: policy.extraRetryableStatuses,
    });
  };

  while (attempt < getCurrentMaxAttempts()) {
    throwIfAborted();
    attempt++;

    const releaseSlot = await coordinator.acquireSlot(
      policy.provider,
      policy.maxConcurrentRequests,
      signal,
    );
    let result: T;
    try {
      result = await fn();
    } catch (error) {
      releaseSlot();

      if (error instanceof Error && error.name === 'AbortError') {
        throw error;
      }
      throwIfAborted();

      let classifiedError = classifyStructuredApiError(error);
      const errorCode = getErrorStatus(error);
      const currentMaxAttempts = getCurrentMaxAttempts();

      if (
        classifiedError instanceof TerminalQuotaError ||
        classifiedError instanceof ModelNotFoundError
      ) {
        const hasShortDelay =
          classifiedError instanceof TerminalQuotaError &&
          classifiedError.retryDelayMs !== undefined &&
          classifiedError.retryDelayMs <= policy.maxDelayMs;

        const isCapacityExceeded =
          classifiedError instanceof TerminalQuotaError &&
          (classifiedError.reason === 'QUOTA_EXHAUSTED' ||
          /quota will reset after/i.test(classifiedError.message)
            ? hasShortDelay
            : (classifiedError.reason === 'MODEL_CAPACITY_EXHAUSTED' ||
                classifiedError.reason === 'MODEL_CAPACITY_EXCEEDED' ||
                /capacity exceeded|MODEL_CAPACITY_EXHAUSTED|exhausted your capacity/i.test(
                  classifiedError.message,
                )) &&
              (classifiedError.retryDelayMs === undefined ||
                classifiedError.retryDelayMs <= policy.maxDelayMs));

        let useSilentRetry = false;
        let silentDelayMs: number | undefined;

        if (
          classifiedError instanceof TerminalQuotaError &&
          isCapacityExceeded &&
          idempotent
        ) {
          if (!onPersistent429) {
            if (
              classifiedError.retryDelayMs === undefined ||
              classifiedError.retryDelayMs <= policy.maxDelayMs
            ) {
              useSilentRetry = true;
              silentDelayMs = classifiedError.retryDelayMs;
            }
          } else {
            capacityAttempts++;
            if (capacityAttempts < MAX_SILENT_CAPACITY_ATTEMPTS) {
              if (
                classifiedError.retryDelayMs === undefined ||
                classifiedError.retryDelayMs <= policy.maxDelayMs
              ) {
                useSilentRetry = true;
                silentDelayMs =
                  classifiedError.retryDelayMs !== undefined
                    ? classifiedError.retryDelayMs
                    : Math.min(
                        policy.maxDelayMs,
                        capacityAttempts === 1 ? 1000 : 3000,
                      );
              }
            }
          }
        }

        if (useSilentRetry && classifiedError instanceof TerminalQuotaError) {
          const retryable = new RetryableQuotaError(
            classifiedError.message,
            classifiedError.cause,
          );
          if (silentDelayMs !== undefined) {
            retryable.retryDelayMs = silentDelayMs;
          }
          classifiedError = retryable;
        } else {
          if (onPersistent429) {
            try {
              const fallbackModel = await onPersistent429(
                authType,
                classifiedError,
              );
              if (fallbackModel) {
                attempt = 0;
                continue;
              }
            } catch (fallbackError) {
              debugLogger.warn(
                `Fallback model selection failed: ${formatSafeErrorReason(fallbackError)}`,
              );
            }
          }
          throw classifiedError;
        }
      }

      const isTransientStatus =
        errorCode !== undefined &&
        !PERMANENT_HTTP_STATUSES.has(errorCode) &&
        ((errorCode >= 500 && errorCode < 600) ||
          policy.extraRetryableStatuses.has(errorCode));

      const retryableQuota = classifiedError instanceof RetryableQuotaError;
      const shouldAttemptRetry = customShouldRetry
        ? isErrorRetryable(error)
        : retryableQuota
          ? idempotent || errorCode === 429
          : isTransientStatus
            ? idempotent
            : isErrorRetryable(error);

      if (!shouldAttemptRetry) {
        throw error;
      }

      if (attempt >= currentMaxAttempts) {
        debugLogger.warn(
          `Retry budget exhausted: provider=${policy.provider} attempts=${attempt}/${currentMaxAttempts} category=${categorizeRetryFailure(error)} reason=${formatSafeErrorReason(error)}`,
        );
        if ((retryableQuota || isTransientStatus) && onPersistent429) {
          try {
            const fallbackModel = await onPersistent429(
              authType,
              retryableQuota ? classifiedError : error,
            );
            if (fallbackModel) {
              attempt = 0;
              continue;
            }
          } catch (fallbackError) {
            debugLogger.warn(
              `Model fallback failed: ${formatSafeErrorReason(fallbackError)}`,
            );
          }
        }
        throw buildExhaustedError(
          policy.provider,
          attempt,
          currentMaxAttempts,
          error,
          retryableQuota ? classifiedError : error,
        );
      }

      // Compute wait delay: provider Retry-After / reset headers take precedence.
      let delayMs: number;
      let delaySource: string | undefined;

      if (
        classifiedError instanceof RetryableQuotaError &&
        classifiedError.retryDelayMs !== undefined
      ) {
        if (classifiedError.retryDelayMs > policy.maxDelayMs) {
          throw classifiedError;
        }
        delayMs = applyProviderDelayJitter(
          classifiedError.retryDelayMs,
          policy.maxDelayMs,
          effectiveJitterRatio,
        );
        delaySource = 'quota-retry-delay';
      } else {
        const headerDelay = policy.respectRetryAfter
          ? parseRateLimitDelayMs(error, policy.provider)
          : undefined;
        if (headerDelay !== undefined) {
          if (headerDelay.delayMs > policy.maxDelayMs) {
            throw buildExhaustedError(
              policy.provider,
              attempt,
              currentMaxAttempts,
              error,
              error,
            );
          }
          delayMs = applyProviderDelayJitter(
            headerDelay.delayMs,
            policy.maxDelayMs,
            effectiveJitterRatio,
          );
          delaySource = headerDelay.source;
          coordinator.recordRateLimitCooldown(policy.provider, delayMs);
        } else {
          delayMs = computeScheduledDelayMs(attempt, {
            ...policy,
            jitterRatio: effectiveJitterRatio,
          });
          coordinator.recordFailure(policy.provider);
        }
      }

      debugLogger.warn(
        formatRetryLogMessage({
          provider: policy.provider,
          attempt,
          maxAttempts: currentMaxAttempts,
          delayMs,
          category: categorizeRetryFailure(error),
          reason: formatSafeErrorReason(error),
          status: errorCode,
          delaySource,
        }),
      );

      if (onRetry) {
        onRetry(attempt, error, delayMs);
      }
      await delay(delayMs, signal);
      continue;
    }

    releaseSlot();

    if (
      shouldRetryOnContent &&
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      shouldRetryOnContent(result as GenerateContentResponse)
    ) {
      throwIfAborted();
      const currentMaxAttempts = getCurrentMaxAttempts();
      if (attempt >= currentMaxAttempts) {
        throw buildExhaustedError(
          policy.provider,
          attempt,
          currentMaxAttempts,
          'Invalid content',
          new Error('Invalid content'),
        );
      }
      const delayWithJitter = computeScheduledDelayMs(attempt, {
        ...policy,
        jitterRatio: effectiveJitterRatio,
      });
      debugLogger.warn(
        formatRetryLogMessage({
          provider: policy.provider,
          attempt,
          maxAttempts: currentMaxAttempts,
          delayMs: delayWithJitter,
          category: 'invalid_content',
          reason: 'Invalid content',
        }),
      );
      if (onRetry) {
        onRetry(attempt, new Error('Invalid content'), delayWithJitter);
      }
      await delay(delayWithJitter, signal);
      continue;
    }

    coordinator.recordSuccess(policy.provider);
    const successContext = getAvailabilityContext?.();
    if (successContext) {
      successContext.service.markHealthy(successContext.policy.model);
    }

    return result;
  }

  throw buildExhaustedError(
    policy.provider,
    attempt,
    getCurrentMaxAttempts(),
    'Retry attempts exhausted',
    new Error('Retry attempts exhausted'),
  );
}
