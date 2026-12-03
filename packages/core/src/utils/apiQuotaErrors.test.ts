import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  classifyStructuredApiError,
  isSpendingCapMessage,
  RetryableQuotaError,
  TerminalQuotaError,
} from './apiQuotaErrors.js';
import * as errorParser from './apiErrors.js';
import type { StructuredApiError } from './apiErrors.js';
import { ModelNotFoundError } from './httpErrors.js';

describe('classifyStructuredApiError', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should return original error if not a structured API error', () => {
    const regularError = new Error('Something went wrong');
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(null);
    const result = classifyStructuredApiError(regularError);
    expect(result).toBe(regularError);
  });

  it('should return RetryableQuotaError when message contains "Please retry in Xs"', () => {
    const complexError = {
      error: {
        message:
          '{"error": {"code": 429, "status": 429, "message": "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://api.example.com/docs/rate-limits. To monitor your current usage, head to: https://api.example.com/usage. \n* Quota exceeded for metric: api.example.com/generate_content_free_tier_requests, limit: 2\nPlease retry in 44.097740004s.", "details": [{"detail": "??? to (unknown) : APP_ERROR(8) You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://api.example.com/docs/rate-limits. To monitor your current usage, head to: https://api.example.com/usage. \n* Quota exceeded for metric: api.example.com/generate_content_free_tier_requests, limit: 2\nPlease retry in 44.097740004s."}]}}',
        code: 429,
        status: 'Too Many Requests',
      },
    };
    const rawError = new Error(JSON.stringify(complexError));
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(null);

    const result = classifyStructuredApiError(rawError);

    expect(result).toBeInstanceOf(RetryableQuotaError);
    expect((result as RetryableQuotaError).retryDelayMs).toBe(44097.740004);
    expect((result as RetryableQuotaError).message).toBe(rawError.message);
  });

  it('should return RetryableQuotaError when error is a string and message contains "Please retry in Xms"', () => {
    const complexErrorString = JSON.stringify({
      error: {
        message:
          '{"error": {"code": 429, "status": 429, "message": "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://api.example.com/docs/rate-limits. To monitor your current usage, head to: https://api.example.com/usage. \n* Quota exceeded for metric: api.example.com/generate_content_free_tier_requests, limit: 2\nPlease retry in 900.2ms.", "details": [{"detail": "??? to (unknown) : APP_ERROR(8) You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://api.example.com/docs/rate-limits. To monitor your current usage, head to: https://api.example.com/usage. \n* Quota exceeded for metric: api.example.com/generate_content_free_tier_requests, limit: 2\nPlease retry in 900.2ms."}]}}',
        code: 429,
        status: 'Too Many Requests',
      },
    });
    const rawError = new Error(complexErrorString);
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(null);

    const result = classifyStructuredApiError(rawError);

    expect(result).toBeInstanceOf(RetryableQuotaError);
    expect((result as RetryableQuotaError).retryDelayMs).toBeCloseTo(900.2);
    expect((result as RetryableQuotaError).message).toBe(rawError.message);
  });

  it('should return RetryableQuotaError for 503 Service Unavailable', () => {
    const apiError: StructuredApiError = {
      code: 503,
      message: 'Service Unavailable',
      details: [],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const originalError = new Error('Service Unavailable');
    const result = classifyStructuredApiError(originalError);
    expect(result).toBeInstanceOf(RetryableQuotaError);
    if (result instanceof RetryableQuotaError) {
      expect(result.cause).toBe(apiError);
      expect(result.message).toBe('Service Unavailable');
    }
  });

  it('should return TerminalQuotaError for MODEL_CAPACITY_EXHAUSTED even with RetryInfo headers', () => {
    const apiError: StructuredApiError = {
      code: 503,
      message:
        'No capacity available for model nvidia/nemotron-3-ultra-550b-a55b on the server',
      details: [
        {
          '@type': 'ErrorInfo',
          reason: 'MODEL_CAPACITY_EXHAUSTED',
          domain: 'api.example.com',
          metadata: {
            model: 'nvidia/nemotron-3-ultra-550b-a55b',
          },
        },
        {
          '@type': 'RetryInfo',
          retryDelay: '9s',
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return TerminalQuotaError for a monthly spending cap with empty details', () => {
    const message =
      'Your project has exceeded its monthly spending cap. Please go to the console to manage your project spend cap. Learn more at https://api.example.com/docs/billing#project-spend-caps. ';
    const apiError: StructuredApiError = {
      code: 429,
      message,
      details: [],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);

    const result = classifyStructuredApiError(new Error(message));

    expect(result).toBeInstanceOf(TerminalQuotaError);
    expect(result).not.toBeInstanceOf(RetryableQuotaError);
    if (result instanceof TerminalQuotaError) {
      expect(result.message).toBe(message);
      expect(result.status).toBe(429);
    }
  });

  it('should return TerminalQuotaError for a 400 spending cap error with empty details', () => {
    const message =
      'Your project has exceeded its monthly spending cap. Please go to AI Studio at https://ai.studio/spend to manage your project spend cap.';
    const apiError: StructuredApiError = {
      code: 400,
      message,
      details: [],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);

    const result = classifyStructuredApiError(new Error(message));

    expect(result).toBeInstanceOf(TerminalQuotaError);
    if (result instanceof TerminalQuotaError) {
      expect(result.message).toBe(message);
      expect(result.status).toBe(400);
    }
  });

  it('should not match false-positive substrings like "spend capacity" in isSpendingCapMessage', () => {
    expect(
      isSpendingCapMessage(
        'Your project has exceeded its monthly spending cap.',
      ),
    ).toBe(true);
    expect(isSpendingCapMessage('Manage your project spend cap.')).toBe(true);
    expect(isSpendingCapMessage('Unable to spend capacity on model.')).toBe(
      false,
    );
    expect(isSpendingCapMessage('Spending capital limit reached.')).toBe(false);
  });

  it('should return TerminalQuotaError for MODEL_CAPACITY_EXHAUSTED when no retry delay is specified', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message:
        'No capacity available for model nvidia/nemotron-3-ultra-550b-a55b on the server',
      details: [
        {
          '@type': 'ErrorInfo',
          reason: 'MODEL_CAPACITY_EXHAUSTED',
          domain: 'api.example.com',
          metadata: { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return TerminalQuotaError for structured error with details when message contains capacity exhaustion keywords', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'You have exhausted your capacity on this model.',
      details: [
        {
          '@type': 'Help',
          links: [
            { description: 'Learn more', url: 'https://api.example.com/help' },
          ],
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return TerminalQuotaError for MODEL_CAPACITY_EXHAUSTED regardless of domain', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message:
        'No capacity available for model nvidia/nemotron-3-ultra-550b-a55b on the server',
      details: [
        {
          '@type': 'ErrorInfo',
          reason: 'MODEL_CAPACITY_EXHAUSTED',
          domain: 'other.example.com',
          metadata: { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return TerminalQuotaError for MODEL_CAPACITY_EXCEEDED when no retry delay is specified', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message:
        'No capacity available for model nvidia/nemotron-3-ultra-550b-a55b on the server',
      details: [
        {
          '@type': 'ErrorInfo',
          reason: 'MODEL_CAPACITY_EXCEEDED',
          domain: 'api.example.com',
          metadata: { model: 'nvidia/nemotron-3-ultra-550b-a55b' },
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return original error if code is not 429, 499 or 503', () => {
    const apiError: StructuredApiError = {
      code: 500,
      message: 'Server error',
      details: [],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const originalError = new Error();
    const result = classifyStructuredApiError(originalError);
    expect(result).toBe(originalError);
    expect(result).not.toBeInstanceOf(TerminalQuotaError);
    expect(result).not.toBeInstanceOf(RetryableQuotaError);
  });

  it('should return RetryableQuotaError for 499 Client Closed Request', () => {
    const apiError: StructuredApiError = {
      code: 499,
      message: 'Client Closed Request',
      details: [],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const originalError = new Error('Client Closed Request');
    const result = classifyStructuredApiError(originalError);
    expect(result).toBeInstanceOf(RetryableQuotaError);
    if (result instanceof RetryableQuotaError) {
      expect(result.cause).toBe(apiError);
      expect(result.message).toBe('Client Closed Request');
    }
  });

  it('should return TerminalQuotaError for daily quota violations in QuotaFailure', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Quota exceeded',
      details: [
        {
          '@type': 'QuotaFailure',
          violations: [
            {
              subject: 'user',
              description: 'daily limit',
              quotaId: 'RequestsPerDay-limit',
            },
          ],
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(TerminalQuotaError);
    expect((result as TerminalQuotaError).cause).toBe(apiError);
  });

  it('should return TerminalQuotaError for retry delays over 5 minutes', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Too many requests',
      details: [
        {
          '@type': 'RetryInfo',
          retryDelay: '301s', // Over 5 min threshold => terminal
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(TerminalQuotaError);
    expect((result as TerminalQuotaError).retryDelayMs).toBe(301000);
  });

  it('should return RetryableQuotaError for short retry delays', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Too many requests',
      details: [
        {
          '@type': 'RetryInfo',
          retryDelay: '45.123s',
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(RetryableQuotaError);
    expect((result as RetryableQuotaError).retryDelayMs).toBe(45123);
  });

  it('should return RetryableQuotaError for per-minute quota violations in QuotaFailure', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Quota exceeded',
      details: [
        {
          '@type': 'QuotaFailure',
          violations: [
            {
              subject: 'user',
              description: 'per minute limit',
              quotaId: 'RequestsPerMinute-limit',
            },
          ],
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(RetryableQuotaError);
    expect((result as RetryableQuotaError).retryDelayMs).toBe(60000);
  });

  it('should return RetryableQuotaError for per-minute quota violations in ErrorInfo', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Quota exceeded',
      details: [
        {
          '@type': 'ErrorInfo',
          reason: 'QUOTA_EXCEEDED',
          domain: 'api.example.com',
          metadata: {
            quota_limit: 'RequestsPerMinute_PerProject_PerUser',
          },
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(RetryableQuotaError);
    expect((result as RetryableQuotaError).retryDelayMs).toBe(60000);
  });

  it('should return RetryableQuotaError for another short retry delay', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message:
        'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://api.example.com/docs/rate-limits.\n* Quota exceeded for metric: api.example.com/generate_content_free_tier_requests, limit: 2\nPlease retry in 56.185908122s.',
      details: [
        {
          '@type': 'QuotaFailure',
          violations: [
            {
              quotaMetric:
                'api.example.com/generate_content_free_tier_requests',
              quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
              quotaDimensions: {
                location: 'global',
                model: 'm31a-2.5-pro',
              },
              quotaValue: '2',
            },
          ],
        },
        {
          '@type': 'Help',
          links: [
            {
              description: 'Learn more about M31A API quotas',
              url: 'https://api.example.com/docs/rate-limits',
            },
          ],
        },
        {
          '@type': 'RetryInfo',
          retryDelay: '56s',
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(RetryableQuotaError);
    expect((result as RetryableQuotaError).retryDelayMs).toBe(56000);
  });

  it('should return RetryableQuotaError for RATE_LIMIT_EXCEEDED with retry delay', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message:
        'You have exhausted your capacity on this model. Your quota will reset after 0s.',
      details: [
        {
          '@type': 'ErrorInfo',
          reason: 'RATE_LIMIT_EXCEEDED',
          domain: 'api.example.com',
          metadata: {
            uiMessage: 'true',
            model: 'm31a-2.5-pro',
            quotaResetDelay: '539.477544ms',
            quotaResetTimeStamp: '2025-10-20T19:14:08Z',
          },
        },
        {
          '@type': 'RetryInfo',
          retryDelay: '0.539477544s',
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(RetryableQuotaError);
    expect((result as RetryableQuotaError).retryDelayMs).toBeCloseTo(
      539.477544,
    );
  });

  it('should return TerminalQuotaError for RATE_LIMIT_EXCEEDED with retry delay over 5 minutes', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message:
        'You have exhausted your capacity on this model. Your quota will reset after 10m.',
      details: [
        {
          '@type': 'ErrorInfo',
          reason: 'RATE_LIMIT_EXCEEDED',
          domain: 'api.example.com',
          metadata: {
            uiMessage: 'true',
            model: 'm31a-2.5-pro',
          },
        },
        {
          '@type': 'RetryInfo',
          retryDelay: '600s',
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(TerminalQuotaError);
    expect((result as TerminalQuotaError).retryDelayMs).toBe(600000);
  });

  it('should prioritize daily limit over retry info', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Quota exceeded',
      details: [
        {
          '@type': 'QuotaFailure',
          violations: [
            {
              subject: 'user',
              description: 'daily limit',
              quotaId: 'RequestsPerDay-limit',
            },
          ],
        },
        {
          '@type': 'RetryInfo',
          retryDelay: '10s',
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return RetryableQuotaError for any 429', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Too many requests',
      details: [
        {
          '@type': 'DebugInfo',
          detail: 'some debug info',
          stackEntries: [],
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const originalError = new Error();
    const result = classifyStructuredApiError(originalError);
    expect(result).toBeInstanceOf(RetryableQuotaError);
    if (result instanceof RetryableQuotaError) {
      expect(result.retryDelayMs).toBeUndefined();
    }
  });

  it('should classify nested JSON string 404 error as ModelNotFoundError', () => {
    // Mimic the double-wrapped JSON structure seen in the user report
    const innerError = {
      error: {
        code: 404,
        message:
          'models/NOT_FOUND is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.',
        status: 'NOT_FOUND',
      },
    };
    const errorString = JSON.stringify(innerError);

    const outerErrorString = JSON.stringify({
      error: {
        message: errorString,
      },
    });
    const error = new Error(`[API Error: ${outerErrorString}]`);

    const classified = classifyStructuredApiError(error);
    expect(classified).toBeInstanceOf(ModelNotFoundError);
    expect((classified as ModelNotFoundError).code).toBe(404);
  });

  it('should fallback to string parsing for retry delays when details array is empty', () => {
    const errorWithEmptyDetails = {
      error: {
        code: 429,
        message: 'Resource exhausted. Please retry in 5s',
        details: [],
      },
    };

    const result = classifyStructuredApiError(errorWithEmptyDetails);

    expect(result).toBeInstanceOf(RetryableQuotaError);
    if (result instanceof RetryableQuotaError) {
      expect(result.retryDelayMs).toBe(5000);
      // The cause should be the parsed StructuredApiError
      expect(result.cause).toEqual({
        code: 429,
        message: 'Resource exhausted. Please retry in 5s',
        details: [],
      });
    }
  });

  it('should return TerminalQuotaError when fallback "Please retry in" delay exceeds 5 minutes', () => {
    const errorWithEmptyDetails = {
      error: {
        code: 429,
        message: 'Resource exhausted. Please retry in 400s',
        details: [],
      },
    };

    const result = classifyStructuredApiError(errorWithEmptyDetails);

    expect(result).toBeInstanceOf(TerminalQuotaError);
    if (result instanceof TerminalQuotaError) {
      expect(result.retryDelayMs).toBe(400000);
    }
  });

  it('should return RetryableQuotaError when retry delay is exactly 5 minutes', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Too many requests',
      details: [
        {
          '@type': 'RetryInfo',
          retryDelay: '300s',
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(new Error());
    expect(result).toBeInstanceOf(RetryableQuotaError);
    expect((result as RetryableQuotaError).retryDelayMs).toBe(300000);
  });

  it('should return RetryableQuotaError without delay time for generic 429 without specific message', () => {
    const generic429 = {
      status: 429,
      message: 'Resource exhausted. No specific retry info.',
    };

    const result = classifyStructuredApiError(generic429);

    expect(result).toBeInstanceOf(RetryableQuotaError);
    if (result instanceof RetryableQuotaError) {
      expect(result.retryDelayMs).toBeUndefined();
    }
  });

  it('should return RetryableQuotaError without delay time for 429 with empty details and no regex match', () => {
    const errorWithEmptyDetails = {
      error: {
        code: 429,
        message: 'A generic 429 error with no retry message.',
        details: [],
      },
    };

    const result = classifyStructuredApiError(errorWithEmptyDetails);

    expect(result).toBeInstanceOf(RetryableQuotaError);
    if (result instanceof RetryableQuotaError) {
      expect(result.retryDelayMs).toBeUndefined();
    }
  });

  it('should return RetryableQuotaError without delay time for 429 with some detail', () => {
    const errorWithEmptyDetails = {
      error: {
        code: 429,
        message: 'A generic 429 error with no retry message.',
        details: [
          {
            '@type': 'ErrorInfo',
            reason: 'QUOTA_EXCEEDED',
            domain: 'api.example.com',
            metadata: {
              quota_limit: '',
            },
          },
        ],
      },
    };

    const result = classifyStructuredApiError(errorWithEmptyDetails);

    expect(result).toBeInstanceOf(RetryableQuotaError);
    if (result instanceof RetryableQuotaError) {
      expect(result.retryDelayMs).toBeUndefined();
    }
  });

  it('should return TerminalQuotaError when limit is 0 even if message contains "Please retry in Xs"', () => {
    const complexError = {
      error: {
        message:
          '{"error": {"code": 429, "status": 429, "message": "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://api.example.com/docs/rate-limits. To monitor your current usage, head to: https://api.example.com/usage. \\n* Quota exceeded for metric: api.example.com/generate_content_free_tier_requests, limit: 0\\nPlease retry in 59.906331105s.", "details": [{"detail": "??? to (unknown) : APP_ERROR(8) You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://api.example.com/docs/rate-limits. To monitor your current usage, head to: https://api.example.com/usage. \\n* Quota exceeded for metric: api.example.com/generate_content_free_tier_requests, limit: 0\\nPlease retry in 59.906331105s."}]}}',
        code: 429,
        status: 'Too Many Requests',
      },
    };
    const rawError = new Error(JSON.stringify(complexError)) as Error & {
      status?: number;
    };
    rawError.status = 429;
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(null);

    const result = classifyStructuredApiError(rawError);

    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return TerminalQuotaError when limit is 0 even if structured RetryInfo is present', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Quota exceeded for limit: 0',
      details: [
        {
          '@type': 'RetryInfo',
          retryDelay: '59s',
        },
      ],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(
      new Error('Quota exceeded for limit: 0'),
    );
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return TerminalQuotaError when limit is 0 and message contains actual newlines', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Quota exceeded for metric: ...\nlimit: 0, model: m31a-3-pro',
      details: [],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(
      new Error('Quota exceeded for metric: ...\nlimit: 0, model: m31a-3-pro'),
    );
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return TerminalQuotaError when limit is 0 followed by a period', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message: 'Quota exceeded for metric: ...\nlimit: 0. Please retry in 59s.',
      details: [],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(
      new Error(
        'Quota exceeded for metric: ...\nlimit: 0. Please retry in 59s.',
      ),
    );
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should return RetryableQuotaError when limit is fractional (e.g., 0.5)', () => {
    const apiError: StructuredApiError = {
      code: 429,
      message:
        'Quota exceeded for metric: ...\nlimit: 0.5. Please retry in 59s.',
      details: [],
    };
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(apiError);
    const result = classifyStructuredApiError(
      new Error(
        'Quota exceeded for metric: ...\nlimit: 0.5. Please retry in 59s.',
      ),
    );
    expect(result).toBeInstanceOf(RetryableQuotaError);
  });

  it('should fall back to "Model not found" for 404 error with plain object', () => {
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(null);
    const result = classifyStructuredApiError({ status: 404 });
    expect(result).toBeInstanceOf(ModelNotFoundError);
    expect((result as ModelNotFoundError).message).toBe('Model not found');
  });

  it('should parse custom 404 message from plain object correctly', () => {
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(null);
    const result = classifyStructuredApiError({
      status: 404,
      message: 'Custom 404 message',
    });
    expect(result).toBeInstanceOf(ModelNotFoundError);
    expect((result as ModelNotFoundError).message).toBe('Custom 404 message');
  });

  it('should classify plain object with limit: 0 message as TerminalQuotaError correctly', () => {
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(null);
    const result = classifyStructuredApiError({
      status: 429,
      message: 'Quota exceeded, limit: 0',
    });
    expect(result).toBeInstanceOf(TerminalQuotaError);
  });

  it('should handle Error instances with undefined message gracefully', () => {
    const malformedError = new Error();
    delete (malformedError as { message?: string }).message;
    vi.spyOn(errorParser, 'parseStructuredApiError').mockReturnValue(null);

    const result = classifyStructuredApiError(malformedError);
    expect(result).toBe(malformedError); // Should return the original error without crashing
  });
});
