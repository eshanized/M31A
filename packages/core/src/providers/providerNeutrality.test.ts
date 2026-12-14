/**
 * Request-level provider-neutrality tests: exercise the real content
 * generator execution path against a local HTTP test server and assert on
 * actual destinations, model ids, headers, and payloads.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Config } from '../config/config.js';
import {
  createContentGenerator,
  type ContentGenerator,
} from '../core/contentGenerator.js';
import { LoggingContentGenerator } from '../core/loggingContentGenerator.js';
import { NvidiaNimContentGenerator } from '../core/nvidiaNimContentGenerator.js';
import { OpenAICompatibleChatGenerator } from './openaiChatGenerator.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import { LlmRole } from '../telemetry/llmRole.js';

interface CapturedRequest {
  url: string;
  authorization?: string;
  body: Record<string, unknown>;
}

let server: Server | undefined;
let captured: CapturedRequest[] = [];

async function startTestServer(): Promise<string> {
  captured = [];
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = { raw };
      }
      const authorizationHeader = req.headers['authorization'];
      captured.push({
        url: req.url ?? '',
        authorization: Array.isArray(authorizationHeader)
          ? authorizationHeader[0]
          : authorizationHeader,
        body,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if ((req.url ?? '').includes('/embeddings')) {
        res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2] }] }));
      } else {
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 3, completion_tokens: 1 },
          }),
        );
      }
    });
  });
  await new Promise<void>((resolve) => {
    server?.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/v1`;
}

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  }
});

function mockConfig(overrides: Record<string, unknown> = {}): Config {
  return {
    getModel: () => 'auto',
    getProvider: () => undefined,
    getProviders: () => undefined,
    getProviderConfig: () => undefined,
    getClientName: () => undefined,
    getProxy: () => undefined,
    getTelemetryLogPromptsEnabled: () => false,
    getTelemetryTracesEnabled: () => false,
    getContentGeneratorConfig: () => ({}),
    getSessionId: () => 'test-session',
    setLatestApiRequest: () => {},
    env: {},
    ...overrides,
  } as unknown as Config;
}

function unwrap(generator: ContentGenerator): ContentGenerator {
  return generator instanceof LoggingContentGenerator
    ? generator.getWrapped()
    : generator;
}

describe('provider-neutral request behavior (local HTTP server)', () => {
  it('sends Groq requests to the Groq endpoint model without NIM parameters', async () => {
    const baseUrl = await startTestServer();
    const generator = unwrap(
      await createContentGenerator(
        {
          provider: 'groq',
          providerConfig: {
            id: 'groq',
            baseUrl,
            apiKey: 'groq-key',
            model: 'llama-3.3-70b-versatile',
          },
          apiKey: 'groq-key',
        },
        mockConfig({ getProvider: () => 'groq' }),
      ),
    );

    expect(generator).toBeInstanceOf(OpenAICompatibleChatGenerator);
    expect(generator).not.toBeInstanceOf(NvidiaNimContentGenerator);

    const response = await generator.generateContent(
      {
        model: 'auto',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        config: { topK: 5 },
      },
      'p1',
      LlmRole.MAIN,
    );
    expect(response.text).toBe('ok');
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe('/v1/chat/completions');
    expect(captured[0]?.authorization).toBe('Bearer groq-key');
    expect(captured[0]?.body['model']).toBe('llama-3.3-70b-versatile');
    expect(captured[0]?.body).not.toHaveProperty('chat_template_kwargs');
    expect(captured[0]?.body).not.toHaveProperty('reasoning_budget');
    expect(captured[0]?.body).not.toHaveProperty('top_k');
  });

  it('resolves NIM aliases within the custom provider instead of to Nemotron', async () => {
    const baseUrl = await startTestServer();
    const generator = createOpenAICompatibleContentGenerator({
      id: 'my-custom',
      baseUrl,
      apiKey: 'custom-key',
      model: 'my-model-1',
    });
    expect(generator).not.toBeInstanceOf(NvidiaNimContentGenerator);

    await generator.generateContent(
      {
        model: 'flash-lite',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      },
      'p2',
      LlmRole.MAIN,
    );
    expect(captured[0]?.body['model']).toBe('my-model-1');
    expect(String(captured[0]?.body['model'])).not.toContain('nemotron');
  });

  it('preserves legitimate NIM behavior on the NIM endpoint', async () => {
    const baseUrl = await startTestServer();
    const generator = unwrap(
      await createContentGenerator(
        {
          provider: 'nvidia-nim',
          providerConfig: {
            id: 'nvidia-nim',
            baseUrl,
            apiKey: 'nvapi-key',
            model: 'nvidia/nemotron-3-ultra-550b-a55b',
          },
          apiKey: 'nvapi-key',
          authType: 'nvidia-nim' as never,
        },
        mockConfig(),
      ),
    );

    expect(generator).toBeInstanceOf(NvidiaNimContentGenerator);
    await generator.generateContent(
      {
        model: 'auto',
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        config: { topK: 7 },
      },
      'p3',
      LlmRole.MAIN,
    );
    expect(captured[0]?.url).toBe('/v1/chat/completions');
    expect(captured[0]?.authorization).toBe('Bearer nvapi-key');
    expect(captured[0]?.body['model']).toBe(
      'nvidia/nemotron-3-ultra-550b-a55b',
    );
    expect(captured[0]?.body['top_k']).toBe(7);
  });

  it('does not assume embeddings on chat-only providers but honors configured embed models', async () => {
    const baseUrl = await startTestServer();
    const groqGenerator = createOpenAICompatibleContentGenerator({
      id: 'groq',
      baseUrl,
      apiKey: 'groq-key',
      model: 'llama-3.3-70b-versatile',
    });
    await expect(
      groqGenerator.embedContent({
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      } as never),
    ).rejects.toThrow(/no embedding model configured/);
    expect(captured).toHaveLength(0);

    const nimGenerator = createOpenAICompatibleContentGenerator({
      id: 'nvidia-nim',
      baseUrl,
      apiKey: 'nvapi-key',
      model: 'nvidia/nemotron-3-ultra-550b-a55b',
      embedModel: 'nvidia/nv-embed-v1',
    });
    const embeddings = await nimGenerator.embedContent({
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
    } as never);
    expect(embeddings.embeddings?.[0]?.values).toEqual([0.1, 0.2]);
    expect(captured[0]?.url).toBe('/v1/embeddings');
    expect(captured[0]?.body['model']).toBe('nvidia/nv-embed-v1');
  });
});
