import { describe, expect, it, vi } from 'vitest';
import { ThinkingLevel, Type } from '@m31a/genai';
import { createBuiltInProvider } from './registry.js';
import {
  FREEAI_API_KEY_ENV,
  FREEAI_BASE_URL_ENV,
  FREEAI_DEFAULT_BASE_URL,
  FREEAI_DEFAULT_MODEL,
  FREEAI_MODEL_ENV,
  FREEAI_PROVIDER_ID,
  getProviderMetadata,
  isBuiltInProviderId,
} from './types.js';
import {
  FreeAIDiscoveryAdapter,
  createDiscoveryAdapter,
} from './catalogue/adapters.js';
import { resolveBehaviorForProvider } from './openaiChatGenerator.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import { resolveModelForProvider } from './modelResolution.js';
import { LlmRole } from '../telemetry/llmRole.js';

describe('FreeAI provider', () => {
  it('registers isolated env configuration and the documented automatic model', () => {
    const provider = createBuiltInProvider(FREEAI_PROVIDER_ID, {
      [FREEAI_API_KEY_ENV]: 'fai-test-key',
      [FREEAI_BASE_URL_ENV]: 'https://freeai.example.test/v1/',
      [FREEAI_MODEL_ENV]: 'auto/chat:free',
    });

    expect(isBuiltInProviderId('FREEAI')).toBe(true);
    expect(getProviderMetadata(FREEAI_PROVIDER_ID)).toMatchObject({
      id: FREEAI_PROVIDER_ID,
      displayName: 'FreeAI',
      defaultBaseUrl: FREEAI_DEFAULT_BASE_URL,
      apiKeyEnvVar: FREEAI_API_KEY_ENV,
      baseUrlEnvVar: FREEAI_BASE_URL_ENV,
      modelEnvVar: FREEAI_MODEL_ENV,
      requiresApiKey: true,
      supportsLiveDiscovery: true,
    });
    expect(provider).toEqual({
      id: FREEAI_PROVIDER_ID,
      baseUrl: 'https://freeai.example.test/v1',
      apiKey: 'fai-test-key',
      model: 'auto/chat:free',
    });

    expect(createBuiltInProvider(FREEAI_PROVIDER_ID, {})).toMatchObject({
      id: FREEAI_PROVIDER_ID,
      baseUrl: FREEAI_DEFAULT_BASE_URL,
      apiKey: '',
      model: FREEAI_DEFAULT_MODEL,
    });
  });

  it('discovers free models with mapped capabilities and excludes tool-selection-only entries', async () => {
    const fetchMock = vi.fn().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            object: 'list',
            data: [
              {
                id: 'auto/coding:free',
                object: 'model',
                created: 1700000000,
                owned_by: 'freeai',
                name: 'FreeAI Auto Coding',
                description: 'Automatic free coding route',
                free: true,
                context_length: 128000,
                capabilities: {
                  tool_calling: true,
                  reasoning: true,
                  vision: false,
                  streaming: true,
                  structured_output: true,
                },
              },
              {
                // Same ID as the usable entry below, but selector-only: it must
                // not claim the ID in dedupe before being excluded.
                id: 'vendor/direct-model',
                object: 'model',
                created: 1700000000,
                owned_by: 'freeai',
                name: 'Toolcall Selector',
                description: 'Selector variant listed first',
                free: true,
                capabilities: { tool_calling: true, tool_selection_only: true },
              },
              {
                id: 'vendor/direct-model',
                object: 'model',
                created: 1700000000,
                owned_by: 'vendor',
                name: 'Direct Model',
                description: 'Direct free model',
                free: true,
                capabilities: { tool_calling: true },
              },
              {
                id: 'toolcall-selector',
                object: 'model',
                created: 1700000000,
                owned_by: 'freeai',
                name: 'Toolcall Selector',
                description: 'Requires tools and non-streaming',
                free: true,
                capabilities: { tool_calling: true, tool_selection_only: true },
              },
            ],
          }),
          { status: 200, headers: { etag: '"freeai-v1"' } },
        ),
    );

    const adapter = createDiscoveryAdapter(FREEAI_PROVIDER_ID);
    expect(adapter).toBeInstanceOf(FreeAIDiscoveryAdapter);
    const result = await adapter.discover({
      providerId: FREEAI_PROVIDER_ID,
      baseUrl: FREEAI_DEFAULT_BASE_URL,
      apiKey: 'fai-test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: 1700000000000,
    });

    // No auth-probe endpoint exists on FreeAI: discovery is a single request.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [modelsUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(modelsUrl).toBe('https://www.freeai.com/api/v1/models');
    expect((init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer fai-test-key',
    );
    expect(result.etag).toBe('"freeai-v1"');
    expect(result.models.map((model) => model.id)).toEqual([
      'auto/coding:free',
      'vendor/direct-model',
    ]);
    expect(result.models[0]).toMatchObject({
      providerId: FREEAI_PROVIDER_ID,
      name: 'FreeAI Auto Coding',
      ownedBy: 'freeai',
      contextLength: 128000,
      availability: 'live',
      pricing: {
        inputPerMillion: 0,
        outputPerMillion: 0,
        currency: 'USD',
        isFree: true,
      },
      capabilities: {
        toolCalling: true,
        reasoning: true,
        vision: false,
        streaming: true,
        jsonMode: true,
      },
    });
    // Unknown capability flags are never asserted.
    expect(result.models[1].capabilities).toEqual({ toolCalling: true });
  });

  it('requires an API key before model discovery', async () => {
    const adapter = new FreeAIDiscoveryAdapter();
    await expect(
      adapter.discover({
        providerId: FREEAI_PROVIDER_ID,
        baseUrl: FREEAI_DEFAULT_BASE_URL,
        apiKey: '  ',
      }),
    ).rejects.toMatchObject({
      code: 'missing_api_key',
      message: expect.stringContaining('FREEAI_API_KEY'),
    });
  });

  it('resolves auto to the FreeAI coding route without changing the global NIM default', () => {
    expect(
      resolveModelForProvider('auto', { providerId: FREEAI_PROVIDER_ID }),
    ).toEqual({
      providerId: FREEAI_PROVIDER_ID,
      modelId: FREEAI_DEFAULT_MODEL,
    });
    expect(resolveBehaviorForProvider(FREEAI_PROVIDER_ID)).toMatchObject({
      providerId: FREEAI_PROVIDER_ID,
      providerLabel: 'FreeAI',
      supportsTopK: false,
      supportsStreamOptions: false,
      supportsSeed: false,
      supportsStop: false,
      thinkingStyle: 'openai-effort',
      maxTokensField: 'max_tokens',
    });
  });

  it('never sends stream_options, seed, stop, or top_k on the wire', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    const fetchMock = vi
      .fn()
      .mockImplementation(async (_url: string, init: RequestInit) => {
        capturedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          'data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      });

    const generator = createOpenAICompatibleContentGenerator({
      id: FREEAI_PROVIDER_ID,
      baseUrl: FREEAI_DEFAULT_BASE_URL,
      apiKey: 'fai-test-key',
      model: FREEAI_DEFAULT_MODEL,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const stream = await generator.generateContentStream(
      {
        model: FREEAI_DEFAULT_MODEL,
        contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
        config: {
          maxOutputTokens: 32,
          temperature: 0.2,
          topP: 0.9,
          topK: 40,
          seed: 7,
          stopSequences: ['STOP'],
        },
      },
      'p-freeai-stream',
      LlmRole.MAIN,
    );
    let text = '';
    for await (const chunk of stream) {
      text += chunk.text ?? '';
    }

    expect(text).toBe('OK');
    expect(capturedBody).toMatchObject({
      model: FREEAI_DEFAULT_MODEL,
      stream: true,
      max_tokens: 32,
    });
    expect(capturedBody).not.toHaveProperty('stream_options');
    expect(capturedBody).not.toHaveProperty('seed');
    expect(capturedBody).not.toHaveProperty('stop');
    expect(capturedBody).not.toHaveProperty('top_k');
    expect(capturedBody).not.toHaveProperty('max_completion_tokens');
    expect(capturedBody).not.toHaveProperty('reasoning_effort');
  });

  it('sends reasoning_effort only when the selected model advertises reasoning', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi
      .fn()
      .mockImplementation(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }],
          }),
          { status: 200 },
        );
      });

    const request = {
      model: 'auto/reasoning:free',
      contents: [{ role: 'user', parts: [{ text: 'Think.' }] }],
      config: { thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH } },
    } as const;

    const withoutCapability = createOpenAICompatibleContentGenerator({
      id: FREEAI_PROVIDER_ID,
      baseUrl: FREEAI_DEFAULT_BASE_URL,
      apiKey: 'fai-test-key',
      model: 'auto/reasoning:free',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await withoutCapability.generateContent(
      request as never,
      'p-freeai-noreason',
      LlmRole.MAIN,
    );

    const withCapability = createOpenAICompatibleContentGenerator({
      id: FREEAI_PROVIDER_ID,
      baseUrl: FREEAI_DEFAULT_BASE_URL,
      apiKey: 'fai-test-key',
      model: 'auto/reasoning:free',
      fetchImpl: fetchMock as unknown as typeof fetch,
      modelCapabilities: { reasoning: true },
    });
    await withCapability.generateContent(
      request as never,
      'p-freeai-reason',
      LlmRole.MAIN,
    );

    expect(bodies[0]).not.toHaveProperty('reasoning_effort');
    expect(bodies[1]).toMatchObject({ reasoning_effort: 'high' });
  });

  it('omits tools only when discovery explicitly advertises tool_calling: false', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi
      .fn()
      .mockImplementation(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }],
          }),
          { status: 200 },
        );
      });

    const request = {
      model: FREEAI_DEFAULT_MODEL,
      contents: [{ role: 'user', parts: [{ text: 'Use the echo tool.' }] }],
      config: {
        tools: [
          {
            functionDeclarations: [
              {
                name: 'echo',
                description: 'Echoes a message',
                parameters: {
                  type: Type.OBJECT,
                  properties: { msg: { type: Type.STRING } },
                },
              },
            ],
          },
        ],
      },
    } as const;

    const withoutCapability = createOpenAICompatibleContentGenerator({
      id: FREEAI_PROVIDER_ID,
      baseUrl: FREEAI_DEFAULT_BASE_URL,
      apiKey: 'fai-test-key',
      model: FREEAI_DEFAULT_MODEL,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await withoutCapability.generateContent(
      request as never,
      'p-freeai-tools-unknown',
      LlmRole.MAIN,
    );

    const explicitNoTools = createOpenAICompatibleContentGenerator({
      id: FREEAI_PROVIDER_ID,
      baseUrl: FREEAI_DEFAULT_BASE_URL,
      apiKey: 'fai-test-key',
      model: FREEAI_DEFAULT_MODEL,
      fetchImpl: fetchMock as unknown as typeof fetch,
      modelCapabilities: { toolCalling: false },
    });
    await explicitNoTools.generateContent(
      request as never,
      'p-freeai-tools-false',
      LlmRole.MAIN,
    );

    // Unknown capability keeps the generic send-tools behavior.
    expect(bodies[0]).toHaveProperty('tools');
    expect(bodies[1]).not.toHaveProperty('tools');
  });

  it('surfaces HTTP 401 invalid-token errors from chat completions', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 'unauthenticated', message: 'Invalid token' },
        }),
        { status: 401 },
      ),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: FREEAI_PROVIDER_ID,
      baseUrl: FREEAI_DEFAULT_BASE_URL,
      apiKey: 'fai-bad-key',
      model: FREEAI_DEFAULT_MODEL,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(
      generator.generateContent(
        {
          model: FREEAI_DEFAULT_MODEL,
          contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
        },
        'p-freeai-401',
        LlmRole.MAIN,
      ),
    ).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining('Invalid token'),
    });
  });
});
