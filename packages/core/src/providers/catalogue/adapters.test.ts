import { describe, expect, it, vi } from 'vitest';
import {
  GroqDiscoveryAdapter,
  NvidiaNimDiscoveryAdapter,
  OpenRouterDiscoveryAdapter,
  OrcaRouterDiscoveryAdapter,
  RapidRouterDiscoveryAdapter,
  TokenRouterDiscoveryAdapter,
  createDiscoveryAdapter,
  getCuratedNimCatalogModels,
} from './adapters.js';
import { ProviderDiscoveryError } from '../errors.js';
import {
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_DEFAULT_BASE_URL,
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_PROVIDER_ID,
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
              { id: 'qwen/qwen4-35b-a3b', owned_by: 'qwen' },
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
      const qwen = result.models.find((m) => m.id === 'qwen/qwen4-35b-a3b');
      expect(qwen).toMatchObject({
        id: 'qwen/qwen4-35b-a3b',
        providerId: 'nvidia-nim',
        name: 'Qwen4 35B-A3B',
        family: 'qwen',
        contextLength: 1_048_576,
        maxOutputTokens: 1_048_576,
        availability: 'live',
        status: 'active',
        capabilities: {
          toolCalling: true,
          streaming: true,
          reasoning: true,
          vision: true,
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

    it('marks curated fallback NIM entries as catalog_only and free rather than live', () => {
      const curated = getCuratedNimCatalogModels(1234);
      expect(curated.length).toBeGreaterThan(0);
      expect(curated.every((m) => m.availability === 'catalog_only')).toBe(
        true,
      );
      expect(curated.every((m) => m.pricing?.isFree === true)).toBe(true);
    });

    it('parses inline NIM /v1/models capability fields, filters non-chat endpoints, and enriches from models.dev', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'moonshotai/kimi-k3.1-pro',
                owned_by: 'moonshotai',
                context_window: 1048576,
                model_type: 'vlm',
                supports_thinking: true,
                supports_tools: true,
              },
              {
                id: 'mistralai/mistral-large-4-1t-a52b',
                owned_by: 'mistralai',
              },
              {
                id: 'google/gemma-3-12b-it',
                owned_by: 'google',
              },
              {
                // Non-chat endpoint must be filtered out
                id: 'perplexity-ai/pplx-decider-v1.3',
                supported_endpoints: ['/v1/decisions', '/v1/systemone'],
              },
              {
                // Image-generation model identified via models.dev nvidia modalities -> filtered out
                id: 'qwen/qwen-image',
                owned_by: 'qwen',
              },
            ],
          }),
          { status: 200 },
        ),
      );

      const enrichmentFetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            nvidia: {
              models: {
                'moonshotai/kimi-k3.1-pro': {
                  name: 'Kimi K3.1 Pro',
                  tool_call: true,
                  reasoning: true,
                  modalities: {
                    input: ['text', 'image', 'video'],
                    output: ['text'],
                  },
                  limit: { context: 1048576, output: 65536 },
                  cost: { input: 0, output: 0 },
                },
                'mistralai/mistral-large-4-1t-a52b': {
                  name: 'Mistral Large 4',
                  tool_call: true,
                  reasoning: true,
                  modalities: { input: ['text', 'image'], output: ['text'] },
                  limit: { context: 262144, output: 262144 },
                  cost: { input: 0, output: 0 },
                },
                'qwen/qwen-image': {
                  tool_call: false,
                  reasoning: false,
                  modalities: { input: ['text'], output: ['image'] },
                  limit: { context: 0, output: 0 },
                  cost: { input: 0, output: 0 },
                },
              },
            },
            openrouter: {
              models: {
                'google/gemma-3-12b-it': {
                  name: 'Gemma 3 12B IT',
                  tool_call: false,
                  reasoning: false,
                  modalities: { input: ['text', 'image'], output: ['text'] },
                  limit: { context: 131072, output: 8192 },
                  cost: { input: 0.04, output: 0.13 },
                },
              },
            },
          }),
          { status: 200 },
        ),
      );

      const result = await adapter.discover({
        providerId: NVIDIA_NIM_PROVIDER_ID,
        baseUrl: 'https://integrate.api.nvidia.com/v1',
        apiKey: 'nvapi-secret',
        fetchImpl: fetchMock as unknown as typeof fetch,
        enrichmentFetchImpl: enrichmentFetchMock as unknown as typeof fetch,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(enrichmentFetchMock).toHaveBeenCalledTimes(1);
      expect(result.models.map((m) => m.id)).toEqual([
        'google/gemma-3-12b-it',
        'mistralai/mistral-large-4-1t-a52b',
        'moonshotai/kimi-k3.1-pro',
      ]);

      const kimi = result.models.find(
        (m) => m.id === 'moonshotai/kimi-k3.1-pro',
      )!;
      expect(kimi.contextLength).toBe(1048576);
      expect(kimi.maxOutputTokens).toBe(65536);
      expect(kimi.capabilities).toEqual({
        toolCalling: true,
        reasoning: true,
        vision: true,
        streaming: true,
      });
      expect(kimi.pricing).toEqual({
        inputPerMillion: 0,
        outputPerMillion: 0,
        currency: 'USD',
        isFree: true,
      });

      const mistral = result.models.find(
        (m) => m.id === 'mistralai/mistral-large-4-1t-a52b',
      )!;
      expect(mistral.contextLength).toBe(262144);
      expect(mistral.maxOutputTokens).toBe(262144);
      expect(mistral.capabilities).toEqual({
        toolCalling: true,
        reasoning: true,
        vision: true,
        streaming: true,
      });
      expect(mistral.pricing).toEqual({
        inputPerMillion: 0,
        outputPerMillion: 0,
        currency: 'USD',
        isFree: true,
      });

      // Fallback from openrouter section enriches technical specs without copying OpenRouter pricing
      const gemma = result.models.find(
        (m) => m.id === 'google/gemma-3-12b-it',
      )!;
      expect(gemma.contextLength).toBe(131072);
      expect(gemma.capabilities).toEqual({
        toolCalling: false,
        reasoning: false,
        vision: true,
        streaming: true,
      });
      expect(gemma.pricing).toBeUndefined();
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

    it('enriches TokenRouter pricing from /api/pricing and missing technical specs from models.dev without fabricating free status', async () => {
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === 'https://api.tokenrouter.com/v1/models') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'deepseek/deepseek-v4.1-flash-1017-free',
                  owned_by: 'deepseek',
                },
                {
                  id: 'z-ai/glm-5.3-flash',
                  owned_by: 'z-ai',
                },
                {
                  // Has `:free` in ID, but /api/pricing has non-zero ratio -> MUST NOT be marked free
                  id: 'vendor/misleading-model:free',
                  owned_by: 'vendor',
                },
                {
                  // Non-chat image/video models identified by /api/pricing tags -> filtered out
                  id: 'microsoft/mai-image-2.7',
                  owned_by: 'microsoft',
                },
                {
                  id: 'wan3.0-video',
                },
                {
                  // Explicit context_length from /v1/models must not be overwritten by models.dev
                  id: 'google/gemini-3.8-flash',
                  context_length: 512000,
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url === 'https://api.tokenrouter.com/api/pricing') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  model_name: 'deepseek/deepseek-v4.1-flash-1017-free',
                  tags: 'Text',
                  quota_type: 0,
                  model_ratio: 0,
                  completion_ratio: 1,
                  model_price: 0,
                  supported_endpoint_types: ['openai', 'openai-response'],
                },
                {
                  model_name: 'z-ai/glm-5.3-flash',
                  tags: 'Text',
                  quota_type: 0,
                  model_ratio: 0.0375,
                  completion_ratio: 3.3333333333333335,
                  model_price: 0,
                  supported_endpoint_types: ['openai'],
                },
                {
                  model_name: 'vendor/misleading-model:free',
                  tags: 'Text',
                  quota_type: 0,
                  model_ratio: 0.5,
                  completion_ratio: 2,
                  model_price: 0,
                },
                {
                  model_name: 'microsoft/mai-image-2.7',
                  tags: 'Image',
                  quota_type: 0,
                  model_ratio: 2.5,
                  completion_ratio: 1,
                  supported_endpoint_types: ['openai'],
                },
                {
                  model_name: 'wan3.0-video',
                  tags: 'Video',
                  quota_type: 1,
                  model_ratio: 0,
                  model_price: 0.11,
                  supported_endpoint_types: ['video-generation'],
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url === 'https://models.dev/api.json') {
          return new Response(
            JSON.stringify({
              openrouter: {
                models: {
                  'deepseek/deepseek-v4.1-flash-1017': {
                    name: 'DeepSeek V4.1 Flash 1017',
                    tool_call: true,
                    reasoning: true,
                    modalities: { input: ['text'], output: ['text'] },
                    limit: { context: 1048576, output: 384000 },
                    cost: { input: 0.045, output: 0.25 },
                  },
                  'z-ai/glm-5.3-flash': {
                    name: 'GLM 5.3 Flash',
                    tool_call: true,
                    reasoning: true,
                    modalities: { input: ['text', 'image'], output: ['text'] },
                    limit: { context: 1000000, input: 850000, output: 50000 },
                  },
                },
              },
              google: {
                models: {
                  'gemini-3.8-flash': {
                    name: 'Gemini 3.8 Flash',
                    tool_call: true,
                    reasoning: false,
                    modalities: { input: ['text', 'image'], output: ['text'] },
                    limit: { context: 1048576, output: 65536 },
                  },
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response('Not found', { status: 404 });
      });

      const result = await adapter.discover({
        providerId: TOKENROUTER_PROVIDER_ID,
        baseUrl: 'https://api.tokenrouter.com/v1',
        apiKey: 'tr-test-key',
        fetchImpl: fetchMock as unknown as typeof fetch,
        enrichmentFetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(result.models.map((m) => m.id)).toEqual([
        'deepseek/deepseek-v4.1-flash-1017-free',
        'google/gemini-3.8-flash',
        'vendor/misleading-model:free',
        'z-ai/glm-5.3-flash',
      ]);

      const freeModel = result.models.find(
        (m) => m.id === 'deepseek/deepseek-v4.1-flash-1017-free',
      )!;
      expect(freeModel.pricing).toEqual({
        inputPerMillion: 0,
        outputPerMillion: 0,
        currency: 'USD',
        isFree: true,
      });
      expect(freeModel.contextLength).toBe(1048576);
      expect(freeModel.maxOutputTokens).toBe(384000);
      expect(freeModel.capabilities).toEqual({
        toolCalling: true,
        reasoning: true,
        vision: false,
        streaming: true,
      });

      const paidGlm = result.models.find((m) => m.id === 'z-ai/glm-5.3-flash')!;
      expect(paidGlm.pricing).toEqual({
        inputPerMillion: 0.075,
        outputPerMillion: 0.25,
        currency: 'USD',
        isFree: false,
      });
      expect(paidGlm.contextLength).toBe(1000000);
      expect(paidGlm.maxInputTokens).toBe(850000);
      expect(paidGlm.maxOutputTokens).toBe(50000);
      expect(paidGlm.capabilities).toEqual({
        toolCalling: true,
        reasoning: true,
        vision: true,
        streaming: true,
      });

      const misleading = result.models.find(
        (m) => m.id === 'vendor/misleading-model:free',
      )!;
      expect(misleading.pricing).toEqual({
        inputPerMillion: 1,
        outputPerMillion: 2,
        currency: 'USD',
        isFree: false,
      });

      const explicitCtx = result.models.find(
        (m) => m.id === 'google/gemini-3.8-flash',
      )!;
      // Preserves explicit /v1/models context_length rather than overwriting from models.dev
      expect(explicitCtx.contextLength).toBe(512000);
      expect(explicitCtx.capabilities.toolCalling).toBe(true);
      expect(explicitCtx.capabilities.vision).toBe(true);
    });

    it('strips control characters in tags, filters system-one/gemini-image endpoints, preserves baseUrl prefix & headers, and never routes models.dev through provider fetchImpl', async () => {
      const providerCalls: Array<{ url: string; headers?: HeadersInit }> = [];
      const fetchMock = vi.fn(
        async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.toString();
          providerCalls.push({ url, headers: init?.headers });
          if (url === 'https://proxy.example.com/tokenrouter/v1/models') {
            return new Response(
              JSON.stringify({
                data: [
                  { id: 'anthropic/claude-opus-5.6' },
                  { id: 'typesafe/jev-1.14' },
                  { id: 'google/gemini-3-pro-image' },
                  { id: 'z-ai/glm-5.3' },
                ],
              }),
              { status: 200 },
            );
          }
          if (url === 'https://proxy.example.com/tokenrouter/api/pricing') {
            return new Response(
              JSON.stringify({
                data: [
                  {
                    model_name: 'anthropic/claude-opus-5.6',
                    tags: '\u0008Text',
                    quota_type: 0,
                    model_ratio: 2.5,
                    completion_ratio: 5,
                    supported_endpoint_types: ['anthropic', 'openai'],
                  },
                  {
                    model_name: 'typesafe/jev-1.14',
                    tags: 'Text',
                    quota_type: 0,
                    model_ratio: 0.021,
                    completion_ratio: 0,
                    supported_endpoint_types: ['system-one'],
                  },
                  {
                    model_name: 'google/gemini-3-pro-image',
                    tags: 'Text,Image',
                    quota_type: 0,
                    model_ratio: 1,
                    completion_ratio: 6,
                    supported_endpoint_types: ['gemini'],
                  },
                  {
                    model_name: 'z-ai/glm-5.3',
                    tags: 'Text',
                    quota_type: 0,
                    model_ratio: 0.385,
                    completion_ratio: 3,
                    supported_endpoint_types: ['openai'],
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response('Unexpected URL', { status: 500 });
        },
      );

      const result = await adapter.discover({
        providerId: TOKENROUTER_PROVIDER_ID,
        baseUrl: 'https://proxy.example.com/tokenrouter/v1',
        apiKey: 'tr-test-key',
        headers: { 'X-Custom-Proxy': 'yes' },
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(result.models.map((m) => m.id)).toEqual([
        'anthropic/claude-opus-5.6',
        'z-ai/glm-5.3',
      ]);
      // Provider fetchImpl must never receive third-party models.dev requests.
      expect(providerCalls.some((c) => c.url.includes('models.dev'))).toBe(
        false,
      );
      const pricingCall = providerCalls.find((c) =>
        c.url.endsWith('/tokenrouter/api/pricing'),
      );
      expect(pricingCall).toBeDefined();
      expect(
        (pricingCall?.headers as Record<string, string>)['X-Custom-Proxy'],
      ).toBe('yes');
    });
  });

  describe('OpenRouterDiscoveryAdapter', () => {
    const adapter = new OpenRouterDiscoveryAdapter();

    it('normalizes OpenRouter metadata, pricing per million, and free detection strictly from pricing metadata', async () => {
      const modelsPayload = {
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
      };
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url.endsWith('/auth/key')) {
          return new Response(JSON.stringify({ data: { label: 'test' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(modelsPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const result = await adapter.discover({
        providerId: OPENROUTER_PROVIDER_ID,
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-v1-test',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      const authCall = fetchMock.mock.calls.find(([callUrl]) =>
        String(callUrl).endsWith('/auth/key'),
      ) as [string, RequestInit] | undefined;
      expect(authCall?.[0]).toBe('https://openrouter.ai/api/v1/auth/key');
      const modelsCall = fetchMock.mock.calls.find(([callUrl]) =>
        String(callUrl).endsWith('/models'),
      ) as [string, RequestInit] | undefined;
      expect(modelsCall?.[0]).toBe('https://openrouter.ai/api/v1/models');
      expect(
        (modelsCall?.[1].headers as Record<string, string>)['Authorization'],
      ).toBe('Bearer sk-or-v1-test');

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

    it('validates the key via /auth/key before trusting the public catalogue', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { message: 'User not found.', code: 401 },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      );

      await expect(
        adapter.discover({
          providerId: OPENROUTER_PROVIDER_ID,
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKey: 'sk-or-v1-invalid',
          fetchImpl: fetchMock as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({
        code: 'invalid_credentials',
        status: 401,
        retryable: false,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://openrouter.ai/api/v1/auth/key');
    });

    it('still discovers models when /auth/key is unsupported (404)', async () => {
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url.endsWith('/auth/key')) {
          return new Response('not found', { status: 404 });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'openai/gpt-4.1-mini',
                name: 'GPT-4.1 Mini',
                architecture: {
                  input_modalities: ['text'],
                  output_modalities: ['text'],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      });

      const result = await adapter.discover({
        providerId: OPENROUTER_PROVIDER_ID,
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-v1-test',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(result.models.map((m) => m.id)).toEqual(['openai/gpt-4.1-mini']);
    });
  });

  describe('RapidRouterDiscoveryAdapter', () => {
    const adapter = new RapidRouterDiscoveryAdapter();

    it('validates the key via /auth/key before trusting the public catalogue', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: false,
            error: {
              code: 'unauthorized',
              message: 'Unknown or revoked API key',
            },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      );

      await expect(
        adapter.discover({
          providerId: RAPIDROUTER_PROVIDER_ID,
          baseUrl: 'https://rapidrouter.ai/api/v1',
          apiKey: 'sk-rr-v1-invalid',
          fetchImpl: fetchMock as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({
        code: 'invalid_credentials',
        status: 401,
        retryable: false,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://rapidrouter.ai/api/v1/auth/key');
    });
  });

  describe('OrcaRouterDiscoveryAdapter', () => {
    const adapter = new OrcaRouterDiscoveryAdapter();

    const ergo = {
      id: 'amazon/ergo-1.0',
      object: 'model',
      created: 1626777600,
      owned_by: 'custom',
      supported_endpoint_types: ['openai'],
      endpoint_capabilities: ['chat_completions'],
      name: 'Amazon Ergo 1.0',
      description: 'Agentic reasoning model for software engineering.',
      context_length: 1048576,
      max_completion_tokens: 131072,
      architecture: {
        modality: 'text->text',
        input_modalities: ['text'],
        output_modalities: ['text'],
      },
      top_provider: {
        context_length: 1048576,
        max_completion_tokens: 131072,
      },
      pricing: {
        prompt: '0.0000010000',
        completion: '0.0000030000',
        prompt_per_million: '1.000000',
        completion_per_million: '3.000000',
        input_cache_read: '0.0000000300',
      },
      supported_parameters: [
        'max_tokens',
        'reasoning',
        'response_format',
        'stream',
        'stream_options',
        'tool_choice',
        'tools',
        'top_k',
      ],
    };

    const claude = {
      id: 'anthropic/claude-sonnet-5-preview',
      object: 'model',
      owned_by: 'Anthropic',
      supported_endpoint_types: ['openai', 'anthropic'],
      endpoint_capabilities: ['chat_completions', 'anthropic_messages'],
      name: 'Anthropic: Claude Sonnet 5 Preview',
      description: 'Frontier coding and agentic model.',
      context_length: 1000000,
      max_completion_tokens: 128000,
      architecture: {
        modality: 'text+image+file->text',
        input_modalities: ['text', 'image', 'file'],
        output_modalities: ['text'],
      },
      top_provider: { context_length: 1000000, max_completion_tokens: 128000 },
      pricing: {
        prompt_per_million: '2.000000',
        completion_per_million: '10.000000',
      },
      supported_parameters: [
        'include_reasoning',
        'max_tokens',
        'reasoning',
        'response_format',
        'structured_outputs',
        'tool_choice',
        'tools',
      ],
    };

    const freeModel = {
      id: 'deepseek/deepseek-v4.1-flash-free',
      object: 'model',
      owned_by: 'DeepSeek',
      supported_endpoint_types: ['openai'],
      endpoint_capabilities: ['chat_completions'],
      pricing: {
        prompt_per_million: '0.000000',
        completion_per_million: '0.000000',
      },
    };

    const nullOutputModalities = {
      id: 'deepseek/deepseek-reasoner',
      object: 'model',
      owned_by: 'DeepSeek',
      supported_endpoint_types: ['openai'],
      endpoint_capabilities: ['chat_completions'],
      architecture: { input_modalities: ['text'], output_modalities: null },
      pricing: { prompt: '0.0000002420', completion: '0.0000007260' },
      supported_parameters: ['max_tokens', 'response_format', 'stream'],
    };

    const routerAlias = {
      id: 'orcarouter/pod',
      object: 'model',
      created: 0,
      owned_by: 'orcarouter',
      supported_endpoint_types: [
        'openai',
        'openai-response',
        'anthropic',
        'gemini',
      ],
    };

    const requestOnlyPricing = {
      id: 'vendor/request-priced',
      object: 'model',
      supported_endpoint_types: ['openai'],
      endpoint_capabilities: ['chat_completions'],
      pricing: { request: '0.240000' },
    };

    const nonChat = [
      {
        id: 'google/gemini-2.5-flash-image',
        supported_endpoint_types: ['gemini'],
        endpoint_capabilities: ['gemini_generate'],
        architecture: {
          modality: 'text+image->text+image',
          input_modalities: ['image', 'text'],
          output_modalities: ['image', 'text'],
        },
      },
      {
        id: 'google/gemini-2.5-flash-preview-tts',
        supported_endpoint_types: ['openai'],
        endpoint_capabilities: ['audio_speech'],
        architecture: { input_modalities: ['text'], output_modalities: null },
      },
      { id: 'codex-auto-review', supported_endpoint_types: [], pricing: {} },
      {
        id: 'vendor/embedding-only',
        supported_endpoint_types: ['embeddings'],
        endpoint_capabilities: ['embedding'],
      },
    ];

    it('fetches /models with Bearer auth, normalizes metadata, and filters non-chat entries', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            object: 'list',
            data: [
              ergo,
              claude,
              freeModel,
              nullOutputModalities,
              routerAlias,
              requestOnlyPricing,
              ...nonChat,
              { ...ergo },
              null,
              { object: 'model' },
            ],
          }),
          { status: 200, headers: { etag: '"orca-catalog-v1"' } },
        ),
      );

      const result = await adapter.discover({
        providerId: ORCAROUTER_PROVIDER_ID,
        baseUrl: 'https://api.orcarouter.ai/v1/',
        apiKey: 'sk-orca-test-key',
        fetchImpl: fetchMock as unknown as typeof fetch,
        now: 1700000000000,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.orcarouter.ai/v1/models');
      expect((init.headers as Record<string, string>)['Authorization']).toBe(
        'Bearer sk-orca-test-key',
      );
      expect(result.etag).toBe('"orca-catalog-v1"');
      expect(result.malformedEntriesSkipped).toBe(2);

      const ids = result.models.map((model) => model.id);
      expect(ids).toEqual([
        'amazon/ergo-1.0',
        'anthropic/claude-sonnet-5-preview',
        'deepseek/deepseek-reasoner',
        'deepseek/deepseek-v4.1-flash-free',
        'orcarouter/pod',
        'vendor/request-priced',
      ]);
      for (const model of nonChat) {
        expect(ids).not.toContain(model.id);
      }

      const ergoModel = result.models.find((m) => m.id === 'amazon/ergo-1.0')!;
      expect(ergoModel).toMatchObject({
        providerId: ORCAROUTER_PROVIDER_ID,
        name: 'Amazon Ergo 1.0',
        description: 'Agentic reasoning model for software engineering.',
        family: 'amazon',
        ownedBy: 'custom',
        contextLength: 1048576,
        maxOutputTokens: 131072,
        inputModalities: ['text'],
        outputModalities: ['text'],
        status: 'active',
        availability: 'live',
        discoveredAt: 1700000000000,
      });
      expect(ergoModel.capabilities).toEqual({
        toolCalling: true,
        reasoning: true,
        streaming: true,
        vision: false,
      });
      expect(ergoModel.pricing).toEqual({
        inputPerMillion: 1,
        outputPerMillion: 3,
        currency: 'USD',
      });
      expect(ergoModel.pricing?.isFree).toBeUndefined();
      expect(ergoModel.supportedParameters).toContain('top_k');

      const preview = result.models.find(
        (m) => m.id === 'anthropic/claude-sonnet-5-preview',
      )!;
      expect(preview.status).toBe('preview');
      expect(preview.inputModalities).toEqual(['text', 'image', 'file']);
      expect(preview.pricing).toEqual({
        inputPerMillion: 2,
        outputPerMillion: 10,
        currency: 'USD',
      });

      const free = result.models.find(
        (m) => m.id === 'deepseek/deepseek-v4.1-flash-free',
      )!;
      expect(free.pricing).toEqual({
        inputPerMillion: 0,
        outputPerMillion: 0,
        currency: 'USD',
        isFree: true,
      });
      expect(free.capabilities).toEqual({});

      const nullModalities = result.models.find(
        (m) => m.id === 'deepseek/deepseek-reasoner',
      )!;
      expect(nullModalities.outputModalities).toBeUndefined();
      expect(nullModalities.pricing).toEqual({
        inputPerMillion: 0.242,
        outputPerMillion: 0.726,
        currency: 'USD',
      });

      const alias = result.models.find((m) => m.id === 'orcarouter/pod')!;
      expect(alias.capabilities).toEqual({});
      expect(alias.pricing).toBeUndefined();

      const requestPriced = result.models.find(
        (m) => m.id === 'vendor/request-priced',
      )!;
      expect(requestPriced.pricing).toEqual({
        requestFee: 0.24,
        currency: 'USD',
      });
      expect(requestPriced.pricing?.isFree).toBeUndefined();
    });

    it('classifies a model as free only when token prices and request fee are all zero', async () => {
      const priceEntry = (id: string, pricing: unknown) => ({
        id,
        object: 'model',
        owned_by: 'vendor',
        supported_endpoint_types: ['openai'],
        endpoint_capabilities: ['chat_completions'],
        pricing,
      });
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              priceEntry('vendor/free-no-fee', {
                prompt_per_million: '0.000000',
                completion_per_million: '0.000000',
              }),
              priceEntry('vendor/free-zero-fee', {
                prompt_per_million: '0.000000',
                completion_per_million: '0.000000',
                request: '0',
              }),
              priceEntry('vendor/fee-charged', {
                prompt_per_million: '0.000000',
                completion_per_million: '0.000000',
                request: '0.24',
              }),
              priceEntry('vendor/per-token-fee-charged', {
                prompt: '0.0000000000',
                completion: '0.0000000000',
                request: '0.01',
              }),
              priceEntry('vendor/paid-input', {
                prompt_per_million: '0.100000',
                completion_per_million: '0.000000',
                request: '0',
              }),
              priceEntry('vendor/no-pricing', undefined),
              priceEntry('vendor/malformed-pricing', 'not-an-object'),
            ],
          }),
          { status: 200 },
        ),
      );

      const result = await adapter.discover({
        providerId: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      const pricing = (id: string) =>
        result.models.find((model) => model.id === id)?.pricing;
      expect(pricing('vendor/free-no-fee')?.isFree).toBe(true);
      expect(pricing('vendor/free-zero-fee')).toEqual({
        inputPerMillion: 0,
        outputPerMillion: 0,
        requestFee: 0,
        currency: 'USD',
        isFree: true,
      });
      expect(pricing('vendor/fee-charged')).toEqual({
        inputPerMillion: 0,
        outputPerMillion: 0,
        requestFee: 0.24,
        currency: 'USD',
      });
      expect(pricing('vendor/fee-charged')?.isFree).toBeUndefined();
      expect(pricing('vendor/per-token-fee-charged')).toEqual({
        inputPerMillion: 0,
        outputPerMillion: 0,
        requestFee: 0.01,
        currency: 'USD',
      });
      expect(pricing('vendor/per-token-fee-charged')?.isFree).toBeUndefined();
      expect(pricing('vendor/paid-input')?.isFree).toBeUndefined();
      expect(pricing('vendor/no-pricing')).toBeUndefined();
      expect(pricing('vendor/malformed-pricing')).toBeUndefined();
    });

    it('preserves documented catalogue entries when optional metadata is absent or malformed', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            object: 'list',
            data: [
              {
                id: 'vendor/documented-only',
                object: 'model',
                created: 0,
                owned_by: 'vendor',
                supported_endpoint_types: ['openai'],
                context_length: null,
                max_completion_tokens: null,
                architecture: null,
              },
              {
                id: 'vendor/malformed-optional',
                supported_endpoint_types: ['openai'],
                endpoint_capabilities: null,
                architecture: {
                  input_modalities: 'text',
                  output_modalities: 'text',
                },
                supported_parameters: {},
                pricing: 42,
                top_provider: 'unexpected',
              },
            ],
          }),
          { status: 200 },
        ),
      );

      const result = await adapter.discover({
        providerId: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(result.models.map((model) => model.id)).toEqual([
        'vendor/documented-only',
        'vendor/malformed-optional',
      ]);
      for (const model of result.models) {
        expect(model.capabilities).toEqual({});
        expect(model.pricing).toBeUndefined();
        expect(model.contextLength).toBeUndefined();
        expect(model.maxOutputTokens).toBeUndefined();
        expect(model.inputModalities).toBeUndefined();
        expect(model.outputModalities).toBeUndefined();
        expect(model.supportedParameters).toBeUndefined();
      }
    });

    it('derives modalities from the architecture modality string when arrays are absent', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'vendor/string-modalities',
                supported_endpoint_types: ['openai'],
                architecture: { modality: 'text+image->text' },
              },
            ],
          }),
          { status: 200 },
        ),
      );

      const result = await adapter.discover({
        providerId: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(result.models).toHaveLength(1);
      expect(result.models[0]?.inputModalities).toEqual(['text', 'image']);
      expect(result.models[0]?.outputModalities).toEqual(['text']);
      expect(result.models[0]?.capabilities.vision).toBe(true);
    });

    it('requires an API key and classifies auth, rate limit, and timeout failures', async () => {
      await expect(
        adapter.discover({
          providerId: ORCAROUTER_PROVIDER_ID,
          baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
          apiKey: '',
        }),
      ).rejects.toMatchObject({
        code: 'missing_api_key',
        message: expect.stringContaining('ORCAROUTER_API_KEY'),
      });

      const context = {
        providerId: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
      };

      const unauthorizedFetch = vi
        .fn()
        .mockResolvedValue(new Response('invalid key', { status: 401 }));
      await expect(
        adapter.discover({
          ...context,
          fetchImpl: unauthorizedFetch as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code: 'invalid_credentials', status: 401 });

      const rateLimitedFetch = vi.fn().mockResolvedValue(
        new Response('slow down', {
          status: 429,
          headers: { 'Retry-After': '12' },
        }),
      );
      await expect(
        adapter.discover({
          ...context,
          fetchImpl: rateLimitedFetch as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({
        code: 'rate_limited',
        retryAfterMs: 12000,
      });

      const timeoutFetch = vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('aborted'), { name: 'TimeoutError' }),
        );
      await expect(
        adapter.discover({
          ...context,
          fetchImpl: timeoutFetch as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code: 'network_timeout', retryable: true });
    });

    it('handles empty, malformed, and conditional discovery responses', async () => {
      const context = {
        providerId: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
      };

      const emptyFetch = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ data: [] })));
      await expect(
        adapter.discover({
          ...context,
          fetchImpl: emptyFetch as unknown as typeof fetch,
        }),
      ).resolves.toMatchObject({ emptyCatalogue: true, models: [] });

      const invalidJsonFetch = vi
        .fn()
        .mockResolvedValue(new Response('not json'));
      await expect(
        adapter.discover({
          ...context,
          fetchImpl: invalidJsonFetch as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code: 'invalid_json' });

      const malformedFetch = vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ data: [null, {}, 42] })),
        );
      await expect(
        adapter.discover({
          ...context,
          fetchImpl: malformedFetch as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code: 'malformed_model_entry' });

      const notModifiedFetch = vi
        .fn()
        .mockResolvedValue(
          new Response(null, { status: 304, headers: { etag: '"orca-etag"' } }),
        );
      await expect(
        adapter.discover({
          ...context,
          etag: '"orca-etag"',
          fetchImpl: notModifiedFetch as unknown as typeof fetch,
        }),
      ).resolves.toMatchObject({ notModified: true, etag: '"orca-etag"' });
    });

    it('is registered through createDiscoveryAdapter', () => {
      expect(createDiscoveryAdapter(ORCAROUTER_PROVIDER_ID)).toBeInstanceOf(
        OrcaRouterDiscoveryAdapter,
      );
    });
  });
});
