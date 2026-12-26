import {
  DEFAULT_M31A_MODEL,
  M31A_MODEL_ALIAS_AUTO,
  M31A_MODEL_ALIAS_FLASH,
  M31A_MODEL_ALIAS_FLASH_LITE,
  M31A_MODEL_ALIAS_PRO,
} from '../config/models.js';
import {
  NVIDIA_NIM_PROVIDER_ID,
  makeModelSelectionKey,
  normalizeProviderId,
} from '../providers/types.js';
import { getNimModelTokenLimits } from './nvidiaNimProtocolHelpers.js';

type Model = string;
type TokenCount = number;

export const DEFAULT_TOKEN_LIMIT = 1_048_576;
export const DEFAULT_OUTPUT_TOKEN_LIMIT = 65_536;

interface RegisteredTokenLimits {
  context?: number;
  output?: number;
}

const runtimeTokenLimits = new Map<string, RegisteredTokenLimits>();

/**
 * Registers discovered token limits for a provider-qualified model so
 * context-window checks and UI displays reflect live catalogue metadata.
 */
export function registerRuntimeModelTokenLimits(
  providerId: string,
  modelId: string,
  limits: RegisteredTokenLimits,
): void {
  if (!providerId || !modelId) {
    return;
  }
  const key = makeModelSelectionKey({ providerId, modelId });
  const sanitized: RegisteredTokenLimits = {};
  if (
    typeof limits.context === 'number' &&
    Number.isFinite(limits.context) &&
    limits.context >= 1
  ) {
    sanitized.context = Math.floor(limits.context);
  }
  if (
    typeof limits.output === 'number' &&
    Number.isFinite(limits.output) &&
    limits.output >= 1
  ) {
    sanitized.output = Math.floor(limits.output);
  }
  if (sanitized.context === undefined && sanitized.output === undefined) {
    return;
  }
  runtimeTokenLimits.set(key, sanitized);
}

export function clearRuntimeModelTokenLimits(): void {
  runtimeTokenLimits.clear();
}

function lookupRuntimeTokenLimits(
  model: string,
  providerId?: string,
): RegisteredTokenLimits | undefined {
  if (providerId) {
    return runtimeTokenLimits.get(
      makeModelSelectionKey({ providerId, modelId: model }),
    );
  }
  for (const [key, value] of runtimeTokenLimits.entries()) {
    const sep = key.indexOf('\0');
    if (sep >= 0 && key.slice(sep + 1) === model) {
      return value;
    }
  }
  return undefined;
}

export function tokenLimit(
  model: Model,
  overrideContextWindow?: number,
  providerId?: string,
): TokenCount {
  if (
    typeof overrideContextWindow === 'number' &&
    Number.isFinite(overrideContextWindow) &&
    overrideContextWindow >= 1
  ) {
    return Math.floor(overrideContextWindow);
  }
  if (typeof model === 'string') {
    const runtimeLimits = lookupRuntimeTokenLimits(model, providerId);
    if (runtimeLimits?.context !== undefined) {
      return runtimeLimits.context;
    }
    if (
      !providerId ||
      normalizeProviderId(providerId) === NVIDIA_NIM_PROVIDER_ID
    ) {
      const nimLimits = getNimModelTokenLimits(model);
      if (nimLimits) {
        return nimLimits.context;
      }
    }
  }
  return DEFAULT_TOKEN_LIMIT;
}

export function outputTokenLimit(
  model: Model,
  providerId?: string,
): TokenCount | undefined {
  if (typeof model === 'string') {
    const runtimeLimits = lookupRuntimeTokenLimits(model, providerId);
    if (runtimeLimits?.output !== undefined) {
      return runtimeLimits.output;
    }
  }
  if (
    providerId &&
    normalizeProviderId(providerId) !== NVIDIA_NIM_PROVIDER_ID
  ) {
    return undefined;
  }
  switch (model) {
    case DEFAULT_M31A_MODEL:
    case M31A_MODEL_ALIAS_AUTO:
    case M31A_MODEL_ALIAS_PRO:
    case M31A_MODEL_ALIAS_FLASH:
    case M31A_MODEL_ALIAS_FLASH_LITE:
      return DEFAULT_OUTPUT_TOKEN_LIMIT;
    default:
      return typeof model === 'string'
        ? getNimModelTokenLimits(model)?.output
        : undefined;
  }
}
