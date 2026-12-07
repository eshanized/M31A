/**
 * Opt-in live provider smoke/integration tests.
 *
 * Skipped unless `M31A_RUN_LIVE_PROVIDER_TESTS=1` AND the corresponding
 * provider API key (`NVIDIA_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`,
 * `TOKENROUTER_API_KEY`) are present in the environment. Never uses mocked HTTP responses.
 */

import { describe, expect, it } from 'vitest';
import { Type, FunctionCallingConfigMode } from '@m31a/genai';
import {
  GROQ_DEFAULT_BASE_URL,
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_DEFAULT_BASE_URL,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_DEFAULT_BASE_URL,
  OPENROUTER_PROVIDER_ID,
  TOKENROUTER_DEFAULT_BASE_URL,
  TOKENROUTER_PROVIDER_ID,
} from './types.js';
import {
  GroqDiscoveryAdapter,
  NvidiaNimDiscoveryAdapter,
  OpenRouterDiscoveryAdapter,
  TokenRouterDiscoveryAdapter,
} from './catalogue/adapters.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import { LlmRole } from '../telemetry/llmRole.js';

const RUN_LIVE = process.env['M31A_RUN_LIVE_PROVIDER_TESTS'] === '1';

const NIM_KEY = process.env['NVIDIA_API_KEY']?.trim();
const GROQ_KEY = process.env['GROQ_API_KEY']?.trim();
const OPENROUTER_KEY = process.env['OPENROUTER_API_KEY']?.trim();
const TOKENROUTER_KEY = process.env['TOKENROUTER_API_KEY']?.trim();

describe('Live Provider Integration Tests (opt-in)', () => {
  describe.skipIf(!RUN_LIVE || !NIM_KEY)('NVIDIA NIM live API', () => {
    it('discovers live NIM models and runs streaming chat completion', async () => {
      const adapter = new NvidiaNimDiscoveryAdapter();
      const discovery = await adapter.discover({
        providerId: NVIDIA_NIM_PROVIDER_ID,
        baseUrl:
          process.env['NVIDIA_NIM_BASE_URL'] || NVIDIA_NIM_DEFAULT_BASE_URL,
        apiKey: NIM_KEY!,
      });
      expect(discovery.models.length).toBeGreaterThan(0);

      const firstModel = discovery.models[0];
      expect(firstModel).toBeDefined();

      const generator = createOpenAICompatibleContentGenerator({
        id: NVIDIA_NIM_PROVIDER_ID,
        baseUrl:
          process.env['NVIDIA_NIM_BASE_URL'] || NVIDIA_NIM_DEFAULT_BASE_URL,
        apiKey: NIM_KEY!,
        model: firstModel.id,
      });
      const stream = await generator.generateContentStream(
        {
          model: firstModel.id,
          contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
          config: { maxOutputTokens: 32 },
        },
        'live-nim',
        LlmRole.MAIN,
      );
      let text = '';
      for await (const chunk of stream) {
        text += chunk.text ?? '';
      }
      expect(text.trim().length).toBeGreaterThan(0);
    }, 30_000);
  });

  describe.skipIf(!RUN_LIVE || !GROQ_KEY)('Groq live API', () => {
    it('discovers live Groq models, runs streaming completion, and executes tool calling', async () => {
      const adapter = new GroqDiscoveryAdapter();
      const discovery = await adapter.discover({
        providerId: GROQ_PROVIDER_ID,
        baseUrl: process.env['GROQ_BASE_URL'] || GROQ_DEFAULT_BASE_URL,
        apiKey: GROQ_KEY!,
      });
      expect(discovery.models.length).toBeGreaterThan(0);

      const targetModel =
        discovery.models.find((m) => m.id === 'llama-3.3-70b-versatile')?.id ??
        discovery.models[0].id;

      const generator = createOpenAICompatibleContentGenerator({
        id: GROQ_PROVIDER_ID,
        baseUrl: process.env['GROQ_BASE_URL'] || GROQ_DEFAULT_BASE_URL,
        apiKey: GROQ_KEY!,
        model: targetModel,
      });

      const resp = await generator.generateContent(
        {
          model: targetModel,
          contents: [
            { role: 'user', parts: [{ text: 'Call echo with msg="hi".' }] },
          ],
          config: {
            maxOutputTokens: 64,
            tools: [
              {
                functionDeclarations: [
                  {
                    name: 'echo',
                    description: 'Echoes a message',
                    parameters: {
                      type: Type.OBJECT,
                      properties: { msg: { type: Type.STRING } },
                      required: ['msg'],
                    },
                  },
                ],
              },
            ],
            toolConfig: {
              functionCallingConfig: { mode: FunctionCallingConfigMode.ANY },
            },
          },
        },
        'live-groq',
        LlmRole.MAIN,
      );

      // Must have a function call, not just text
      expect(resp.functionCalls).toBeDefined();
      expect(resp.functionCalls!.length).toBeGreaterThan(0);
      const functionCall = resp.functionCalls![0];
      expect(functionCall.name).toBe('echo');
      expect(functionCall.args).toEqual({ msg: 'hi' });
    }, 30_000);
  });

  describe.skipIf(!RUN_LIVE || !TOKENROUTER_KEY)('TokenRouter live API', () => {
    it('discovers live models and runs a streaming Chat Completions request', async () => {
      const adapter = new TokenRouterDiscoveryAdapter();
      const baseUrl =
        process.env['TOKENROUTER_BASE_URL'] || TOKENROUTER_DEFAULT_BASE_URL;
      const discovery = await adapter.discover({
        providerId: TOKENROUTER_PROVIDER_ID,
        baseUrl,
        apiKey: TOKENROUTER_KEY!,
      });
      expect(discovery.models.length).toBeGreaterThan(0);

      const targetModel =
        process.env['TOKENROUTER_MODEL']?.trim() || 'z-ai/glm-5.2';
      expect(discovery.models.some((model) => model.id === targetModel)).toBe(
        true,
      );
      const generator = createOpenAICompatibleContentGenerator({
        id: TOKENROUTER_PROVIDER_ID,
        baseUrl,
        apiKey: TOKENROUTER_KEY!,
        model: targetModel,
      });
      const stream = await generator.generateContentStream(
        {
          model: targetModel,
          contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
          config: { maxOutputTokens: 32 },
        },
        'live-tokenrouter',
        LlmRole.MAIN,
      );
      let text = '';
      for await (const chunk of stream) {
        text += chunk.text ?? '';
      }
      expect(text.trim().length).toBeGreaterThan(0);
    }, 30_000);
  });

  describe.skipIf(!RUN_LIVE || !OPENROUTER_KEY)('OpenRouter live API', () => {
    it('discovers live OpenRouter models and runs streaming completion', async () => {
      const adapter = new OpenRouterDiscoveryAdapter();
      const discovery = await adapter.discover({
        providerId: OPENROUTER_PROVIDER_ID,
        baseUrl:
          process.env['OPENROUTER_BASE_URL'] || OPENROUTER_DEFAULT_BASE_URL,
        apiKey: OPENROUTER_KEY!,
      });
      expect(discovery.models.length).toBeGreaterThan(0);

      const targetModel =
        discovery.models.find((m) => m.pricing?.isFree)?.id ??
        discovery.models[0].id;

      const generator = createOpenAICompatibleContentGenerator({
        id: OPENROUTER_PROVIDER_ID,
        baseUrl:
          process.env['OPENROUTER_BASE_URL'] || OPENROUTER_DEFAULT_BASE_URL,
        apiKey: OPENROUTER_KEY!,
        model: targetModel,
      });

      const stream = await generator.generateContentStream(
        {
          model: targetModel,
          contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
          config: { maxOutputTokens: 32 },
        },
        'live-or',
        LlmRole.MAIN,
      );
      let text = '';
      for await (const chunk of stream) {
        text += chunk.text ?? '';
      }
      expect(text.trim().length).toBeGreaterThan(0);
    }, 30_000);
  });
});
