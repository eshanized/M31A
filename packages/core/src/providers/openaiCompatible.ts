/**
 * Adapter from a generic OpenAI-compatible provider definition to a
 * `ContentGenerator`.
 *
 * The NIM generator already implements the full OpenAI-compatible chat
 * protocol mapping (system/user/tool messages, reasoning parts, tool-call
 * delta reconstruction, usage metadata and SSE streaming). Rather than
 * duplicating that stack, generic providers reuse it with their own
 * connection details.
 */

import type { ContentGenerator } from '../core/contentGenerator.js';
import { NvidiaNimContentGenerator } from '../core/nvidiaNimContentGenerator.js';
import {
  AnthropicContentGenerator,
  OpenAIResponsesContentGenerator,
} from './protocolGenerators.js';
import type { OpenAICompatibleProviderConfig } from './types.js';

export interface OpenAICompatibleGeneratorOptions
  extends OpenAICompatibleProviderConfig {
  proxy?: string;
  /** Injected fetch for testing. */
  fetchImpl?: typeof fetch;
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
  return new NvidiaNimContentGenerator({
    apiKey: options.apiKey,
    baseUrl: options.baseUrl,
    model: options.model,
    customHeaders: options.headers,
    proxy: options.proxy,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}
