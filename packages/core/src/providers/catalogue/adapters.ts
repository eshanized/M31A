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
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_PROVIDER_ID,
  FREEAI_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  CLOUDFLARE_DEFAULT_MODEL,
  buildProviderEndpointUrl,
  isValidCloudflareAccountId,
  mergeHeadersCaseInsensitive,
} from '../types.js';
import { ProviderDiscoveryError } from '../errors.js';
import {
  MAX_DISCOVERY_RESPONSE_BYTES,
  fetchDiscoveryJson,
  probeProviderAuth,
  readResponseTextBounded,
} from './http.js';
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

function discoveryModelsUrl(baseUrl: string, modelsPath?: string): string {
  return buildProviderEndpointUrl(baseUrl, modelsPath || '/models');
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
    pricing: {
      inputPerMillion: 0,
      outputPerMillion: 0,
      currency: 'USD',
      isFree: true,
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
  /synthetic-video-detector/i,
  /gliner/i,
  /nvclip/i,
  /studiovoice/i,
  /active-speaker-detection/i,
  /qwen-image/i,
  /magpie-tts/i,
  /sparsedrive/i,
  /bevformer/i,
  /streampetr/i,
  /^bigcode\/starcoder2/i,
];

function isHostedNvidiaNimBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return parsed.hostname.toLowerCase() === 'integrate.api.nvidia.com';
  } catch {
    return false;
  }
}

function isNimChatCompatibleModel(
  id: string,
  raw?: Record<string, unknown>,
): boolean {
  if (raw) {
    const endpoints = normalizeTokenRouterList(raw['supported_endpoints']);
    if (
      endpoints.length > 0 &&
      !endpoints.some((ep) => ep.includes('/chat/completions') || ep === 'chat')
    ) {
      return false;
    }
  }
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

    const url = discoveryModelsUrl(context.baseUrl, context.modelsPath);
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
    const hostedNim = isHostedNvidiaNimBaseUrl(context.baseUrl);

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
      if (!isNimChatCompatibleModel(id, item)) {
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

      const inlineTools =
        getBooleanProp(item, 'supports_tools') ??
        getBooleanProp(item, 'tool_calling');
      const inlineReasoning =
        getBooleanProp(item, 'supports_thinking') ??
        getBooleanProp(item, 'reasoning');
      const modelType = asNonEmptyString(item['model_type'])?.toLowerCase();
      const inlineVision =
        getBooleanProp(item, 'vision') ??
        (modelType === 'vlm' ? true : undefined);
      const inlineStreaming = getBooleanProp(item, 'streaming');

      const capabilities: DiscoveredModelCapabilities = curated
        ? {
            toolCalling: inlineTools ?? curated.supportsTools,
            streaming: inlineStreaming ?? true,
            reasoning: inlineReasoning ?? curated.thinkingMode !== 'none',
            vision: inlineVision ?? curated.modalities.includes('image'),
          }
        : {
            ...(inlineTools !== undefined ? { toolCalling: inlineTools } : {}),
            ...(inlineStreaming !== undefined
              ? { streaming: inlineStreaming }
              : {}),
            ...(inlineReasoning !== undefined
              ? { reasoning: inlineReasoning }
              : {}),
            ...(inlineVision !== undefined ? { vision: inlineVision } : {}),
          };

      const inputModalities = curated
        ? [...curated.modalities]
        : modelType === 'vlm'
          ? ['text', 'image']
          : undefined;
      const outputModalities = curated
        ? ['text']
        : modelType === 'vlm'
          ? ['text']
          : undefined;

      const inlinePricing = parseGenericModelPricing(item);
      const pricing =
        inlinePricing ??
        (curated && hostedNim
          ? {
              inputPerMillion: 0,
              outputPerMillion: 0,
              currency: 'USD',
              isFree: true,
            }
          : undefined);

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
        ...(inputModalities ? { inputModalities } : {}),
        ...(outputModalities ? { outputModalities } : {}),
        capabilities,
        ...(pricing ? { pricing } : {}),
        status,
        availability: 'live',
        ...(ownedBy ? { ownedBy } : {}),
        discoveredAt: now,
      });
    }

    let finalModels = models;
    const needsEnrichment =
      finalModels.length > 0 &&
      finalModels.some(
        (model) =>
          model.contextLength === undefined ||
          model.maxOutputTokens === undefined ||
          model.capabilities.toolCalling === undefined ||
          model.capabilities.reasoning === undefined ||
          model.capabilities.vision === undefined ||
          (hostedNim && model.pricing === undefined),
      );

    if (needsEnrichment) {
      const modelsDevIndex = await fetchModelsDevIndex(context, false);
      if (modelsDevIndex) {
        finalModels = applyModelsDevEnrichment(finalModels, modelsDevIndex, {
          providerId: NVIDIA_NIM_PROVIDER_ID,
          applyZeroCostFree: hostedNim,
          filterNonTextFromProvider: true,
        });
      }
    }

    finalModels.sort((a, b) => a.id.localeCompare(b.id));
    const validated = validateNonEmptyArrayOrEmpty(
      rawData,
      finalModels,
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

    const url = discoveryModelsUrl(context.baseUrl, context.modelsPath);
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
    if (requestFee === undefined) {
      return undefined;
    }
    return {
      ...(requestFee > 0 ? { requestFee } : {}),
      currency: 'USD',
      ...(requestFee > 0 ? { isFree: false } : {}),
    };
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

    // OpenRouter's /models endpoint is public; verify the key via /auth/key so
    // an invalid/revoked key is reported as auth_failed instead of connected.
    await probeProviderAuth({
      providerId: this.providerId,
      url: buildProviderEndpointUrl(context.baseUrl, '/auth/key'),
      apiKey: context.apiKey,
      headers: context.headers,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
      fetchImpl: context.fetchImpl,
    });

    const url = discoveryModelsUrl(context.baseUrl, context.modelsPath);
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
      const maxOutputTokens =
        (topProvider
          ? asPositiveInt(topProvider['max_completion_tokens'])
          : undefined) ??
        asPositiveInt(item['max_completion_tokens']) ??
        asPositiveInt(item['max_output_tokens']);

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

/**
 * OrcaRouter discovery.
 *
 * The documented `/v1/models` schema is OpenAI-shaped
 * (`{ object: 'list', data: [...] }`) with `id`, `owned_by`,
 * `supported_endpoint_types`, `context_length`, `max_completion_tokens`, and
 * `architecture` input/output modalities. The live response additionally
 * carries optional, undocumented metadata (`endpoint_capabilities`,
 * `supported_parameters`, `top_provider`, `pricing`, `architecture.modality`).
 * Every optional field is read defensively: absent/null metadata never becomes
 * an asserted capability or an invented price.
 */
const ORCAROUTER_CHAT_CAPABILITIES = new Set([
  'chat_completions',
  'chat-completions',
  'chat',
]);

const ORCAROUTER_NON_CHAT_ENDPOINT_TYPES = new Set([
  'embeddings',
  'embedding',
  'image-generation',
  'image_generation',
  'image-edit',
  'image_edit',
  'openai-video',
  'video',
  'video-generation',
  'video_generation',
  'audio',
  'audio_speech',
  'audio-generation',
  'text-to-speech',
  'tts',
  'systemone',
  'system-one',
  'moderation',
]);

function isOrcaRouterChatCompatibleModel(
  raw: Record<string, unknown>,
): boolean {
  const capabilities = normalizeTokenRouterList(raw['endpoint_capabilities']);
  if (capabilities.length > 0) {
    return capabilities.some((cap) => ORCAROUTER_CHAT_CAPABILITIES.has(cap));
  }

  const declaredTypes = raw['supported_endpoint_types'];
  const endpointTypes = normalizeTokenRouterList(declaredTypes);
  if (Array.isArray(declaredTypes) && endpointTypes.length === 0) {
    // An explicitly empty endpoint list means the entry is not chat-capable.
    return false;
  }
  if (endpointTypes.length > 0) {
    if (
      endpointTypes.every((type) =>
        ORCAROUTER_NON_CHAT_ENDPOINT_TYPES.has(type),
      )
    ) {
      return false;
    }
    return (
      endpointTypes.includes('openai') ||
      endpointTypes.includes('openai-chat') ||
      endpointTypes.includes('chat')
    );
  }

  // Without endpoint metadata, fall back to architecture output modalities.
  const architecture = isPlainRecord(raw['architecture'])
    ? raw['architecture']
    : undefined;
  const outputModalities = architecture
    ? asStringArray(architecture['output_modalities'])
    : undefined;
  if (
    outputModalities &&
    outputModalities.length > 0 &&
    !outputModalities.includes('text')
  ) {
    return false;
  }
  return true;
}

function parseOrcaRouterModalities(
  architecture: Record<string, unknown> | undefined,
): { inputModalities?: string[]; outputModalities?: string[] } {
  if (!architecture) {
    return {};
  }
  const inputModalities = asStringArray(architecture['input_modalities']);
  const outputModalities = asStringArray(architecture['output_modalities']);
  const modality = asNonEmptyString(architecture['modality'])?.toLowerCase();
  if (modality?.includes('->')) {
    const [inputSide, outputSide] = modality.split('->');
    const fromModalityInput = inputSide
      .split('+')
      .map((part) => part.trim())
      .filter(Boolean);
    const fromModalityOutput = outputSide
      .split('+')
      .map((part) => part.trim())
      .filter(Boolean);
    return {
      ...(inputModalities?.length
        ? { inputModalities }
        : fromModalityInput.length > 0
          ? { inputModalities: fromModalityInput }
          : {}),
      ...(outputModalities?.length
        ? { outputModalities }
        : fromModalityOutput.length > 0
          ? { outputModalities: fromModalityOutput }
          : {}),
    };
  }
  return {
    ...(inputModalities?.length ? { inputModalities } : {}),
    ...(outputModalities?.length ? { outputModalities } : {}),
  };
}

function parseOrcaRouterPricing(
  raw: Record<string, unknown>,
): DiscoveredModelPricing | undefined {
  const pricing = isPlainRecord(raw['pricing']) ? raw['pricing'] : undefined;
  if (!pricing) {
    return undefined;
  }
  const perMillionInput = parseNonNegativeNumber(pricing['prompt_per_million']);
  const perMillionOutput = parseNonNegativeNumber(
    pricing['completion_per_million'],
  );
  const perTokenInput = parseNonNegativeNumber(pricing['prompt']);
  const perTokenOutput = parseNonNegativeNumber(pricing['completion']);
  const inputPerMillion =
    perMillionInput ??
    (perTokenInput !== undefined ? toPerMillionUsd(perTokenInput) : undefined);
  const outputPerMillion =
    perMillionOutput ??
    (perTokenOutput !== undefined
      ? toPerMillionUsd(perTokenOutput)
      : undefined);
  const requestFee = parseNonNegativeNumber(pricing['request']);

  if (
    inputPerMillion === undefined &&
    outputPerMillion === undefined &&
    requestFee === undefined
  ) {
    return undefined;
  }

  // A nonzero per-request fee makes the model non-free even when both token
  // prices are zero. Absent token prices are never treated as free.
  const isFree =
    inputPerMillion === 0 &&
    outputPerMillion === 0 &&
    (requestFee === undefined || requestFee === 0)
      ? true
      : undefined;
  return {
    ...(inputPerMillion !== undefined ? { inputPerMillion } : {}),
    ...(outputPerMillion !== undefined ? { outputPerMillion } : {}),
    ...(requestFee !== undefined ? { requestFee } : {}),
    currency: 'USD',
    ...(isFree !== undefined ? { isFree } : {}),
  };
}

function resolveOrcaRouterStatus(
  raw: Record<string, unknown>,
  id: string,
): ModelLifecycleStatus {
  const rawStatus = asNonEmptyString(raw['status'])?.toLowerCase();
  if (raw['deprecated'] === true || rawStatus === 'deprecated') {
    return 'deprecated';
  }
  if (rawStatus === 'preview' || id.toLowerCase().includes('-preview')) {
    return 'preview';
  }
  if (rawStatus === 'active') {
    return 'active';
  }
  if (rawStatus === 'unknown') {
    return 'unknown';
  }
  return 'active';
}

export class OrcaRouterDiscoveryAdapter implements ProviderDiscoveryAdapter {
  readonly providerId = ORCAROUTER_PROVIDER_ID;

  async discover(
    context: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult> {
    if (!context.apiKey.trim()) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'missing_api_key',
        retryable: false,
        message:
          'OrcaRouter API key is not configured (set ORCAROUTER_API_KEY).',
      });
    }

    const url = discoveryModelsUrl(context.baseUrl, context.modelsPath);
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

      if (!isOrcaRouterChatCompatibleModel(item)) {
        continue;
      }

      const architecture = isPlainRecord(item['architecture'])
        ? item['architecture']
        : undefined;
      const { inputModalities, outputModalities } =
        parseOrcaRouterModalities(architecture);
      const topProvider = isPlainRecord(item['top_provider'])
        ? item['top_provider']
        : undefined;
      const contextLength =
        asPositiveInt(item['context_length']) ??
        (topProvider
          ? asPositiveInt(topProvider['context_length'])
          : undefined);
      const maxOutputTokens =
        asPositiveInt(item['max_completion_tokens']) ??
        (topProvider
          ? asPositiveInt(topProvider['max_completion_tokens'])
          : undefined);
      const supportedParameters = asStringArray(item['supported_parameters']);
      const hasSupportedParameters = Boolean(supportedParameters?.length);

      const capabilities: DiscoveredModelCapabilities = {
        ...(hasSupportedParameters
          ? {
              toolCalling: Boolean(
                supportedParameters?.some(
                  (param) => param === 'tools' || param === 'tool_choice',
                ),
              ),
              reasoning: Boolean(
                supportedParameters?.some((param) =>
                  [
                    'reasoning',
                    'reasoning_effort',
                    'include_reasoning',
                    'thinking',
                  ].includes(param),
                ),
              ),
            }
          : {}),
        ...(inputModalities
          ? { vision: inputModalities.includes('image') }
          : {}),
        ...(hasSupportedParameters &&
        supportedParameters?.some(
          (param) => param === 'stream' || param === 'stream_options',
        )
          ? { streaming: true }
          : {}),
      };

      const ownedBy = asNonEmptyString(item['owned_by']);
      const slashIdx = id.indexOf('/');
      const family = slashIdx > 0 ? id.slice(0, slashIdx) : undefined;
      const pricing = parseOrcaRouterPricing(item);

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
        ...(inputModalities?.length ? { inputModalities } : {}),
        ...(outputModalities?.length ? { outputModalities } : {}),
        capabilities,
        ...(pricing ? { pricing } : {}),
        status: resolveOrcaRouterStatus(item, id),
        availability: 'live',
        ...(ownedBy ? { ownedBy } : {}),
        ...(supportedParameters?.length ? { supportedParameters } : {}),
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

const TOKENROUTER_NON_CHAT_ENDPOINT_TYPES = new Set([
  'video-generation',
  'video-fetch',
  'image-generation',
  'image-edit',
  'embeddings',
  'system-one',
  'audio-speech',
  'tts',
  'moderation',
]);

const TOKENROUTER_OPENAI_CHAT_ENDPOINT_TYPES = new Set([
  'openai',
  'openai-chat',
  'chat-completions',
]);

const MODELS_DEV_API_URL = 'https://models.dev/api.json';
const MODELS_DEV_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const TOKENROUTER_AUX_TIMEOUT_MS = 5_000;
const MODELS_DEV_TIMEOUT_MS = 15_000;

interface TokenRouterPricingEntry {
  pricing?: DiscoveredModelPricing;
  tags: string[];
  supportedEndpointTypes: string[];
  ownedBy?: string;
}

interface TokenRouterPricingCatalog {
  byModelId: Map<string, TokenRouterPricingEntry>;
}

interface ModelsDevModelMeta {
  name?: string;
  description?: string;
  family?: string;
  contextLength?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  toolCalling?: boolean;
  reasoning?: boolean;
  vision?: boolean;
  isFree?: boolean;
}

interface ModelsDevIndex {
  byNvidiaId: Map<string, ModelsDevModelMeta>;
  byTokenRouterId: Map<string, ModelsDevModelMeta>;
  byExactId: Map<string, ModelsDevModelMeta>;
  byVendorAndName: Map<string, ModelsDevModelMeta>;
}

let cachedModelsDev: { index: ModelsDevIndex; fetchedAt: number } | undefined;
let inFlightModelsDev: Promise<ModelsDevIndex | undefined> | undefined;

function roundPerMillionUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function normalizeVendorAlias(vendor: string): string {
  switch (vendor.trim().toLowerCase()) {
    case 'zhipuai':
    case 'zai':
    case 'z-ai':
      return 'z-ai';
    case 'mistral':
    case 'mistralai':
      return 'mistralai';
    case 'alibaba':
    case 'qwen':
      return 'qwen';
    case 'moonshot':
    case 'moonshotai':
      return 'moonshotai';
    case 'xai':
    case 'x-ai':
      return 'x-ai';
    case 'meta-llama':
    case 'meta':
      return 'meta';
    default:
      return vendor.trim().toLowerCase();
  }
}

function parseTokenRouterRatioPricing(
  raw: Record<string, unknown>,
): DiscoveredModelPricing | undefined {
  const quotaType = parseNonNegativeNumber(raw['quota_type']) ?? 0;
  const modelRatio = parseNonNegativeNumber(raw['model_ratio']);
  const completionRatio = parseNonNegativeNumber(raw['completion_ratio']) ?? 1;
  const modelPrice = parseNonNegativeNumber(raw['model_price']);

  if (quotaType === 1) {
    if (modelPrice === undefined) {
      return undefined;
    }
    const isFree =
      modelPrice === 0 && (modelRatio === undefined || modelRatio === 0);
    return {
      ...(modelPrice > 0 ? { requestFee: modelPrice } : {}),
      currency: 'USD',
      isFree,
    };
  }

  if (modelRatio === undefined) {
    return undefined;
  }

  // New-API / TokenRouter base rate: model_ratio = 1 => $0.002 / 1K => $2 / 1M input tokens.
  const inputPerMillion = roundPerMillionUsd(modelRatio * 2);
  const outputPerMillion = roundPerMillionUsd(modelRatio * 2 * completionRatio);
  const isFree =
    inputPerMillion === 0 &&
    outputPerMillion === 0 &&
    (modelPrice === undefined || modelPrice === 0);

  return {
    inputPerMillion,
    outputPerMillion,
    ...(modelPrice !== undefined && modelPrice > 0
      ? { requestFee: modelPrice }
      : {}),
    currency: 'USD',
    isFree,
  };
}

function parseGenericModelPricing(
  raw: Record<string, unknown>,
): DiscoveredModelPricing | undefined {
  const rawPricing = isPlainRecord(raw['pricing']) ? raw['pricing'] : undefined;
  if (rawPricing) {
    const inputPerMillion = parseNonNegativeNumber(rawPricing['input_per_m']);
    const outputPerMillion = parseNonNegativeNumber(rawPricing['output_per_m']);
    if (inputPerMillion !== undefined || outputPerMillion !== undefined) {
      return {
        ...(inputPerMillion !== undefined ? { inputPerMillion } : {}),
        ...(outputPerMillion !== undefined ? { outputPerMillion } : {}),
        currency: asNonEmptyString(rawPricing['currency']) ?? 'USD',
        ...(inputPerMillion !== undefined && outputPerMillion !== undefined
          ? { isFree: inputPerMillion === 0 && outputPerMillion === 0 }
          : {}),
      };
    }
    const openRouterStyle = parseOpenRouterPricing(rawPricing);
    if (openRouterStyle) {
      return openRouterStyle;
    }
    const inputZero = parseNonNegativeNumber(rawPricing['input']);
    const outputZero = parseNonNegativeNumber(rawPricing['output']);
    const requestZero = parseNonNegativeNumber(rawPricing['request']);
    if (
      inputZero === 0 &&
      outputZero === 0 &&
      (requestZero === undefined || requestZero === 0)
    ) {
      return {
        inputPerMillion: 0,
        outputPerMillion: 0,
        currency: 'USD',
        isFree: true,
      };
    }
  }
  return parseTokenRouterRatioPricing(raw);
}

function isTokenRouterNonChatByPricingMeta(
  tags: string[],
  endpointTypes: string[],
): boolean {
  if (tags.length > 0 && !tags.includes('text')) {
    return true;
  }
  if (
    endpointTypes.length > 0 &&
    endpointTypes.every((ep) => TOKENROUTER_NON_CHAT_ENDPOINT_TYPES.has(ep))
  ) {
    return true;
  }
  if (
    tags.includes('image') &&
    endpointTypes.length > 0 &&
    !endpointTypes.some((ep) => TOKENROUTER_OPENAI_CHAT_ENDPOINT_TYPES.has(ep))
  ) {
    return true;
  }
  return false;
}

async function fetchAuxiliaryJson(
  url: string,
  context: DiscoveryAdapterContext,
  headers: Record<string, string> = { Accept: 'application/json' },
  maxTimeoutMs: number = TOKENROUTER_AUX_TIMEOUT_MS,
): Promise<unknown> {
  const fetchFn = context.fetchImpl ?? fetch;
  const timeoutMs = Math.min(context.timeoutMs ?? maxTimeoutMs, maxTimeoutMs);
  const controller = new AbortController();
  const timeoutHandle =
    timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  const onCallerAbort = () => controller.abort();
  if (context.signal) {
    if (context.signal.aborted) {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      return undefined;
    }
    context.signal.addEventListener('abort', onCallerAbort, { once: true });
  }

  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return undefined;
    }
    const text = await readResponseTextBounded(
      res,
      MAX_DISCOVERY_RESPONSE_BYTES,
      context.providerId,
    );
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    context.signal?.removeEventListener('abort', onCallerAbort);
  }
}

async function fetchTokenRouterPricing(
  context: DiscoveryAdapterContext,
): Promise<TokenRouterPricingCatalog | undefined> {
  let pricingUrl: string;
  try {
    const parsed = new URL(context.baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    const trimmedPath = parsed.pathname.replace(/\/+$/, '');
    const basePrefix = trimmedPath.replace(/\/v1$/i, '');
    pricingUrl = `${parsed.origin}${basePrefix}/api/pricing`;
  } catch {
    return undefined;
  }

  const headers = mergeHeadersCaseInsensitive(
    { Accept: 'application/json' },
    context.headers,
  );
  const payload = await fetchAuxiliaryJson(pricingUrl, context, headers);
  if (!isPlainRecord(payload) || !Array.isArray(payload['data'])) {
    return undefined;
  }

  const vendorById = new Map<number, string>();
  if (Array.isArray(payload['vendors'])) {
    for (const vendor of payload['vendors']) {
      if (!isPlainRecord(vendor)) continue;
      const id = vendor['id'];
      const name = asNonEmptyString(vendor['name']);
      if (typeof id === 'number' && Number.isFinite(id) && name) {
        vendorById.set(id, name);
      }
    }
  }

  const byModelId = new Map<string, TokenRouterPricingEntry>();
  for (const item of payload['data']) {
    if (!isPlainRecord(item)) continue;
    const modelName = asNonEmptyString(item['model_name']);
    if (!modelName) continue;
    const tags = normalizeTokenRouterList(item['tags']);
    const supportedEndpointTypes = normalizeTokenRouterList(
      item['supported_endpoint_types'],
    );
    const pricing = parseTokenRouterRatioPricing(item);
    const vendorId = item['vendor_id'];
    const vendorName =
      typeof vendorId === 'number' ? vendorById.get(vendorId) : undefined;
    const ownedBy = asNonEmptyString(item['owner_by']) ?? vendorName;
    byModelId.set(modelName, {
      ...(pricing ? { pricing } : {}),
      tags,
      supportedEndpointTypes,
      ...(ownedBy ? { ownedBy } : {}),
    });
  }

  return byModelId.size > 0 ? { byModelId } : undefined;
}

function scoreModelsDevMeta(meta: ModelsDevModelMeta): number {
  let score = 0;
  if (meta.contextLength !== undefined) score += 2;
  if (meta.maxOutputTokens !== undefined) score += 1;
  if (meta.toolCalling !== undefined) score += 2;
  if (meta.reasoning !== undefined) score += 1;
  if (meta.vision !== undefined) score += 1;
  return score;
}

function extractModelsDevMeta(
  raw: Record<string, unknown>,
): ModelsDevModelMeta | undefined {
  const limit = isPlainRecord(raw['limit']) ? raw['limit'] : undefined;
  const modalities = isPlainRecord(raw['modalities'])
    ? raw['modalities']
    : undefined;
  const inputModalities = modalities
    ? asStringArray(modalities['input'])
    : undefined;
  const outputModalities = modalities
    ? asStringArray(modalities['output'])
    : undefined;
  const toolCalling = getBooleanProp(raw, 'tool_call');
  const reasoning = getBooleanProp(raw, 'reasoning');
  const vision = inputModalities
    ? inputModalities.includes('image')
    : undefined;
  const contextLength = limit ? asPositiveInt(limit['context']) : undefined;
  const maxInputTokens = limit ? asPositiveInt(limit['input']) : undefined;
  const maxOutputTokens = limit ? asPositiveInt(limit['output']) : undefined;
  const name = asNonEmptyString(raw['name']);
  const description = asNonEmptyString(raw['description']);
  const family = asNonEmptyString(raw['family']);
  const cost = isPlainRecord(raw['cost']) ? raw['cost'] : undefined;
  const costInput = cost ? parseNonNegativeNumber(cost['input']) : undefined;
  const costOutput = cost ? parseNonNegativeNumber(cost['output']) : undefined;
  const isFree = costInput === 0 && costOutput === 0 ? true : undefined;

  if (
    contextLength === undefined &&
    maxOutputTokens === undefined &&
    toolCalling === undefined &&
    reasoning === undefined &&
    vision === undefined &&
    !inputModalities?.length &&
    !outputModalities?.length
  ) {
    return undefined;
  }

  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(family ? { family } : {}),
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(inputModalities?.length ? { inputModalities } : {}),
    ...(outputModalities?.length ? { outputModalities } : {}),
    ...(toolCalling !== undefined ? { toolCalling } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(vision !== undefined ? { vision } : {}),
    ...(isFree !== undefined ? { isFree } : {}),
  };
}

function parseModelsDevIndex(payload: unknown): ModelsDevIndex | undefined {
  if (!isPlainRecord(payload)) {
    return undefined;
  }

  const byNvidiaId = new Map<string, ModelsDevModelMeta>();
  const byTokenRouterId = new Map<string, ModelsDevModelMeta>();
  const byExactId = new Map<string, ModelsDevModelMeta>();
  const byVendorAndName = new Map<string, ModelsDevModelMeta>();

  const setIfBetter = (
    target: Map<string, ModelsDevModelMeta>,
    key: string,
    meta: ModelsDevModelMeta,
  ) => {
    const existing = target.get(key);
    if (!existing || scoreModelsDevMeta(meta) > scoreModelsDevMeta(existing)) {
      target.set(key, meta);
    }
  };

  for (const [providerKey, providerRaw] of Object.entries(payload)) {
    if (!isPlainRecord(providerRaw) || !isPlainRecord(providerRaw['models'])) {
      continue;
    }
    const normProvider = normalizeVendorAlias(providerKey);
    for (const [modelKey, modelRaw] of Object.entries(providerRaw['models'])) {
      if (!isPlainRecord(modelRaw)) continue;
      const meta = extractModelsDevMeta(modelRaw);
      if (!meta) continue;

      if (providerKey === 'nvidia') {
        setIfBetter(byNvidiaId, modelKey, meta);
      } else if (providerKey === TOKENROUTER_PROVIDER_ID) {
        setIfBetter(byTokenRouterId, modelKey, meta);
      } else {
        setIfBetter(byExactId, modelKey, meta);
      }

      const canonicalId = asNonEmptyString(modelRaw['canonical_model_id']);
      if (canonicalId) {
        setIfBetter(byExactId, canonicalId, meta);
      }

      if (!modelKey.includes('/')) {
        setIfBetter(
          byVendorAndName,
          `${normProvider}/${modelKey.toLowerCase()}`,
          meta,
        );
      }
    }
  }

  if (
    byNvidiaId.size === 0 &&
    byTokenRouterId.size === 0 &&
    byExactId.size === 0 &&
    byVendorAndName.size === 0
  ) {
    return undefined;
  }
  return { byNvidiaId, byTokenRouterId, byExactId, byVendorAndName };
}

async function fetchModelsDevIndex(
  context: DiscoveryAdapterContext,
  allowProviderFetchImpl: boolean = true,
): Promise<ModelsDevIndex | undefined> {
  const overrideFetch =
    context.enrichmentFetchImpl ??
    (allowProviderFetchImpl ? context.fetchImpl : undefined);

  // Avoid unsolicited live external network calls in unit tests unless mocked or live tests opted in.
  if (
    !overrideFetch &&
    ((process.env['VITEST'] &&
      process.env['M31A_RUN_LIVE_PROVIDER_TESTS'] !== '1') ||
      (context.fetchImpl && !allowProviderFetchImpl))
  ) {
    return undefined;
  }

  const now = Date.now();
  if (
    !overrideFetch &&
    cachedModelsDev &&
    now - cachedModelsDev.fetchedAt < MODELS_DEV_CACHE_TTL_MS
  ) {
    return cachedModelsDev.index;
  }

  const load = async (): Promise<ModelsDevIndex | undefined> => {
    const fetchContext = overrideFetch
      ? { ...context, fetchImpl: overrideFetch }
      : context;
    const payload = await fetchAuxiliaryJson(
      MODELS_DEV_API_URL,
      fetchContext,
      {
        Accept: 'application/json',
        'User-Agent': 'm31a-cli/1.0',
      },
      MODELS_DEV_TIMEOUT_MS,
    );
    const index = parseModelsDevIndex(payload);
    if (index && !overrideFetch) {
      cachedModelsDev = { index, fetchedAt: Date.now() };
    }
    return index;
  };

  if (overrideFetch) {
    return load();
  }

  if (!inFlightModelsDev) {
    inFlightModelsDev = load().finally(() => {
      inFlightModelsDev = undefined;
    });
  }
  return inFlightModelsDev;
}

function stripFreeSuffix(modelId: string): string {
  if (modelId.endsWith(':free') || modelId.endsWith('-free')) {
    return modelId.slice(0, -5);
  }
  return modelId;
}

function lookupModelsDevMeta(
  index: ModelsDevIndex,
  modelId: string,
  providerId?: string,
): { meta: ModelsDevModelMeta; fromProviderSection: boolean } | undefined {
  if (providerId === NVIDIA_NIM_PROVIDER_ID) {
    const nvidiaDirect = index.byNvidiaId.get(modelId);
    if (nvidiaDirect) {
      return { meta: nvidiaDirect, fromProviderSection: true };
    }
  }

  const baseId = stripFreeSuffix(modelId);
  const direct =
    (providerId === TOKENROUTER_PROVIDER_ID
      ? (index.byTokenRouterId.get(modelId) ??
        index.byTokenRouterId.get(baseId))
      : undefined) ??
    index.byExactId.get(modelId) ??
    index.byExactId.get(baseId);
  if (direct) {
    return { meta: direct, fromProviderSection: false };
  }

  const slashIdx = modelId.indexOf('/');
  if (slashIdx > 0) {
    const vendor = normalizeVendorAlias(modelId.slice(0, slashIdx));
    const name = modelId.slice(slashIdx + 1).toLowerCase();
    const baseName = stripFreeSuffix(name);
    const vendorHit =
      index.byVendorAndName.get(`${vendor}/${name}`) ??
      index.byVendorAndName.get(`${vendor}/${baseName}`);
    if (vendorHit) {
      return { meta: vendorHit, fromProviderSection: false };
    }
  }

  return undefined;
}

function applyTokenRouterPricing(
  models: DiscoveredModel[],
  catalog: TokenRouterPricingCatalog,
): DiscoveredModel[] {
  const result: DiscoveredModel[] = [];
  for (const model of models) {
    const entry = catalog.byModelId.get(model.id);
    if (!entry) {
      result.push(model);
      continue;
    }
    if (
      isTokenRouterNonChatByPricingMeta(
        entry.tags,
        entry.supportedEndpointTypes,
      )
    ) {
      continue;
    }
    result.push({
      ...model,
      ...(model.pricing === undefined && entry.pricing
        ? { pricing: entry.pricing }
        : {}),
      ...(model.ownedBy === undefined && entry.ownedBy
        ? { ownedBy: entry.ownedBy }
        : {}),
    });
  }
  return result;
}

function applyModelsDevEnrichment(
  models: DiscoveredModel[],
  index: ModelsDevIndex,
  options: {
    providerId?: string;
    applyZeroCostFree?: boolean;
    filterNonTextFromProvider?: boolean;
  } = {},
): DiscoveredModel[] {
  const out: DiscoveredModel[] = [];
  for (const model of models) {
    const hit = lookupModelsDevMeta(index, model.id, options.providerId);
    if (!hit) {
      out.push(model);
      continue;
    }
    const { meta, fromProviderSection } = hit;
    if (
      options.filterNonTextFromProvider &&
      fromProviderSection &&
      !getNimCatalogEntry(model.id) &&
      ((meta.outputModalities?.length &&
        !meta.outputModalities.includes('text')) ||
        (meta.inputModalities?.length &&
          !meta.inputModalities.includes('text')))
    ) {
      continue;
    }
    const outputModalities = model.outputModalities?.length
      ? model.outputModalities
      : meta.outputModalities;
    const capabilities: DiscoveredModelCapabilities = {
      ...model.capabilities,
      ...(model.capabilities.toolCalling === undefined &&
      meta.toolCalling !== undefined
        ? { toolCalling: meta.toolCalling }
        : {}),
      ...(model.capabilities.reasoning === undefined &&
      meta.reasoning !== undefined
        ? { reasoning: meta.reasoning }
        : {}),
      ...(model.capabilities.vision === undefined && meta.vision !== undefined
        ? { vision: meta.vision }
        : {}),
      ...(model.capabilities.streaming === undefined &&
      outputModalities?.includes('text')
        ? { streaming: true }
        : {}),
    };
    const pricing =
      model.pricing === undefined &&
      options.applyZeroCostFree &&
      fromProviderSection &&
      meta.isFree === true
        ? {
            inputPerMillion: 0,
            outputPerMillion: 0,
            currency: 'USD',
            isFree: true,
          }
        : model.pricing;

    out.push({
      ...model,
      ...((model.name === undefined || model.name === model.id) && meta.name
        ? { name: meta.name }
        : {}),
      ...(model.description === undefined && meta.description
        ? { description: meta.description }
        : {}),
      ...(model.family === undefined && meta.family
        ? { family: meta.family }
        : {}),
      ...(model.contextLength === undefined && meta.contextLength !== undefined
        ? { contextLength: meta.contextLength }
        : {}),
      ...(model.maxInputTokens === undefined &&
      meta.maxInputTokens !== undefined
        ? { maxInputTokens: meta.maxInputTokens }
        : {}),
      ...(model.maxOutputTokens === undefined &&
      meta.maxOutputTokens !== undefined
        ? { maxOutputTokens: meta.maxOutputTokens }
        : {}),
      ...(!model.inputModalities?.length && meta.inputModalities?.length
        ? { inputModalities: meta.inputModalities }
        : {}),
      ...(!model.outputModalities?.length && meta.outputModalities?.length
        ? { outputModalities: meta.outputModalities }
        : {}),
      ...(pricing ? { pricing } : {}),
      capabilities,
    });
  }
  return out;
}

function normalizeTokenRouterList(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return values
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) =>
      entry
        // Strip stray ASCII control characters (e.g. "\u0008Text" in upstream tags).
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1f\x7f]+/g, '')
        .trim()
        .toLowerCase(),
    )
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

  const endpointTypes = normalizeTokenRouterList(
    raw['supported_endpoint_types'],
  );
  const tags = normalizeTokenRouterList(raw['tags']);
  if (isTokenRouterNonChatByPricingMeta(tags, endpointTypes)) {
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

function getCloudflareModelProperty(
  raw: Record<string, unknown>,
  propertyId: string,
): unknown {
  const properties = raw['properties'];
  if (Array.isArray(properties)) {
    const property = (properties as unknown[]).find(
      (entry: unknown) =>
        isPlainRecord(entry) && entry['property_id'] === propertyId,
    );
    return isPlainRecord(property) ? property['value'] : undefined;
  }
  if (isPlainRecord(properties)) {
    return properties[propertyId];
  }
  return undefined;
}

function getCloudflarePositiveInt(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.trim())
        : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function getCloudflareStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).filter(
    (entry: unknown): entry is string => typeof entry === 'string',
  );
}

function getCloudflareTaskName(value: unknown): string | undefined {
  if (typeof value === 'string') return asNonEmptyString(value);
  if (isPlainRecord(value)) return asNonEmptyString(value['name']);
  return undefined;
}

function getCloudflareBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return undefined;
}

const CLOUDFLARE_MODELS_PER_PAGE = 100;
// Upper bound on discovery work (5,000 entries); the live catalogue is far
// smaller, so hitting the cap simply returns the models gathered so far.
const CLOUDFLARE_MAX_DISCOVERY_PAGES = 50;

/** Cloudflare Workers AI model search uses the V4 "result" envelope. */
export class CloudflareWorkersAIDiscoveryAdapter implements ProviderDiscoveryAdapter {
  readonly providerId = CLOUDFLARE_WORKERS_AI_PROVIDER_ID;

  async discover(
    context: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult> {
    if (!context.apiKey.trim()) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'missing_api_key',
        retryable: false,
        message: 'Missing Cloudflare API token (CLOUDFLARE_API_TOKEN).',
      });
    }

    let base: URL;
    try {
      base = new URL(context.baseUrl);
    } catch {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'invalid_response',
        retryable: false,
        message: 'Invalid Cloudflare Workers AI endpoint configuration.',
      });
    }

    const accountMatch = base.pathname.match(
      /^\/client\/v4\/accounts\/([^/]+)\/ai\/v1\/?$/,
    );
    let accountId: string | undefined;
    try {
      accountId = accountMatch?.[1]
        ? decodeURIComponent(accountMatch[1])
        : undefined;
    } catch {
      accountId = undefined;
    }
    if (!accountId || !isValidCloudflareAccountId(accountId)) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'missing_account_id',
        retryable: false,
        message: 'Invalid CLOUDFLARE_ACCOUNT_ID (expected 32 hex characters).',
      });
    }

    const searchUrl = new URL(
      '/client/v4/accounts/' +
        encodeURIComponent(accountId) +
        '/ai/models/search',
      base.origin,
    );
    const now = context.now ?? Date.now();
    const seenIds = new Set<string>();
    const models: DiscoveredModel[] = [];
    let malformedCount = 0;
    let responseEtag: string | undefined;

    for (let page = 1; page <= CLOUDFLARE_MAX_DISCOVERY_PAGES; page++) {
      const pageUrl = new URL(searchUrl);
      pageUrl.searchParams.set('task', 'Text Generation');
      pageUrl.searchParams.set('hide_experimental', 'true');
      pageUrl.searchParams.set('page', String(page));
      pageUrl.searchParams.set('per_page', String(CLOUDFLARE_MODELS_PER_PAGE));

      const response = await fetchDiscoveryJson({
        providerId: this.providerId,
        url: pageUrl.toString(),
        responseArrayKey: 'result',
        apiKey: context.apiKey,
        headers: context.headers,
        etag: page === 1 ? context.etag : undefined,
        timeoutMs: context.timeoutMs,
        signal: context.signal,
        fetchImpl: context.fetchImpl,
      });

      if (response.notModified) {
        return { models: [], etag: response.etag, notModified: true };
      }
      if (page === 1) responseEtag = response.etag;

      const payload = response.payload;
      if (
        !payload ||
        payload['success'] === false ||
        !Array.isArray(payload['result'])
      ) {
        throw new ProviderDiscoveryError({
          providerId: this.providerId,
          code: 'invalid_response',
          retryable: false,
          message: 'Invalid Cloudflare Workers AI model catalogue response.',
        });
      }

      const rawModels = payload['result'];
      const pageStartCount = seenIds.size;
      for (const raw of rawModels) {
        if (!isPlainRecord(raw)) {
          malformedCount++;
          continue;
        }

        const id =
          asNonEmptyString(raw['name']) ??
          asNonEmptyString(raw['model_id']) ??
          asNonEmptyString(raw['id']);
        if (!id) {
          malformedCount++;
          continue;
        }
        if (seenIds.has(id)) continue;

        const task = getCloudflareTaskName(raw['task']);
        if (task && !/text[ _-]?generation|chat[ _-]?completion/i.test(task)) {
          continue;
        }
        seenIds.add(id);

        const capabilities = isPlainRecord(raw['capabilities'])
          ? raw['capabilities']
          : {};
        const supportedParameters = normalizeTokenRouterList(
          raw['supported_parameters'] ??
            raw['supportedParameters'] ??
            getCloudflareModelProperty(raw, 'supported_parameters'),
        );
        const labels = [
          ...getCloudflareStringArray(raw['capabilities']),
          ...getCloudflareStringArray(raw['tags']),
          ...getCloudflareStringArray(raw['features']),
        ].map((value) => value.trim().toLowerCase());

        // The default model advertises function calling and reasoning on
        // Cloudflare's model page (developers.cloudflare.com/workers-ai/
        // models/glm-4.7-flash); catalogue entries that omit explicit
        // capability properties inherit support only for that model.
        const toolCalling =
          getBooleanProp(raw, 'supports_tools') ??
          getBooleanProp(raw, 'supports_function_calling') ??
          getBooleanProp(raw, 'tool_calling') ??
          getBooleanProp(raw, 'function_calling') ??
          getBooleanProp(capabilities, 'toolCalling') ??
          getBooleanProp(capabilities, 'functionCalling') ??
          getCloudflareBoolean(
            getCloudflareModelProperty(raw, 'function_calling'),
          ) ??
          (labels.some((value) =>
            [
              'function calling',
              'function_calling',
              'tool calling',
              'tool_calling',
            ].includes(value),
          ) ||
          supportedParameters.some((value) =>
            ['tools', 'tool_choice', 'functions'].includes(value),
          ) ||
          id === CLOUDFLARE_DEFAULT_MODEL
            ? true
            : undefined);

        const reasoning =
          getBooleanProp(raw, 'supports_reasoning') ??
          getBooleanProp(raw, 'reasoning') ??
          getBooleanProp(capabilities, 'reasoning') ??
          getCloudflareBoolean(getCloudflareModelProperty(raw, 'reasoning')) ??
          (id === CLOUDFLARE_DEFAULT_MODEL ? true : undefined);

        const inputModalities = normalizeTokenRouterList(
          raw['input_modalities'],
        );
        const outputModalities = normalizeTokenRouterList(
          raw['output_modalities'],
        );
        const contextLength =
          getCloudflarePositiveInt(raw['context_length']) ??
          getCloudflarePositiveInt(raw['context_window']) ??
          getCloudflarePositiveInt(
            getCloudflareModelProperty(raw, 'context_window'),
          );
        const maxOutputTokens = getCloudflarePositiveInt(
          raw['max_output_tokens'],
        );
        const owner =
          asNonEmptyString(raw['provider']) ?? asNonEmptyString(raw['author']);
        const description = asNonEmptyString(raw['description']);

        models.push({
          id,
          providerId: this.providerId,
          ...(description ? { description } : {}),
          ...(task ? { family: task } : {}),
          ...(contextLength ? { contextLength } : {}),
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
          ...(inputModalities.length ? { inputModalities } : {}),
          ...(outputModalities.length ? { outputModalities } : {}),
          ...(supportedParameters.length ? { supportedParameters } : {}),
          ...(owner ? { ownedBy: owner } : {}),
          capabilities: {
            ...(toolCalling !== undefined ? { toolCalling } : {}),
            ...(reasoning !== undefined ? { reasoning } : {}),
            ...(inputModalities.includes('image') ? { vision: true } : {}),
          },
          status:
            getBooleanProp(raw, 'deprecated') === true
              ? 'deprecated'
              : 'unknown',
          availability: 'live',
          discoveredAt: now,
        });
      }

      const resultInfo = isPlainRecord(payload['result_info'])
        ? payload['result_info']
        : {};
      const totalPages = asPositiveInt(resultInfo['total_pages']);
      const totalCount = asPositiveInt(resultInfo['total_count']);
      const perPage =
        asPositiveInt(resultInfo['per_page']) ?? CLOUDFLARE_MODELS_PER_PAGE;
      const addedOnPage = seenIds.size - pageStartCount;
      const hasNextPage = totalPages
        ? page < totalPages
        : totalCount
          ? page * perPage < totalCount
          : rawModels.length >= CLOUDFLARE_MODELS_PER_PAGE;
      // Guard against stuck/repeating pagination responses that loop without progress.
      if (!hasNextPage || rawModels.length === 0 || addedOnPage === 0) break;
    }

    if (models.length === 0 && malformedCount > 0) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'malformed_model_entry',
        retryable: false,
        message:
          'All ' +
          malformedCount +
          ' Cloudflare Workers AI model entries were malformed.',
      });
    }

    models.sort((a, b) => a.id.localeCompare(b.id));

    return {
      models,
      ...(responseEtag ? { etag: responseEtag } : {}),
      emptyCatalogue: models.length === 0,
      malformedEntriesSkipped: malformedCount,
    };
  }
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
    const url = discoveryModelsUrl(context.baseUrl, context.modelsPath);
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
      const capabilityObject = isPlainRecord(item['capabilities'])
        ? item['capabilities']
        : undefined;
      const supportedParameters = normalizeTokenRouterList(
        item['supported_parameters'] ?? item['supportedParameters'],
      );
      const inputModalities = normalizeTokenRouterList(
        item['input_modalities'] ?? item['inputModalities'],
      );
      const discoveredOutputModalities = normalizeTokenRouterList(
        item['output_modalities'] ?? item['outputModalities'],
      );
      const explicitToolCalling =
        getBooleanProp(item, 'tool_calling') ??
        getBooleanProp(capabilityObject ?? {}, 'tools') ??
        getBooleanProp(capabilityObject ?? {}, 'tool_calling');
      const explicitReasoning =
        getBooleanProp(item, 'reasoning') ??
        getBooleanProp(capabilityObject ?? {}, 'reasoning');
      const explicitVision =
        getBooleanProp(item, 'vision') ??
        getBooleanProp(capabilityObject ?? {}, 'vision');
      const explicitJsonMode = getBooleanProp(capabilityObject ?? {}, 'json');
      const explicitAudio = getBooleanProp(capabilityObject ?? {}, 'audio');
      const streaming =
        getBooleanProp(item, 'streaming') ??
        getBooleanProp(capabilityObject ?? {}, 'streaming');
      const inferredToolCalling =
        rawCapabilities.some((value) =>
          ['tool-calling', 'tool_calling', 'function-calling'].includes(value),
        ) || supportedParameters.includes('tools');
      const inferredReasoning = rawCapabilities.includes('reasoning');
      const inferredVision =
        rawCapabilities.includes('image') ||
        rawCapabilities.includes('vision') ||
        inputModalities.includes('image');
      const toolCalling = explicitToolCalling ?? inferredToolCalling;
      const reasoning = explicitReasoning ?? inferredReasoning;
      const vision = explicitVision ?? inferredVision;
      const modelCapabilities: DiscoveredModelCapabilities = {
        ...(explicitToolCalling !== undefined || inferredToolCalling
          ? { toolCalling }
          : {}),
        ...(streaming !== undefined ? { streaming } : {}),
        ...(explicitReasoning !== undefined || inferredReasoning
          ? { reasoning }
          : {}),
        ...(explicitVision !== undefined || inferredVision ? { vision } : {}),
        ...(explicitJsonMode !== undefined
          ? { jsonMode: explicitJsonMode }
          : {}),
        ...(explicitAudio !== undefined ? { audio: explicitAudio } : {}),
      };
      const pricing = parseGenericModelPricing(item);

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
        ...(pricing ? { pricing } : {}),
        status:
          item['active'] === false || item['deprecated'] === true
            ? 'deprecated'
            : 'unknown',
        availability:
          getBooleanProp(item, 'available') === false ? 'unavailable' : 'live',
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

/**
 * RapidRouter uses the generic OpenAI `/models` envelope and exposes richer
 * catalogue metadata.
 */
export class RapidRouterDiscoveryAdapter extends GenericOpenAIDiscoveryAdapter {
  constructor() {
    super(RAPIDROUTER_PROVIDER_ID);
  }

  override async discover(
    context: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult> {
    if (!context.apiKey.trim()) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'missing_api_key',
        retryable: false,
        message:
          'RapidRouter API key is not configured (set RAPIDROUTER_API_KEY).',
      });
    }
    // RapidRouter's /models endpoint is public; verify the key via /auth/key so
    // an invalid/revoked key is reported as auth_failed instead of connected.
    await probeProviderAuth({
      providerId: this.providerId,
      url: buildProviderEndpointUrl(context.baseUrl, '/auth/key'),
      apiKey: context.apiKey,
      headers: context.headers,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
      fetchImpl: context.fetchImpl,
    });
    return super.discover(context);
  }
}

/**
 * FreeAI discovery. `/models` requires a Bearer token and has no auth-probe
 * endpoint, so a missing key fails before any request. Entries carry
 * `free: true` and a `capabilities` object (`tool_calling`, `reasoning`,
 * `vision`, `streaming`, `structured_output`); absent flags stay unknown.
 * `tool_selection_only` entries require tools with `stream: false`, which
 * M31A cannot honor, so they are excluded rather than listed as broken.
 */
export class FreeAIDiscoveryAdapter implements ProviderDiscoveryAdapter {
  readonly providerId = FREEAI_PROVIDER_ID;

  async discover(
    context: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult> {
    if (!context.apiKey.trim()) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'missing_api_key',
        retryable: false,
        message: 'FreeAI API key is not configured (set FREEAI_API_KEY).',
      });
    }

    const url = discoveryModelsUrl(context.baseUrl, context.modelsPath);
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

      const rawCapabilities = isPlainRecord(item['capabilities'])
        ? item['capabilities']
        : undefined;
      if (getBooleanProp(rawCapabilities ?? {}, 'tool_selection_only')) {
        continue;
      }
      seenIds.add(id);

      const ownedBy = asNonEmptyString(item['owned_by']);
      const description = asNonEmptyString(item['description']);
      const contextLength =
        asPositiveInt(item['context_length']) ??
        asPositiveInt(item['context_window']);
      const maxOutputTokens =
        asPositiveInt(item['max_output_tokens']) ??
        asPositiveInt(item['max_completion_tokens']);
      const toolCalling = getBooleanProp(rawCapabilities ?? {}, 'tool_calling');
      const reasoning = getBooleanProp(rawCapabilities ?? {}, 'reasoning');
      const vision = getBooleanProp(rawCapabilities ?? {}, 'vision');
      const streaming = getBooleanProp(rawCapabilities ?? {}, 'streaming');
      const jsonMode = getBooleanProp(
        rawCapabilities ?? {},
        'structured_output',
      );

      const pricing =
        item['free'] === true
          ? {
              inputPerMillion: 0,
              outputPerMillion: 0,
              currency: 'USD',
              isFree: true,
            }
          : parseGenericModelPricing(item);

      models.push({
        id,
        providerId: this.providerId,
        name: asNonEmptyString(item['name']) ?? id,
        ...(description ? { description } : {}),
        ...(ownedBy ? { ownedBy } : {}),
        ...(contextLength !== undefined ? { contextLength } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        capabilities: {
          ...(toolCalling !== undefined ? { toolCalling } : {}),
          ...(streaming !== undefined ? { streaming } : {}),
          ...(reasoning !== undefined ? { reasoning } : {}),
          ...(vision !== undefined ? { vision } : {}),
          ...(jsonMode !== undefined ? { jsonMode } : {}),
        },
        ...(pricing ? { pricing } : {}),
        status: item['deprecated'] === true ? 'deprecated' : 'unknown',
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

  override async discover(
    context: DiscoveryAdapterContext,
  ): Promise<DiscoveryAdapterResult> {
    if (!context.apiKey.trim()) {
      throw new ProviderDiscoveryError({
        providerId: this.providerId,
        code: 'missing_api_key',
        retryable: false,
        message:
          'TokenRouter API key is not configured (set TOKENROUTER_API_KEY).',
      });
    }
    const result = await super.discover(context);
    if (result.notModified || result.models.length === 0) {
      return result;
    }

    let models = result.models;
    const pricingCatalog = await fetchTokenRouterPricing(context);
    if (pricingCatalog) {
      models = applyTokenRouterPricing(models, pricingCatalog);
    }

    const needsSpecEnrichment = models.some(
      (model) =>
        model.contextLength === undefined ||
        model.maxOutputTokens === undefined ||
        model.capabilities.toolCalling === undefined ||
        model.capabilities.reasoning === undefined ||
        model.capabilities.vision === undefined,
    );
    if (needsSpecEnrichment && models.length > 0) {
      const modelsDevIndex = await fetchModelsDevIndex(context, false);
      if (modelsDevIndex) {
        models = applyModelsDevEnrichment(models, modelsDevIndex, {
          providerId: TOKENROUTER_PROVIDER_ID,
        });
      }
    }

    return {
      ...result,
      models,
      emptyCatalogue: models.length === 0,
    };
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
    case ORCAROUTER_PROVIDER_ID:
      return new OrcaRouterDiscoveryAdapter();
    case RAPIDROUTER_PROVIDER_ID:
      return new RapidRouterDiscoveryAdapter();
    case FREEAI_PROVIDER_ID:
      return new FreeAIDiscoveryAdapter();
    case TOKENROUTER_PROVIDER_ID:
      return new TokenRouterDiscoveryAdapter();
    case CLOUDFLARE_WORKERS_AI_PROVIDER_ID:
      return new CloudflareWorkersAIDiscoveryAdapter();
    default:
      return new GenericOpenAIDiscoveryAdapter(normalized);
  }
}
