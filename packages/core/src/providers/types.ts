/**
 * Provider abstraction types and built-in provider definitions.
 *
 * First-class built-in providers:
 *   - `nvidia-nim` (default)
 *   - `groq`
 *   - `openrouter`
 *   - `tokenrouter`
 *   - `orcarouter`
 *   - `rapidrouter`
 *   - `freeai`
 *
 * Additional custom OpenAI-compatible, OpenAI Responses, and Anthropic
 * endpoints remain supported via user-defined provider configurations.
 */

import type { ProviderRetryPolicyConfig } from '../utils/retryPolicy.js';

export const NVIDIA_NIM_PROVIDER_ID = 'nvidia-nim';
export const GROQ_PROVIDER_ID = 'groq';
export const OPENROUTER_PROVIDER_ID = 'openrouter';
export const TOKENROUTER_PROVIDER_ID = 'tokenrouter';
export const ORCAROUTER_PROVIDER_ID = 'orcarouter';
export const RAPIDROUTER_PROVIDER_ID = 'rapidrouter';
export const FREEAI_PROVIDER_ID = 'freeai';
export const CLOUDFLARE_WORKERS_AI_PROVIDER_ID = 'cloudflare-workers-ai';
export const DEFAULT_PROVIDER_ID = NVIDIA_NIM_PROVIDER_ID;

export type BuiltInProviderId =
  | typeof NVIDIA_NIM_PROVIDER_ID
  | typeof GROQ_PROVIDER_ID
  | typeof OPENROUTER_PROVIDER_ID
  | typeof TOKENROUTER_PROVIDER_ID
  | typeof ORCAROUTER_PROVIDER_ID
  | typeof RAPIDROUTER_PROVIDER_ID
  | typeof FREEAI_PROVIDER_ID
  | typeof CLOUDFLARE_WORKERS_AI_PROVIDER_ID;

export const BUILT_IN_PROVIDER_IDS: readonly BuiltInProviderId[] = [
  NVIDIA_NIM_PROVIDER_ID,
  GROQ_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_PROVIDER_ID,
  FREEAI_PROVIDER_ID,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
] as const;

export const NVIDIA_NIM_DEFAULT_BASE_URL =
  'https://integrate.api.nvidia.com/v1';
export const NVIDIA_NIM_DEFAULT_MODEL = 'qwen/qwen4-35b-a3b';
export const NVIDIA_NIM_API_KEY_ENV = 'NVIDIA_API_KEY';
export const NVIDIA_NIM_BASE_URL_ENV = 'NVIDIA_NIM_BASE_URL';
export const NVIDIA_NIM_MODEL_ENV = 'NVIDIA_NIM_MODEL';

export const GROQ_DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1';
export const GROQ_API_KEY_ENV = 'GROQ_API_KEY';
export const GROQ_BASE_URL_ENV = 'GROQ_BASE_URL';
export const GROQ_MODEL_ENV = 'GROQ_MODEL';

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_API_KEY_ENV = 'OPENROUTER_API_KEY';
export const OPENROUTER_BASE_URL_ENV = 'OPENROUTER_BASE_URL';
export const OPENROUTER_MODEL_ENV = 'OPENROUTER_MODEL';

export const TOKENROUTER_DEFAULT_BASE_URL = 'https://api.tokenrouter.com/v1';
export const TOKENROUTER_API_KEY_ENV = 'TOKENROUTER_API_KEY';
export const TOKENROUTER_BASE_URL_ENV = 'TOKENROUTER_BASE_URL';
export const TOKENROUTER_MODEL_ENV = 'TOKENROUTER_MODEL';

export const ORCAROUTER_DEFAULT_BASE_URL = 'https://api.orcarouter.ai/v1';
/** OrcaRouter's documented per-account automatic-routing model (not M31A's NIM `auto` alias). */
export const ORCAROUTER_DEFAULT_MODEL = 'orcarouter/auto';
export const ORCAROUTER_API_KEY_ENV = 'ORCAROUTER_API_KEY';
export const ORCAROUTER_BASE_URL_ENV = 'ORCAROUTER_BASE_URL';
export const ORCAROUTER_MODEL_ENV = 'ORCAROUTER_MODEL';

export const RAPIDROUTER_DEFAULT_BASE_URL = 'https://rapidrouter.ai/api/v1';
export const RAPIDROUTER_DEFAULT_MODEL = 'rapidrouter/auto';
export const RAPIDROUTER_API_KEY_ENV = 'RAPIDROUTER_API_KEY';
export const RAPIDROUTER_BASE_URL_ENV = 'RAPIDROUTER_BASE_URL';
export const RAPIDROUTER_MODEL_ENV = 'RAPIDROUTER_MODEL';

export const FREEAI_DEFAULT_BASE_URL = 'https://www.freeai.com/api/v1';
export const FREEAI_DEFAULT_MODEL = 'auto/coding:free';
export const FREEAI_API_KEY_ENV = 'FREEAI_API_KEY';
export const FREEAI_BASE_URL_ENV = 'FREEAI_BASE_URL';
export const FREEAI_MODEL_ENV = 'FREEAI_MODEL';

export const CLOUDFLARE_API_TOKEN_ENV = 'CLOUDFLARE_API_TOKEN';
export const CLOUDFLARE_ACCOUNT_ID_ENV = 'CLOUDFLARE_ACCOUNT_ID';
export const CLOUDFLARE_MODEL_ENV = 'CLOUDFLARE_MODEL';
export const CLOUDFLARE_DEFAULT_MODEL = '@cf/zai-org/glm-4.7-flash';
export const CLOUDFLARE_DEFAULT_BASE_URL =
  'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1';

/**
 * Cloudflare account IDs are 32 hexadecimal characters. The ID is ordinary
 * configuration (not a secret); validating it before interpolation keeps
 * malformed values out of account-scoped URLs.
 */
export function isValidCloudflareAccountId(value: string): boolean {
  return /^[a-f0-9]{32}$/i.test(value.trim());
}

/** Wire protocol spoken by a configured provider endpoint. */
export type ProviderProtocol = 'openai-chat' | 'openai-responses' | 'anthropic';

/** Canonical provider-qualified model selection identity. */
export interface ModelSelection {
  providerId: string;
  modelId: string;
}

/**
 * Optional provider/endpoint compatibility flags for OpenAI-compatible APIs.
 * Allows overriding assumptions (e.g. disabling `stream_options` for gateways
 * that reject it) without modifying generic inference code.
 */
export interface ProviderCompatibilityConfig {
  /** Whether to send `stream_options: { include_usage: true }` when streaming. Defaults to `true`. */
  supportsStreamOptions?: boolean;
  /** Whether the endpoint accepts `top_k`. */
  supportsTopK?: boolean;
  /** Whether the endpoint accepts `seed`. Defaults to `true`. */
  supportsSeed?: boolean;
  /** Whether the endpoint accepts `stop`. Defaults to `true`. */
  supportsStop?: boolean;
  /** Whether the endpoint accepts `response_format`. Defaults to `true`. */
  supportsResponseFormat?: boolean;
  /** Whether the endpoint accepts `tool_choice`. Defaults to `true`. */
  supportsToolChoice?: boolean;
  /** Output-token limit field expected by the endpoint. */
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  /** Override path for Chat Completions (defaults to `/chat/completions`). */
  chatCompletionsPath?: string;
  /** Override path for model discovery (defaults to `/models`). */
  modelsPath?: string;
  /** Override path for embeddings (defaults to `/embeddings`). */
  embeddingsPath?: string;
}

/** Descriptor for a built-in or registered provider. */
export interface ProviderMetadata {
  readonly id: string;
  readonly displayName: string;
  readonly description: string;
  readonly defaultBaseUrl: string;
  /** Documented built-in default model ID, if any. */
  readonly defaultModel?: string;
  readonly apiKeyEnvVar?: string;
  /** Additional non-secret environment configuration required by this provider. */
  readonly accountIdEnvVar?: string;
  readonly baseUrlEnvVar?: string;
  readonly modelEnvVar?: string;
  readonly supportedProtocols: readonly ProviderProtocol[];
  readonly defaultProtocol: ProviderProtocol;
  readonly requiresApiKey: boolean;
  readonly supportsLiveDiscovery: boolean;
  readonly supportsAutoAlias: boolean;
  readonly supportsNimThinkingControls: boolean;
  readonly defaultMaxTokensField?: 'max_tokens' | 'max_completion_tokens';
  readonly supportsStreamOptions?: boolean;
  readonly apiKeyDocsUrl?: string;
  readonly isBuiltIn: boolean;
}

export const BUILT_IN_PROVIDER_METADATA: Readonly<
  Record<BuiltInProviderId, ProviderMetadata>
> = {
  [NVIDIA_NIM_PROVIDER_ID]: {
    id: NVIDIA_NIM_PROVIDER_ID,
    displayName: 'NVIDIA NIM',
    description:
      'NVIDIA NIM inference API (default provider with curated catalog and thinking controls)',
    defaultBaseUrl: NVIDIA_NIM_DEFAULT_BASE_URL,
    defaultModel: NVIDIA_NIM_DEFAULT_MODEL,
    apiKeyEnvVar: NVIDIA_NIM_API_KEY_ENV,
    baseUrlEnvVar: NVIDIA_NIM_BASE_URL_ENV,
    modelEnvVar: NVIDIA_NIM_MODEL_ENV,
    supportedProtocols: ['openai-chat'],
    defaultProtocol: 'openai-chat',
    requiresApiKey: true,
    supportsLiveDiscovery: true,
    supportsAutoAlias: true,
    supportsNimThinkingControls: true,
    defaultMaxTokensField: 'max_tokens',
    supportsStreamOptions: true,
    apiKeyDocsUrl: 'https://build.nvidia.com/',
    isBuiltIn: true,
  },
  [GROQ_PROVIDER_ID]: {
    id: GROQ_PROVIDER_ID,
    displayName: 'Groq',
    description: 'Groq OpenAI-compatible inference API',
    defaultBaseUrl: GROQ_DEFAULT_BASE_URL,
    apiKeyEnvVar: GROQ_API_KEY_ENV,
    baseUrlEnvVar: GROQ_BASE_URL_ENV,
    modelEnvVar: GROQ_MODEL_ENV,
    supportedProtocols: ['openai-chat'],
    defaultProtocol: 'openai-chat',
    requiresApiKey: true,
    supportsLiveDiscovery: true,
    supportsAutoAlias: false,
    supportsNimThinkingControls: false,
    defaultMaxTokensField: 'max_completion_tokens',
    supportsStreamOptions: true,
    apiKeyDocsUrl: 'https://console.groq.com/keys',
    isBuiltIn: true,
  },
  [OPENROUTER_PROVIDER_ID]: {
    id: OPENROUTER_PROVIDER_ID,
    displayName: 'OpenRouter',
    description: 'OpenRouter unified model routing API',
    defaultBaseUrl: OPENROUTER_DEFAULT_BASE_URL,
    apiKeyEnvVar: OPENROUTER_API_KEY_ENV,
    baseUrlEnvVar: OPENROUTER_BASE_URL_ENV,
    modelEnvVar: OPENROUTER_MODEL_ENV,
    supportedProtocols: ['openai-chat'],
    defaultProtocol: 'openai-chat',
    requiresApiKey: true,
    supportsLiveDiscovery: true,
    supportsAutoAlias: false,
    supportsNimThinkingControls: false,
    defaultMaxTokensField: 'max_tokens',
    supportsStreamOptions: true,
    apiKeyDocsUrl: 'https://openrouter.ai/keys',
    isBuiltIn: true,
  },
  [TOKENROUTER_PROVIDER_ID]: {
    id: TOKENROUTER_PROVIDER_ID,
    displayName: 'TokenRouter',
    description: 'TokenRouter OpenAI-compatible model routing API',
    defaultBaseUrl: TOKENROUTER_DEFAULT_BASE_URL,
    apiKeyEnvVar: TOKENROUTER_API_KEY_ENV,
    baseUrlEnvVar: TOKENROUTER_BASE_URL_ENV,
    modelEnvVar: TOKENROUTER_MODEL_ENV,
    supportedProtocols: ['openai-chat'],
    defaultProtocol: 'openai-chat',
    requiresApiKey: true,
    supportsLiveDiscovery: true,
    supportsAutoAlias: false,
    supportsNimThinkingControls: false,
    defaultMaxTokensField: 'max_tokens',
    supportsStreamOptions: true,
    apiKeyDocsUrl:
      'https://www.tokenrouter.com/docs/setup-tokenrouter-in-codex-chatgpt/',
    isBuiltIn: true,
  },
  [CLOUDFLARE_WORKERS_AI_PROVIDER_ID]: {
    id: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
    displayName: 'Cloudflare Workers AI',
    description: 'Cloudflare Workers AI OpenAI-compatible Chat Completions API',
    defaultBaseUrl: CLOUDFLARE_DEFAULT_BASE_URL,
    defaultModel: CLOUDFLARE_DEFAULT_MODEL,
    apiKeyEnvVar: CLOUDFLARE_API_TOKEN_ENV,
    accountIdEnvVar: CLOUDFLARE_ACCOUNT_ID_ENV,
    modelEnvVar: CLOUDFLARE_MODEL_ENV,
    supportedProtocols: ['openai-chat'],
    defaultProtocol: 'openai-chat',
    requiresApiKey: true,
    supportsLiveDiscovery: true,
    supportsAutoAlias: false,
    supportsNimThinkingControls: false,
    defaultMaxTokensField: 'max_completion_tokens',
    supportsStreamOptions: true,
    apiKeyDocsUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    isBuiltIn: true,
  },
  [RAPIDROUTER_PROVIDER_ID]: {
    id: RAPIDROUTER_PROVIDER_ID,
    displayName: 'RapidRouter',
    description: 'RapidRouter OpenAI-compatible model routing API',
    defaultBaseUrl: RAPIDROUTER_DEFAULT_BASE_URL,
    defaultModel: RAPIDROUTER_DEFAULT_MODEL,
    apiKeyEnvVar: RAPIDROUTER_API_KEY_ENV,
    baseUrlEnvVar: RAPIDROUTER_BASE_URL_ENV,
    modelEnvVar: RAPIDROUTER_MODEL_ENV,
    supportedProtocols: ['openai-chat'],
    defaultProtocol: 'openai-chat',
    requiresApiKey: true,
    supportsLiveDiscovery: true,
    supportsAutoAlias: false,
    supportsNimThinkingControls: false,
    defaultMaxTokensField: 'max_tokens',
    supportsStreamOptions: true,
    apiKeyDocsUrl: 'https://rapidrouter.ai/docs/reference',
    isBuiltIn: true,
  },
  [FREEAI_PROVIDER_ID]: {
    id: FREEAI_PROVIDER_ID,
    displayName: 'FreeAI',
    description:
      'FreeAI free-model OpenAI-compatible Chat Completions API (auto routes pick a free model per request)',
    defaultBaseUrl: FREEAI_DEFAULT_BASE_URL,
    defaultModel: FREEAI_DEFAULT_MODEL,
    apiKeyEnvVar: FREEAI_API_KEY_ENV,
    baseUrlEnvVar: FREEAI_BASE_URL_ENV,
    modelEnvVar: FREEAI_MODEL_ENV,
    supportedProtocols: ['openai-chat'],
    defaultProtocol: 'openai-chat',
    requiresApiKey: true,
    supportsLiveDiscovery: true,
    supportsAutoAlias: false,
    supportsNimThinkingControls: false,
    defaultMaxTokensField: 'max_tokens',
    supportsStreamOptions: false,
    apiKeyDocsUrl: 'https://www.freeai.com/settings/api',
    isBuiltIn: true,
  },
  [ORCAROUTER_PROVIDER_ID]: {
    id: ORCAROUTER_PROVIDER_ID,
    displayName: 'OrcaRouter',
    description: 'OrcaRouter OpenAI-compatible multi-provider routing API',
    defaultBaseUrl: ORCAROUTER_DEFAULT_BASE_URL,
    defaultModel: ORCAROUTER_DEFAULT_MODEL,
    apiKeyEnvVar: ORCAROUTER_API_KEY_ENV,
    baseUrlEnvVar: ORCAROUTER_BASE_URL_ENV,
    modelEnvVar: ORCAROUTER_MODEL_ENV,
    supportedProtocols: ['openai-chat'],
    defaultProtocol: 'openai-chat',
    requiresApiKey: true,
    supportsLiveDiscovery: true,
    supportsAutoAlias: false,
    supportsNimThinkingControls: false,
    defaultMaxTokensField: 'max_tokens',
    supportsStreamOptions: true,
    apiKeyDocsUrl: 'https://docs.orcarouter.ai/getting-started/get-api-key',
    isBuiltIn: true,
  },
};

export function normalizeProviderId(id: string): string {
  return id.trim().toLowerCase();
}

export function isBuiltInProviderId(id: string): id is BuiltInProviderId {
  const normalized = normalizeProviderId(id);
  return (
    normalized === NVIDIA_NIM_PROVIDER_ID ||
    normalized === GROQ_PROVIDER_ID ||
    normalized === OPENROUTER_PROVIDER_ID ||
    normalized === TOKENROUTER_PROVIDER_ID ||
    normalized === ORCAROUTER_PROVIDER_ID ||
    normalized === RAPIDROUTER_PROVIDER_ID ||
    normalized === FREEAI_PROVIDER_ID ||
    normalized === CLOUDFLARE_WORKERS_AI_PROVIDER_ID
  );
}

export function getProviderMetadata(
  providerId: string,
): ProviderMetadata | undefined {
  const normalized = normalizeProviderId(providerId);
  if (isBuiltInProviderId(normalized)) {
    return BUILT_IN_PROVIDER_METADATA[normalized];
  }
  return undefined;
}

export function listBuiltInProviderMetadata(): readonly ProviderMetadata[] {
  return BUILT_IN_PROVIDER_IDS.map((id) => BUILT_IN_PROVIDER_METADATA[id]);
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
}

/**
 * Safely joins a provider base URL and endpoint path while:
 *   - stripping trailing slashes on the base URL
 *   - preserving query strings and fragments (e.g. `?api-version=...`)
 *   - avoiding duplicate endpoint segments (e.g. `/v1/chat/completions` + `/chat/completions`)
 */
export function buildProviderEndpointUrl(
  baseUrl: string,
  endpointPath: string,
): string {
  const trimmedBase = baseUrl.trim();
  const normalizedPath = endpointPath.startsWith('/')
    ? endpointPath
    : `/${endpointPath}`;

  try {
    const parsed = new URL(trimmedBase);
    const cleanPathname = stripTrailingSlashes(parsed.pathname);
    if (!cleanPathname.toLowerCase().endsWith(normalizedPath.toLowerCase())) {
      parsed.pathname = `${cleanPathname}${normalizedPath}`;
    } else {
      parsed.pathname = cleanPathname;
    }
    return parsed.toString();
  } catch {
    const cleanBase = stripTrailingSlashes(trimmedBase);
    if (cleanBase.toLowerCase().endsWith(normalizedPath.toLowerCase())) {
      return cleanBase;
    }
    return `${cleanBase}${normalizedPath}`;
  }
}

/**
 * Merges header maps case-insensitively so later layers cleanly override
 * earlier entries without emitting duplicate differently-cased headers
 * (such as `authorization` alongside `Authorization`).
 */
export function mergeHeadersCaseInsensitive(
  ...layers: Array<Record<string, string | undefined> | undefined>
): Record<string, string> {
  const result: Record<string, string> = {};
  const keyByLower = new Map<string, string>();
  for (const layer of layers) {
    if (!layer) continue;
    for (const [key, value] of Object.entries(layer)) {
      if (value === undefined) continue;
      const lower = key.toLowerCase();
      const existingKey = keyByLower.get(lower);
      if (existingKey && existingKey !== key) {
        delete result[existingKey];
      }
      keyByLower.set(lower, key);
      result[key] = value;
    }
  }
  return result;
}

/**
 * Removes a header by case-insensitive name from a plain header map.
 */
export function deleteHeaderCaseInsensitive(
  headers: Record<string, string>,
  headerName: string,
): void {
  const target = headerName.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) {
      delete headers[key];
    }
  }
}

export function makeModelSelectionKey(selection: ModelSelection): string {
  return `${normalizeProviderId(selection.providerId)}\0${selection.modelId}`;
}

export function isSameModelSelection(
  a: ModelSelection | undefined,
  b: ModelSelection | undefined,
): boolean {
  if (!a || !b) {
    return false;
  }
  return (
    normalizeProviderId(a.providerId) === normalizeProviderId(b.providerId) &&
    a.modelId === b.modelId
  );
}

/** A fully resolved provider configuration. */
export interface OpenAICompatibleProviderConfig {
  /** Stable provider id used for selection (e.g. `nvidia-nim`, `groq`, `openrouter`, `my-llm`). */
  id: string;
  /** Human-readable display name. */
  displayName?: string;
  /** Base URL of the API endpoint. */
  baseUrl: string;
  /** API key. May be empty for providers that do not require one. */
  apiKey: string;
  /** Default model id sent when a request does not carry its own model. */
  model: string;
  /**
   * Optional embedding model for independent embedding configuration.
   * Chat providers are not assumed to support embeddings; this is only used
   * when the provider is selected as the embedding provider.
   */
  embedModel?: string;
  /** Protocol dialect; defaults to `openai-chat`. */
  protocol?: ProviderProtocol;
  /** Optional extra headers merged into every request. */
  headers?: Record<string, string>;
  /** Optional provider-specific compatibility overrides (e.g. disabling `stream_options`). */
  compatibility?: ProviderCompatibilityConfig;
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
