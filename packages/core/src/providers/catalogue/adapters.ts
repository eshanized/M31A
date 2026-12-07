/**
 * Provider-specific model discovery adapters.
 *
 * Each adapter fetches from its provider's `/models` endpoint, filters
 * non-chat models where metadata allows, and normalizes entries into
 * `DiscoveredModel` without fabricating missing metadata or capabilities.
 */

import {
  NIM_MODEL_CATALOG,
  getNimCatalogEntry,
  getNimModelTokenLimits,
} from '../../core/nvidiaNimProtocolHelpers.js';
import {
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
} from '../types.js';
import { ProviderDiscoveryError } from '../errors.js';
import { fetchDiscoveryJson } from './http.js';
import type {
  DiscoveredModel,
  DiscoveredModelCapabilities,
  DiscoveredModelPricing,
  DiscoveryAdapterContext,
  DiscoveryAdapterResult,
  ModelLifecycleStatus,
  ProviderDiscoveryAdapter,
} from './types.js';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getPayloadDataArray(
  payload: Record<string, unknown> | undefined,
): unknown[] {
  const data = payload?.['data'];
  return Array.isArray(data) ? data : [];
}

function getBooleanProp(
  record: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value: unknown = record[key];
  return typeof value === 'boolean' ? value : undefined;
}

function getStringProp(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value: unknown = record[key];
  return typeof value === 'string' ? value : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asPositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const normalized = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set(normalized));
}

function parseNonNegativeNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

function toPerMillionUsd(perToken: number): number {
  return Math.round(perToken * 1_000_000 * 1_000_000) / 1_000_000;
}

function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

function validateNonEmptyArrayOrEmpty(
  rawData: unknown[],
  models: DiscoveredModel[],
  malformedCount: number,
  providerId: string,
): DiscoveryAdapterResult {
  if (rawData.length === 0) {
    return {
      models: [],
      emptyCatalogue: true,
      malformedEntriesSkipped: 0,
    };
  }
  if (models.length === 0 && malformedCount > 0) {
    throw new ProviderDiscoveryError({
      providerId,
      code: 'malformed_model_entry',
      retryable: false,
      message: `All ${malformedCount} model entries returned by "${providerId}" were malformed`,
    });
  }
  return {
    models,
    emptyCatalogue: models.length === 0,
    malformedEntriesSkipped: malformedCount,
  };
}

/**
 * Returns curated NVIDIA NIM catalog entries as static enrichment / reference
 * models (`availability: 'catalog_only'`), never marked as live-verified.
 */
export function getCuratedNimCatalogModels(
  now: number = Date.now(),
): DiscoveredModel[] {
  return NIM_MODEL_CATALOG.map((entry) => ({
    id: entry.id,
    providerId: NVIDIA_NIM_PROVIDER_ID,
    name: entry.name,
    family: entry.family,
    contextLength: entry.contextWindow,
    maxOutputTokens: entry.maxOutputTokens,
    inputModalities: [...entry.modalities],
    outputModalities: ['text'],
    capabilities: {
      toolCalling: entry.supportsTools,
      streaming: true,
      reasoning: entry.thinkingMode !== 'none',
      vision: entry.modalities.includes('image'),
    },
    status: entry.id.includes('-preview') ? 'preview' : 'active',
    availability: 'catalog_only',
    discoveredAt: now,
  }));
}

const NIM_NON_CHAT_MODEL_PATTERNS: readonly RegExp[] = [
  /embed/i,
  /rerank/i,
  /retriever/i,
  /nemoguard/i,
  /safety-guard/i,
  /content-safety/i,
  /-ocr$/i,
  /-parse$/i,
  /deplot/i,
  /\bneva\b/i,
  /kosmos/i,
  /parakeet/i,
  /canary/i,
  /fastconformer/i,
  /\briva\b/i,
  /diffusion/i,
  /\bflux\b/i,
  /\bsdxl\b/i,
  /bionemo/i,
  /esmfold/i,
  /diffdock/i,
  /\bvista\b/i,
];

function isNimChatCompatibleModel(id: string): boolean {
  if (getNimCatalogEntry(id)) {
    return true;
  }
  return !NIM_NON_CHAT_MODEL_PATTERNS.some((pattern) => pattern.test(id));
}

export class NvidiaNimDiscoveryAdapter implements ProviderDiscoveryAdapter {
  readonly providerId = NVIDIA_NIM_PROVIDER_ID;

  async discover(
    context: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult> {
    if (!context.apiKey.trim()) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'missing_api_key',
        retryable: false,
        message: 'NVIDIA NIM API key is not configured (set NVIDIA_API_KEY).',
      });
    }

    const url = `${trimTrailingSlashes(context.baseUrl)}/models`;
    const response = await fetchDiscoveryJson({
      providerId: this.providerId,
      url,
      apiKey: context.apiKey,
      headers: context.headers,
      etag: context.etag,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
      fetchImpl: context.fetchImpl,
    });

    if (response.notModified) {
      return { models: [], etag: response.etag, notModified: true };
    }

    const rawData = getPayloadDataArray(response.payload);
    const now = context.now ?? Date.now();
    const seenIds = new Set<string>();
    const models: DiscoveredModel[] = [];
    let malformedCount = 0;

    for (const item of rawData) {
      if (!isPlainRecord(item)) {
        malformedCount++;
        continue;
      }
      const id = asNonEmptyString(item['id']);
      if (!id) {
        malformedCount++;
        continue;
      }
      if (seenIds.has(id)) {
        continue;
      }
      seenIds.add(id);

      const curated = getNimCatalogEntry(id);
      if (!isNimChatCompatibleModel(id)) {
        continue;
      }
      const tokenLimits = getNimModelTokenLimits(id);
      const ownedBy = asNonEmptyString(item['owned_by']);
      const contextLength =
        asPositiveInt(item['context_length']) ??
        asPositiveInt(item['context_window']) ??
        curated?.contextWindow ??
        tokenLimits?.context;
      const maxOutputTokens =
        asPositiveInt(item['max_output_tokens']) ??
        asPositiveInt(item['max_completion_tokens']) ??
        curated?.maxOutputTokens ??
        tokenLimits?.output;

      const capabilities: DiscoveredModelCapabilities = curated
        ? {
            toolCalling: curated.supportsTools,
            streaming: true,
            reasoning: curated.thinkingMode !== 'none',
            vision: curated.modalities.includes('image'),
          }
        : {};

      const status: ModelLifecycleStatus = id.toLowerCase().includes('-preview')
        ? 'preview'
        : 'active';

      models.push({
        id,
        providerId: this.providerId,
        name: curated?.name ?? asNonEmptyString(item['name']) ?? id,
        ...(curated?.family ? { family: curated.family } : {}),
        ...(contextLength !== undefined ? { contextLength } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(curated ? { inputModalities: [...curated.modalities] } : {}),
        ...(curated ? { outputModalities: ['text'] } : {}),
        capabilities,
        status,
        availability: 'live',
        ...(ownedBy ? { ownedBy } : {}),
        discoveredAt: now,
      });
    }

    models.sort((a, b) => a.id.localeCompare(b.id));
    const validated = validateNonEmptyArrayOrEmpty(
      rawData,
      models,
      malformedCount,
      this.providerId,
    );
    return {
      ...validated,
      etag: response.etag,
    };
  }
}

const GROQ_NON_CHAT_MODEL_PATTERNS: readonly RegExp[] = [
  /^whisper-/i,
  /^distil-whisper-/i,
  /playai-tts/i,
  /orpheus/i,
  /llama-guard/i,
  /prompt-guard/i,
  /embed/i,
  /rerank/i,
];

function isGroqChatCompatibleModel(
  id: string,
  raw: Record<string, unknown>,
): boolean {
  const explicitType = asNonEmptyString(raw['type'])?.toLowerCase();
  if (
    explicitType &&
    explicitType !== 'chat' &&
    explicitType !== 'text' &&
    explicitType !== 'llm'
  ) {
    return false;
  }
  const explicitTask = asNonEmptyString(raw['task'])?.toLowerCase();
  if (
    explicitTask &&
    explicitTask !== 'chat' &&
    explicitTask !== 'chat-completion' &&
    explicitTask !== 'text-generation'
  ) {
    return false;
  }
  const outputModalities = asStringArray(raw['output_modalities']);
  if (outputModalities && !outputModalities.includes('text')) {
    return false;
  }
  for (const pattern of GROQ_NON_CHAT_MODEL_PATTERNS) {
    if (pattern.test(id)) {
      return false;
    }
  }
  return true;
}

export class GroqDiscoveryAdapter implements ProviderDiscoveryAdapter {
  readonly providerId = GROQ_PROVIDER_ID;

  async discover(
    context: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult> {
    if (!context.apiKey.trim()) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'missing_api_key',
        retryable: false,
        message: 'Groq API key is not configured (set GROQ_API_KEY).',
      });
    }

    const url = `${trimTrailingSlashes(context.baseUrl)}/models`;
    const response = await fetchDiscoveryJson({
      providerId: this.providerId,
      url,
      apiKey: context.apiKey,
      headers: context.headers,
      etag: context.etag,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
      fetchImpl: context.fetchImpl,
    });

    if (response.notModified) {
      return { models: [], etag: response.etag, notModified: true };
    }

    const rawData = getPayloadDataArray(response.payload);
    const now = context.now ?? Date.now();
    const seenIds = new Set<string>();
    const models: DiscoveredModel[] = [];
    let malformedCount = 0;

    for (const item of rawData) {
      if (!isPlainRecord(item)) {
        malformedCount++;
        continue;
      }
      const id = asNonEmptyString(item['id']);
      if (!id) {
        malformedCount++;
        continue;
      }
      if (seenIds.has(id)) {
        continue;
      }
      seenIds.add(id);

      if (!isGroqChatCompatibleModel(id, item)) {
        continue;
      }

      const ownedBy = asNonEmptyString(item['owned_by']);
      const contextLength =
        asPositiveInt(item['context_window']) ??
        asPositiveInt(item['context_length']);
      const maxOutputTokens =
        asPositiveInt(item['max_completion_tokens']) ??
        asPositiveInt(item['max_output_tokens']);
      const activeVal = item['active'];
      const status: ModelLifecycleStatus =
        activeVal === false
          ? 'deprecated'
          : activeVal === true
            ? 'active'
            : 'unknown';

      const inputModalities = asStringArray(item['input_modalities']);
      const outputModalities = asStringArray(item['output_modalities']);

      const supportsTools = getBooleanProp(item, 'supports_tools');
      const supportsReasoning = getBooleanProp(item, 'supports_reasoning');
      // Retain unknown capability state when provider metadata does not declare it.
      const capabilities: DiscoveredModelCapabilities = {
        ...(supportsTools !== undefined ? { toolCalling: supportsTools } : {}),
        ...(supportsReasoning !== undefined
          ? { reasoning: supportsReasoning }
          : {}),
        ...(inputModalities
          ? { vision: inputModalities.includes('image') }
          : {}),
      };

      models.push({
        id,
        providerId: this.providerId,
        name: asNonEmptyString(item['name']) ?? id,
        ...(ownedBy ? { ownedBy, family: ownedBy.toLowerCase() } : {}),
        ...(contextLength !== undefined ? { contextLength } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(inputModalities ? { inputModalities } : {}),
        ...(outputModalities ? { outputModalities } : {}),
        capabilities,
        status,
        availability: 'live',
        discoveredAt: now,
      });
    }

    models.sort((a, b) => a.id.localeCompare(b.id));
    const validated = validateNonEmptyArrayOrEmpty(
      rawData,
      models,
      malformedCount,
      this.providerId,
    );
    return {
      ...validated,
      etag: response.etag,
    };
  }
}

function isOpenRouterChatCompatibleModel(
  raw: Record<string, unknown>,
  architecture: Record<string, unknown> | undefined,
  outputModalities: string[] | undefined,
): boolean {
  if (outputModalities && outputModalities.length > 0) {
    return outputModalities.includes('text');
  }
  const modalityStr = architecture
    ? asNonEmptyString(architecture['modality'])?.toLowerCase()
    : undefined;
  if (modalityStr) {
    const parts = modalityStr.split('->');
    const outputSide = parts.length > 1 ? parts[1] : modalityStr;
    if (outputSide.includes('embedding') || outputSide.includes('embeddings')) {
      return false;
    }
    return outputSide.includes('text');
  }
  const endpointType = asNonEmptyString(raw['type'])?.toLowerCase();
  if (endpointType && endpointType !== 'chat') {
    return false;
  }
  return true;
}

function parseOpenRouterPricing(
  rawPricing: Record<string, unknown> | undefined,
): DiscoveredModelPricing | undefined {
  if (!rawPricing) {
    return undefined;
  }
  const promptPerToken = parseNonNegativeNumber(rawPricing['prompt']);
  const completionPerToken = parseNonNegativeNumber(rawPricing['completion']);
  const requestFee = parseNonNegativeNumber(rawPricing['request']);

  if (promptPerToken === undefined && completionPerToken === undefined) {
    return undefined;
  }

  const inputPerMillion =
    promptPerToken !== undefined ? toPerMillionUsd(promptPerToken) : undefined;
  const outputPerMillion =
    completionPerToken !== undefined
      ? toPerMillionUsd(completionPerToken)
      : undefined;

  const isFree =
    inputPerMillion === 0 &&
    outputPerMillion === 0 &&
    (requestFee === undefined || requestFee === 0);

  return {
    ...(inputPerMillion !== undefined ? { inputPerMillion } : {}),
    ...(outputPerMillion !== undefined ? { outputPerMillion } : {}),
    ...(requestFee !== undefined && requestFee > 0 ? { requestFee } : {}),
    currency: 'USD',
    isFree,
  };
}

export class OpenRouterDiscoveryAdapter implements ProviderDiscoveryAdapter {
  readonly providerId = OPENROUTER_PROVIDER_ID;

  async discover(
    context: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult> {
    if (!context.apiKey.trim()) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'missing_api_key',
        retryable: false,
        message:
          'OpenRouter API key is not configured (set OPENROUTER_API_KEY).',
      });
    }

    const url = `${trimTrailingSlashes(context.baseUrl)}/models`;
    const response = await fetchDiscoveryJson({
      providerId: this.providerId,
      url,
      apiKey: context.apiKey,
      headers: context.headers,
      etag: context.etag,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
      fetchImpl: context.fetchImpl,
    });

    if (response.notModified) {
      return { models: [], etag: response.etag, notModified: true };
    }

    const rawData = getPayloadDataArray(response.payload);
    const now = context.now ?? Date.now();
    const seenIds = new Set<string>();
    const models: DiscoveredModel[] = [];
    let malformedCount = 0;

    for (const item of rawData) {
      if (!isPlainRecord(item)) {
        malformedCount++;
        continue;
      }
      const id = asNonEmptyString(item['id']);
      if (!id) {
        malformedCount++;
        continue;
      }
      if (seenIds.has(id)) {
        continue;
      }
      seenIds.add(id);

      const architecture = isPlainRecord(item['architecture'])
        ? item['architecture']
        : undefined;
      const inputModalities = architecture
        ? asStringArray(architecture['input_modalities'])
        : undefined;
      const outputModalities = architecture
        ? asStringArray(architecture['output_modalities'])
        : undefined;

      if (
        !isOpenRouterChatCompatibleModel(item, architecture, outputModalities)
      ) {
        continue;
      }

      const topProvider = isPlainRecord(item['top_provider'])
        ? item['top_provider']
        : undefined;
      const rawPricing = isPlainRecord(item['pricing'])
        ? item['pricing']
        : undefined;
      const supportedParameters = asStringArray(item['supported_parameters']);

      const contextLength =
        asPositiveInt(item['context_length']) ??
        (topProvider
          ? asPositiveInt(topProvider['context_length'])
          : undefined);
      const maxOutputTokens = topProvider
        ? asPositiveInt(topProvider['max_completion_tokens'])
        : undefined;

      const capabilities: DiscoveredModelCapabilities = {
        ...(supportedParameters
          ? {
              toolCalling: supportedParameters.includes('tools'),
              reasoning:
                supportedParameters.includes('reasoning') ||
                supportedParameters.includes('include_reasoning'),
            }
          : {}),
        ...(inputModalities
          ? { vision: inputModalities.includes('image') }
          : {}),
        ...(outputModalities?.includes('text') ? { streaming: true } : {}),
      };

      const pricing = parseOpenRouterPricing(rawPricing);

      let status: ModelLifecycleStatus = 'active';
      const rawStatus = asNonEmptyString(item['status'])?.toLowerCase();
      if (item['deprecated'] === true || rawStatus === 'deprecated') {
        status = 'deprecated';
      } else if (rawStatus === 'preview') {
        status = 'preview';
      } else {
        const expirationDate = getStringProp(item, 'expiration_date');
        if (expirationDate !== undefined) {
          const expMs = Date.parse(expirationDate);
          if (Number.isFinite(expMs) && expMs <= now) {
            status = 'deprecated';
          }
        }
      }

      const slashIdx = id.indexOf('/');
      const family = slashIdx > 0 ? id.slice(0, slashIdx) : undefined;

      models.push({
        id,
        providerId: this.providerId,
        name: asNonEmptyString(item['name']) ?? id,
        ...(asNonEmptyString(item['description'])
          ? { description: asNonEmptyString(item['description']) }
          : {}),
        ...(family ? { family } : {}),
        ...(contextLength !== undefined ? { contextLength } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(inputModalities && inputModalities.length > 0
          ? { inputModalities }
          : {}),
        ...(outputModalities && outputModalities.length > 0
          ? { outputModalities }
          : {}),
        capabilities,
        ...(pricing ? { pricing } : {}),
        status,
        availability: 'live',
        ...(supportedParameters ? { supportedParameters } : {}),
        discoveredAt: now,
      });
    }

    models.sort((a, b) => a.id.localeCompare(b.id));
    const validated = validateNonEmptyArrayOrEmpty(
      rawData,
      models,
      malformedCount,
      this.providerId,
    );
    return {
      ...validated,
      etag: response.etag,
    };
  }
}

function normalizeTokenRouterList(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return values
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function isTokenRouterChatCompatibleModel(
  raw: Record<string, unknown>,
): boolean {
  // Filter only when TokenRouter exposes its per-model API formats. Plain
  // OpenAI-compatible /models responses do not include this metadata, so keep
  // unknown models discoverable rather than hiding potentially valid models.
  const apiFormats = normalizeTokenRouterList(
    raw['api_formats'] ??
      raw['supported_api_formats'] ??
      raw['apiFormats'] ??
      raw['supportedApiFormats'],
  );
  if (
    apiFormats.length &&
    !apiFormats.some((format) =>
      ['openai', 'openai-chat', 'chat-completions'].includes(format),
    )
  ) {
    return false;
  }

  const capabilities = normalizeTokenRouterList(raw['capabilities']);
  if (capabilities.length && !capabilities.includes('text')) {
    return false;
  }

  const outputModalities = normalizeTokenRouterList(
    raw['output_modalities'] ?? raw['outputModalities'],
  );
  if (outputModalities.length && !outputModalities.includes('text')) {
    return false;
  }

  return true;
}

export class GenericOpenAIDiscoveryAdapter implements ProviderDiscoveryAdapter {
  constructor(
    readonly providerId: string,
    private readonly modelFilter: (
      model: Record<string, unknown>,
    ) => boolean = () => true,
  ) {}

  async discover(
    context: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult> {
    const url = `${trimTrailingSlashes(context.baseUrl)}/models`;
    const response = await fetchDiscoveryJson({
      providerId: this.providerId,
      url,
      apiKey: context.apiKey,
      headers: context.headers,
      etag: context.etag,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
      fetchImpl: context.fetchImpl,
    });

    if (response.notModified) {
      return { models: [], etag: response.etag, notModified: true };
    }

    const rawData = getPayloadDataArray(response.payload);
    const now = context.now ?? Date.now();
    const seenIds = new Set<string>();
    const models: DiscoveredModel[] = [];
    let malformedCount = 0;

    for (const item of rawData) {
      if (!isPlainRecord(item)) {
        malformedCount++;
        continue;
      }
      const id = asNonEmptyString(item['id']);
      if (!id) {
        malformedCount++;
        continue;
      }
      if (seenIds.has(id)) {
        continue;
      }
      if (!this.modelFilter(item)) {
        continue;
      }
      seenIds.add(id);

      const contextLength =
        asPositiveInt(item['context_length']) ??
        asPositiveInt(item['context_window']);
      const maxOutputTokens =
        asPositiveInt(item['max_output_tokens']) ??
        asPositiveInt(item['max_completion_tokens']);
      const ownedBy = asNonEmptyString(item['owned_by']);
      const rawCapabilities = normalizeTokenRouterList(item['capabilities']);
      const supportedParameters = normalizeTokenRouterList(
        item['supported_parameters'] ?? item['supportedParameters'],
      );
      const toolCalling =
        typeof item['tool_calling'] === 'boolean'
          ? item['tool_calling']
          : rawCapabilities.some((value) =>
              ['tool-calling', 'tool_calling', 'function-calling'].includes(
                value,
              ),
            ) || supportedParameters.includes('tools');
      const reasoning =
        typeof item['reasoning'] === 'boolean'
          ? item['reasoning']
          : rawCapabilities.includes('reasoning');
      const vision =
        typeof item['vision'] === 'boolean'
          ? item['vision']
          : rawCapabilities.some((value) =>
              ['image', 'vision'].includes(value),
            );
      const streaming =
        typeof item['streaming'] === 'boolean' ? item['streaming'] : undefined;
      const modelCapabilities: DiscoveredModelCapabilities = {
        ...(typeof item['tool_calling'] === 'boolean' ||
        rawCapabilities.some((value) =>
          ['tool-calling', 'tool_calling', 'function-calling'].includes(value),
        ) ||
        supportedParameters.includes('tools')
          ? { toolCalling }
          : {}),
        ...(streaming !== undefined ? { streaming } : {}),
        ...(typeof item['reasoning'] === 'boolean' ||
        rawCapabilities.includes('reasoning')
          ? { reasoning }
          : {}),
        ...(typeof item['vision'] === 'boolean' ||
        rawCapabilities.some((value) => ['image', 'vision'].includes(value))
          ? { vision }
          : {}),
      };
      const inputModalities = normalizeTokenRouterList(
        item['input_modalities'] ?? item['inputModalities'],
      );
      const discoveredOutputModalities = normalizeTokenRouterList(
        item['output_modalities'] ?? item['outputModalities'],
      );

      models.push({
        id,
        providerId: this.providerId,
        name: asNonEmptyString(item['name']) ?? id,
        ...(ownedBy ? { ownedBy } : {}),
        ...(asNonEmptyString(item['description'])
          ? { description: asNonEmptyString(item['description']) }
          : {}),
        ...(contextLength !== undefined ? { contextLength } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(inputModalities.length ? { inputModalities } : {}),
        ...(discoveredOutputModalities.length
          ? { outputModalities: discoveredOutputModalities }
          : {}),
        ...(supportedParameters.length ? { supportedParameters } : {}),
        capabilities: modelCapabilities,
        status:
          item['active'] === false || item['deprecated'] === true
            ? 'deprecated'
            : 'unknown',
        availability: 'live',
        discoveredAt: now,
      });
    }

    models.sort((a, b) => a.id.localeCompare(b.id));
    const validated = validateNonEmptyArrayOrEmpty(
      rawData,
      models,
      malformedCount,
      this.providerId,
    );
    return {
      ...validated,
      etag: response.etag,
    };
  }
}

export class TokenRouterDiscoveryAdapter extends GenericOpenAIDiscoveryAdapter {
  constructor() {
    super(TOKENROUTER_PROVIDER_ID, isTokenRouterChatCompatibleModel);
  }
}

export function createDiscoveryAdapter(
  providerId: string,
): ProviderDiscoveryAdapter {
  const normalized = providerId.trim().toLowerCase();
  switch (normalized) {
    case NVIDIA_NIM_PROVIDER_ID:
      return new NvidiaNimDiscoveryAdapter();
    case GROQ_PROVIDER_ID:
      return new GroqDiscoveryAdapter();
    case OPENROUTER_PROVIDER_ID:
      return new OpenRouterDiscoveryAdapter();
    case TOKENROUTER_PROVIDER_ID:
      return new TokenRouterDiscoveryAdapter();
    default:
      return new GenericOpenAIDiscoveryAdapter(normalized);
  }
}
