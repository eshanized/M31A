/**
 * Provider registry and resolution.
 *
 * Precedence for selection is:
 *   1. explicit provider id (CLI flag / direct argument)
 *   2. saved provider configuration (settings)
 *   3. the NVIDIA NIM default
 *
 * Built-in providers (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`,
 * `orcarouter`) each maintain isolated defaults so non-NIM providers never
 * inherit NVIDIA endpoints or model identifiers.
 */

import {
  BUILT_IN_PROVIDER_IDS,
  DEFAULT_PROVIDER_ID,
  GROQ_API_KEY_ENV,
  GROQ_BASE_URL_ENV,
  GROQ_DEFAULT_BASE_URL,
  GROQ_MODEL_ENV,
  NVIDIA_NIM_API_KEY_ENV,
  NVIDIA_NIM_BASE_URL_ENV,
  NVIDIA_NIM_DEFAULT_BASE_URL,
  NVIDIA_NIM_DEFAULT_MODEL,
  NVIDIA_NIM_MODEL_ENV,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_API_KEY_ENV,
  OPENROUTER_BASE_URL_ENV,
  OPENROUTER_DEFAULT_BASE_URL,
  OPENROUTER_MODEL_ENV,
  ORCAROUTER_API_KEY_ENV,
  ORCAROUTER_BASE_URL_ENV,
  ORCAROUTER_DEFAULT_BASE_URL,
  ORCAROUTER_DEFAULT_MODEL,
  ORCAROUTER_MODEL_ENV,
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_API_KEY_ENV,
  RAPIDROUTER_BASE_URL_ENV,
  RAPIDROUTER_DEFAULT_BASE_URL,
  RAPIDROUTER_DEFAULT_MODEL,
  RAPIDROUTER_MODEL_ENV,
  RAPIDROUTER_PROVIDER_ID,
  CLOUDFLARE_API_TOKEN_ENV,
  CLOUDFLARE_ACCOUNT_ID_ENV,
  CLOUDFLARE_MODEL_ENV,
  CLOUDFLARE_DEFAULT_MODEL,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  isValidCloudflareAccountId,
  TOKENROUTER_API_KEY_ENV,
  TOKENROUTER_BASE_URL_ENV,
  TOKENROUTER_DEFAULT_BASE_URL,
  TOKENROUTER_MODEL_ENV,
  GROQ_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  getProviderMetadata,
  isBuiltInProviderId,
  normalizeProviderId,
  type BuiltInProviderId,
  type OpenAICompatibleProviderConfig,
  type ProviderConfigInput,
  type ProviderMetadata,
  type ProviderResolution,
} from './types.js';

type Env = Record<string, string | undefined>;

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

/** Builds the built-in NVIDIA NIM provider config from the environment. */
export function createDefaultNimProvider(
  env: Env = process.env,
): OpenAICompatibleProviderConfig {
  return {
    id: NVIDIA_NIM_PROVIDER_ID,
    baseUrl: trimTrailingSlashes(
      env[NVIDIA_NIM_BASE_URL_ENV]?.trim() || NVIDIA_NIM_DEFAULT_BASE_URL,
    ),
    apiKey: env[NVIDIA_NIM_API_KEY_ENV] || '',
    model: env[NVIDIA_NIM_MODEL_ENV]?.trim() || NVIDIA_NIM_DEFAULT_MODEL,
  };
}

/** Builds a built-in provider config from its isolated provider defaults and env. */
export function createBuiltInProvider(
  providerId: BuiltInProviderId,
  env: Env = process.env,
): OpenAICompatibleProviderConfig {
  switch (providerId) {
    case NVIDIA_NIM_PROVIDER_ID:
      return createDefaultNimProvider(env);
    case GROQ_PROVIDER_ID:
      return {
        id: GROQ_PROVIDER_ID,
        baseUrl: trimTrailingSlashes(
          env[GROQ_BASE_URL_ENV]?.trim() || GROQ_DEFAULT_BASE_URL,
        ),
        apiKey: env[GROQ_API_KEY_ENV] || '',
        model: env[GROQ_MODEL_ENV]?.trim() || '',
      };
    case OPENROUTER_PROVIDER_ID:
      return {
        id: OPENROUTER_PROVIDER_ID,
        baseUrl: trimTrailingSlashes(
          env[OPENROUTER_BASE_URL_ENV]?.trim() || OPENROUTER_DEFAULT_BASE_URL,
        ),
        apiKey: env[OPENROUTER_API_KEY_ENV] || '',
        model: env[OPENROUTER_MODEL_ENV]?.trim() || '',
      };
    case TOKENROUTER_PROVIDER_ID:
      return {
        id: TOKENROUTER_PROVIDER_ID,
        baseUrl: trimTrailingSlashes(
          env[TOKENROUTER_BASE_URL_ENV]?.trim() || TOKENROUTER_DEFAULT_BASE_URL,
        ),
        apiKey: env[TOKENROUTER_API_KEY_ENV] || '',
        model: env[TOKENROUTER_MODEL_ENV]?.trim() || '',
      };
    case CLOUDFLARE_WORKERS_AI_PROVIDER_ID: {
      const accountId = env[CLOUDFLARE_ACCOUNT_ID_ENV]?.trim() || '';
      const configuredAccountId = isValidCloudflareAccountId(accountId)
        ? accountId
        : '{account_id}';
      return {
        id: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
        baseUrl: `https://api.cloudflare.com/client/v4/accounts/${configuredAccountId}/ai/v1`,
        apiKey: env[CLOUDFLARE_API_TOKEN_ENV] || '',
        model: env[CLOUDFLARE_MODEL_ENV]?.trim() || CLOUDFLARE_DEFAULT_MODEL,
      };
    }
    case ORCAROUTER_PROVIDER_ID:
      return {
        id: ORCAROUTER_PROVIDER_ID,
        baseUrl: trimTrailingSlashes(
          env[ORCAROUTER_BASE_URL_ENV]?.trim() || ORCAROUTER_DEFAULT_BASE_URL,
        ),
        apiKey: env[ORCAROUTER_API_KEY_ENV] || '',
        model: env[ORCAROUTER_MODEL_ENV]?.trim() || ORCAROUTER_DEFAULT_MODEL,
      };
    case RAPIDROUTER_PROVIDER_ID:
      return {
        id: RAPIDROUTER_PROVIDER_ID,
        baseUrl: trimTrailingSlashes(
          env[RAPIDROUTER_BASE_URL_ENV]?.trim() ||
            RAPIDROUTER_DEFAULT_BASE_URL,
        ),
        apiKey: env[RAPIDROUTER_API_KEY_ENV] || '',
        model: env[RAPIDROUTER_MODEL_ENV]?.trim() || RAPIDROUTER_DEFAULT_MODEL,
      };
    default: {
      const unreachable: never = providerId;
      throw new Error(`Unsupported built-in provider: ${String(unreachable)}`);
    }
  }
}

export interface ProviderRegistryOptions {
  /** Saved provider definitions keyed by id, or a list of definitions. */
  providers?:
    | Record<string, ProviderConfigInput>
    | Iterable<ProviderConfigInput>;
  /** Environment used for built-in provider defaults. */
  env?: Env;
}

export interface ResolveProviderOptions {
  /** Highest-precedence selection, e.g. from an explicit CLI flag. */
  explicitProviderId?: string;
  /** Saved selection from settings; either an id or a full definition. */
  savedProvider?: string | ProviderConfigInput;
}

function isProviderConfigInput(
  value: string | ProviderConfigInput | undefined,
): value is ProviderConfigInput {
  return typeof value === 'object' && value !== null && 'id' in value;
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isProviderIterable(
  value: unknown,
): value is Iterable<ProviderConfigInput> {
  return isRecordLike(value) && Symbol.iterator in value;
}

function validateBaseUrl(rawUrl: string, originalInput?: string): string {
  const cleaned = trimTrailingSlashes(rawUrl.trim());
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(cleaned);
  } catch {
    throw new Error(`Invalid provider baseUrl: ${originalInput ?? rawUrl}`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`Invalid provider baseUrl: ${originalInput ?? rawUrl}`);
  }
  return cleaned;
}

function normalizeProvider(
  input: ProviderConfigInput,
  env: Env = process.env,
): OpenAICompatibleProviderConfig {
  const id = normalizeProviderId(input.id);
  if (!id) {
    throw new Error('Provider id must not be empty');
  }

  const builtInDefaults = isBuiltInProviderId(id)
    ? createBuiltInProvider(id, env)
    : undefined;

  const rawBaseUrl = (input.baseUrl ?? '').trim();
  let baseUrl: string;
  if (rawBaseUrl) {
    baseUrl = validateBaseUrl(rawBaseUrl, input.baseUrl);
  } else if (builtInDefaults) {
    baseUrl = validateBaseUrl(builtInDefaults.baseUrl, builtInDefaults.baseUrl);
  } else {
    throw new Error(`Provider "${id}" requires a non-empty baseUrl`);
  }

  const resolvedModel = input.model?.trim() || builtInDefaults?.model || '';
  const resolvedApiKey =
    input.apiKey !== undefined && input.apiKey !== ''
      ? input.apiKey
      : (builtInDefaults?.apiKey ?? input.apiKey ?? '');

  return {
    id,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    baseUrl,
    apiKey: resolvedApiKey,
    model: resolvedModel,
    ...(input.protocol ? { protocol: input.protocol } : {}),
    ...(input.embedModel?.trim()
      ? { embedModel: input.embedModel.trim() }
      : {}),
    ...(input.headers ? { headers: { ...input.headers } } : {}),
    ...(input.retryPolicy ? { retryPolicy: { ...input.retryPolicy } } : {}),
  };
}

export class ProviderRegistry {
  private readonly providers = new Map<
    string,
    OpenAICompatibleProviderConfig
  >();
  private readonly env: Env;

  constructor(options: ProviderRegistryOptions = {}) {
    this.env = options.env ?? process.env;
    for (const id of BUILT_IN_PROVIDER_IDS) {
      this.registerProvider(createBuiltInProvider(id, this.env));
    }

    const saved: unknown = options.providers;
    if (!saved) return;
    const entries: ProviderConfigInput[] = isProviderIterable(saved)
      ? [...saved]
      : isRecordLike(saved)
        ? Object.entries(saved).map(([key, value]) => ({
            id: key,
            ...(isRecordLike(value) ? value : {}),
          }))
        : [];
    for (const entry of entries) {
      this.registerProvider(entry);
    }
  }

  /** Registers (or replaces) a provider definition. Returns `this` for chaining. */
  registerProvider(input: ProviderConfigInput): this {
    const provider = normalizeProvider(input, this.env);
    this.providers.set(provider.id, provider);
    return this;
  }

  getProvider(id: string): OpenAICompatibleProviderConfig | undefined {
    return this.providers.get(normalizeProviderId(id));
  }

  getProviderMetadata(id: string): ProviderMetadata | undefined {
    const normalized = normalizeProviderId(id);
    const builtIn = getProviderMetadata(normalized);
    if (builtIn) {
      return builtIn;
    }
    const custom = this.providers.get(normalized);
    if (!custom) {
      return undefined;
    }
    return {
      id: custom.id,
      displayName: custom.displayName || custom.id,
      description: `Custom provider (${custom.baseUrl})`,
      defaultBaseUrl: custom.baseUrl,
      supportedProtocols: [custom.protocol ?? 'openai-chat'],
      defaultProtocol: custom.protocol ?? 'openai-chat',
      requiresApiKey: false,
      supportsLiveDiscovery:
        (custom.protocol ?? 'openai-chat') === 'openai-chat',
      supportsAutoAlias: false,
      supportsNimThinkingControls: false,
      isBuiltIn: false,
    };
  }

  listProviders(): string[] {
    return [...this.providers.keys()].sort();
  }

  listProviderMetadata(): ProviderMetadata[] {
    return this.listProviders()
      .map((id) => this.getProviderMetadata(id))
      .filter((meta): meta is ProviderMetadata => meta !== undefined);
  }

  /**
   * Resolves a provider with explicit > saved > NIM-default precedence.
   * An unknown explicit id is an error rather than a silent fallback, so a
   * typo in configuration cannot quietly send traffic to NIM.
   */
  resolve(options: ResolveProviderOptions = {}): ProviderResolution {
    const explicitId = options.explicitProviderId?.trim();
    if (explicitId) {
      const saved = options.savedProvider;
      if (
        isProviderConfigInput(saved) &&
        normalizeProviderId(saved.id) === normalizeProviderId(explicitId)
      ) {
        this.registerProvider(saved);
      }
      const provider = this.getProvider(explicitId);
      if (!provider) {
        throw new Error(`Unknown provider id: ${explicitId}`);
      }
      return { provider, source: 'explicit' };
    }

    const saved = options.savedProvider;
    if (saved) {
      if (isProviderConfigInput(saved)) {
        this.registerProvider(saved);
        return { provider: this.getProvider(saved.id)!, source: 'saved' };
      }
      const provider = this.getProvider(saved);
      if (provider) {
        return { provider, source: 'saved' };
      }
      throw new Error(`Unknown provider id: ${saved}`);
    }

    return {
      provider:
        this.getProvider(DEFAULT_PROVIDER_ID) ??
        createDefaultNimProvider(this.env),
      source: 'default',
    };
  }
}

/** Convenience factory for the common case. */
export function createProviderRegistry(
  options?: ProviderRegistryOptions,
): ProviderRegistry {
  return new ProviderRegistry(options);
}

/** Standalone resolver with the same precedence as `ProviderRegistry.resolve`. */
export function resolveProvider(
  options: ResolveProviderOptions & ProviderRegistryOptions = {},
): ProviderResolution {
  return createProviderRegistry(options).resolve(options);
}
