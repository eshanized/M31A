/**
 * Provider-aware model resolution.
 *
 * Generic infrastructure must never assume NVIDIA NIM. An alias such as
 * `auto`/`pro`/`flash`/`flash-lite` (or an empty model) is only resolved
 * against the *active* provider: explicit selections win, then a
 * provider-qualified saved selection, then the resolved provider
 * configuration (provider-specific environment/defaults folded in by the
 * registry), then the configured active model. When none of those yield a
 * concrete model for a non-NIM provider, resolution fails explicitly instead
 * of silently substituting an unrelated provider's model. NVIDIA NIM keeps
 * its documented default model for backward compatibility.
 */

import {
  CLOUDFLARE_DEFAULT_MODEL,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  NVIDIA_NIM_DEFAULT_MODEL,
  NVIDIA_NIM_PROVIDER_ID,
  ORCAROUTER_DEFAULT_MODEL,
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_DEFAULT_MODEL,
  RAPIDROUTER_PROVIDER_ID,
  normalizeProviderId,
  type ModelSelection,
  type ProviderConfigInput,
} from './types.js';

/** Aliases that carry no provider-independent concrete meaning. */
export const VIRTUAL_MODEL_ALIASES: ReadonlySet<string> = new Set([
  'auto',
  'pro',
  'flash',
  'flash-lite',
]);

export function isVirtualModelAlias(model: string | undefined | null): boolean {
  if (model === undefined || model === null) {
    return true;
  }
  const trimmed = String(model).trim();
  return trimmed === '' || VIRTUAL_MODEL_ALIASES.has(trimmed);
}

function concreteModelId(model: string | undefined | null): string | undefined {
  if (model === undefined || model === null) {
    return undefined;
  }
  const trimmed = String(model).trim();
  return trimmed !== '' && !VIRTUAL_MODEL_ALIASES.has(trimmed)
    ? trimmed
    : undefined;
}

/**
 * Documented built-in default model for a provider, independent of any
 * registry-resolved configuration. `undefined` means the provider has no
 * documented default and an explicit model must be selected.
 */
export function getBuiltInProviderDefaultModelId(
  providerId: string,
): string | undefined {
  switch (normalizeProviderId(providerId)) {
    case NVIDIA_NIM_PROVIDER_ID:
      return NVIDIA_NIM_DEFAULT_MODEL;
    case ORCAROUTER_PROVIDER_ID:
      return ORCAROUTER_DEFAULT_MODEL;
    case RAPIDROUTER_PROVIDER_ID:
      return RAPIDROUTER_DEFAULT_MODEL;
    case CLOUDFLARE_WORKERS_AI_PROVIDER_ID:
      return CLOUDFLARE_DEFAULT_MODEL;
    default:
      return undefined;
  }
}

export class ModelResolutionError extends Error {
  readonly providerId: string;
  readonly requestedModel: string | undefined;

  constructor(providerId: string, requestedModel?: string) {
    super(
      `No model is configured for provider "${providerId}". ` +
        `Select a model for this provider (for example with /model) or set its model environment variable before sending requests.`,
    );
    this.name = 'ModelResolutionError';
    this.providerId = providerId;
    this.requestedModel = requestedModel;
  }
}

export interface ProviderModelResolutionContext {
  /** Active provider id. Defaults to the backward-compatible NIM default. */
  providerId?: string;
  /**
   * Registry-resolved provider configuration for `providerId`. Its `model`
   * already folds in provider-specific environment variables and documented
   * built-in defaults.
   */
  providerConfig?: ProviderConfigInput;
  /** Provider-qualified saved selection; honored only when providers match. */
  savedSelection?: ModelSelection;
  /** Configured active model for the active provider (may itself be an alias). */
  activeModel?: string;
}

/**
 * Resolves a requested model (possibly an alias or empty) to a
 * provider-qualified `ModelSelection` for the active provider.
 *
 * Precedence:
 *   1. Concrete explicitly requested model
 *   2. Provider-qualified saved selection for the active provider
 *   3. Resolved provider configuration model (env/defaults)
 *   4. Configured active model
 *   5. Documented built-in provider default (incl. NIM legacy default)
 *
 * Throws {@link ModelResolutionError} when the active provider has no
 * resolvable model; never substitutes another provider's model.
 */
export function resolveModelForProvider(
  requestedModel: string | undefined | null,
  context: ProviderModelResolutionContext = {},
): ModelSelection {
  const providerId =
    normalizeProviderId(context.providerId ?? '') || NVIDIA_NIM_PROVIDER_ID;

  const explicit = concreteModelId(requestedModel);
  if (explicit) {
    return { providerId, modelId: explicit };
  }

  const saved = context.savedSelection;
  if (
    saved &&
    normalizeProviderId(saved.providerId) === providerId &&
    concreteModelId(saved.modelId)
  ) {
    return { providerId, modelId: saved.modelId.trim() };
  }

  const providerConfig = context.providerConfig;
  if (
    providerConfig &&
    (providerConfig.id === undefined ||
      normalizeProviderId(providerConfig.id) === providerId)
  ) {
    const fromConfig = concreteModelId(providerConfig.model);
    if (fromConfig) {
      return { providerId, modelId: fromConfig };
    }
  }

  const fromActive = concreteModelId(context.activeModel);
  if (fromActive) {
    return { providerId, modelId: fromActive };
  }

  const builtInDefault = getBuiltInProviderDefaultModelId(providerId);
  if (builtInDefault) {
    return { providerId, modelId: builtInDefault };
  }

  throw new ModelResolutionError(
    providerId,
    requestedModel?.trim() || undefined,
  );
}

/** Non-throwing variant of {@link resolveModelForProvider}. */
export function tryResolveModelForProvider(
  requestedModel: string | undefined | null,
  context: ProviderModelResolutionContext = {},
): ModelSelection | undefined {
  try {
    return resolveModelForProvider(requestedModel, context);
  } catch {
    return undefined;
  }
}
