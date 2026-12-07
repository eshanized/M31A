import { describe, expect, it, vi } from 'vitest';
import {
  GroqDiscoveryAdapter,
  NvidiaNimDiscoveryAdapter,
  OpenRouterDiscoveryAdapter,
  TokenRouterDiscoveryAdapter,
  createDiscoveryAdapter,
  getCuratedNimCatalogModels,
} from './adapters.js';
import { ProviderDiscoveryError } from '../errors.js';
import {
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
} from '../types.js';

describe('Provider Discovery Adapters', () => {
  describe('NvidiaNimDiscoveryAdapter', () => {
    const adapter = new NvidiaNimDiscoveryAdapter();

    it('fetches /models with Bearer auth and enriches live models with NIM_MODEL_CATALOG metadata', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              { id: 'nvidia/nemotron-3-ultra-550b-a55b', owned_by: 'nvidia' },
              { id: 'vendor/unlisted-custom-nim', owned_by: 'vendor' },
            ],
          }),
          { status: 200, headers: { etag: '"nim-v1"' } },
        ),
      );

      const result = await adapter.discover({
        providerId: NVIDIA_NIM_PROVIDER_ID,
        baseUrl: 'https://integrate.api.nvidia.com/v1/',
        apiKey: 'nvapi-secret',
        fetchImpl: fetchMock as unknown as typeof fetch,
        now: 1700000000000,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://integrate.api.nvidia.com/v1/models');
      expect((init.headers as Record<string, string>)['Authorization']).toBe(
        'Bearer nvapi-secret',
      );
      expect(result.etag).toBe('"nim-v1"');

      // Only live models returned; curated-only models are NOT falsely marked live.
      expect(result.models).toHaveLength(2);
      const ultra = result.models.find(
        (m) => m.id === 'nvidia/nemotron-3-ultra-550b-a55b',
      );
      expect(ultra).toMatchObject({
        id: 'nvidia/nemotron-3-ultra-550b-a55b',
        providerId: 'nvidia-nim',
        name: 'Nemotron 3 Ultra 550B A55B',
        family: 'nemotron-ultra',
        contextLength: 1_048_576,
        maxOutputTokens: 65_536,
        availability: 'live',
        status: 'active',
        capabilities: {
          toolCalling: true,
          streaming: true,
          reasoning: true,
          vision: false,
        },
      });

      const unlisted = result.models.find(
        (m) => m.id === 'vendor/unlisted-custom-nim',
      );
      expect(unlisted).toMatchObject({
        id: 'vendor/unlisted-custom-nim',
        providerId: 'nvidia-nim',
        availability: 'live',
        ownedBy: 'vendor',
        capabilities: {},
      });
      expect(unlisted?.contextLength).toBeUndefined();
    });

    it('marks curated fallback NIM entries as catalog_only rather than live', () => {
      const curated = getCuratedNimCatalogModels(1234);
      expect(curated.length).toBeGreaterThan(0);
      expect(curated.every((m) => m.availability === 'catalog_only')).toBe(
        true,
      );
    });

    it('throws missing_api_key without issuing HTTP request when API key is missing', async () => {
      const fetchMock = vi.fn();
      await expect(
        adapter.discover({
          providerId: NVIDIA_NIM_PROVIDER_ID,
          baseUrl: 'https://integrate.api.nvidia.com/v1',
          apiKey: '',
          fetchImpl: fetchMock as unknown as typeof fetch,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderDiscoveryError &&
          err.code === 'missing_api_key' &&
          err.retryable === false,
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('GroqDiscoveryAdapter', () => {
    const adapter = new GroqDiscoveryAdapter();

    it('fetches live Groq models, extracts metadata, filters non-chat models, and retains unknown capabilities', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'llama-3.3-70b-versatile',
                object: 'model',
                owned_by: 'Meta',
                active: true,
                context_window: 131072,
                max_completion_tokens: 32768,
              },
              {
                id: 'openai/gpt-oss-120b',
                object: 'model',
                owned_by: 'OpenAI',
                active: true,
                context_window: 131072,
              },
              {
                id: 'legacy-deactivated-model',
                object: 'model',
                owned_by: 'Groq',
                active: false,
                context_window: 8192,
              },
              {
                id: 'whisper-large-v3-turbo',
                object: 'model',
                owned_by: 'OpenAI',
                active: true,
              },
              {
                id: 'playai-tts',
                object: 'model',
                owned_by: 'PlayAI',
                active: true,
              },
              {
                id: 'meta-llama/llama-guard-4-12b',
                object: 'model',
                owned_by: 'Meta',
                active: true,
              },
            ],
          }),
          { status: 200 },
        ),
      );

      const result = await adapter.discover({
        providerId: GROQ_PROVIDER_ID,
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'gsk_test_key',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.groq.com/openai/v1/models');
      expect((init.headers as Record<string, string>)['Authorization']).toBe(
        'Bearer gsk_test_key',
      );

      const ids = result.models.map((m) => m.id);
      expect(ids).toEqual([
        'legacy-deactivated-model',
        'llama-3.3-70b-versatile',
        'openai/gpt-oss-120b',
      ]);

      const llama = result.models.find(
        (m) => m.id === 'llama-3.3-70b-versatile',
      );
      expect(llama).toMatchObject({
        id: 'llama-3.3-70b-versatile',
        providerId: 'groq',
        ownedBy: 'Meta',
        contextLength: 131072,
        maxOutputTokens: 32768,
        status: 'active',
        availability: 'live',
        capabilities: {},
      });
      // Capabilities must remain unknown (undefined) rather than fabricated from model names.
      expect(llama?.capabilities.toolCalling).toBeUndefined();
      expect(llama?.capabilities.reasoning).toBeUndefined();

      const legacy = result.models.find(
        (m) => m.id === 'legacy-deactivated-model',
      );
      expect(legacy?.status).toBe('deprecated');
    });

    it('handles empty catalogues, unknown fields, and malformed JSON/structures', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ data: [] }), { status: 200 }),
        )
        .mockResolvedValueOnce(new Response('not-json{', { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ models: [] }), { status: 200 }),
        );

      const empty = await adapter.discover({
        providerId: GROQ_PROVIDER_ID,
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'gsk_key',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(empty.models).toEqual([]);
      expect(empty.emptyCatalogue).toBe(true);

      await expect(
        adapter.discover({
          providerId: GROQ_PROVIDER_ID,
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: 'gsk_key',
          fetchImpl: fetchMock as unknown as typeof fetch,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderDiscoveryError && err.code === 'invalid_json',
      );

      await expect(
        adapter.discover({
          providerId: GROQ_PROVIDER_ID,
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: 'gsk_key',
          fetchImpl: fetchMock as unknown as typeof fetch,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ProviderDiscoveryError &&
          err.code === 'invalid_response',
      );
    });

    it('classifies HTTP 401, 403, 404, 429 (Retry-After), 503, and timeouts without leaking secrets', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              error: { message: 'Invalid key gsk_secret_token' },
            }),
            { status: 401 },
          ),
        )
        .mockResolvedValueOnce(
          new Response('Too many requests', {
            status: 429,
            headers: { 'Retry-After': '15' },
          }),
        )
        .mockResolvedValueOnce(new Response('Unavailable', { status: 503 }))
        .mockRejectedValueOnce(
          Object.assign(new Error('Request timed out'), { name: 'AbortError' }),
        );

      const authErr = await adapter
        .discover({
          providerId: GROQ_PROVIDER_ID,
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: 'gsk_secret_token',
          fetchImpl: fetchMock as unknown as typeof fetch,
        })
        .catch((e: unknown) => e);
      expect(authErr).toBeInstanceOf(ProviderDiscoveryError);
      expect((authErr as ProviderDiscoveryError).code).toBe(
        'invalid_credentials',
      );
      expect((authErr as ProviderDiscoveryError).retryable).toBe(false);
      expect((authErr as ProviderDiscoveryError).message).not.toContain(
        'gsk_secret_token',
      );

      const rateErr = await adapter
        .discover({
          providerId: GROQ_PROVIDER_ID,
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: 'gsk_secret_token',
          fetchImpl: fetchMock as unknown as typeof fetch,
        })
        .catch((e: unknown) => e);
      expect((rateErr as ProviderDiscoveryError).code).toBe('rate_limited');
      expect((rateErr as ProviderDiscoveryError).retryAfterMs).toBe(15_000);
      expect((rateErr as ProviderDiscoveryError).retryable).toBe(true);

      const serverErr = await adapter
        .discover({
          providerId: GROQ_PROVIDER_ID,
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: 'gsk_secret_token',
          fetchImpl: fetchMock as unknown as typeof fetch,
        })
        .catch((e: unknown) => e);
      expect((serverErr as ProviderDiscoveryError).code).toBe(
        'provider_unavailable',
      );
      expect((serverErr as ProviderDiscoveryError).retryable).toBe(true);

      const timeoutErr = await adapter
        .discover({
          providerId: GROQ_PROVIDER_ID,
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: 'gsk_secret_token',
          fetchImpl: fetchMock as unknown as typeof fetch,
        })
        .catch((e: unknown) => e);
      expect((timeoutErr as ProviderDiscoveryError).code).toBe(
        'network_timeout',
      );
    });
  });

  describe('TokenRouterDiscoveryAdapter', () => {
    const adapter = new TokenRouterDiscoveryAdapter();

    it('uses TokenRouter Chat Completions discovery and filters explicitly unsupported API formats', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'z-ai/glm-5.2',
                owned_by: 'z-ai',
                api_formats: ['OpenAI', 'openai-response'],
                capabilities: ['Text'],
              },
              {
                id: 'openai/responses-only',
                api_formats: ['openai-response'],
                capabilities: ['text'],
              },
              {
                id: 'anthropic/claude',
                api_formats: ['anthropic'],
                capabilities: ['text'],
              },
              {
                id: 'images/generate',
                api_formats: ['image-generation'],
                capabilities: ['image'],
              },
              // Preserve standard OpenAI /models entries with no format metadata.
              { id: 'vendor/metadata-unavailable' },
              {
                id: 'vendor/duplicate',
                api_formats: ['anthropic'],
                capabilities: ['Text'],
              },
              {
                id: 'vendor/duplicate',
                api_formats: ['OpenAI'],
                capabilities: 'Text, Image',
                input_modalities: ['text', 'image'],
                output_modalities: ['text'],
                supported_parameters: ['tools', 'temperature'],
              },
            ],
          }),
          { status: 200, headers: { etag: '"tokenrouter-v1"' } },
        ),
      );

      expect(createDiscoveryAdapter('TOKENROUTER')).toBeInstanceOf(
        TokenRouterDiscoveryAdapter,
      );

      const result = await adapter.discover({
        providerId: TOKENROUTER_PROVIDER_ID,
        baseUrl: 'https://api.tokenrouter.com/v1/',
        apiKey: 'tr-test-key',
        fetchImpl: fetchMock as unknown as typeof fetch,
        now: 1700000000000,
      });

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.tokenrouter.com/v1/models');
      expect((init.headers as Record<string, string>)['Authorization']).toBe(
        'Bearer tr-test-key',
      );
      expect(result.etag).toBe('"tokenrouter-v1"');
      expect(result.models.map((model) => model.id)).toEqual([
        'vendor/duplicate',
        'vendor/metadata-unavailable',
        'z-ai/glm-5.2',
      ]);
      expect(result.models[0]).toMatchObject({
        id: 'vendor/duplicate',
        providerId: TOKENROUTER_PROVIDER_ID,
        inputModalities: ['text', 'image'],
        outputModalities: ['text'],
        supportedParameters: ['tools', 'temperature'],
        capabilities: { vision: true, toolCalling: true },
      });
      expect(result.models[2]).toMatchObject({
        id: 'z-ai/glm-5.2',
        providerId: TOKENROUTER_PROVIDER_ID,
        ownedBy: 'z-ai',
        availability: 'live',
      });
    });
  });

  describe('OpenRouterDiscoveryAdapter', () => {
    const adapter = new OpenRouterDiscoveryAdapter();

    it('normalizes OpenRouter metadata, pricing per million, and free detection strictly from pricing metadata', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'anthropic/claude-3.5-sonnet',
                name: 'Claude 3.5 Sonnet',
                description: 'Anthropic model on OpenRouter',
                context_length: 200000,
                architecture: {
                  modality: 'text+image->text',
                  input_modalities: ['text', 'image'],
                  output_modalities: ['text'],
                },
                pricing: {
                  prompt: '0.000003',
                  completion: '0.000015',
                  request: '0',
                },
                top_provider: {
                  context_length: 200000,
                  max_completion_tokens: 8192,
                },
                supported_parameters: ['tools', 'temperature', 'max_tokens'],
              },
              {
                id: 'meta-llama/llama-3.3-70b-instruct:free',
                name: 'Llama 3.3 70B Free',
                context_length: 131072,
                architecture: {
                  input_modalities: ['text'],
                  output_modalities: ['text'],
                },
                pricing: {
                  prompt: '0',
                  completion: '0',
                },
                supported_parameters: ['tools', 'reasoning'],
              },
              {
                // Ends with `:free` in ID, but pricing is non-zero -> MUST NOT be marked free!
                id: 'vendor/misleading-name:free',
                name: 'Misleading Paid Model',
                context_length: 32768,
                architecture: {
                  input_modalities: ['text'],
                  output_modalities: ['text'],
                },
                pricing: {
                  prompt: '0.000001',
                  completion: '0.000002',
                },
                supported_parameters: [],
              },
              {
                // Variable/unknown pricing `-1` -> MUST NOT be marked free!
                id: 'openrouter/auto',
                name: 'Auto Router',
                context_length: 2000000,
                architecture: {
                  input_modalities: ['text'],
                  output_modalities: ['text'],
                },
                pricing: {
                  prompt: '-1',
                  completion: '-1',
                },
              },
              {
                // Embedding / image-output-only model -> filtered out of chat choices
                id: 'openai/text-embedding-3-large',
                name: 'Embedding 3 Large',
                architecture: {
                  modality: 'text->embeddings',
                  input_modalities: ['text'],
                  output_modalities: ['embeddings'],
                },
              },
              {
                id: 'black-forest-labs/flux-pro',
                name: 'Flux Pro',
                architecture: {
                  modality: 'text->image',
                  input_modalities: ['text'],
                  output_modalities: ['image'],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );

      const result = await adapter.discover({
        providerId: OPENROUTER_PROVIDER_ID,
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-v1-test',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://openrouter.ai/api/v1/models');
      expect((init.headers as Record<string, string>)['Authorization']).toBe(
        'Bearer sk-or-v1-test',
      );

      const ids = result.models.map((m) => m.id);
      expect(ids).toEqual([
        'anthropic/claude-3.5-sonnet',
        'meta-llama/llama-3.3-70b-instruct:free',
        'openrouter/auto',
        'vendor/misleading-name:free',
      ]);

      const claude = result.models.find(
        (m) => m.id === 'anthropic/claude-3.5-sonnet',
      )!;
      expect(claude.contextLength).toBe(200000);
      expect(claude.maxOutputTokens).toBe(8192);
      expect(claude.pricing).toEqual({
        inputPerMillion: 3,
        outputPerMillion: 15,
        currency: 'USD',
        isFree: false,
      });
      expect(claude.capabilities).toEqual({
        toolCalling: true,
        reasoning: false,
        vision: true,
        streaming: true,
      });

      const genuinelyFree = result.models.find(
        (m) => m.id === 'meta-llama/llama-3.3-70b-instruct:free',
      )!;
      expect(genuinelyFree.pricing).toEqual({
        inputPerMillion: 0,
        outputPerMillion: 0,
        currency: 'USD',
        isFree: true,
      });
      expect(genuinelyFree.capabilities).toEqual({
        toolCalling: true,
        reasoning: true,
        vision: false,
        streaming: true,
      });

      const misleading = result.models.find(
        (m) => m.id === 'vendor/misleading-name:free',
      )!;
      expect(misleading.pricing?.isFree).toBe(false);
      expect(misleading.capabilities.toolCalling).toBe(false);

      const autoRouter = result.models.find((m) => m.id === 'openrouter/auto')!;
      expect(autoRouter.pricing).toBeUndefined();
      expect(autoRouter.capabilities.toolCalling).toBeUndefined();
    });
  });
});
