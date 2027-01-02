import { ApiError } from '@m31a/genai';
import {
  TerminalQuotaError,
  RetryableQuotaError,
} from '../utils/apiQuotaErrors.js';
import { ModelNotFoundError } from '../utils/httpErrors.js';
import type { FailureKind } from './modelPolicy.js';

export function isCapacityQuotaError(error: TerminalQuotaError): boolean {
  return (
    error.reason === 'MODEL_CAPACITY_EXHAUSTED' ||
    error.reason === 'MODEL_CAPACITY_EXCEEDED' ||
    /exhausted your capacity|capacity exceeded|MODEL_CAPACITY_EXHAUSTED/i.test(
      error.message,
    )
  );
}

export function classifyFailureKind(error: unknown): FailureKind {
  if (error instanceof TerminalQuotaError) {
    if (isCapacityQuotaError(error)) {
      return 'transient';
    }
    return 'terminal';
  }
  if (error instanceof RetryableQuotaError) {
    return 'transient';
  }
  if (error instanceof ModelNotFoundError) {
    return 'not_found';
  }
  if (error instanceof ApiError) {
    if (error.status === 404) {
      return 'not_found';
    }
    if (error.status === 429) {
      return error.retryable === false ? 'terminal' : 'transient';
    }
    if (error.status >= 500 && error.status < 600) {
      return 'transient';
    }
    if (error.status === 401 || error.status === 402 || error.status === 403) {
      return 'terminal';
    }
  }
  return 'unknown';
}
