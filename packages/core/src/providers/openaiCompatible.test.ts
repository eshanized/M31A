import { describe, it, expect, vi } from 'vitest';
import type { GenerateContentParameters } from '@m31a/genai';
import { NvidiaNimContentGenerator } from '../core/nvidiaNimContentGenerator.js';
import { LlmRole } from '../telemetry/llmRole.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';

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
});
