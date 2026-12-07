import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  FinishReason,
  ThinkingLevel,
  Type,
  type GenerateContentParameters,
} from '@m31a/genai';
import { LlmRole } from '../telemetry/llmRole.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import { OpenAICompatibleChatGenerator } from './openaiChatGenerator.js';
import {
  GROQ_DEFAULT_BASE_URL,
  GROQ_PROVIDER_ID,
  OPENROUTER_DEFAULT_BASE_URL,
  OPENROUTER_PROVIDER_ID,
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
});
