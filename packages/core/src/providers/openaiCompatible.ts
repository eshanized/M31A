/**
 * Adapter from a provider definition to a `ContentGenerator`.
 *
 * - `nvidia-nim` uses `NvidiaNimContentGenerator` with NIM compatibility
 *   extensions enabled.
 * - Every other `openai-chat` provider (built-in or custom) uses the generic
 *   `OpenAICompatibleChatGenerator` with provider-specific behavior and no
 *   NIM quirks, defaults, or models.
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
  NVIDIA_NIM_PROVIDER_ID,
  normalizeProviderId,
  type OpenAICompatibleProviderConfig,
} from './types.js';

export interface OpenAICompatibleGeneratorOptions extends OpenAICompatibleProviderConfig {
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
  if (normalizedId === NVIDIA_NIM_PROVIDER_ID) {
    return new NvidiaNimContentGenerator({
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      model: options.model,
      embedModel: options.embedModel,
      customHeaders: options.headers,
      proxy: options.proxy,
      enableNimExtensions: true,
      ...(options.compatibility
        ? { compatibility: options.compatibility }
        : {}),
      ...(options.modelCapabilities
        ? { behavior: { modelCapabilities: options.modelCapabilities } }
        : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  // Generic OpenAI-compatible path for built-in non-NIM and custom providers.
  // `resolveBehaviorForProvider` returns neutral defaults for unknown ids.
  return new OpenAICompatibleChatGenerator({
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    model: options.model,
    embedModel: options.embedModel,
    customHeaders: options.headers,
    proxy: options.proxy,
    fetchImpl: options.fetchImpl,
    compatibility: options.compatibility,
    behavior: resolveBehaviorForProvider(
      normalizedId,
      options.modelCapabilities,
    ),
  });
}
