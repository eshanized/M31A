import { describe, it, expect } from 'vitest';
import {
  classifyFailureKind,
  isCapacityQuotaError,
} from './errorClassification.js';
import { ApiError } from '@m31a/genai';
import {
  RetryableQuotaError,
  TerminalQuotaError,
} from '../utils/apiQuotaErrors.js';
import { ModelNotFoundError } from '../utils/httpErrors.js';

const mockApiError = {
  code: 429,
  message: 'mock quota error',
  details: [],
};

describe('errorClassification', () => {
  describe('isCapacityQuotaError', () => {
    it('returns true for MODEL_CAPACITY_EXHAUSTED reason', () => {
      const err = new TerminalQuotaError(
        'Resource exhausted',
        mockApiError,
        undefined,
        'MODEL_CAPACITY_EXHAUSTED',
      );
      expect(isCapacityQuotaError(err)).toBe(true);
    });

    it('returns true for MODEL_CAPACITY_EXCEEDED reason', () => {
      const err = new TerminalQuotaError(
        'Resource exhausted',
        mockApiError,
        undefined,
        'MODEL_CAPACITY_EXCEEDED',
      );
      expect(isCapacityQuotaError(err)).toBe(true);
    });

    it('returns true for capacity message without explicit reason', () => {
      const err = new TerminalQuotaError(
        'You have exhausted your capacity on this model.',
        mockApiError,
      );
      expect(isCapacityQuotaError(err)).toBe(true);
    });

    it('returns false for daily quota exhaustion', () => {
      const err = new TerminalQuotaError(
        'You have exhausted your daily quota on this model.',
        mockApiError,
      );
      expect(isCapacityQuotaError(err)).toBe(false);
    });
  });

  describe('classifyFailureKind', () => {
    it('classifies non-capacity TerminalQuotaError as terminal', () => {
      const err = new TerminalQuotaError(
        'You have exhausted your daily quota on this model.',
        mockApiError,
      );
      expect(classifyFailureKind(err)).toBe('terminal');
    });

    it('classifies capacity TerminalQuotaError as transient', () => {
      const err = new TerminalQuotaError(
        'No capacity available',
        mockApiError,
        5,
        'MODEL_CAPACITY_EXHAUSTED',
      );
      expect(classifyFailureKind(err)).toBe('transient');
    });

    it('classifies RetryableQuotaError as transient', () => {
      const err = new RetryableQuotaError(
        'Temporary rate limit',
        mockApiError,
        1,
      );
      expect(classifyFailureKind(err)).toBe('transient');
    });

    it('classifies ModelNotFoundError as not_found', () => {
      const err = new ModelNotFoundError('Model not found', 404);
      expect(classifyFailureKind(err)).toBe('not_found');
    });

    it('classifies unknown errors as unknown', () => {
      expect(classifyFailureKind(new Error('boom'))).toBe('unknown');
    });

    it('classifies ApiError status codes consistently', () => {
      expect(
        classifyFailureKind(new ApiError({ message: 'missing', status: 404 })),
      ).toBe('not_found');
      expect(
        classifyFailureKind(new ApiError({ message: 'limited', status: 429 })),
      ).toBe('transient');
      expect(
        classifyFailureKind(
          new ApiError({ message: 'exhausted', status: 429, retryable: false }),
        ),
      ).toBe('terminal');
      expect(
        classifyFailureKind(new ApiError({ message: 'server', status: 503 })),
      ).toBe('transient');
      expect(
        classifyFailureKind(new ApiError({ message: 'unauth', status: 401 })),
      ).toBe('terminal');
      expect(
        classifyFailureKind(new ApiError({ message: 'bad req', status: 400 })),
      ).toBe('unknown');
    });
  });
});
