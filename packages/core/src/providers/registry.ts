/**
 * Provider registry and resolution.
 *
 * Precedence for selection is:
 *   1. explicit provider id (CLI flag / direct argument)
 *   2. saved provider configuration (settings)
 *   3. the NVIDIA NIM default
 *
 * The registry itself is protocol-agnostic: it only stores connection details.
 * Turning those details into a `ContentGenerator` is handled by
 * `openaiCompatible.ts`, which delegates to the existing NIM generator so the
 * OpenAI-compatible request/stream mapping is not duplicated.
 */

import {
  NVIDIA_NIM_API_KEY_ENV,
  NVIDIA_NIM_BASE_URL_ENV,
  NVIDIA_NIM_DEFAULT_BASE_URL,
  NVIDIA_NIM_DEFAULT_MODEL,
  NVIDIA_NIM_MODEL_ENV,
} from '../core/nvidiaNimContentGenerator.js';
import {
  DEFAULT_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  type OpenAICompatibleProviderConfig,
  type ProviderConfigInput,
  type ProviderResolution,
} from './types.js';

type Env = Record<string, string | undefined>;

/** Builds the built-in NVIDIA NIM provider config from the environment. */
export function createDefaultNimProvider(
  env: Env = process.env,
): OpenAICompatibleProviderConfig {
  return {
    id: NVIDIA_NIM_PROVIDER_ID,
    baseUrl: trimTrailingSlashes(
      env[NVIDIA_NIM_BASE_URL_ENV] || NVIDIA_NIM_DEFAULT_BASE_URL,
    ),
    apiKey: env[NVIDIA_NIM_API_KEY_ENV] || '',
    model: env[NVIDIA_NIM_MODEL_ENV] || NVIDIA_NIM_DEFAULT_MODEL,
  };
}

export interface ProviderRegistryOptions {
  /** Saved provider definitions keyed by id, or a list of definitions. */
  providers?:
    | Record<string, ProviderConfigInput>
    | Iterable<ProviderConfigInput>;
  /** Environment used for the built-in NIM defaults. */
  env?: Env;
}

export interface ResolveProviderOptions {
  /** Highest-precedence selection, e.g. from an explicit CLI flag. */
  explicitProviderId?: string;
  /** Saved selection from settings; either an id or a full definition. */
  savedProvider?: string | ProviderConfigInput;
}

function normalizeId(id: string): string {
  return id.trim().toLowerCase();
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

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

function normalizeProvider(
  input: ProviderConfigInput,
): OpenAICompatibleProviderConfig {
  const id = normalizeId(input.id);
  if (!id) {
    throw new Error('Provider id must not be empty');
  }
  const baseUrl = trimTrailingSlashes(
    (input.baseUrl ?? '').trim() || NVIDIA_NIM_DEFAULT_BASE_URL,
  );
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid provider baseUrl: ${input.baseUrl}`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`Invalid provider baseUrl: ${input.baseUrl}`);
  }
  return {
    id,
    baseUrl,
    apiKey: input.apiKey ?? '',
    model: input.model?.trim() || NVIDIA_NIM_DEFAULT_MODEL,
    ...(input.protocol ? { protocol: input.protocol } : {}),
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
    this.registerProvider(createDefaultNimProvider(this.env));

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
    const provider = normalizeProvider(input);
    this.providers.set(provider.id, provider);
    return this;
  }

  getProvider(id: string): OpenAICompatibleProviderConfig | undefined {
    return this.providers.get(normalizeId(id));
  }

  listProviders(): string[] {
    return [...this.providers.keys()].sort();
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
        normalizeId(saved.id) === normalizeId(explicitId)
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
