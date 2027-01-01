import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  FinishReason,
  FunctionCallingConfigMode,
  ThinkingLevel,
  Type,
  type GenerateContentParameters,
  type Tool,
  type ToolConfig,
} from '@m31a/genai';
import { LlmRole } from '../telemetry/llmRole.js';
import { CoreEvent, coreEvents } from '../utils/events.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import {
  OpenAICompatibleChatGenerator,
  resolveBehaviorForProvider,
} from './openaiChatGenerator.js';
import { OrcaRouterDiscoveryAdapter } from './catalogue/adapters.js';
import {
  GROQ_DEFAULT_BASE_URL,
  GROQ_PROVIDER_ID,
  OPENROUTER_DEFAULT_BASE_URL,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_DEFAULT_BASE_URL,
  ORCAROUTER_DEFAULT_MODEL,
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_DEFAULT_BASE_URL,
  RAPIDROUTER_DEFAULT_MODEL,
  RAPIDROUTER_PROVIDER_ID,
  TOKENROUTER_DEFAULT_BASE_URL,
  TOKENROUTER_PROVIDER_ID,
} from './types.js';

function createSseStream(events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of events) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('OpenAI-compatible provider separation from NIM', () => {
  it('uses TokenRouter Chat Completions for non-streaming requests', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: 'TokenRouter OK' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
        }),
        { status: 200 },
      ),
    );

    const generator = createOpenAICompatibleContentGenerator({
      id: TOKENROUTER_PROVIDER_ID,
      baseUrl: TOKENROUTER_DEFAULT_BASE_URL,
      apiKey: 'tr-test-key',
      model: 'z-ai/glm-5.2',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(generator).toBeInstanceOf(OpenAICompatibleChatGenerator);

    const response = await generator.generateContent(
      {
        model: 'z-ai/glm-5.2',
        contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
        config: { maxOutputTokens: 64, topK: 32 },
      },
      'p-tokenrouter',
      LlmRole.MAIN,
    );
    expect(response.text).toBe('TokenRouter OK');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.tokenrouter.com/v1/chat/completions');
    expect((init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer tr-test-key',
    );
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'z-ai/glm-5.2',
      max_tokens: 64,
      stream: false,
    });
    expect(body).not.toHaveProperty('max_completion_tokens');
    expect(body).not.toHaveProperty('top_k');
    expect(body).not.toHaveProperty('chat_template_kwargs');
    expect(body).not.toHaveProperty('reasoning_budget');
  });

  it('preserves RapidRouter billed cost and selected upstream provider', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: 'RapidRouter OK' },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 8,
            completion_tokens: 3,
            total_tokens: 11,
            cost: 0.00042,
          },
          provider: 'openai/gpt-4.1-mini',
        }),
        { status: 200 },
      ),
    );

    const generator = createOpenAICompatibleContentGenerator({
      id: RAPIDROUTER_PROVIDER_ID,
      baseUrl: RAPIDROUTER_DEFAULT_BASE_URL,
      apiKey: 'rr-test-key',
      model: RAPIDROUTER_DEFAULT_MODEL,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const response = await generator.generateContent(
      {
        model: RAPIDROUTER_DEFAULT_MODEL,
        contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
      },
      'p-rapidrouter',
      LlmRole.MAIN,
    );

    expect(response.text).toBe('RapidRouter OK');
    expect(response.usageMetadata).toMatchObject({
      promptTokenCount: 8,
      candidatesTokenCount: 3,
      totalTokenCount: 11,
      cost: 0.00042,
      provider: 'openai/gpt-4.1-mini',
    });
    expect(
      resolveBehaviorForProvider(RAPIDROUTER_PROVIDER_ID).providerLabel,
    ).toBe('RapidRouter');
  });

  it('explains RapidRouter credit exhaustion on HTTP 402', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          error: {
            code: 'INSUFFICIENT_CREDITS',
            message: 'Account credits exhausted',
          },
        }),
        { status: 402 },
      ),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: RAPIDROUTER_PROVIDER_ID,
      baseUrl: RAPIDROUTER_DEFAULT_BASE_URL,
      apiKey: 'rr-test-key',
      model: RAPIDROUTER_DEFAULT_MODEL,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(
      generator.generateContent(
        {
          model: RAPIDROUTER_DEFAULT_MODEL,
          contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
        },
        'p-rapidrouter-402',
        LlmRole.MAIN,
      ),
    ).rejects.toMatchObject({
      status: 402,
      message: expect.stringContaining('RapidRouter has insufficient credits'),
    });
  });

  it('streams TokenRouter tool calls through Chat Completions', async () => {
    const toolCallEvent = {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_tokenrouter_1',
                type: 'function',
                function: {
                  name: 'echo',
                  arguments: JSON.stringify({ message: 'hello' }),
                },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
    };
    const usageEvent = {
      choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    };
    const sse = createSseStream([
      'data: ' + JSON.stringify(toolCallEvent) + '\n\n',
      'data: ' + JSON.stringify(usageEvent) + '\n\n',
      'data: [DONE]\n\n',
    ]);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(sse, { status: 200 }));

    const generator = createOpenAICompatibleContentGenerator({
      id: TOKENROUTER_PROVIDER_ID,
      baseUrl: TOKENROUTER_DEFAULT_BASE_URL,
      apiKey: 'tr-test-key',
      model: 'z-ai/glm-5.2',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const stream = await generator.generateContentStream(
      {
        model: 'z-ai/glm-5.2',
        contents: [{ role: 'user', parts: [{ text: 'Use the echo tool.' }] }],
        config: {
          maxOutputTokens: 64,
          tools: [
            {
              functionDeclarations: [
                {
                  name: 'echo',
                  description: 'Echo a message',
                  parameters: {
                    type: Type.OBJECT,
                    properties: { message: { type: Type.STRING } },
                    required: ['message'],
                  },
                },
              ],
            },
          ],
        },
      },
      'p-tokenrouter-tools',
      LlmRole.MAIN,
    );

    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.tokenrouter.com/v1/chat/completions');
    expect((init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer tr-test-key',
    );
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'z-ai/glm-5.2',
      max_tokens: 64,
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(body).toHaveProperty('tools');

    const finalChunk = chunks.at(-1)!;
    expect(finalChunk.functionCalls).toEqual([
      {
        id: 'call_tokenrouter_1',
        name: 'echo',
        args: { message: 'hello' },
      },
    ]);
    expect(finalChunk.usageMetadata).toEqual({
      promptTokenCount: 10,
      candidatesTokenCount: 4,
      totalTokenCount: 14,
    });
  });

  describe('allowedFunctionNames enforcement', () => {
    const requestTools: Tool[] = [
      {
        functionDeclarations: [
          {
            name: 'read_file',
            parameters: { type: Type.OBJECT, properties: {} },
          },
          {
            name: 'write_file',
            parameters: { type: Type.OBJECT, properties: {} },
          },
          {
            name: 'delete_file',
            parameters: { type: Type.OBJECT, properties: {} },
          },
        ],
      },
    ];

    const jsonResponse = () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }],
        }),
        { status: 200 },
      );

    function createGenerator(fetchMock: ReturnType<typeof vi.fn>) {
      return createOpenAICompatibleContentGenerator({
        id: TOKENROUTER_PROVIDER_ID,
        baseUrl: TOKENROUTER_DEFAULT_BASE_URL,
        apiKey: 'tr-test-key',
        model: 'test-model',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
    }

    async function sendRequest(
      fetchMock: ReturnType<typeof vi.fn>,
      toolConfig?: ToolConfig,
    ) {
      const generator = createGenerator(fetchMock);
      await generator.generateContent(
        {
          model: 'test-model',
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          config: {
            tools: requestTools,
            ...(toolConfig ? { toolConfig } : {}),
          },
        },
        'p-allowed-functions',
        LlmRole.MAIN,
      );
    }

    async function buildBody(toolConfig?: ToolConfig) {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse());
      await sendRequest(fetchMock, toolConfig);
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      return JSON.parse(String(init.body)) as Record<string, unknown>;
    }

    function outgoingToolNames(body: Record<string, unknown>): string[] {
      const tools =
        (body['tools'] as
          Array<{ function?: { name?: string } }> | undefined) ?? [];
      return tools.map((tool) => tool.function?.name ?? '');
    }

    it('restricts tool declarations and requires a call for multi-name allowlists', async () => {
      for (const mode of [
        FunctionCallingConfigMode.ANY,
        FunctionCallingConfigMode.VALIDATED,
      ]) {
        const body = await buildBody({
          functionCallingConfig: {
            mode,
            allowedFunctionNames: ['read_file', 'write_file'],
          },
        });
        expect(outgoingToolNames(body)).toEqual(['read_file', 'write_file']);
        expect(body['tool_choice']).toBe('required');
      }
    });

    it('keeps named tool_choice for a single allowed function and filters declarations', async () => {
      const body = await buildBody({
        functionCallingConfig: {
          mode: FunctionCallingConfigMode.ANY,
          allowedFunctionNames: ['read_file'],
        },
      });
      expect(outgoingToolNames(body)).toEqual(['read_file']);
      expect(body['tool_choice']).toEqual({
        type: 'function',
        function: { name: 'read_file' },
      });
    });

    it('filters declarations in AUTO mode without forcing a tool call', async () => {
      const body = await buildBody({
        functionCallingConfig: {
          mode: FunctionCallingConfigMode.AUTO,
          allowedFunctionNames: ['read_file', 'write_file'],
        },
      });
      expect(outgoingToolNames(body)).toEqual(['read_file', 'write_file']);
      expect(body['tool_choice']).toBe('auto');
    });

    it('preserves all declarations for omitted and empty allowlists', async () => {
      const omitted = await buildBody({
        functionCallingConfig: { mode: FunctionCallingConfigMode.ANY },
      });
      expect(outgoingToolNames(omitted)).toEqual([
        'read_file',
        'write_file',
        'delete_file',
      ]);
      expect(omitted['tool_choice']).toBe('required');

      const empty = await buildBody({
        functionCallingConfig: {
          mode: FunctionCallingConfigMode.ANY,
          allowedFunctionNames: [],
        },
      });
      expect(outgoingToolNames(empty)).toEqual([
        'read_file',
        'write_file',
        'delete_file',
      ]);
      expect(empty['tool_choice']).toBe('required');
    });

    it('preserves all declarations when toolConfig is omitted', async () => {
      const body = await buildBody();
      expect(outgoingToolNames(body)).toEqual([
        'read_file',
        'write_file',
        'delete_file',
      ]);
      expect(body['tool_choice']).toBe('auto');
    });

    it('rejects allowlist entries that are not declared without sending a request', async () => {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse());
      const toolConfig: ToolConfig = {
        functionCallingConfig: {
          mode: FunctionCallingConfigMode.ANY,
          allowedFunctionNames: ['read_file', 'missing_tool'],
        },
      };
      await expect(sendRequest(fetchMock, toolConfig)).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 400 &&
          err.message.includes(
            'toolConfig.functionCallingConfig.allowedFunctionNames',
          ) &&
          err.message.includes('"missing_tool"'),
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('omits NIM-specific fields (chat_template_kwargs, reasoning_budget, top_k, empty tools:[]) for Groq', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Groq OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
        { status: 200 },
      ),
    );

    const generator = createOpenAICompatibleContentGenerator({
      id: GROQ_PROVIDER_ID,
      baseUrl: GROQ_DEFAULT_BASE_URL,
      apiKey: 'gsk_test',
      model: 'llama-3.3-70b-versatile',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(generator).toBeInstanceOf(OpenAICompatibleChatGenerator);

    const req: GenerateContentParameters = {
      model: 'auto',
      contents: [
        { role: 'user', parts: [{ text: 'hi' }] },
        // Historical tool turn, but current call omits tools -> must NOT send tools: [] to Groq!
        {
          role: 'model',
          parts: [
            { functionCall: { id: 'call_abc-123', name: 'ls', args: {} } },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'call_abc-123',
                name: 'ls',
                response: { files: ['a.ts'] },
              },
            },
          ],
        },
      ],
      config: {
        systemInstruction: 'Be concise.',
        topK: 64,
        maxOutputTokens: 1024,
        // chat-base default thinkingConfig without thinkingLevel should not inject reasoning_effort
        thinkingConfig: { includeThoughts: true, thinkingBudget: 8192 },
      },
    };

    const resp = await generator.generateContent(req, 'p-groq', LlmRole.MAIN);
    expect(resp.text).toBe('Groq OK');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body['model']).toBe('llama-3.3-70b-versatile');
    expect(body['max_completion_tokens']).toBe(1024);
    expect(body).not.toHaveProperty('max_tokens');
    expect(body).not.toHaveProperty('top_k');
    expect(body).not.toHaveProperty('chat_template_kwargs');
    expect(body).not.toHaveProperty('reasoning_budget');
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body).not.toHaveProperty('tools');

    // Tool call IDs must be preserved unchanged (not rewritten to Mistral 9-char IDs)
    const messages = body['messages'] as Array<Record<string, unknown>>;
    expect(messages[2]).toMatchObject({
      role: 'assistant',
      tool_calls: [
        {
          id: 'call_abc-123',
          type: 'function',
          function: { name: 'ls', arguments: '{}' },
        },
      ],
    });
    expect(messages[3]).toMatchObject({
      role: 'tool',
      tool_call_id: 'call_abc-123',
    });
  });

  it('reconstructs multi-tool streaming calls, empty assistant content, and reasoning for OpenRouter', async () => {
    const sse = createSseStream([
      'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"Checking files"}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":"}},{"index":1,"id":"call_2","type":"function","function":{"name":"ls","arguments":"{}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.ts\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":12,"total_tokens":32}}\n\n',
      'data: [DONE]\n\n',
    ]);

    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(sse, { status: 200 }));

    const generator = createOpenAICompatibleContentGenerator({
      id: OPENROUTER_PROVIDER_ID,
      baseUrl: OPENROUTER_DEFAULT_BASE_URL,
      apiKey: 'sk-or-secret',
      model: 'anthropic/claude-3.5-sonnet',
      modelCapabilities: {
        reasoning: true,
        toolCalling: true,
        supportedParameters: ['tools', 'reasoning'],
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const stream = await generator.generateContentStream(
      {
        model: 'anthropic/claude-3.5-sonnet',
        contents: [{ role: 'user', parts: [{ text: 'read and list' }] }],
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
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
              ],
            },
          ],
        },
      },
      'p-or-stream',
      LlmRole.MAIN,
    );

    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body['model']).toBe('anthropic/claude-3.5-sonnet');
    expect(body['reasoning']).toEqual({ effort: 'medium' });
    expect(body).not.toHaveProperty('chat_template_kwargs');
    expect(body).not.toHaveProperty('top_k');

    expect(chunks[0]?.candidates?.[0]?.content?.parts).toEqual([
      { text: 'Checking files', thought: true },
    ]);
    const finalChunk = chunks.at(-1)!;
    expect(finalChunk.functionCalls).toEqual([
      { id: 'call_1', name: 'read_file', args: { path: 'a.ts' } },
      { id: 'call_2', name: 'ls', args: {} },
    ]);
    expect(finalChunk.candidates?.[0]?.finishReason).toBe(FinishReason.STOP);
    expect(finalChunk.usageMetadata).toEqual({
      promptTokenCount: 20,
      candidatesTokenCount: 12,
      totalTokenCount: 32,
    });
  });

  async function streamToolCalls(
    calls: Array<{
      id?: string;
      index?: number;
      function: { name?: string; arguments: string };
    }>,
    createGenerator = createOpenAICompatibleContentGenerator,
  ) {
    const sse = createSseStream([
      ...calls.map((call) => {
        const delta = { tool_calls: [call] };
        return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
      }),
      'data: [DONE]\n\n',
    ]);
    const generator = createGenerator({
      id: OPENROUTER_PROVIDER_ID,
      baseUrl: OPENROUTER_DEFAULT_BASE_URL,
      apiKey: 'test-key',
      model: 'anthropic/claude-3.5-sonnet',
      fetchImpl: async () => new Response(sse),
    });

    const stream = await generator.generateContentStream(
      {
        model: 'anthropic/claude-3.5-sonnet',
        contents: [{ role: 'user', parts: [{ text: 'read and list' }] }],
      },
      'p-sparse',
      LlmRole.MAIN,
    );
    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }
    return chunks.at(-1)?.functionCalls;
  }

  it('keeps an unindexed tool call without an ID separate from the next identified call', async () => {
    const toolCalls = await streamToolCalls([
      { function: { name: 'read_file', arguments: '{"path":"a.ts"}' } },
      { id: 'call_1', function: { name: 'ls', arguments: '{"dir":' } },
      { function: { arguments: '"src"}' } },
    ]);
    expect(toolCalls).toEqual([
      {
        id: expect.stringMatching(/^call_\d+$/),
        name: 'read_file',
        args: { path: 'a.ts' },
      },
      { id: 'call_1', name: 'ls', args: { dir: 'src' } },
    ]);
    expect(toolCalls?.[0].id).not.toBe('call_1');
  });

  it('skips consecutive provider IDs when generating a missing ID', async () => {
    // Start the module-level ID counter at zero regardless of test order.
    vi.resetModules();
    const fresh = await import('./openaiCompatible.js');
    const toolCalls = await streamToolCalls(
      [
        { index: 0, function: { name: 'a', arguments: '{}' } },
        { index: 1, id: 'call_1', function: { name: 'b', arguments: '{}' } },
        { index: 2, id: 'call_2', function: { name: 'c', arguments: '{}' } },
      ],
      fresh.createOpenAICompatibleContentGenerator,
    );

    expect(toolCalls?.map((call) => call.id)).toEqual([
      'call_3',
      'call_1',
      'call_2',
    ]);
  });

  it('routes interleaved unindexed argument fragments by ID', async () => {
    const toolCalls = await streamToolCalls([
      { id: 'a', function: { name: 'read_file', arguments: '{"path":' } },
      { id: 'b', function: { name: 'ls', arguments: '{"dir":' } },
      { id: 'a', function: { arguments: '"a.' } },
      { function: { arguments: 'ts"}' } },
      { id: 'b', function: { arguments: '"src"}' } },
    ]);

    expect(toolCalls).toEqual([
      { id: 'a', name: 'read_file', args: { path: 'a.ts' } },
      { id: 'b', name: 'ls', args: { dir: 'src' } },
    ]);
  });

  it('tracks calls as sparse indexes are omitted and reassigned', async () => {
    const toolCalls = await streamToolCalls([
      {
        index: 7,
        id: 'a',
        function: { name: 'read_file', arguments: '{"path":' },
      },
      { function: { arguments: '"a.' } },
      { id: 'b', function: { name: 'ls', arguments: '{"dir":' } },
      { index: 7, id: 'b', function: { arguments: '"sr' } },
      { id: 'a', function: { arguments: 'ts"}' } },
      { index: 7, function: { arguments: 'c"}' } },
    ]);

    expect(toolCalls).toEqual([
      { id: 'a', name: 'read_file', args: { path: 'a.ts' } },
      { id: 'b', name: 'ls', args: { dir: 'src' } },
    ]);
  });

  it('accepts a late ID at the same explicit index before it is reused', async () => {
    const toolCalls = await streamToolCalls([
      { index: 3, function: { name: 'read_file', arguments: '{"path":' } },
      { index: 3, id: 'a', function: { arguments: '"a.ts"}' } },
      { index: 3, id: 'b', function: { name: 'ls', arguments: '{"dir":' } },
      { index: 3, function: { arguments: '"src"}' } },
    ]);

    expect(toolCalls).toEqual([
      { id: 'a', name: 'read_file', args: { path: 'a.ts' } },
      { id: 'b', name: 'ls', args: { dir: 'src' } },
    ]);
  });

  it('redacts API keys from HTTP errors and preserves AbortSignal cancellation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { message: 'Invalid Authorization: Bearer gsk_super_secret' },
        }),
        { status: 401 },
      ),
    );

    const generator = createOpenAICompatibleContentGenerator({
      id: GROQ_PROVIDER_ID,
      baseUrl: GROQ_DEFAULT_BASE_URL,
      apiKey: 'gsk_super_secret',
      model: 'llama-3.3-70b-versatile',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const controller = new AbortController();
    await expect(
      generator.generateContent(
        {
          model: 'llama-3.3-70b-versatile',
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          config: { abortSignal: controller.signal },
        },
        'p-err',
        LlmRole.MAIN,
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 401 &&
        !err.message.includes('gsk_super_secret') &&
        err.message.includes('[REDACTED]'),
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(controller.signal);
  });

  describe('OrcaRouter OpenAI-compatible behavior', () => {
    const jsonResponse = () =>
      new Response(
        JSON.stringify({
          choices: [
            { message: { content: '{"ok":true}' }, finish_reason: 'stop' },
          ],
        }),
        { status: 200 },
      );

    it('uses Chat Completions with bearer auth, provider-qualified model, max_tokens, and no NIM quirks', async () => {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse());
      const generator = createOpenAICompatibleContentGenerator({
        id: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
        model: ORCAROUTER_DEFAULT_MODEL,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      expect(generator).toBeInstanceOf(OpenAICompatibleChatGenerator);

      const response = await generator.generateContent(
        {
          model: 'auto',
          contents: [
            {
              role: 'user',
              parts: [
                { text: 'Describe this image as JSON.' },
                {
                  inlineData: {
                    mimeType: 'image/png',
                    data: Buffer.from('image').toString('base64'),
                  },
                },
              ],
            },
          ],
          config: {
            maxOutputTokens: 256,
            topK: 40,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          },
        },
        'p-orca-basic',
        LlmRole.MAIN,
      );
      expect(response.text).toBe('{"ok":true}');

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.orcarouter.ai/v1/chat/completions');
      expect((init.headers as Record<string, string>)['Authorization']).toBe(
        'Bearer sk-orca-test-key',
      );
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body['model']).toBe('orcarouter/auto');
      expect(body['max_tokens']).toBe(256);
      expect(body['response_format']).toEqual({ type: 'json_object' });
      expect(body).not.toHaveProperty('max_completion_tokens');
      expect(body).not.toHaveProperty('top_k');
      expect(body).not.toHaveProperty('reasoning_effort');
      expect(body).not.toHaveProperty('reasoning');
      expect(body).not.toHaveProperty('chat_template_kwargs');
      expect(body).not.toHaveProperty('reasoning_budget');

      const messages = body['messages'] as Array<{
        role: string;
        content: Array<{
          type: string;
          text?: string;
          image_url?: { url: string };
        }>;
      }>;
      expect(messages[0]?.content).toEqual([
        { type: 'text', text: 'Describe this image as JSON.' },
        {
          type: 'image_url',
          image_url: { url: 'data:image/png;base64,aW1hZ2U=' },
        },
      ]);
    });

    it('gates reasoning_effort and top_k on discovered model support', async () => {
      expect(resolveBehaviorForProvider(ORCAROUTER_PROVIDER_ID)).toMatchObject({
        providerId: ORCAROUTER_PROVIDER_ID,
        providerLabel: 'OrcaRouter',
        thinkingStyle: 'openai-effort',
        maxTokensField: 'max_tokens',
        supportsTopK: false,
        enableNimModelQuirks: false,
      });

      const supportsReasoningFetch = vi.fn().mockResolvedValue(jsonResponse());
      const capable = createOpenAICompatibleContentGenerator({
        id: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
        model: 'anthropic/claude-sonnet-5',
        modelCapabilities: {
          reasoning: true,
          toolCalling: true,
          supportedParameters: [
            'reasoning',
            'reasoning_effort',
            'tools',
            'top_k',
          ],
        },
        fetchImpl: supportsReasoningFetch as unknown as typeof fetch,
      });
      await capable.generateContent(
        {
          model: 'anthropic/claude-sonnet-5',
          contents: [{ role: 'user', parts: [{ text: 'Think hard.' }] }],
          config: {
            topK: 17,
            thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
            tools: [
              {
                functionDeclarations: [
                  {
                    name: 'echo',
                    parameters: {
                      type: Type.OBJECT,
                      properties: { msg: { type: Type.STRING } },
                    },
                  },
                ],
              },
            ],
          },
        },
        'p-orca-reasoning',
        LlmRole.MAIN,
      );
      const capableBody = JSON.parse(
        String(
          (supportsReasoningFetch.mock.calls[0] as [string, RequestInit])[1]
            .body,
        ),
      ) as Record<string, unknown>;
      expect(capableBody['reasoning_effort']).toBe('high');
      expect(capableBody['top_k']).toBe(17);
      expect(capableBody['tools']).toBeDefined();
      expect(capableBody).not.toHaveProperty('reasoning');
      expect(capableBody).not.toHaveProperty('chat_template_kwargs');

      const unsupportedFetch = vi.fn().mockResolvedValue(jsonResponse());
      const unsupported = createOpenAICompatibleContentGenerator({
        id: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
        model: 'openai/gpt-4o-mini',
        modelCapabilities: {
          reasoning: false,
          supportedParameters: ['temperature', 'max_tokens'],
        },
        fetchImpl: unsupportedFetch as unknown as typeof fetch,
      });
      await unsupported.generateContent(
        {
          model: 'openai/gpt-4o-mini',
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          config: {
            topK: 17,
            thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          },
        },
        'p-orca-no-reasoning',
        LlmRole.MAIN,
      );
      const unsupportedBody = JSON.parse(
        String(
          (unsupportedFetch.mock.calls[0] as [string, RequestInit])[1].body,
        ),
      ) as Record<string, unknown>;
      expect(unsupportedBody).not.toHaveProperty('reasoning_effort');
      expect(unsupportedBody).not.toHaveProperty('top_k');
    });

    it('streams Chat Completions with usage metadata and tool-call deltas', async () => {
      const sse = createSseStream([
        'data: ' +
          JSON.stringify({
            choices: [
              {
                delta: { content: 'Working' },
                finish_reason: null,
              },
            ],
          }) +
          '\n\n',
        'data: ' +
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_orca_1',
                      type: 'function',
                      function: {
                        name: 'echo',
                        arguments: JSON.stringify({ msg: 'hello' }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }) +
          '\n\n',
        'data: ' +
          JSON.stringify({
            choices: [],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 4,
              total_tokens: 14,
            },
          }) +
          '\n\n',
        'data: [DONE]\n\n',
      ]);
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(sse, { status: 200 }));
      const generator = createOpenAICompatibleContentGenerator({
        id: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
        model: 'openai/gpt-4o-mini',
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      const stream = await generator.generateContentStream(
        {
          model: 'openai/gpt-4o-mini',
          contents: [{ role: 'user', parts: [{ text: 'Use echo.' }] }],
          config: {
            tools: [
              {
                functionDeclarations: [
                  {
                    name: 'echo',
                    description: 'Echo a message',
                    parameters: {
                      type: Type.OBJECT,
                      properties: { msg: { type: Type.STRING } },
                    },
                  },
                ],
              },
            ],
          },
        },
        'p-orca-stream',
        LlmRole.MAIN,
      );
      const chunks = [];
      for await (const chunk of stream) {
        chunks.push(chunk);
      }

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.orcarouter.ai/v1/chat/completions');
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body['stream']).toBe(true);
      expect(body['stream_options']).toEqual({ include_usage: true });
      expect(body['tools']).toBeDefined();
      expect(chunks.some((chunk) => chunk.text?.includes('Working'))).toBe(
        true,
      );
      const finalChunk = chunks.at(-1)!;
      expect(finalChunk.functionCalls).toEqual([
        { id: 'call_orca_1', name: 'echo', args: { msg: 'hello' } },
      ]);
      expect(finalChunk.usageMetadata).toEqual({
        promptTokenCount: 10,
        candidatesTokenCount: 4,
        totalTokenCount: 14,
      });
    });

    async function discoveredCapabilities(supportedParameters: string[]) {
      const discoveryFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'openai/gpt-4o-mini',
                object: 'model',
                owned_by: 'OpenAI',
                supported_endpoint_types: ['openai'],
                endpoint_capabilities: ['chat_completions'],
                supported_parameters: supportedParameters,
              },
            ],
          }),
          { status: 200 },
        ),
      );
      const discovered = await new OrcaRouterDiscoveryAdapter().discover({
        providerId: ORCAROUTER_PROVIDER_ID,
        baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
        apiKey: 'sk-orca-test-key',
        fetchImpl: discoveryFetch as unknown as typeof fetch,
      });
      const model = discovered.models[0];
      return {
        reasoning: model.capabilities.reasoning,
        toolCalling: model.capabilities.toolCalling,
        supportedParameters: model.supportedParameters,
      };
    }

    const reasoningCases = [
      {
        name: 'explicit reasoning_effort',
        params: ['reasoning_effort', 'reasoning', 'tools'],
        expectsEffort: true,
        tokenField: 'max_completion_tokens',
      },
      {
        name: 'only thinking',
        params: ['thinking', 'reasoning', 'tools'],
        expectsEffort: false,
        tokenField: 'max_tokens',
      },
      {
        name: 'only include_reasoning',
        params: ['include_reasoning', 'reasoning', 'tools'],
        expectsEffort: false,
        tokenField: 'max_tokens',
      },
      {
        name: 'only generic reasoning',
        params: ['reasoning', 'tools'],
        expectsEffort: false,
        tokenField: 'max_tokens',
      },
      {
        name: 'no reasoning support',
        params: ['temperature', 'max_tokens'],
        expectsEffort: false,
        tokenField: 'max_tokens',
      },
      {
        name: 'max_completion_tokens without effort',
        params: ['max_completion_tokens', 'tools'],
        expectsEffort: false,
        tokenField: 'max_completion_tokens',
      },
    ];

    for (const testCase of reasoningCases) {
      it(`sends reasoning_effort only for ${testCase.name}, with the compatible output-token field`, async () => {
        const fetchMock = vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
            }),
            { status: 200 },
          ),
        );
        const generator = createOpenAICompatibleContentGenerator({
          id: ORCAROUTER_PROVIDER_ID,
          baseUrl: ORCAROUTER_DEFAULT_BASE_URL,
          apiKey: 'sk-orca-test-key',
          model: 'openai/gpt-4o-mini',
          modelCapabilities: await discoveredCapabilities(testCase.params),
          fetchImpl: fetchMock as unknown as typeof fetch,
        });

        await generator.generateContent(
          {
            model: 'openai/gpt-4o-mini',
            contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
            config: {
              maxOutputTokens: 128,
              thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
            },
          },
          `p-orca-${testCase.name.replaceAll(' ', '-')}`,
          LlmRole.MAIN,
        );

        const body = JSON.parse(
          String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body),
        ) as Record<string, unknown>;
        expect(body[testCase.tokenField]).toBe(128);
        expect(body).not.toHaveProperty(
          testCase.tokenField === 'max_tokens'
            ? 'max_completion_tokens'
            : 'max_tokens',
        );
        if (testCase.expectsEffort) {
          expect(body['reasoning_effort']).toBe('high');
        } else {
          expect(body).not.toHaveProperty('reasoning_effort');
        }
        expect(body).not.toHaveProperty('reasoning');
        expect(body).not.toHaveProperty('chat_template_kwargs');
        expect(body).not.toHaveProperty('reasoning_budget');
      });
    }

    it('preserves generic reasoning behavior for TokenRouter', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          }),
          { status: 200 },
        ),
      );
      const generator = createOpenAICompatibleContentGenerator({
        id: TOKENROUTER_PROVIDER_ID,
        baseUrl: TOKENROUTER_DEFAULT_BASE_URL,
        apiKey: 'tr-test-key',
        model: 'z-ai/glm-5.2',
        modelCapabilities: {
          reasoning: true,
          supportedParameters: ['reasoning', 'tools'],
        },
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      await generator.generateContent(
        {
          model: 'z-ai/glm-5.2',
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          config: {
            maxOutputTokens: 64,
            thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          },
        },
        'p-tokenrouter-reasoning',
        LlmRole.MAIN,
      );
      const body = JSON.parse(
        String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body),
      ) as Record<string, unknown>;
      expect(body['reasoning_effort']).toBe('high');
      expect(body['max_tokens']).toBe(64);
    });
  });
});

describe('OpenRouter platform rate-limit events', () => {
  it('emits OpenRouter platform quota details on 429', async () => {
    const listener = vi.fn();
    coreEvents.on(CoreEvent.OpenRouterRateLimit, listener);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'x-ratelimit-limit': '20',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '2026-12-11T00:00:00Z',
          'retry-after': '30',
        },
      }),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: OPENROUTER_PROVIDER_ID,
      baseUrl: OPENROUTER_DEFAULT_BASE_URL,
      apiKey: 'sk-or-test-key',
      model: 'deepseek/deepseek-r1:free',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(
      generator.generateContent(
        {
          model: 'deepseek/deepseek-r1:free',
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
        },
        'p-openrouter-rate-limit',
        LlmRole.MAIN,
      ),
    ).rejects.toMatchObject({ status: 429 });

    expect(listener).toHaveBeenCalledWith({
      limit: 20,
      remaining: 0,
      reset: '2026-12-11T00:00:00Z',
      retryAfter: '30',
    });
    coreEvents.off(CoreEvent.OpenRouterRateLimit, listener);
  });

  it('ignores upstream 429 without platform rate-limit headers', async () => {
    const listener = vi.fn();
    coreEvents.on(CoreEvent.OpenRouterRateLimit, listener);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ error: { message: 'upstream unavailable' } }),
        {
          status: 429,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: OPENROUTER_PROVIDER_ID,
      baseUrl: OPENROUTER_DEFAULT_BASE_URL,
      apiKey: 'sk-or-test-key',
      model: 'deepseek/deepseek-r1:free',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(
      generator.generateContent(
        {
          model: 'deepseek/deepseek-r1:free',
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
        },
        'p-openrouter-upstream-429',
        LlmRole.MAIN,
      ),
    ).rejects.toMatchObject({ status: 429 });

    expect(listener).not.toHaveBeenCalled();
    coreEvents.off(CoreEvent.OpenRouterRateLimit, listener);
  });

  it('surfaces upstream metadata.raw and marks shared-pool 429 non-retryable', async () => {
    const rawCause =
      'prime-intellect/intellect-4:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits.';
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            message: 'Provider returned error',
            code: 429,
            metadata: {
              raw: rawCause,
              provider_name: 'PrimeIntellect',
              provider_error_code: 'rate_limited',
              limit_source: 'upstream_provider_shared_pool',
            },
          },
        }),
        {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '1' },
        },
      ),
    );
    const generator = createOpenAICompatibleContentGenerator({
      id: OPENROUTER_PROVIDER_ID,
      baseUrl: OPENROUTER_DEFAULT_BASE_URL,
      apiKey: 'sk-or-test-key',
      model: 'prime-intellect/intellect-4:free',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const failure = await generator
      .generateContent(
        {
          model: 'prime-intellect/intellect-4:free',
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
        },
        'p-openrouter-upstream-shared-pool',
        LlmRole.MAIN,
      )
      .then(
        () => {
          throw new Error('expected generation to reject');
        },
        (err: unknown) => err,
      );

    expect(failure).toMatchObject({ status: 429, retryable: false });
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('Provider returned error');
    expect((failure as Error).message).toContain(rawCause);
  });

  it('countTokens does not serialize media payloads (#167)', async () => {
    const generator = createOpenAICompatibleContentGenerator({
      id: TOKENROUTER_PROVIDER_ID,
      baseUrl: TOKENROUTER_DEFAULT_BASE_URL,
      apiKey: 'tr-test-key',
      model: 'z-ai/glm-5.2',
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });

    const hugePayload = 'base64data'.repeat(100_000);
    const response = await generator.countTokens({
      model: 'z-ai/glm-5.2',
      contents: [
        {
          role: 'user',
          parts: [{ inlineData: { mimeType: 'image/png', data: hugePayload } }],
        },
      ],
    });

    // Only the "[media:image/png]" placeholder is measured, so the token
    // estimate stays tiny regardless of payload size (previously the
    // base64 string was JSON-serialized and counted at ~len/4).
    expect(response.totalTokens).toBeLessThan(100);
  });
});
