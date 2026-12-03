import { describe, it, expect, vi } from 'vitest';
import { ApiError, type GenerateContentParameters } from '@m31a/genai';
import { NvidiaNimContentGenerator } from '../core/nvidiaNimContentGenerator.js';
import { LlmRole } from '../telemetry/llmRole.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import {
  AnthropicContentGenerator,
  OpenAIResponsesContentGenerator,
} from './protocolGenerators.js';

describe('createOpenAICompatibleContentGenerator', () => {
  it('reuses the NIM OpenAI-compatible stack with custom connection details', async () => {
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

    expect(generator).toBeInstanceOf(NvidiaNimContentGenerator);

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
});
