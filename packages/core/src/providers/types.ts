/**
 * Provider abstraction types.
 *
 * NVIDIA NIM remains the default provider. Additional providers use the same
 * OpenAI-compatible chat-completions protocol and reuse the NIM generator's
 * wire-format mapping / streaming implementation.
 */

export const NVIDIA_NIM_PROVIDER_ID = 'nvidia-nim';
export const DEFAULT_PROVIDER_ID = NVIDIA_NIM_PROVIDER_ID;

/** A fully resolved OpenAI-compatible provider configuration. */
export interface OpenAICompatibleProviderConfig {
  /** Stable provider id used for selection (e.g. `nvidia-nim`, `my-llm`). */
  id: string;
  /** Base URL of the OpenAI-compatible API (without a trailing `/v1` requirement). */
  baseUrl: string;
  /** Bearer API key. May be empty for providers that do not require one. */
  apiKey: string;
  /** Default model id sent when a request does not carry its own model. */
  model: string;
  /** Optional extra headers merged into every request. */
  headers?: Record<string, string>;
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
