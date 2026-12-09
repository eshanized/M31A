/**
 * Adapter from a provider definition to a `ContentGenerator`.
 *
 * - `nvidia-nim` uses `NvidiaNimContentGenerator` with NIM compatibility
 *   extensions enabled.
 * - `groq`, `openrouter`, `tokenrouter`, and `orcarouter` use
 *   `OpenAICompatibleChatGenerator` with provider-specific OpenAI-compatible
 *   behavior and no NIM quirks.
 * - Custom `openai-chat` providers reuse `NvidiaNimContentGenerator` with
 *   NIM-specific extensions disabled (`enableNimExtensions: false`).
 * - `anthropic` and `openai-responses` dispatch to their protocol generators.
 */

import type { ContentGenerator } from '../core/contentGenerator.js';
import { NvidiaNimContentGenerator } from '../core/nvidiaNimContentGenerator.js';
import {
  OpenAICompatibleChatGenerator,
  resolveBehaviorForProvider,
  type OpenAIChatProviderBehavior,
} from './openaiChatGenerator.js';
import {
  AnthropicContentGenerator,
  OpenAIResponsesContentGenerator,
} from './protocolGenerators.js';
import {
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  normalizeProviderId,
  type OpenAICompatibleProviderConfig,
} from './types.js';

export interface OpenAICompatibleGeneratorOptions
  extends OpenAICompatibleProviderConfig {
  proxy?: string;
  /** Injected fetch for testing. */
  fetchImpl?: typeof fetch;
  /** Optional model capability metadata from discovery. */
  modelCapabilities?: OpenAIChatProviderBehavior['modelCapabilities'];
}

export function createOpenAICompatibleContentGenerator(
  options: OpenAICompatibleGeneratorOptions,
): ContentGenerator {
  if (options.protocol === 'anthropic') {
    return new AnthropicContentGenerator({
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      model: options.model,
      headers: options.headers,
      proxy: options.proxy,
      fetchImpl: options.fetchImpl,
    });
  }
  if (options.protocol === 'openai-responses') {
    return new OpenAIResponsesContentGenerator({
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      model: options.model,
      headers: options.headers,
      proxy: options.proxy,
      fetchImpl: options.fetchImpl,
    });
  }

  const normalizedId = normalizeProviderId(options.id);
  if (
    normalizedId === GROQ_PROVIDER_ID ||
    normalizedId === OPENROUTER_PROVIDER_ID ||
    normalizedId === TOKENROUTER_PROVIDER_ID ||
    normalizedId === ORCAROUTER_PROVIDER_ID ||
    normalizedId === CLOUDFLARE_WORKERS_AI_PROVIDER_ID
  ) {
    return new OpenAICompatibleChatGenerator({
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      model: options.model,
      customHeaders: options.headers,
      proxy: options.proxy,
      fetchImpl: options.fetchImpl,
      behavior: resolveBehaviorForProvider(
        normalizedId,
        options.modelCapabilities,
      ),
    });
  }

  return new NvidiaNimContentGenerator({
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    model: options.model,
    customHeaders: options.headers,
    proxy: options.proxy,
    enableNimExtensions: normalizedId === NVIDIA_NIM_PROVIDER_ID,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}
