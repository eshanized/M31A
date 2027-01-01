import { describe, expect, it, vi } from 'vitest';
import { Type } from '@m31a/genai';
import { LlmRole } from '../telemetry/llmRole.js';
import {
  CLOUDFLARE_API_TOKEN_ENV,
  CLOUDFLARE_ACCOUNT_ID_ENV,
  CLOUDFLARE_DEFAULT_MODEL,
  CLOUDFLARE_MODEL_ENV,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  getProviderMetadata,
  isBuiltInProviderId,
  isValidCloudflareAccountId,
} from './types.js';
import { createBuiltInProvider, createProviderRegistry } from './registry.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import { OpenAICompatibleChatGenerator } from './openaiChatGenerator.js';
import {
  CloudflareWorkersAIDiscoveryAdapter,
  createDiscoveryAdapter,
} from './catalogue/adapters.js';
import { isTransientProviderErrorCode } from './errors.js';

const ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const INFERENCE_BASE_URL = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/v1`;

describe('Cloudflare Workers AI provider configuration', () => {
  it('registers Cloudflare and separates Account ID from API token', () => {
    const env = {
      [CLOUDFLARE_API_TOKEN_ENV]: 'cf-test-token',
      [CLOUDFLARE_ACCOUNT_ID_ENV]: ACCOUNT_ID,
      [CLOUDFLARE_MODEL_ENV]: '@cf/meta/custom-model',
    };
    const provider = createBuiltInProvider(
      CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      env,
    );
    const registry = createProviderRegistry({ env });

    expect(isBuiltInProviderId(CLOUDFLARE_WORKERS_AI_PROVIDER_ID)).toBe(true);
    expect(
      createDiscoveryAdapter(CLOUDFLARE_WORKERS_AI_PROVIDER_ID),
    ).toBeInstanceOf(CloudflareWorkersAIDiscoveryAdapter);
    expect(
      getProviderMetadata(CLOUDFLARE_WORKERS_AI_PROVIDER_ID),
    ).toMatchObject({
      displayName: 'Cloudflare Workers AI',
      apiKeyEnvVar: CLOUDFLARE_API_TOKEN_ENV,
      accountIdEnvVar: CLOUDFLARE_ACCOUNT_ID_ENV,
      modelEnvVar: CLOUDFLARE_MODEL_ENV,
      requiresApiKey: true,
      supportsLiveDiscovery: true,
    });
    expect(provider).toEqual({
      id: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      model: '@cf/meta/custom-model',
    });
    expect(registry.getProvider(CLOUDFLARE_WORKERS_AI_PROVIDER_ID)).toEqual(
      provider,
    );
  });

  it('uses default model and requires Account ID', () => {
    const provider = createBuiltInProvider(
      CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      {},
    );
    expect(provider.model).toBe(CLOUDFLARE_DEFAULT_MODEL);
    expect(provider.baseUrl).toContain('/accounts/{account_id}/ai/v1');
  });

  it('validates account IDs as exactly 32 hexadecimal characters', () => {
    expect(isValidCloudflareAccountId(ACCOUNT_ID)).toBe(true);
    expect(isValidCloudflareAccountId(`  ${ACCOUNT_ID}  `)).toBe(true);
    expect(isValidCloudflareAccountId(ACCOUNT_ID.toUpperCase())).toBe(true);
    expect(isValidCloudflareAccountId('')).toBe(false);
    expect(isValidCloudflareAccountId('0123abc')).toBe(false);
    expect(isValidCloudflareAccountId(`${ACCOUNT_ID}0`)).toBe(false);
    expect(isValidCloudflareAccountId('not-an-account-id')).toBe(false);
    expect(isTransientProviderErrorCode('missing_account_id')).toBe(false);
  });

  it('does not interpolate malformed account IDs into the request URL', () => {
    const provider = createBuiltInProvider(CLOUDFLARE_WORKERS_AI_PROVIDER_ID, {
      CLOUDFLARE_ACCOUNT_ID: 'not-an-account-id/attacker-path',
    });
    expect(provider.baseUrl).toContain('/accounts/{account_id}/ai/v1');
    expect(provider.baseUrl).not.toContain('attacker-path');
  });
});

describe('Cloudflare Workers AI model discovery', () => {
  const adapter = new CloudflareWorkersAIDiscoveryAdapter();

  it('parses Cloudflare models and filters non-chat models', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [
            {
              name: '@cf/meta/llama-3.1-8b-instruct',
              description: 'Llama text generation model',
              task: {
                name: 'Text Generation',
                description: 'Text-generation model task',
              },
              provider: 'Meta',
              properties: [
                { property_id: 'context_window', value: '8192' },
                { property_id: 'function_calling', value: 'true' },
              ],
            },
            {
              name: '@cf/black-forest-labs/flux-1-schnell',
              task: 'Text To Image',
            },
            {},
          ],
          result_info: { count: 3, total_count: 3, page: 1, per_page: 100 },
        }),
        { status: 200, headers: { etag: '"cf-models-v1"' } },
      ),
    );

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: 1234,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [rawUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const url = new URL(rawUrl);
    expect(url.pathname).toBe(
      `/client/v4/accounts/${ACCOUNT_ID}/ai/models/search`,
    );
    expect(url.searchParams.get('task')).toBe('Text Generation');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('per_page')).toBe('100');
    expect((init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer cf-test-token',
    );
    expect(result.etag).toBe('"cf-models-v1"');
    expect(result.models).toHaveLength(1);
    expect(result.models[0]).toMatchObject({
      id: '@cf/meta/llama-3.1-8b-instruct',
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      description: 'Llama text generation model',
      family: 'Text Generation',
      contextLength: 8192,
      ownedBy: 'Meta',
      capabilities: { toolCalling: true },
      availability: 'live',
      discoveredAt: 1234,
    });
    expect(result.models[0]?.capabilities.reasoning).toBeUndefined();
    expect(result.models[0]?.pricing).toBeUndefined();
    expect(result.malformedEntriesSkipped).toBe(1);
  });

  it('marks the default model as supporting tools and reasoning', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [
            {
              name: CLOUDFLARE_DEFAULT_MODEL,
              task: 'Text Generation',
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.models[0]?.capabilities).toMatchObject({
      toolCalling: true,
      reasoning: true,
    });
  });

  it('paginates model search and deduplicates model IDs', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      name: `@cf/test/model-${index}`,
      task: 'Text Generation',
    }));
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get('page'));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            success: true,
            result:
              page === 1
                ? firstPage
                : [
                    { name: '@cf/test/model-99', task: 'Text Generation' },
                    { name: '@cf/test/model-100', task: 'Text Generation' },
                  ],
            result_info: {
              page,
              per_page: 100,
              total_pages: 2,
              total_count: 102,
            },
          }),
          { status: 200 },
        ),
      );
    });

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.models).toHaveLength(101);
    expect(result.models.some((m) => m.id === '@cf/test/model-100')).toBe(true);
    expect(result.models.at(-1)?.id).toBe('@cf/test/model-99');
  });

  it('rejects a missing Account ID before making an HTTP request', async () => {
    const fetchMock = vi.fn();
    await expect(
      adapter.discover({
        providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl:
          'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1',
        apiKey: 'cf-test-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'missing_account_id' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves Cloudflare HTTP permission errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          errors: [{ message: 'Forbidden' }],
        }),
        { status: 403 },
      ),
    );
    await expect(
      adapter.discover({
        providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl: INFERENCE_BASE_URL,
        apiKey: 'cf-test-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'insufficient_permissions', status: 403 });
  });

  it('parses record-shaped properties, boolean values, modalities, and deprecation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [
            {
              name: '@cf/test/record-props',
              task: 'Text Generation',
              author: 'TesterCorp',
              properties: {
                context_window: '4096',
                function_calling: true,
                reasoning: 'true',
              },
              max_output_tokens: 512,
              input_modalities: ['image', 'text'],
              output_modalities: ['text'],
              deprecated: true,
            },
          ],
          result_info: { total_count: 1, page: 1, per_page: 100 },
        }),
        { status: 200 },
      ),
    );

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.models[0]).toMatchObject({
      id: '@cf/test/record-props',
      contextLength: 4096,
      maxOutputTokens: 512,
      ownedBy: 'TesterCorp',
      inputModalities: ['image', 'text'],
      outputModalities: ['text'],
      capabilities: { toolCalling: true, reasoning: true, vision: true },
      status: 'deprecated',
    });
  });

  it('parses string boolean property values including explicit false', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [
            {
              name: '@cf/test/string-false',
              task: 'Text Generation',
              properties: [{ property_id: 'function_calling', value: 'false' }],
            },
            {
              name: '@cf/test/string-other',
              task: 'Text Generation',
              properties: [{ property_id: 'function_calling', value: 'yes' }],
            },
          ],
          result_info: { total_count: 2, page: 1, per_page: 100 },
        }),
        { status: 200 },
      ),
    );

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.models.map((m) => m.capabilities.toolCalling)).toEqual([
      false,
      undefined,
    ]);
  });

  it('detects tool calling from labels and supported parameters, honoring explicit false', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [
            {
              name: '@cf/test/labelled',
              task: 'Text Generation',
              tags: ['Tool Calling'],
            },
            {
              name: '@cf/test/params',
              task: 'Chat Completion',
              supported_parameters: ['temperature', 'tools'],
            },
            {
              name: '@cf/test/no-tools',
              task: 'Text Generation',
              tags: ['tool_calling'],
              capabilities: { toolCalling: false },
            },
          ],
          result_info: { total_count: 3, page: 1, per_page: 100 },
        }),
        { status: 200 },
      ),
    );

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(
      result.models.map((m) => ({
        id: m.id,
        toolCalling: m.capabilities.toolCalling,
      })),
    ).toEqual([
      { id: '@cf/test/labelled', toolCalling: true },
      { id: '@cf/test/no-tools', toolCalling: false },
      { id: '@cf/test/params', toolCalling: true },
    ]);
  });

  it('ignores malformed fields and non-record entries without fabricating metadata', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [
            'junk-entry',
            42,
            null,
            {
              name: '@cf/test/messy',
              task: 42,
              capabilities: 'fast',
              tags: 'tool_calling',
              context_length: 0,
              context_window: 'not-a-number',
              max_output_tokens: -3,
            },
          ],
          result_info: { total_count: 4, page: 1, per_page: 100 },
        }),
        { status: 200 },
      ),
    );

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.models).toHaveLength(1);
    expect(result.models[0].id).toBe('@cf/test/messy');
    expect(result.models[0].contextLength).toBeUndefined();
    expect(result.models[0].maxOutputTokens).toBeUndefined();
    expect(result.models[0].capabilities.toolCalling).toBeUndefined();
    expect(result.models[0].family).toBeUndefined();
    expect(result.malformedEntriesSkipped).toBe(3);
  });

  it('paginates via total_count when total_pages is absent', async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get('page'));
      const count = page === 1 ? 100 : 1;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            success: true,
            result: Array.from({ length: count }, (_, i) => ({
              name: `@cf/test/count-${(page - 1) * 100 + i}`,
              task: 'Text Generation',
            })),
            result_info: { page, per_page: 100, total_count: 101 },
          }),
          { status: 200 },
        ),
      );
    });

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.models).toHaveLength(101);
  });

  it('paginates via page-size heuristic when result_info is absent', async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get('page'));
      const count = page === 1 ? 100 : 1;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            success: true,
            result: Array.from({ length: count }, (_, i) => ({
              name: `@cf/test/heuristic-${(page - 1) * 100 + i}`,
              task: 'Text Generation',
            })),
          }),
          { status: 200 },
        ),
      );
    });

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.models).toHaveLength(101);
  });

  it('returns an empty catalogue for an empty successful response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [],
          result_info: { total_count: 0, page: 1, per_page: 100 },
        }),
        { status: 200 },
      ),
    );

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.models).toEqual([]);
    expect(result.emptyCatalogue).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws when every catalogue entry is malformed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          result: [{}, 'junk'],
          result_info: { total_count: 2, page: 1, per_page: 100 },
        }),
        { status: 200 },
      ),
    );

    await expect(
      adapter.discover({
        providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl: INFERENCE_BASE_URL,
        apiKey: 'cf-test-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'malformed_model_entry' });
  });

  it('rejects unsuccessful catalogue payloads', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: false, result: [] }), {
        status: 200,
      }),
    );

    await expect(
      adapter.discover({
        providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl: INFERENCE_BASE_URL,
        apiKey: 'cf-test-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('rejects a blank API token before making an HTTP request', async () => {
    const fetchMock = vi.fn();
    await expect(
      adapter.discover({
        providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl: INFERENCE_BASE_URL,
        apiKey: '   ',
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'missing_api_key' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid endpoint URL before making an HTTP request', async () => {
    const fetchMock = vi.fn();
    await expect(
      adapter.discover({
        providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl: 'not-a-url',
        apiKey: 'cf-test-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an undecodable account segment before making an HTTP request', async () => {
    const fetchMock = vi.fn();
    await expect(
      adapter.discover({
        providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl: 'https://api.cloudflare.com/client/v4/accounts/%E0%A4%A/ai/v1',
        apiKey: 'cf-test-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'missing_account_id' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects endpoint URLs without an account segment before making an HTTP request', async () => {
    const fetchMock = vi.fn();
    await expect(
      adapter.discover({
        providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl: 'https://api.cloudflare.com/client/v4/ai/v1',
        apiKey: 'cf-test-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'missing_account_id' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns notModified for a 304 response to the cached ETag', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 304, headers: { etag: '"cf-v1"' } }),
      );

    const result = await adapter.discover({
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      etag: '"cf-v1"',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result).toMatchObject({ models: [], notModified: true });
  });
});

describe('Cloudflare Workers AI inference', () => {
  const tools = [
    {
      functionDeclarations: [
        {
          name: 'lookup',
          description: 'Look something up',
          parameters: {
            type: Type.OBJECT,
            properties: { query: { type: Type.STRING } },
          },
        },
      ],
    },
  ];

  it('uses the account-scoped endpoint and bearer token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            { message: { content: 'Cloudflare OK' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
        { status: 200 },
      ),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      model: CLOUDFLARE_DEFAULT_MODEL,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(generator).toBeInstanceOf(OpenAICompatibleChatGenerator);

    const response = await generator.generateContent(
      {
        model: CLOUDFLARE_DEFAULT_MODEL,
        contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
        config: { maxOutputTokens: 64 },
      },
      'cf-prompt',
      LlmRole.MAIN,
    );

    expect(response.text).toBe('Cloudflare OK');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${INFERENCE_BASE_URL}/chat/completions`);
    expect((init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer cf-test-token',
    );
    expect(JSON.parse(String(init.body))).toMatchObject({
      max_completion_tokens: 64,
    });
  });

  it('streams Chat Completions content and usage metadata', async () => {
    const sse = [
      `data: ${JSON.stringify({
        choices: [
          {
            index: 0,
            delta: { content: 'Cloudflare ' },
            finish_reason: null,
          },
        ],
      })}`,
      `data: ${JSON.stringify({
        choices: [
          {
            index: 0,
            delta: { content: 'stream' },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 4,
          completion_tokens: 2,
          total_tokens: 6,
        },
      })}`,
      'data: [DONE]',
      '',
    ].join('\n\n');
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(sse, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      model: CLOUDFLARE_DEFAULT_MODEL,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const stream = await generator.generateContentStream(
      {
        model: CLOUDFLARE_DEFAULT_MODEL,
        contents: [{ role: 'user', parts: [{ text: 'Stream a reply.' }] }],
      },
      'cf-stream-prompt',
      LlmRole.MAIN,
    );
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${INFERENCE_BASE_URL}/chat/completions`);
    expect((init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer cf-test-token',
    );
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: CLOUDFLARE_DEFAULT_MODEL,
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(
      chunks
        .flatMap((chunk) => chunk.candidates ?? [])
        .flatMap((candidate) => candidate.content?.parts ?? [])
        .map((part) => part.text)
        .join(''),
    ).toBe('Cloudflare stream');
    expect(chunks.at(-1)?.usageMetadata).toMatchObject({
      promptTokenCount: 4,
      candidatesTokenCount: 2,
      totalTokenCount: 6,
    });
  });

  it('omits tools when model capability metadata is unavailable', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            { message: { content: 'No tools needed' }, finish_reason: 'stop' },
          ],
        }),
        { status: 200 },
      ),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      model: CLOUDFLARE_DEFAULT_MODEL,
      modelCapabilities: {},
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await generator.generateContent(
      {
        model: CLOUDFLARE_DEFAULT_MODEL,
        contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
        config: { tools },
      },
      'cf-no-tools',
      LlmRole.MAIN,
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
    expect(body).not.toHaveProperty('reasoning_effort');
  });

  it('sends top_k only when the Cloudflare model advertises it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Ready' }, finish_reason: 'stop' }],
        }),
        { status: 200 },
      ),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      model: CLOUDFLARE_DEFAULT_MODEL,
      modelCapabilities: { supportedParameters: ['top_k'] },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await generator.generateContent(
      {
        model: CLOUDFLARE_DEFAULT_MODEL,
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        config: { topK: 40 },
      },
      'cf-topk',
      LlmRole.MAIN,
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body['top_k']).toBe(40);
  });

  it('sends tools only when model metadata confirms support', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Ready' }, finish_reason: 'stop' }],
        }),
        { status: 200 },
      ),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      baseUrl: INFERENCE_BASE_URL,
      apiKey: 'cf-test-token',
      model: CLOUDFLARE_DEFAULT_MODEL,
      modelCapabilities: { toolCalling: true },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await generator.generateContent(
      {
        model: CLOUDFLARE_DEFAULT_MODEL,
        contents: [{ role: 'user', parts: [{ text: 'use a tool' }] }],
        config: { tools },
      },
      'cf-tools',
      LlmRole.MAIN,
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toHaveProperty('tools');
    expect(body).toHaveProperty('tool_choice');
  });
});
