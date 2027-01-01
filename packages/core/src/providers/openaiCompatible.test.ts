import { describe, it, expect, vi } from 'vitest';
import {
  ApiError,
  FinishReason,
  Type,
  type GenerateContentParameters,
} from '@m31a/genai';
import { NvidiaNimContentGenerator } from '../core/nvidiaNimContentGenerator.js';
import { OpenAICompatibleChatGenerator } from './openaiChatGenerator.js';
import { LlmRole } from '../telemetry/llmRole.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import {
  AnthropicContentGenerator,
  OpenAIResponsesContentGenerator,
} from './protocolGenerators.js';

describe('createOpenAICompatibleContentGenerator', () => {
  it('uses the generic OpenAI-compatible generator for custom providers (no NIM defaults)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        }),
        { status: 200 },
      ),
    );

    const generator = createOpenAICompatibleContentGenerator({
      id: 'custom',
      baseUrl: 'https://llm.example.com/v1',
      apiKey: 'custom-key',
      model: 'custom-model',
      headers: { 'X-Tenant': 'acme' },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(generator).toBeInstanceOf(OpenAICompatibleChatGenerator);
    expect(generator).not.toBeInstanceOf(NvidiaNimContentGenerator);

    const request: GenerateContentParameters = {
      model: 'auto',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
    };
    const response = await generator.generateContent(
      request,
      'prompt-1',
      LlmRole.MAIN,
    );
    expect(response.text).toBe('ok');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://llm.example.com/v1/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer custom-key');
    expect(headers['X-Tenant']).toBe('acme');

    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body['model']).toBe('custom-model');
    expect(body['messages']).toEqual([{ role: 'user', content: 'hello' }]);
  });

  it('dispatches anthropic protocol requests and parses tool_use / errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            content: [
              { type: 'thinking', thinking: 'hmm' },
              { type: 'text', text: 'Calling tool' },
              {
                type: 'tool_use',
                id: 'tu_1',
                name: 'read_file',
                input: { path: 'a.ts' },
              },
            ],
            stop_reason: 'tool_use',
            usage: { input_tokens: 10, output_tokens: 5 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response('rate limited', {
          status: 429,
          headers: {
            'Retry-After': '15',
            'anthropic-ratelimit-tokens-reset': '2026-12-04T00:01:00Z',
            'Set-Cookie': 'session=secret',
          },
        }),
      );

    const generator = createOpenAICompatibleContentGenerator({
      id: 'anthropic',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-test',
      model: 'claude-3-7-sonnet',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(generator).toBeInstanceOf(AnthropicContentGenerator);

    const resp = await generator.generateContent(
      {
        model: 'auto',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        config: { systemInstruction: 'be concise' },
      },
      'p-ant',
      LlmRole.MAIN,
    );
    expect(resp.text).toBe('Calling tool');
    expect(resp.functionCalls).toEqual([
      { id: 'tu_1', name: 'read_file', args: { path: 'a.ts' } },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(
      'sk-ant-test',
    );

    await expect(
      generator.generateContent(
        {
          model: 'auto',
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        },
        'p-ant-err',
        LlmRole.MAIN,
      ),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof ApiError &&
        e.status === 429 &&
        e.headers?.['retry-after'] === '15' &&
        e.headers?.['anthropic-ratelimit-tokens-reset'] ===
          '2026-12-04T00:01:00Z' &&
        e.headers?.['set-cookie'] === undefined,
    );
  });

  it('dispatches openai-responses protocol requests and parses output items', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: 'Responses OK' }],
            },
            {
              type: 'function_call',
              call_id: 'call_r1',
              name: 'ls',
              arguments: '{"path":"."}',
            },
          ],
          usage: { input_tokens: 7, output_tokens: 3 },
        }),
        { status: 200 },
      ),
    );

    const generator = createOpenAICompatibleContentGenerator({
      id: 'openai-resp',
      protocol: 'openai-responses',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4.1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(generator).toBeInstanceOf(OpenAIResponsesContentGenerator);

    const resp = await generator.generateContent(
      { model: 'auto', contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
      'p-resp',
      LlmRole.MAIN,
    );
    expect(resp.text).toBe('Responses OK');
    expect(resp.functionCalls).toEqual([
      { id: 'call_r1', name: 'ls', args: { path: '.' } },
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.openai.com/v1/responses',
    );
  });

  it('forwards parametersJsonSchema and omits finishReason on Anthropic text deltas', async () => {
    const sse = [
      'event: message_start',
      'data: {"type":"message_start","message":{"usage":{"input_tokens":5}}}',
      '',
      'event: content_block_delta',
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}',
      '',
      'event: message_delta',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}',
      '',
      'event: message_stop',
      'data: {"type":"message_stop"}',
      '',
    ].join('\n');

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(sse, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    );

    const generator = createOpenAICompatibleContentGenerator({
      id: 'anthropic-compat',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant',
      model: 'claude-sonnet',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(generator).toBeInstanceOf(AnthropicContentGenerator);

    const stream = await generator.generateContentStream(
      {
        model: 'auto',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        config: {
          tools: [
            {
              functionDeclarations: [
                {
                  name: 'glob',
                  parametersJsonSchema: {
                    type: 'object',
                    properties: { pattern: { type: 'string' } },
                    required: ['pattern'],
                  },
                },
              ],
            },
          ],
        },
      },
      'p-ant-stream',
      LlmRole.MAIN,
    );

    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }

    const requestBody = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body),
    ) as {
      tools?: Array<{ name: string; input_schema: Record<string, unknown> }>;
    };
    expect(requestBody.tools?.[0]?.input_schema).toEqual({
      type: 'object',
      properties: { pattern: { type: 'string' } },
      required: ['pattern'],
    });
    expect(chunks[0]?.text).toBe('hi');
    expect(chunks[0]?.candidates?.[0]?.finishReason).toBeUndefined();
    expect(chunks.at(-1)?.candidates?.[0]?.finishReason).toBe(
      FinishReason.STOP,
    );
  });

  it('captures signature_delta, orders tool_result first, matches synthetic IDs by name, and enforces allowedFunctionNames on Anthropic', async () => {
    const sse = [
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"step 1"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_abc"}}',
      'data: {"type":"content_block_stop","index":0}',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}',
    ].join('\n');

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'done' }],
            stop_reason: 'end_turn',
          }),
          { status: 200 },
        ),
      );

    const generator = new AnthropicContentGenerator({
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant',
      model: 'claude-sonnet',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const stream = await generator.generateContentStream(
      {
        model: 'claude-sonnet',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      },
      'p-sig',
      LlmRole.MAIN,
    );
    const streamChunks = [];
    for await (const c of stream) streamChunks.push(c);
    expect(streamChunks[0]?.candidates?.[0]?.content?.parts?.[0]).toEqual({
      text: 'step 1',
      thought: true,
      thoughtSignature: 'sig_abc',
    });

    await generator.generateContent(
      {
        model: 'claude-sonnet',
        contents: [
          {
            role: 'model',
            parts: [
              { functionCall: { name: 'tool_a', args: {} } },
              { functionCall: { name: 'tool_b', args: {} } },
            ],
          },
          {
            role: 'user',
            parts: [
              { text: 'follow-up' },
              { functionResponse: { name: 'tool_b', response: { b: 2 } } },
              { functionResponse: { name: 'tool_a', response: { a: 1 } } },
            ],
          },
        ],
        config: {
          tools: [
            {
              functionDeclarations: [
                { name: 'tool_a', parameters: { type: Type.OBJECT } },
                { name: 'tool_b', parameters: { type: Type.OBJECT } },
              ],
            },
          ],
          toolConfig: {
            functionCallingConfig: {
              mode: 'ANY' as never,
              allowedFunctionNames: ['tool_b'],
            },
          },
        },
      },
      'p-order',
      LlmRole.MAIN,
    );
    const sent = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      messages: Array<{
        role: string;
        content: Array<Record<string, unknown>>;
      }>;
      tools: Array<{ name: string }>;
      tool_choice?: Record<string, unknown>;
    };
    const userBlocks = sent.messages[1]?.content ?? [];
    expect(userBlocks.map((b) => b['type'])).toEqual([
      'tool_result',
      'tool_result',
      'text',
    ]);
    expect(userBlocks[0]?.['tool_use_id']).toBe('tool_1');
    expect(userBlocks[1]?.['tool_use_id']).toBe('tool_0');
    expect(sent.tools.map((t) => t.name)).toEqual(['tool_b']);
    expect(sent.tool_choice).toEqual({ type: 'tool', name: 'tool_b' });

    await expect(
      generator.generateContent(
        {
          model: 'claude-sonnet',
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          config: {
            tools: [{ functionDeclarations: [{ name: 'tool_a' }] }],
            toolConfig: {
              functionCallingConfig: { allowedFunctionNames: ['missing'] },
            },
          },
        },
        'p-missing',
        LlmRole.MAIN,
      ),
    ).rejects.toSatisfy(
      (e: unknown) => e instanceof ApiError && e.status === 400,
    );
  });

  it('throws 501 from OpenAIResponsesContentGenerator.embedContent and omits temperature for reasoning models', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ output: [], status: 'completed' }), {
        status: 200,
      }),
    );
    const generator = new OpenAIResponsesContentGenerator({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'o3-mini',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(
      generator.embedContent({
        model: 'text-embedding-3-small',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      }),
    ).rejects.toSatisfy(
      (e: unknown) => e instanceof ApiError && e.status === 501,
    );

    await generator.generateContent(
      {
        model: 'o3-mini',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        config: { temperature: 0.7 },
      },
      'p-o3',
      LlmRole.MAIN,
    );
    const body = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body),
    ) as Record<string, unknown>;
    expect(body).not.toHaveProperty('temperature');
  });
});
