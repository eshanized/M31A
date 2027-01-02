/**
 * Opt-in live provider smoke/integration tests.
 *
 * Skipped unless `M31A_RUN_LIVE_PROVIDER_TESTS=1` AND the corresponding
 * provider API key (`NVIDIA_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`,
 * `TOKENROUTER_API_KEY`, `ORCAROUTER_API_KEY`, `FREEAI_API_KEY`) are present in the environment.
 * Never uses mocked HTTP responses.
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
  ORCAROUTER_DEFAULT_BASE_URL,
  ORCAROUTER_PROVIDER_ID,
  FREEAI_DEFAULT_BASE_URL,
  FREEAI_DEFAULT_MODEL,
  FREEAI_PROVIDER_ID,
  TOKENROUTER_DEFAULT_BASE_URL,
  TOKENROUTER_PROVIDER_ID,
} from './types.js';
import {
  FreeAIDiscoveryAdapter,
  GroqDiscoveryAdapter,
  NvidiaNimDiscoveryAdapter,
  OpenRouterDiscoveryAdapter,
  OrcaRouterDiscoveryAdapter,
  TokenRouterDiscoveryAdapter,
} from './catalogue/adapters.js';
import { createOpenAICompatibleContentGenerator } from './openaiCompatible.js';
import { LlmRole } from '../telemetry/llmRole.js';

const RUN_LIVE = process.env['M31A_RUN_LIVE_PROVIDER_TESTS'] === '1';

const NIM_KEY = process.env['NVIDIA_API_KEY']?.trim();
const GROQ_KEY = process.env['GROQ_API_KEY']?.trim();
const OPENROUTER_KEY = process.env['OPENROUTER_API_KEY']?.trim();
const TOKENROUTER_KEY = process.env['TOKENROUTER_API_KEY']?.trim();
const ORCAROUTER_KEY = process.env['ORCAROUTER_API_KEY']?.trim();
const FREEAI_KEY = process.env['FREEAI_API_KEY']?.trim();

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

      const targetModel =
        process.env['NVIDIA_NIM_MODEL']?.trim() || 'qwen/qwen4-35b-a3b';
      expect(discovery.models.some((m) => m.id === targetModel)).toBe(true);

      const generator = createOpenAICompatibleContentGenerator({
        id: NVIDIA_NIM_PROVIDER_ID,
        baseUrl:
          process.env['NVIDIA_NIM_BASE_URL'] || NVIDIA_NIM_DEFAULT_BASE_URL,
        apiKey: NIM_KEY!,
        model: targetModel,
      });
      const stream = await generator.generateContentStream(
        {
          model: targetModel,
          contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
          config: { maxOutputTokens: 128 },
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

  describe.skipIf(!RUN_LIVE || !ORCAROUTER_KEY)('OrcaRouter live API', () => {
    it('discovers live models, runs a streaming completion, and exercises tool calling on a compatible model', async () => {
      const baseUrl =
        process.env['ORCAROUTER_BASE_URL'] || ORCAROUTER_DEFAULT_BASE_URL;
      const adapter = new OrcaRouterDiscoveryAdapter();
      const discovery = await adapter.discover({
        providerId: ORCAROUTER_PROVIDER_ID,
        baseUrl,
        apiKey: ORCAROUTER_KEY!,
      });
      expect(discovery.models.length).toBeGreaterThan(0);

      const configuredModel = process.env['ORCAROUTER_MODEL']?.trim();
      const preferredModel =
        discovery.models.find((model) => model.id === configuredModel) ??
        discovery.models.find((model) => model.id === 'openai/gpt-4o-mini') ??
        discovery.models.find((model) => model.capabilities.toolCalling) ??
        discovery.models[0];
      const targetModel = configuredModel || preferredModel.id;
      expect(
        discovery.models.some((model) => model.id === targetModel) ||
          targetModel === 'orcarouter/auto',
      ).toBe(true);

      const generator = createOpenAICompatibleContentGenerator({
        id: ORCAROUTER_PROVIDER_ID,
        baseUrl,
        apiKey: ORCAROUTER_KEY!,
        model: targetModel,
        modelCapabilities: {
          reasoning: preferredModel.capabilities.reasoning,
          toolCalling: preferredModel.capabilities.toolCalling,
          supportedParameters: preferredModel.supportedParameters,
        },
      });

      const stream = await generator.generateContentStream(
        {
          model: targetModel,
          contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
          config: { maxOutputTokens: 32 },
        },
        'live-orcarouter',
        LlmRole.MAIN,
      );
      let text = '';
      for await (const chunk of stream) {
        text += chunk.text ?? '';
      }
      expect(text.trim().length).toBeGreaterThan(0);

      if (preferredModel.capabilities.toolCalling === true) {
        const toolResponse = await generator.generateContent(
          {
            model: targetModel,
            contents: [
              { role: 'user', parts: [{ text: 'Call echo with msg="hi".' }] },
            ],
            config: {
              maxOutputTokens: 96,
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
          'live-orcarouter-tools',
          LlmRole.MAIN,
        );
        expect(toolResponse.functionCalls?.length).toBeGreaterThan(0);
        expect(toolResponse.functionCalls?.[0]?.name).toBe('echo');
      }
    }, 60_000);
  });

  describe.skipIf(!RUN_LIVE || !FREEAI_KEY)('FreeAI live API', () => {
    it('discovers live free models and runs a streaming completion', async () => {
      const baseUrl = process.env['FREEAI_BASE_URL'] || FREEAI_DEFAULT_BASE_URL;
      const adapter = new FreeAIDiscoveryAdapter();
      const discovery = await adapter.discover({
        providerId: FREEAI_PROVIDER_ID,
        baseUrl,
        apiKey: FREEAI_KEY!,
      });
      expect(discovery.models.length).toBeGreaterThan(0);

      const configuredModel = process.env['FREEAI_MODEL']?.trim();
      const targetModel = configuredModel || FREEAI_DEFAULT_MODEL;
      expect(
        discovery.models.some((model) => model.id === targetModel) ||
          targetModel === FREEAI_DEFAULT_MODEL,
      ).toBe(true);

      const target = discovery.models.find((model) => model.id === targetModel);
      const generator = createOpenAICompatibleContentGenerator({
        id: FREEAI_PROVIDER_ID,
        baseUrl,
        apiKey: FREEAI_KEY!,
        model: targetModel,
        modelCapabilities: {
          reasoning: target?.capabilities.reasoning,
          toolCalling: target?.capabilities.toolCalling,
        },
      });

      const stream = await generator.generateContentStream(
        {
          model: targetModel,
          contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
          // Auto routes may serve reasoning models whose reasoning counts
          // against the output budget (observed live: ~103 reasoning tokens
          // before a 2-token reply), so 512 gives the reply room to exist.
          config: { maxOutputTokens: 512 },
        },
        'live-freeai',
        LlmRole.MAIN,
      );
      let text = '';
      for await (const chunk of stream) {
        text += chunk.text ?? '';
      }
      expect(text.trim().length).toBeGreaterThan(0);
    }, 60_000);
  });
});
