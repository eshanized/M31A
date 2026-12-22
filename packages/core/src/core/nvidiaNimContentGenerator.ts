/**
 * NVIDIA NIM content generator.
 *
 * M31A talks to NVIDIA NIM (https://docs.nvidia.com/nim/) through its
 * OpenAI-compatible HTTP API.
 *
 * Endpoint:  POST {baseUrl}/chat/completions   (OpenAI-compatible)
 * Auth:      Authorization: Bearer ${NVIDIA_API_KEY}
 * Default base URL: https://integrate.api.nvidia.com/v1
 * Default model:    nvidia/nemotron-3-ultra-550b-a55b
 *
 * Extends `OpenAICompatibleChatGenerator` with NVIDIA NIM-specific behavior:
 * - Uses `max_tokens` (never `max_completion_tokens`) and omits `strict` / `store`.
 * - Maps ThinkingConfig to per-family `chat_template_kwargs`, `reasoning_budget`,
 *   and `reasoning_effort` parameters.
 * - Extracts `reasoning_content` / `reasoning` / `reasoning_text` into `thought: true`
 *   parts and replays required reasoning fields across multi-turn tool calls.
 * - Reconstructs sparse streaming `tool_calls` deltas without `index` and emits a
 *   terminal chunk carrying `finishReason` + trailing `stream_options` usage metadata.
 */

import {
  OpenAICompatibleChatGenerator,
  resolveBehaviorForProvider,
  type OpenAIChatProviderBehavior,
} from '../providers/openaiChatGenerator.js';
import {
  NVIDIA_NIM_API_KEY_ENV,
  NVIDIA_NIM_BASE_URL_ENV,
  NVIDIA_NIM_DEFAULT_BASE_URL,
  NVIDIA_NIM_DEFAULT_MODEL,
  NVIDIA_NIM_MODEL_ENV,
  NVIDIA_NIM_PROVIDER_ID,
  buildProviderEndpointUrl,
  type ProviderCompatibilityConfig,
} from '../providers/types.js';

export {
  NVIDIA_NIM_API_KEY_ENV,
  NVIDIA_NIM_BASE_URL_ENV,
  NVIDIA_NIM_DEFAULT_BASE_URL,
  NVIDIA_NIM_DEFAULT_MODEL,
  NVIDIA_NIM_MODEL_ENV,
};

export const NVIDIA_NIM_EMBED_MODEL_ENV = 'NVIDIA_NIM_EMBED_MODEL';
export const NVIDIA_NIM_DEFAULT_EMBED_MODEL = 'nvidia/nv-embed-v1';

export interface NvidiaNimContentGeneratorConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  embedModel?: string;
  customHeaders?: Record<string, string>;
  proxy?: string;
  /** Injected fetch for testing. */
  fetchImpl?: typeof fetch;
  /**
   * Enables NVIDIA NIM-specific extensions (`chat_template_kwargs`,
   * `reasoning_budget`, `top_k`, and NIM model-family quirks). Defaults to
   * `true` for NIM and can be set to `false` for generic OpenAI-compatible
   * custom endpoints.
   */
  enableNimExtensions?: boolean;
  /** Optional explicit compatibility overrides. */
  compatibility?: ProviderCompatibilityConfig;
  /** Optional explicit behavior overrides. */
  behavior?: Partial<OpenAIChatProviderBehavior>;
}

export class NvidiaNimContentGenerator extends OpenAICompatibleChatGenerator {
  constructor(config: NvidiaNimContentGeneratorConfig = {}) {
    const enableNimExtensions = config.enableNimExtensions !== false;
    const baseBehavior = enableNimExtensions
      ? resolveBehaviorForProvider(NVIDIA_NIM_PROVIDER_ID)
      : resolveBehaviorForProvider('custom');

    super({
      apiKey: config.apiKey ?? '',
      baseUrl: config.baseUrl ?? NVIDIA_NIM_DEFAULT_BASE_URL,
      model: config.model ?? NVIDIA_NIM_DEFAULT_MODEL,
      embedModel: config.embedModel ?? NVIDIA_NIM_DEFAULT_EMBED_MODEL,
      customHeaders: config.customHeaders,
      proxy: config.proxy,
      fetchImpl: config.fetchImpl,
      compatibility: config.compatibility,
      behavior: {
        ...baseBehavior,
        ...config.behavior,
      },
    });
  }

  /** Queries `GET {baseUrl}/models` and returns sorted model IDs (empty on error). */
  async listModels(): Promise<string[]> {
    return fetchNimAvailableModels(this.baseUrl, this.apiKey, this.fetchImpl);
  }
}

interface NimModelsListResponse {
  data: unknown[];
}

interface NimModelEntry {
  id?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isModelsListResponse(value: unknown): value is NimModelsListResponse {
  if (!isPlainObject(value)) {
    return false;
  }
  return Array.isArray(value['data']);
}

function isModelEntryWithId(value: unknown): value is NimModelEntry {
  return isPlainObject(value);
}

/**
 * Fetches live available model IDs from NVIDIA NIM's OpenAI-compatible
 * `/models` endpoint, returning an empty list gracefully if offline/unauthenticated.
 */
export async function fetchNimAvailableModels(
  baseUrl: string = NVIDIA_NIM_DEFAULT_BASE_URL,
  apiKey: string = '',
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  try {
    const res = await fetchImpl(buildProviderEndpointUrl(baseUrl, '/models'), {
      method: 'GET',
      headers: {
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
    });
    if (!res.ok) {
      return [];
    }
    const raw: unknown = await res.json();
    if (!isModelsListResponse(raw)) {
      return [];
    }
    const ids: string[] = [];
    for (const item of raw.data) {
      if (isModelEntryWithId(item) && typeof item.id === 'string' && item.id) {
        ids.push(item.id);
      }
    }
    return Array.from(new Set(ids)).sort();
  } catch {
    return [];
  }
}

/** Convenience factory reading config from the environment. */
export function createNvidiaNimContentGenerator(
  config: NvidiaNimContentGeneratorConfig = {},
): NvidiaNimContentGenerator {
  const env = process.env;
  return new NvidiaNimContentGenerator({
    apiKey: config.apiKey ?? env[NVIDIA_NIM_API_KEY_ENV] ?? '',
    baseUrl:
      config.baseUrl ??
      env[NVIDIA_NIM_BASE_URL_ENV] ??
      NVIDIA_NIM_DEFAULT_BASE_URL,
    model:
      config.model ?? env[NVIDIA_NIM_MODEL_ENV] ?? NVIDIA_NIM_DEFAULT_MODEL,
    embedModel:
      config.embedModel ??
      env[NVIDIA_NIM_EMBED_MODEL_ENV] ??
      NVIDIA_NIM_DEFAULT_EMBED_MODEL,
    customHeaders: config.customHeaders,
    proxy: config.proxy,
    fetchImpl: config.fetchImpl,
  });
}
