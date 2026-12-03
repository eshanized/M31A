/**
 * Provider abstraction types.
 *
 * NVIDIA NIM remains the default provider. Additional providers use the same
 * OpenAI-compatible chat-completions protocol and reuse the NIM generator's
 * wire-format mapping / streaming implementation.
 */

import type { ProviderRetryPolicyConfig } from '../utils/retryPolicy.js';

export const NVIDIA_NIM_PROVIDER_ID = 'nvidia-nim';
export const DEFAULT_PROVIDER_ID = NVIDIA_NIM_PROVIDER_ID;

/** Wire protocol spoken by a configured provider endpoint. */
export type ProviderProtocol = 'openai-chat' | 'openai-responses' | 'anthropic';

/** A fully resolved provider configuration. */
export interface OpenAICompatibleProviderConfig {
  /** Stable provider id used for selection (e.g. `nvidia-nim`, `my-llm`). */
  id: string;
  /** Base URL of the API endpoint. */
  baseUrl: string;
  /** API key. May be empty for providers that do not require one. */
  apiKey: string;
  /** Default model id sent when a request does not carry its own model. */
  model: string;
  /** Protocol dialect; defaults to `openai-chat`. */
  protocol?: ProviderProtocol;
  /** Optional extra headers merged into every request. */
  headers?: Record<string, string>;
  /** Optional provider-specific retry policy overrides. */
  retryPolicy?: ProviderRetryPolicyConfig;
}

/** User-supplied provider definition; only the id is mandatory. */
export type ProviderConfigInput = Partial<
  Omit<OpenAICompatibleProviderConfig, 'id'>
> & {
  id: string;
};

/** Where a provider selection came from. */
export type ProviderSource = 'explicit' | 'saved' | 'default';

export interface ProviderResolution {
  provider: OpenAICompatibleProviderConfig;
  source: ProviderSource;
}
