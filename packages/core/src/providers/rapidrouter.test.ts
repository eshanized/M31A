import { describe, expect, it, vi } from 'vitest';
import { createBuiltInProvider } from './registry.js';
import {
  RAPIDROUTER_API_KEY_ENV,
  RAPIDROUTER_BASE_URL_ENV,
  RAPIDROUTER_DEFAULT_BASE_URL,
  RAPIDROUTER_DEFAULT_MODEL,
  RAPIDROUTER_MODEL_ENV,
  RAPIDROUTER_PROVIDER_ID,
  getProviderMetadata,
  isBuiltInProviderId,
} from './types.js';
import {
  RapidRouterDiscoveryAdapter,
  createDiscoveryAdapter,
} from './catalogue/adapters.js';
import { classifyHttpDiscoveryError } from './errors.js';
import { resolveModelForProvider } from './modelResolution.js';

describe('RapidRouter provider', () => {
  it('registers isolated env configuration and the documented automatic model', () => {
    const provider = createBuiltInProvider(RAPIDROUTER_PROVIDER_ID, {
      [RAPIDROUTER_API_KEY_ENV]: 'rr-test-key',
      [RAPIDROUTER_BASE_URL_ENV]: 'https://rapidrouter.example/v1/',
      [RAPIDROUTER_MODEL_ENV]: 'vendor/pinned-model',
    });

    expect(isBuiltInProviderId('RAPIDROUTER')).toBe(true);
    expect(getProviderMetadata(RAPIDROUTER_PROVIDER_ID)).toMatchObject({
      id: RAPIDROUTER_PROVIDER_ID,
      displayName: 'RapidRouter',
      defaultBaseUrl: RAPIDROUTER_DEFAULT_BASE_URL,
      apiKeyEnvVar: RAPIDROUTER_API_KEY_ENV,
      baseUrlEnvVar: RAPIDROUTER_BASE_URL_ENV,
      modelEnvVar: RAPIDROUTER_MODEL_ENV,
      requiresApiKey: true,
      supportsLiveDiscovery: true,
    });
    expect(provider).toEqual({
      id: RAPIDROUTER_PROVIDER_ID,
      baseUrl: 'https://rapidrouter.example/v1',
      apiKey: 'rr-test-key',
      model: 'vendor/pinned-model',
    });

    expect(createBuiltInProvider(RAPIDROUTER_PROVIDER_ID, {})).toMatchObject({
      id: RAPIDROUTER_PROVIDER_ID,
      baseUrl: RAPIDROUTER_DEFAULT_BASE_URL,
      apiKey: '',
      model: RAPIDROUTER_DEFAULT_MODEL,
    });
  });

  it('discovers model metadata without rewriting IDs or treating unavailable models as live', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/key')) {
        return new Response(
          JSON.stringify({ ok: true, data: { label: 'test' } }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'rapidrouter/auto',
              name: 'RapidRouter Auto',
              owned_by: 'rapidrouter',
              available: true,
              context_length: 131072,
              max_output_tokens: 8192,
              input_modalities: ['text', 'image'],
              output_modalities: ['text'],
              capabilities: {
                tools: true,
                json: true,
                reasoning: true,
                vision: true,
                audio: false,
              },
              pricing: {
                input_per_m: '0.35',
                output_per_m: '1.2',
              },
            },
            {
              id: 'vendor/temporarily-unavailable',
              available: false,
              owned_by: 'vendor',
            },
          ],
        }),
        { status: 200, headers: { etag: '"rapidrouter-v1"' } },
      );
    });

    const adapter = createDiscoveryAdapter(RAPIDROUTER_PROVIDER_ID);
    expect(adapter).toBeInstanceOf(RapidRouterDiscoveryAdapter);
    const result = await adapter.discover({
      providerId: RAPIDROUTER_PROVIDER_ID,
      baseUrl: RAPIDROUTER_DEFAULT_BASE_URL,
      apiKey: 'rr-test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: 1700000000000,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const authCall = fetchMock.mock.calls.find(([callUrl]) =>
      String(callUrl).endsWith('/auth/key'),
    ) as [string, RequestInit] | undefined;
    expect(authCall?.[0]).toBe('https://rapidrouter.ai/api/v1/auth/key');
    const modelsCall = fetchMock.mock.calls.find(([callUrl]) =>
      String(callUrl).endsWith('/models'),
    ) as [string, RequestInit] | undefined;
    expect(modelsCall?.[0]).toBe('https://rapidrouter.ai/api/v1/models');
    expect(
      (modelsCall?.[1].headers as Record<string, string>)['Authorization'],
    ).toBe('Bearer rr-test-key');
    expect(result.etag).toBe('"rapidrouter-v1"');
    expect(result.models).toHaveLength(2);
    expect(result.models[0]).toMatchObject({
      id: 'rapidrouter/auto',
      providerId: RAPIDROUTER_PROVIDER_ID,
      name: 'RapidRouter Auto',
      ownedBy: 'rapidrouter',
      contextLength: 131072,
      maxOutputTokens: 8192,
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      availability: 'live',
      pricing: {
        inputPerMillion: 0.35,
        outputPerMillion: 1.2,
        currency: 'USD',
        isFree: false,
      },
      capabilities: {
        toolCalling: true,
        reasoning: true,
        vision: true,
        jsonMode: true,
        audio: false,
      },
    });
    expect(result.models[1]).toMatchObject({
      id: 'vendor/temporarily-unavailable',
      availability: 'unavailable',
    });
  });

  it('requires an API key before model discovery', async () => {
    const adapter = new RapidRouterDiscoveryAdapter();
    await expect(
      adapter.discover({
        providerId: RAPIDROUTER_PROVIDER_ID,
        baseUrl: RAPIDROUTER_DEFAULT_BASE_URL,
        apiKey: '  ',
      }),
    ).rejects.toMatchObject({
      code: 'missing_api_key',
      message: expect.stringContaining('RAPIDROUTER_API_KEY'),
    });
  });

  it('resolves auto to RapidRouter Auto without changing the global NIM default', () => {
    expect(
      resolveModelForProvider('auto', { providerId: RAPIDROUTER_PROVIDER_ID }),
    ).toEqual({
      providerId: RAPIDROUTER_PROVIDER_ID,
      modelId: RAPIDROUTER_DEFAULT_MODEL,
    });
  });

  it('classifies HTTP 402 as an exhausted provider credit or budget', () => {
    expect(
      classifyHttpDiscoveryError(
        RAPIDROUTER_PROVIDER_ID,
        402,
        '{"error":{"message":"Account credits exhausted"}}',
      ),
    ).toMatchObject({
      providerId: RAPIDROUTER_PROVIDER_ID,
      code: 'insufficient_credits',
      status: 402,
      retryable: false,
    });
  });
});
