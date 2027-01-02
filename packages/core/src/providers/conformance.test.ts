/**
 * Deterministic provider conformance & regression test suite.
 *
 * Verifies the shared inference, authentication, streaming, tool-calling,
 * structured output, multimodal vision guard, error classification, secret
 * redaction, retry policy, endpoint normalization, model discovery, pagination,
 * and caching contracts independently for every built-in provider and custom
 * OpenAI-compatible endpoints.
 *
 * Note: All HTTP calls in this suite are mocked. These tests prove contract
 * conformance of M31A's implementation, NOT live reachability of external
 * provider APIs (see `liveProviders.integration.test.ts` for opt-in live tests).
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, FinishReason, Type } from '@m31a/genai';
import { LlmRole } from '../telemetry/llmRole.js';
import {
  redactSecret,
  resolveProviderApiKey,
} from '../core/apiKeyCredentialStorage.js';
import { redactSensitiveErrorText } from '../utils/retryPolicy.js';
import { isRetryableError } from '../utils/retry.js';
import {
  BUILT_IN_PROVIDER_IDS,
  BUILT_IN_PROVIDER_METADATA,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  FREEAI_PROVIDER_ID,
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  buildProviderEndpointUrl,
  mergeHeadersCaseInsensitive,
} from './types.js';
import { createBuiltInProvider, createProviderRegistry } from './registry.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import { classifyHttpDiscoveryError, parseRetryAfterMs } from './errors.js';
import {
  CloudflareWorkersAIDiscoveryAdapter,
  TokenRouterDiscoveryAdapter,
  createDiscoveryAdapter,
} from './catalogue/adapters.js';
import { ModelCatalogueCache } from './catalogue/cache.js';
import { ModelCatalogueService } from './catalogue/service.js';
import { fetchDiscoveryJson } from './catalogue/http.js';
import {
  AnthropicContentGenerator,
  OpenAIResponsesContentGenerator,
} from './protocolGenerators.js';

const CF_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';

function createSseStream(events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(event));
      }
      controller.close();
    },
  });
}

function providerEnvFor(
  providerId: string,
  secret: string,
): Record<string, string> {
  const meta =
    BUILT_IN_PROVIDER_METADATA[
      providerId as keyof typeof BUILT_IN_PROVIDER_METADATA
    ];
  const env: Record<string, string> = {};
  if (meta?.apiKeyEnvVar) {
    env[meta.apiKeyEnvVar] = secret;
  }
  if (meta?.accountIdEnvVar) {
    env[meta.accountIdEnvVar] = CF_ACCOUNT_ID;
  }
  return env;
}

const PROVIDER_CASES = [
  ...BUILT_IN_PROVIDER_IDS.map((id) => ({
    id,
    model:
      BUILT_IN_PROVIDER_METADATA[id].defaultModel ??
      (id === GROQ_PROVIDER_ID
        ? 'llama-3.3-70b-versatile'
        : id === OPENROUTER_PROVIDER_ID
          ? 'openai/gpt-4o-mini'
          : 'z-ai/glm-5.2'),
    secret:
      id === GROQ_PROVIDER_ID
        ? 'gsk_conformance_secret_123456'
        : id === FREEAI_PROVIDER_ID
          ? 'fai_conformance_secret_123456'
          : id === NVIDIA_NIM_PROVIDER_ID
            ? 'nvapi-conformance-secret-123456'
            : `sk-${id}-conformance-secret-123456`,
    isBuiltIn: true,
    baseUrl: undefined as string | undefined,
  })),
  {
    id: 'custom-gateway',
    model: 'my-org/custom-model',
    secret: 'sk-custom-conformance-secret-123456',
    isBuiltIn: false,
    baseUrl: 'https://gateway.example.test/v1',
  },
];

describe('Provider conformance suite (all 8 built-ins + custom endpoint)', () => {
  describe('Metadata and single-source-of-truth consistency', () => {
    it('defines complete metadata for every built-in provider', () => {
      expect(BUILT_IN_PROVIDER_IDS).toHaveLength(8);
      for (const id of BUILT_IN_PROVIDER_IDS) {
        const meta = BUILT_IN_PROVIDER_METADATA[id];
        expect(meta.id).toBe(id);
        expect(meta.displayName.length).toBeGreaterThan(0);
        expect(meta.description.length).toBeGreaterThan(0);
        expect(meta.defaultBaseUrl).toMatch(/^https:\/\//);
        expect(meta.apiKeyEnvVar).toBeTruthy();
        expect(meta.defaultProtocol).toBe('openai-chat');
        expect(meta.isBuiltIn).toBe(true);
        const built = createBuiltInProvider(id, providerEnvFor(id, 'test-key'));
        expect(built.id).toBe(id);
        expect(built.apiKey).toBe('test-key');
        expect(built.baseUrl).not.toContain('{account_id}');
        expect(built.baseUrl.endsWith('/')).toBe(false);
      }
    });

    it('isolates credentials so one provider key never leaks to another', async () => {
      const env = providerEnvFor(
        NVIDIA_NIM_PROVIDER_ID,
        'nvapi-only-nim-123456',
      );
      for (const id of BUILT_IN_PROVIDER_IDS) {
        if (id === NVIDIA_NIM_PROVIDER_ID) continue;
        const resolved = await resolveProviderApiKey(id, {
          env,
          skipStorage: true,
        });
        expect(resolved.apiKey).toBe('');
        expect(resolved.source).toBe('none');
      }
    });
  });

  describe('URL and header normalization', () => {
    it('normalizes trailing slashes, duplicate segments, and query strings safely', () => {
      expect(
        buildProviderEndpointUrl(
          'https://api.example.com/v1///',
          '/chat/completions',
        ),
      ).toBe('https://api.example.com/v1/chat/completions');
      expect(
        buildProviderEndpointUrl(
          'https://api.example.com/v1/chat/completions',
          '/chat/completions',
        ),
      ).toBe('https://api.example.com/v1/chat/completions');
      expect(
        buildProviderEndpointUrl(
          'https://azure.example.com/openai/deployments/gpt4?api-version=2025-01-01',
          '/chat/completions',
        ),
      ).toBe(
        'https://azure.example.com/openai/deployments/gpt4/chat/completions?api-version=2025-01-01',
      );
      expect(
        buildProviderEndpointUrl('https://api.example.com/v1/', '/models'),
      ).toBe('https://api.example.com/v1/models');
      expect(
        buildProviderEndpointUrl(
          'https://api.example.com/v1/models',
          '/models',
        ),
      ).toBe('https://api.example.com/v1/models');
    });

    it('merges headers case-insensitively without duplicate auth keys', () => {
      const merged = mergeHeadersCaseInsensitive(
        { 'Content-Type': 'application/json', authorization: 'Bearer old' },
        { Authorization: 'Bearer new', 'content-type': 'application/json' },
      );
      expect(Object.keys(merged)).toEqual(['Authorization', 'content-type']);
      expect(merged['Authorization']).toBe('Bearer new');
    });
  });

  describe.each(PROVIDER_CASES)(
    'Contract conformance: $id',
    ({ id, model, secret, isBuiltIn, baseUrl }) => {
      const resolvedBaseUrl = isBuiltIn
        ? createBuiltInProvider(
            id as (typeof BUILT_IN_PROVIDER_IDS)[number],
            providerEnvFor(id, secret),
          ).baseUrl
        : baseUrl!;

      it('sends Bearer auth, respects streaming tool-call reconstruction across partial chunks, and preserves IDs', async () => {
        const sse = createSseStream([
          'data: {"choices":[{"delta":{"content":"Working "}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_p0","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_p1","type":"function","function":{"name":"run_cmd","arguments":"{\\"cmd\\":"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"src/a.ts\\"}"}},{"index":1,"function":{"arguments":"\\"npm test\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
          'data: [DONE]\n\n',
        ]);
        const fetchMock = vi
          .fn()
          .mockResolvedValue(new Response(sse, { status: 200 }));

        const generator = createOpenAICompatibleContentGenerator({
          id,
          baseUrl: resolvedBaseUrl,
          apiKey: secret,
          model,
          modelCapabilities: { toolCalling: true },
          fetchImpl: fetchMock as unknown as typeof fetch,
        });

        const stream = await generator.generateContentStream(
          {
            model,
            contents: [{ role: 'user', parts: [{ text: 'Inspect and test' }] }],
            config: {
              tools: [
                {
                  functionDeclarations: [
                    {
                      name: 'read_file',
                      parameters: {
                        type: Type.OBJECT,
                        properties: { path: { type: Type.STRING } },
                      },
                    },
                    {
                      name: 'run_cmd',
                      parameters: {
                        type: Type.OBJECT,
                        properties: { cmd: { type: Type.STRING } },
                      },
                    },
                  ],
                },
              ],
            },
          },
          `conf-stream-${id}`,
          LlmRole.MAIN,
        );

        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);

        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`${resolvedBaseUrl}/chat/completions`);
        expect((init.headers as Record<string, string>)['Authorization']).toBe(
          `Bearer ${secret}`,
        );
        expect(chunks.some((c) => c.text === 'Working ')).toBe(true);
        const terminal = chunks.at(-1)!;
        expect(terminal.candidates?.[0]?.finishReason).toBe(FinishReason.STOP);
        expect(terminal.functionCalls).toEqual([
          { id: 'call_p0', name: 'read_file', args: { path: 'src/a.ts' } },
          { id: 'call_p1', name: 'run_cmd', args: { cmd: 'npm test' } },
        ]);
        // Missing usage chunk must not break stream completion
        expect(terminal.usageMetadata).toBeUndefined();
      });

      it('redacts credentials on HTTP 401 errors and classifies auth failures as non-retryable', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              error: {
                message: `Unauthorized token Authorization: Bearer ${secret}`,
              },
            }),
            { status: 401 },
          ),
        );

        const generator = createOpenAICompatibleContentGenerator({
          id,
          baseUrl: resolvedBaseUrl,
          apiKey: secret,
          model,
          fetchImpl: fetchMock as unknown as typeof fetch,
        });

        await expect(
          generator.generateContent(
            {
              model,
              contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
            },
            `conf-401-${id}`,
            LlmRole.MAIN,
          ),
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof ApiError &&
            err.status === 401 &&
            !err.message.includes(secret) &&
            !isRetryableError(err),
        );
      });

      it('rejects image payloads cleanly when the model explicitly does not support vision', async () => {
        const fetchMock = vi.fn();
        const generator = createOpenAICompatibleContentGenerator({
          id,
          baseUrl: resolvedBaseUrl,
          apiKey: secret,
          model,
          modelCapabilities: { vision: false },
          fetchImpl: fetchMock as unknown as typeof fetch,
        });

        await expect(
          generator.generateContent(
            {
              model,
              contents: [
                {
                  role: 'user',
                  parts: [
                    { text: 'What is this?' },
                    { inlineData: { mimeType: 'image/png', data: 'aGVsbG8=' } },
                  ],
                },
              ],
            },
            `conf-vision-${id}`,
            LlmRole.MAIN,
          ),
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof ApiError &&
            err.status === 400 &&
            err.message.includes('vision'),
        );
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('handles tool-call continuation (assistant tool_calls -> tool result) and malformed JSON args safely', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: 'call_bad_json',
                        type: 'function',
                        function: {
                          name: 'edit',
                          arguments: '{not-valid-json',
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            }),
            { status: 200 },
          ),
        );

        const generator = createOpenAICompatibleContentGenerator({
          id,
          baseUrl: resolvedBaseUrl,
          apiKey: secret,
          model,
          modelCapabilities: { toolCalling: true },
          fetchImpl: fetchMock as unknown as typeof fetch,
        });

        const resp = await generator.generateContent(
          {
            model,
            contents: [
              { role: 'user', parts: [{ text: 'go' }] },
              {
                role: 'model',
                parts: [
                  {
                    functionCall: {
                      id: 'call_prev',
                      name: 'lookup',
                      args: { q: 'x' },
                    },
                  },
                ],
              },
              {
                role: 'user',
                parts: [
                  {
                    functionResponse: {
                      id: 'call_prev',
                      name: 'lookup',
                      response: { found: true },
                    },
                  },
                ],
              },
            ],
            config: {
              tools: [
                {
                  functionDeclarations: [
                    { name: 'edit', parameters: { type: Type.OBJECT } },
                  ],
                },
              ],
            },
          },
          `conf-cont-${id}`,
          LlmRole.MAIN,
        );

        const sentBody = JSON.parse(
          String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body),
        ) as { messages: Array<{ role: string; tool_call_id?: string }> };
        expect(
          sentBody.messages.some(
            (m) => m.role === 'tool' && m.tool_call_id === 'call_prev',
          ),
        ).toBe(true);
        expect(resp.functionCalls).toEqual([
          {
            id: 'call_bad_json',
            name: 'edit',
            args: { _raw: '{not-valid-json' },
          },
        ]);
      });

      it('honors AbortSignal on pre-aborted streaming requests', async () => {
        const controller = new AbortController();
        controller.abort();
        const sse = createSseStream([
          'data: {"choices":[{"delta":{"content":"should not emit"}}]}\n\n',
        ]);
        const fetchMock = vi
          .fn()
          .mockResolvedValue(new Response(sse, { status: 200 }));

        const generator = createOpenAICompatibleContentGenerator({
          id,
          baseUrl: resolvedBaseUrl,
          apiKey: secret,
          model,
          fetchImpl: fetchMock as unknown as typeof fetch,
        });

        const stream = await generator.generateContentStream(
          {
            model,
            contents: [{ role: 'user', parts: [{ text: 'abort me' }] }],
            config: { abortSignal: controller.signal },
          },
          `conf-abort-${id}`,
          LlmRole.MAIN,
        );

        await expect(async () => {
          for await (const chunk of stream) {
            void chunk;
          }
        }).rejects.toThrow();
      });
    },
  );

  describe('Compatibility overrides for non-standard OpenAI-compatible gateways', () => {
    it('omits stream_options, seed, stop, and tool_choice when disabled via compatibility config', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(
          new Response(createSseStream(['data: [DONE]\n\n']), { status: 200 }),
        );

      const generator = createOpenAICompatibleContentGenerator({
        id: 'strict-gateway',
        baseUrl: 'https://strict.example.test/v1/',
        apiKey: 'strict-key',
        model: 'strict-model',
        compatibility: {
          supportsStreamOptions: false,
          supportsSeed: false,
          supportsStop: false,
          supportsToolChoice: false,
          chatCompletionsPath: '/custom/chat',
        },
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      const stream = await generator.generateContentStream(
        {
          model: 'strict-model',
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
          config: {
            seed: 42,
            stopSequences: ['END'],
            tools: [
              {
                functionDeclarations: [
                  { name: 'ping', parameters: { type: Type.OBJECT } },
                ],
              },
            ],
          },
        },
        'strict-1',
        LlmRole.MAIN,
      );
      for await (const chunk of stream) void chunk;

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://strict.example.test/v1/custom/chat');
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body).not.toHaveProperty('stream_options');
      expect(body).not.toHaveProperty('seed');
      expect(body).not.toHaveProperty('stop');
      expect(body).not.toHaveProperty('tool_choice');
      expect(body).toHaveProperty('tools');
    });

    it('fails explicitly when structured output is requested on an endpoint with supportsResponseFormat: false', async () => {
      const fetchMock = vi.fn();
      const generator = createOpenAICompatibleContentGenerator({
        id: 'no-json-gateway',
        baseUrl: 'https://nojson.example.test/v1',
        apiKey: 'key',
        model: 'm',
        compatibility: { supportsResponseFormat: false },
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      await expect(
        generator.generateContent(
          {
            model: 'm',
            contents: [{ role: 'user', parts: [{ text: 'return json' }] }],
            config: { responseMimeType: 'application/json' },
          },
          'no-json-1',
          LlmRole.MAIN,
        ),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiError && err.status === 400,
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('preserves compatibility config through ProviderRegistry', () => {
      const registry = createProviderRegistry({
        env: {},
        providers: {
          'my-vllm': {
            id: 'my-vllm',
            baseUrl: 'http://127.0.0.1:8000/v1',
            model: 'qwen',
            compatibility: {
              supportsStreamOptions: false,
              modelsPath: '/custom/models',
            },
          },
        },
      });
      expect(registry.getProvider('my-vllm')?.compatibility).toEqual({
        supportsStreamOptions: false,
        modelsPath: '/custom/models',
      });
    });
  });

  describe('Secret redaction, error classification, and protocol generators', () => {
    it('redacts Groq gsk_ keys, x-api-key headers, and query parameters', () => {
      expect(redactSecret('Failed with gsk_abcdefghijklmnop')).not.toContain(
        'gsk_abcdefghijklmnop',
      );
      expect(redactSecret('x-api-key: ant-secret-token-value')).not.toContain(
        'ant-secret-token-value',
      );
      expect(
        redactSensitiveErrorText('Rejected key gsk_1234567890abcdef'),
      ).not.toContain('gsk_1234567890abcdef');
      expect(redactSecret('Failed with fai_abcdefghijklmnop')).not.toContain(
        'fai_abcdefghijklmnop',
      );
      expect(
        redactSensitiveErrorText('Rejected key fai_1234567890abcdef'),
      ).not.toContain('fai_1234567890abcdef');
    });

    it('extracts Cloudflare errors[] array, retry-after-ms, and classifies HTTP 422 / 402 as non-retryable', () => {
      const cfErr = classifyHttpDiscoveryError(
        CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        403,
        JSON.stringify({
          success: false,
          errors: [{ message: 'Invalid token permissions' }],
        }),
      );
      expect(cfErr.message).toContain('Invalid token permissions');
      expect(cfErr.code).toBe('insufficient_permissions');
      expect(cfErr.retryable).toBe(false);

      const err422 = classifyHttpDiscoveryError(
        GROQ_PROVIDER_ID,
        422,
        JSON.stringify({ error: { message: 'Unprocessable' } }),
      );
      expect(err422.code).toBe('invalid_response');
      expect(err422.retryable).toBe(false);

      const headers = new Headers({ 'retry-after-ms': '2500' });
      expect(parseRetryAfterMs(headers)).toBe(2500);
      expect(
        isRetryableError(new ApiError({ message: 'no credits', status: 402 })),
      ).toBe(false);
      // Explicitly non-retryable ApiErrors (upstream shared-pool 429) fail
      // fast even though 429 is normally transient; plain 429s still retry.
      expect(
        isRetryableError(
          new ApiError({
            message: 'OpenRouter stream error 429: Provider returned error',
            status: 429,
            retryable: false,
          }),
        ),
      ).toBe(false);
      expect(
        isRetryableError(
          new ApiError({ message: 'Too many requests', status: 429 }),
        ),
      ).toBe(true);
    });

    it('surfaces OpenRouter metadata.raw and NVIDIA title/detail in discovery errors', () => {
      const orErr = classifyHttpDiscoveryError(
        OPENROUTER_PROVIDER_ID,
        429,
        JSON.stringify({
          error: {
            message: 'Provider returned error',
            code: 429,
            metadata: {
              raw: 'some/model:free is temporarily rate-limited upstream. Add your own provider key.',
              limit_source: 'upstream_provider_shared_pool',
            },
          },
        }),
      );
      expect(orErr.code).toBe('rate_limited');
      expect(orErr.message).toContain('Provider returned error');
      expect(orErr.message).toContain('temporarily rate-limited upstream');

      const nimErr = classifyHttpDiscoveryError(
        NVIDIA_NIM_PROVIDER_ID,
        403,
        JSON.stringify({
          status: 403,
          title: 'Forbidden',
          detail: 'Authorization failed',
        }),
      );
      expect(nimErr.code).toBe('insufficient_permissions');
      expect(nimErr.message).toContain('Forbidden: Authorization failed');
    });

    it('redacts API keys in Anthropic and OpenAI Responses protocol generator errors and handles SSE error events', async () => {
      const antKey = 'sk-ant-secret-value-9999';
      const antFetch = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(`Bad x-api-key: ${antKey}`, { status: 401 }),
        )
        .mockResolvedValueOnce(
          new Response(
            createSseStream([
              `data: {"type":"error","error":{"message":"boom ${antKey}"}}\n\n`,
            ]),
            { status: 200 },
          ),
        );
      const ant = new AnthropicContentGenerator({
        apiKey: antKey,
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-3-7-sonnet',
        fetchImpl: antFetch as unknown as typeof fetch,
      });

      await expect(
        ant.generateContent(
          {
            model: 'auto',
            contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          },
          'ant-1',
          LlmRole.MAIN,
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ApiError && !err.message.includes(antKey),
      );

      const antStream = await ant.generateContentStream(
        {
          model: 'auto',
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        },
        'ant-2',
        LlmRole.MAIN,
      );
      await expect(async () => {
        for await (const c of antStream) void c;
      }).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ApiError && !err.message.includes(antKey),
      );

      const oaKey = 'sk-resp-secret-value-9999';
      const oaFetch = vi.fn().mockResolvedValueOnce(
        new Response(`Denied Authorization: Bearer ${oaKey}`, {
          status: 401,
        }),
      );
      const oa = new OpenAIResponsesContentGenerator({
        apiKey: oaKey,
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1',
        fetchImpl: oaFetch as unknown as typeof fetch,
      });
      await expect(
        oa.generateContent(
          {
            model: 'auto',
            contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          },
          'oa-1',
          LlmRole.MAIN,
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ApiError && !err.message.includes(oaKey),
      );
    });
  });

  describe('Discovery, pagination, header isolation, and cache integrity regressions', () => {
    let tmpDir: string;

    beforeEach(async () => {
      tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'm31a-conf-'));
    });

    afterEach(async () => {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    });

    it('rejects missing API key in TokenRouterDiscoveryAdapter before issuing HTTP request', async () => {
      const fetchMock = vi.fn();
      const adapter = createDiscoveryAdapter(TOKENROUTER_PROVIDER_ID);
      expect(adapter).toBeInstanceOf(TokenRouterDiscoveryAdapter);
      await expect(
        adapter.discover({
          providerId: TOKENROUTER_PROVIDER_ID,
          baseUrl: 'https://api.tokenrouter.com/v1',
          apiKey: '   ',
          fetchImpl: fetchMock as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code: 'missing_api_key' });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('stops Cloudflare pagination immediately when a page repeats already-seen IDs', async () => {
      const stuckPage = Array.from({ length: 100 }, (_, i) => ({
        name: `@cf/test/stuck-${i}`,
        task: 'Text Generation',
      }));
      const fetchMock = vi.fn().mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              success: true,
              result: stuckPage,
              result_info: { page: 1, per_page: 100, total_pages: 10 },
            }),
            { status: 200 },
          ),
      );
      const adapter = new CloudflareWorkersAIDiscoveryAdapter();
      const res = await adapter.discover({
        providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl: `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/ai/v1`,
        apiKey: 'cf-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      // Page 1 adds 100 models; page 2 repeats the exact same 100 (0 new) -> stops!
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(res.models).toHaveLength(100);
    });

    it('deduplicates differently-cased authorization headers in fetchDiscoveryJson', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ data: [] }), { status: 200 }),
        );
      await fetchDiscoveryJson({
        providerId: 'custom',
        url: 'https://api.example.test/v1/models',
        apiKey: 'real-key',
        headers: {
          authorization: 'Bearer wrong-key',
          'if-none-match': '"old"',
        },
        etag: '"new"',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      const sentHeaders = (fetchMock.mock.calls[0] as [string, RequestInit])[1]
        .headers as Record<string, string>;
      expect(sentHeaders['Authorization']).toBe('Bearer real-key');
      expect(sentHeaders['authorization']).toBeUndefined();
      expect(sentHeaders['If-None-Match']).toBe('"new"');
      expect(sentHeaders['if-none-match']).toBeUndefined();
    });

    it('preserves jsonMode and audio capabilities in persistent cache', async () => {
      const cache = new ModelCatalogueCache({
        cacheDir: tmpDir,
        ttlMs: 60_000,
      });
      await cache.write(RAPIDROUTER_PROVIDER_ID, [
        {
          id: 'rapidrouter/auto',
          providerId: RAPIDROUTER_PROVIDER_ID,
          capabilities: {
            toolCalling: true,
            reasoning: true,
            vision: true,
            jsonMode: true,
            audio: false,
          },
          discoveredAt: 1700000000000,
        },
      ]);
      cache.clearMemory();
      const loaded = await cache.read(RAPIDROUTER_PROVIDER_ID);
      expect(loaded?.models[0]?.capabilities).toEqual({
        toolCalling: true,
        reasoning: true,
        vision: true,
        jsonMode: true,
        audio: false,
      });
    });

    it('preserves previously cached models when a provider unexpectedly returns an empty 200 catalogue', async () => {
      const cache = new ModelCatalogueCache({ cacheDir: tmpDir, ttlMs: 0 });
      await cache.write(ORCAROUTER_PROVIDER_ID, [
        {
          id: 'orcarouter/auto',
          providerId: ORCAROUTER_PROVIDER_ID,
          capabilities: { toolCalling: true },
          status: 'active',
          availability: 'live',
          discoveredAt: 1700000000000,
        },
      ]);
      const fetchMock = vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ data: [] }), { status: 200 }),
        );
      const service = new ModelCatalogueService({
        env: providerEnvFor(ORCAROUTER_PROVIDER_ID, 'sk-orca-ok'),
        cache,
        fetchImpl: fetchMock as unknown as typeof fetch,
        skipCredentialStorage: true,
      });

      const snapshot = await service.refreshProvider(ORCAROUTER_PROVIDER_ID);
      expect(snapshot.status).toBe('stale');
      expect(snapshot.isStale).toBe(true);
      expect(snapshot.fromCache).toBe(true);
      expect(snapshot.error?.code).toBe('empty_catalogue');
      expect(snapshot.models.map((m) => m.id)).toEqual(['orcarouter/auto']);

      const stillCached = await cache.read(ORCAROUTER_PROVIDER_ID);
      expect(stillCached?.models.map((m) => m.id)).toEqual(['orcarouter/auto']);
    });
  });
});
