/**
 * Provider registry and resolution.
 *
 * Precedence for selection is:
 *   1. explicit provider id (CLI flag / direct argument)
 *   2. saved provider configuration (settings)
 *   3. the NVIDIA NIM default
 *
 * Built-in providers (`nvidia-nim`, `groq`, `openrouter`, `tokenrouter`,
 * `orcarouter`, `rapidrouter`, `freeai`, `cloudflare-workers-ai`) each
 * maintain isolated defaults so non-NIM providers never inherit NVIDIA
 * endpoints or model identifiers.
 */

import {
  BUILT_IN_PROVIDER_IDS,
  BUILT_IN_PROVIDER_METADATA,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  DEFAULT_PROVIDER_ID,
  NVIDIA_NIM_DEFAULT_BASE_URL,
  NVIDIA_NIM_DEFAULT_MODEL,
  NVIDIA_NIM_API_KEY_ENV,
  NVIDIA_NIM_BASE_URL_ENV,
  NVIDIA_NIM_MODEL_ENV,
  NVIDIA_NIM_PROVIDER_ID,
  isValidCloudflareAccountId,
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
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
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

/** Builds a built-in provider config from its isolated metadata defaults and env. */
export function createBuiltInProvider(
  providerId: BuiltInProviderId,
  env: Env = process.env,
): OpenAICompatibleProviderConfig {
  const meta = BUILT_IN_PROVIDER_METADATA[providerId];
  if (!meta) {
    throw new Error(`Unsupported built-in provider: ${String(providerId)}`);
  }

  let baseUrl = meta.defaultBaseUrl;
  if (
    meta.accountIdEnvVar &&
    providerId === CLOUDFLARE_WORKERS_AI_PROVIDER_ID
  ) {
    const accountId = env[meta.accountIdEnvVar]?.trim() || '';
    const configuredAccountId = isValidCloudflareAccountId(accountId)
      ? accountId
      : '{account_id}';
    baseUrl = meta.defaultBaseUrl.replace('{account_id}', configuredAccountId);
  } else if (meta.baseUrlEnvVar) {
    baseUrl = env[meta.baseUrlEnvVar]?.trim() || meta.defaultBaseUrl;
  }

  return {
    id: meta.id,
    baseUrl: trimTrailingSlashes(baseUrl),
    apiKey: meta.apiKeyEnvVar ? env[meta.apiKeyEnvVar] || '' : '',
    model:
      (meta.modelEnvVar ? env[meta.modelEnvVar]?.trim() : undefined) ||
      meta.defaultModel ||
      '',
  };
}

export interface ProviderRegistryOptions {
  /** Saved provider definitions keyed by id, or a list of definitions. */
  providers?:
    Record<string, ProviderConfigInput> | Iterable<ProviderConfigInput>;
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
    ...(input.compatibility
      ? { compatibility: { ...input.compatibility } }
      : {}),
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
