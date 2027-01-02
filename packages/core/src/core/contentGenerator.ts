import {
  type CountTokensResponse,
  type GenerateContentResponse,
  type GenerateContentParameters,
  type CountTokensParameters,
  type EmbedContentResponse,
  type EmbedContentParameters,
} from '@m31a/genai';
import type { Config } from '../config/config.js';
import { loadApiKey, loadProviderApiKey } from './apiKeyCredentialStorage.js';

import { LoggingContentGenerator } from './loggingContentGenerator.js';
import { FakeContentGenerator } from './fakeContentGenerator.js';
import { parseCustomHeaders } from '../utils/customHeaderUtils.js';
import { determineSurface } from '../utils/surface.js';
import { RecordingContentGenerator } from './recordingContentGenerator.js';
import { getVersion } from '../../index.js';
import {
  getBuiltInProviderDefaultModelId,
  resolveModelForProvider,
} from '../providers/modelResolution.js';
import type { LlmRole } from '../telemetry/llmRole.js';
import {
  NvidiaNimContentGenerator,
  NVIDIA_NIM_API_KEY_ENV,
  NVIDIA_NIM_BASE_URL_ENV,
  NVIDIA_NIM_DEFAULT_BASE_URL,
} from './nvidiaNimContentGenerator.js';
import { createOpenAICompatibleContentGenerator } from '../providers/openaiCompatible.js';
import type { OpenAIChatProviderBehavior } from '../providers/openaiChatGenerator.js';
import { createProviderRegistry } from '../providers/registry.js';
import {
  NVIDIA_NIM_PROVIDER_ID,
  deleteHeaderCaseInsensitive,
  getProviderMetadata,
  isValidCloudflareAccountId,
  mergeHeadersCaseInsensitive,
  normalizeProviderId,
  type ProviderConfigInput,
} from '../providers/types.js';

/**
 * Interface abstracting the core functionalities for generating content and counting tokens.
 */
export interface ContentGenerator {
  generateContent(
    request: GenerateContentParameters,
    userPromptId: string,
    role: LlmRole,
  ): Promise<GenerateContentResponse>;

  generateContentStream(
    request: GenerateContentParameters,
    userPromptId: string,
    role: LlmRole,
  ): Promise<AsyncGenerator<GenerateContentResponse>>;

  countTokens(request: CountTokensParameters): Promise<CountTokensResponse>;

  embedContent(request: EmbedContentParameters): Promise<EmbedContentResponse>;
}

export enum AuthType {
  /**
   * Bearer API-key authentication. NVIDIA NIM is the default provider
   * (key from `NVIDIA_API_KEY`), and additional built-in/custom providers
   * registered in the provider registry use provider-scoped credentials.
   */
  USE_NVIDIA_NIM = 'nvidia-nim',
}

/**
 * Detects the best authentication type based on environment variables.
 */
export function getAuthTypeFromEnv(): AuthType | undefined {
  if (process.env[NVIDIA_NIM_API_KEY_ENV]) {
    return AuthType.USE_NVIDIA_NIM;
  }
  return undefined;
}

export type ContentGeneratorConfig = {
  apiKey?: string;
  authType?: AuthType;
  proxy?: string;
  baseUrl?: string;
  customHeaders?: Record<string, string>;
  /** Selected provider id. Defaults to `nvidia-nim`. */
  provider?: string;
  /** Resolved/saved provider definition used for non-NIM providers. */
  providerConfig?: ProviderConfigInput;
  /** Target model ID when creating/switching generators explicitly. */
  model?: string;
  /** Optional capability hints from the discovered catalogue. */
  modelCapabilities?: OpenAIChatProviderBehavior['modelCapabilities'];
  /** Optional fetch implementation override (e.g. for testing). */
  fetchImpl?: typeof fetch;
};

function validateBaseUrl(baseUrl: string): void {
  try {
    new URL(baseUrl);
  } catch {
    throw new Error(`Invalid custom base URL: ${baseUrl}`);
  }
}

export async function createContentGeneratorConfig(
  config: Config,
  authType: AuthType | undefined,
  apiKey?: string,
  baseUrl?: string,
  customHeaders?: Record<string, string>,
  providerId?: string,
  modelId?: string,
): Promise<ContentGeneratorConfig> {
  const contentGeneratorConfig: ContentGeneratorConfig = {
    authType,
    proxy: config?.getProxy(),
    baseUrl,
    customHeaders,
    ...(modelId ? { model: modelId } : {}),
  };

  const getEnv = (key: string) => {
    if (config?.env && config.env[key] !== undefined) {
      return config.env[key];
    }
    return process.env[key];
  };

  const env = { ...process.env, ...(config?.env ?? {}) };
  const registry = createProviderRegistry({
    providers: config?.getProviders?.(),
    env,
  });
  const explicitProviderId = providerId ?? config?.getProvider?.();

  const normalizedExplicitProviderId = explicitProviderId
    ? normalizeProviderId(explicitProviderId)
    : undefined;

  // Support an ad-hoc provider supplied directly via explicit arguments.
  if (
    explicitProviderId &&
    normalizedExplicitProviderId !== NVIDIA_NIM_PROVIDER_ID &&
    !registry.getProvider(explicitProviderId) &&
    baseUrl
  ) {
    registry.registerProvider({
      id: explicitProviderId,
      baseUrl,
      apiKey,
      model: modelId ?? config?.getModel?.(),
      ...(customHeaders ? { headers: customHeaders } : {}),
    });
  }

  const resolution = registry.resolve({
    explicitProviderId,
    savedProvider: config?.getProviderConfig?.(),
  });
  contentGeneratorConfig.provider = resolution.provider.id;
  contentGeneratorConfig.providerConfig = resolution.provider;

  // Built-in non-NIM and custom OpenAI-compatible providers carry their own
  // connection details and provider-scoped credentials.
  if (resolution.provider.id !== NVIDIA_NIM_PROVIDER_ID) {
    const resolvedBaseUrl = baseUrl || resolution.provider.baseUrl;
    const meta = getProviderMetadata(resolution.provider.id);
    if (meta?.accountIdEnvVar) {
      const accountId = getEnv(meta.accountIdEnvVar)?.trim() ?? '';
      const urlAccountMatch = resolvedBaseUrl?.match(
        /\/client\/v4\/accounts\/([^/]+)\/ai\/v1\/?$/i,
      );
      const hasValidUrlAccountId =
        Boolean(urlAccountMatch?.[1]) &&
        isValidCloudflareAccountId(urlAccountMatch![1]);
      if (!isValidCloudflareAccountId(accountId) && !hasValidUrlAccountId) {
        throw new Error(
          accountId
            ? `${meta.displayName} requires a 32-character hexadecimal ${meta.accountIdEnvVar}.`
            : `${meta.displayName} requires the ${meta.accountIdEnvVar} environment variable.`,
        );
      }
    }
    const envKey = meta?.apiKeyEnvVar ? getEnv(meta.apiKeyEnvVar) : undefined;
    const storedKey =
      !apiKey && !envKey && typeof loadProviderApiKey === 'function'
        ? await loadProviderApiKey(resolution.provider.id)
        : null;
    contentGeneratorConfig.apiKey =
      apiKey || envKey || storedKey || resolution.provider.apiKey || '';
    contentGeneratorConfig.baseUrl = resolvedBaseUrl;
    return contentGeneratorConfig;
  }

  // NIM (the default): API key from an explicit argument, the environment,
  // the local keychain, or a saved `providers['nvidia-nim']` definition.
  if (authType === AuthType.USE_NVIDIA_NIM) {
    contentGeneratorConfig.apiKey =
      apiKey ||
      getEnv(NVIDIA_NIM_API_KEY_ENV) ||
      (await loadApiKey()) ||
      resolution.provider.apiKey ||
      '';
    contentGeneratorConfig.baseUrl =
      baseUrl ||
      getEnv(NVIDIA_NIM_BASE_URL_ENV) ||
      resolution.provider.baseUrl ||
      NVIDIA_NIM_DEFAULT_BASE_URL;
    return contentGeneratorConfig;
  }

  return contentGeneratorConfig;
}

export async function createContentGenerator(
  config: ContentGeneratorConfig,
  gcConfig: Config,
  _sessionId?: string,
): Promise<ContentGenerator> {
  const generator = await (async () => {
    if (gcConfig.fakeResponsesNonStrict) {
      const fakeGenerator = await FakeContentGenerator.fromFile(
        gcConfig.fakeResponsesNonStrict,
        { nonStrict: true },
      );
      return new LoggingContentGenerator(fakeGenerator, gcConfig);
    }
    if (gcConfig.fakeResponses) {
      const fakeGenerator = await FakeContentGenerator.fromFile(
        gcConfig.fakeResponses,
      );
      return new LoggingContentGenerator(fakeGenerator, gcConfig);
    }
    const version = await getVersion();
    const mergedEnv = { ...process.env, ...(gcConfig.env ?? {}) };
    const customHeadersEnv = mergedEnv['M31A_CUSTOM_HEADERS'] || undefined;
    const clientName = gcConfig.getClientName();
    const surface = determineSurface();

    const registry = createProviderRegistry({
      providers: gcConfig.getProviders?.(),
      env: mergedEnv,
    });
    const resolution = registry.resolve({
      explicitProviderId: config.provider ?? gcConfig.getProvider?.(),
      savedProvider: config.providerConfig ?? gcConfig.getProviderConfig?.(),
    });

    // Provider-aware model resolution (shared by every provider): explicit
    // generator model > provider-qualified saved selection > registry-resolved
    // provider model (provider env/defaults) > configured active model >
    // built-in provider default. The ambient active model is only trusted via
    // the provider-qualified selection or as a later fallback, so switching
    // providers never leaks the previous provider's model. Non-NIM providers
    // without any configured model fail explicitly here instead of silently
    // falling back to the NIM default model.
    const activeSelection =
      typeof gcConfig.getModelSelection === 'function'
        ? gcConfig.getModelSelection()
        : undefined;
    const hasActiveProviderInfo =
      typeof gcConfig.getActiveProvider === 'function' ||
      typeof gcConfig.getModelSelection === 'function';
    const activeProviderId = hasActiveProviderInfo
      ? normalizeProviderId(
          gcConfig.getActiveProvider?.() ?? activeSelection?.providerId ?? '',
        )
      : '';
    const activeModelMatchesProvider =
      !hasActiveProviderInfo || activeProviderId === resolution.provider.id;
    // A registry model that is merely the built-in default (default source)
    // must not outrank an explicitly configured active model; env/saved
    // registry models keep their legacy priority over the active model.
    const builtInDefault = getBuiltInProviderDefaultModelId(
      resolution.provider.id,
    );
    const registryModelIsBuiltInDefault =
      resolution.source === 'default' &&
      builtInDefault !== undefined &&
      resolution.provider.model?.trim() === builtInDefault;
    const effectiveSelection = resolveModelForProvider(
      config.model?.trim() || undefined,
      {
        providerId: resolution.provider.id,
        providerConfig: registryModelIsBuiltInDefault
          ? { ...resolution.provider, model: '' }
          : resolution.provider,
        savedSelection:
          activeSelection &&
          normalizeProviderId(activeSelection.providerId) ===
            resolution.provider.id
            ? activeSelection
            : undefined,
        activeModel: activeModelMatchesProvider
          ? gcConfig.getModel?.()
          : undefined,
      },
    );
    const model = effectiveSelection.modelId;

    const userAgentPrefix = clientName ? `M31A-${clientName}` : 'M31A';
    const userAgent = `${userAgentPrefix}/${version}/${model} (${process.platform}; ${process.arch}; ${surface})`;

    const customHeadersMap = parseCustomHeaders(customHeadersEnv);
    const baseHeaders: Record<string, string> = {
      'User-Agent': userAgent,
      ...customHeadersMap,
    };

    if (resolution.provider.id !== NVIDIA_NIM_PROVIDER_ID) {
      const targetBaseUrl = config.baseUrl || resolution.provider.baseUrl;
      validateBaseUrl(targetBaseUrl);
      const providerHeaders = mergeHeadersCaseInsensitive(
        baseHeaders,
        resolution.provider.headers,
        config.customHeaders,
      );
      deleteHeaderCaseInsensitive(providerHeaders, 'x-goog-api-key');
      const generator = createOpenAICompatibleContentGenerator({
        ...resolution.provider,
        apiKey: config.apiKey || resolution.provider.apiKey,
        baseUrl: targetBaseUrl,
        model,
        headers: providerHeaders,
        proxy: config.proxy,
        fetchImpl: config.fetchImpl,
        modelCapabilities: config.modelCapabilities,
      });
      return new LoggingContentGenerator(generator, gcConfig);
    }

    // M31A default: NVIDIA NIM (OpenAI-compatible).
    if (config.authType === AuthType.USE_NVIDIA_NIM) {
      const resolvedBaseUrl = config.baseUrl || resolution.provider.baseUrl;
      validateBaseUrl(resolvedBaseUrl);
      const nimCustomHeaders = mergeHeadersCaseInsensitive(
        baseHeaders,
        resolution.provider.headers,
        config.customHeaders,
      );
      deleteHeaderCaseInsensitive(nimCustomHeaders, 'x-goog-api-key');
      const nim = new NvidiaNimContentGenerator({
        apiKey:
          config.apiKey ??
          resolution.provider.apiKey ??
          mergedEnv[NVIDIA_NIM_API_KEY_ENV] ??
          '',
        baseUrl: resolvedBaseUrl,
        model,
        customHeaders: nimCustomHeaders,
        proxy: config.proxy,
        fetchImpl: config.fetchImpl,
        ...(resolution.provider.compatibility
          ? { compatibility: resolution.provider.compatibility }
          : {}),
        ...(config.modelCapabilities
          ? { behavior: { modelCapabilities: config.modelCapabilities } }
          : {}),
      });
      return new LoggingContentGenerator(nim, gcConfig);
    }

    throw new Error(
      `Error creating contentGenerator: Unsupported authType: ${config.authType} (no provider resolved)`,
    );
  })();

  if (gcConfig.recordResponses) {
    return new RecordingContentGenerator(generator, gcConfig.recordResponses);
  }

  return generator;
}
