import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import { retryWithBackoff } from './retry.js';
import { AuthType } from '../core/contentGenerator.js';
import { TerminalQuotaError } from './apiQuotaErrors.js';
import type { StructuredApiError } from './apiErrors.js';

vi.mock('node:fs');

describe('Shared Project Throttling Integration', () => {
  let mockApiError: StructuredApiError;

  beforeEach(() => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({
      isDirectory: () => true,
    } as fs.Stats);
    mockApiError = {
      code: 429,
      message:
        'Quota exceeded for metric: api.example.com/generate_content_requests',
      details: [
        {
          '@type': 'QuotaFailure',
          violations: [
            {
              quotaMetric: 'api.example.com/generate_content_requests',
              quotaId:
                'GenerateRequestsPerMinutePerProjectPerModel-SharedProject',
              quotaDimensions: {
                location: 'global',
                model: 'm31a-2.5-pro',
              },
              quotaValue: '0',
            },
          ],
        },
      ],
    };
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('fails completely when both Pro and Flash fallback models hit shared project quota limits', async () => {
    let currentModel = 'm31a-2.5-pro';
    const modelsAttempted: string[] = [];

    // Simulate API calls that fail on both models
    const mockApiCall = vi.fn().mockImplementation(async () => {
      modelsAttempted.push(currentModel);
      throw new TerminalQuotaError(
        `Quota exhausted for model ${currentModel} on shared project`,
        mockApiError,
      );
    });

    // Fallback handler changes the active model to Flash on persistent 429
    const mockPersistent429Callback = vi.fn(
      async (_authType?: string, _error?: unknown) => {
        if (currentModel === 'm31a-2.5-pro') {
          currentModel = 'm31a-2.5-flash';
          return 'm31a-2.5-flash';
        }
        return null; // No further fallback models
      },
    );

    const promise = retryWithBackoff(mockApiCall, {
      maxAttempts: 1,
      initialDelayMs: 1,
      maxDelayMs: 5,
      onPersistent429: mockPersistent429Callback,
      authType: AuthType.USE_NVIDIA_NIM,
    });

    await expect(promise).rejects.toThrow(
      'Quota exhausted for model m31a-2.5-flash on shared project',
    );

    // Check that both models were tried and both failed due to the shared project limits
    expect(modelsAttempted).toEqual(['m31a-2.5-pro', 'm31a-2.5-flash']);
    expect(mockPersistent429Callback).toHaveBeenCalledTimes(2);
  });

  it('does not append troubleshooting hint if a dedicated user project is set in environment', async () => {
    vi.stubEnv('API_PROJECT_ID', 'my-dedicated-project-123');

    const mockApiCall = vi
      .fn()
      .mockRejectedValue(
        new TerminalQuotaError('Daily limit reached', mockApiError),
      );

    const promise = retryWithBackoff(mockApiCall, {
      maxAttempts: 1,
      initialDelayMs: 1,
      maxDelayMs: 5,
      authType: AuthType.USE_NVIDIA_NIM,
    });

    const caughtError = await promise.catch((e) => e);
    const errorMsg =
      caughtError instanceof Error ? caughtError.message : String(caughtError);
    expect(errorMsg).not.toContain('💡 Tip:');
  });

  it('does not append troubleshooting hint for API key auth types', async () => {
    vi.stubEnv('API_PROJECT_ID', '');

    const mockApiCall = vi
      .fn()
      .mockRejectedValue(
        new TerminalQuotaError('Daily limit reached', mockApiError),
      );

    const promise = retryWithBackoff(mockApiCall, {
      maxAttempts: 1,
      initialDelayMs: 1,
      maxDelayMs: 5,
      authType: AuthType.USE_NVIDIA_NIM, // API Key auth type
    });

    const caughtError = await promise.catch((e) => e);
    const errorMsg =
      caughtError instanceof Error ? caughtError.message : String(caughtError);
    expect(errorMsg).not.toContain('💡 Tip:');
  });
});
