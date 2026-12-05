import {
  type CountTokensResponse,
  type GenerateContentResponse,
  type GenerateContentParameters,
  type CountTokensParameters,
  type EmbedContentResponse,
  type EmbedContentParameters,
} from '@m31a/genai';
import * as os from 'node:os';
import { isCloudShell } from '../ide/detect-ide.js';
import type { Config } from '../config/config.js';
import { loadApiKey, loadProviderApiKey } from './apiKeyCredentialStorage.js';

import { LoggingContentGenerator } from './loggingContentGenerator.js';
import { FakeContentGenerator } from './fakeContentGenerator.js';
import { parseCustomHeaders } from '../utils/customHeaderUtils.js';
import { determineSurface } from '../utils/surface.js';
import { RecordingContentGenerator } from './recordingContentGenerator.js';
import { getVersion, resolveModel } from '../../index.js';
import type { LlmRole } from '../telemetry/llmRole.js';
import {
  NvidiaNimContentGenerator,
  NVIDIA_NIM_API_KEY_ENV,
  NVIDIA_NIM_BASE_URL_ENV,
  NVIDIA_NIM_DEFAULT_BASE_URL,
  NVIDIA_NIM_DEFAULT_MODEL,
  NVIDIA_NIM_MODEL_ENV,
} from './nvidiaNimContentGenerator.js';
import { createOpenAICompatibleContentGenerator } from '../providers/openaiCompatible.js';
import type { OpenAIChatProviderBehavior } from '../providers/openaiChatGenerator.js';
import { createProviderRegistry } from '../providers/registry.js';
import {
  NVIDIA_NIM_PROVIDER_ID,
  getProviderMetadata,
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

  // Support an ad-hoc provider supplied directly via explicit arguments.
  if (
    explicitProviderId &&
    explicitProviderId !== NVIDIA_NIM_PROVIDER_ID &&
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
    const meta = getProviderMetadata(resolution.provider.id);
    const envKey = meta?.apiKeyEnvVar ? getEnv(meta.apiKeyEnvVar) : undefined;
    const storedKey =
      !apiKey && !envKey && typeof loadProviderApiKey === 'function'
        ? await loadProviderApiKey(resolution.provider.id)
        : null;
    contentGeneratorConfig.apiKey =
      apiKey || envKey || storedKey || resolution.provider.apiKey || '';
    contentGeneratorConfig.baseUrl = baseUrl || resolution.provider.baseUrl;
    return contentGeneratorConfig;
  }

  // NIM (the default): API key from an explicit argument, the environment, or
  // the local keychain.
  if (authType === AuthType.USE_NVIDIA_NIM) {
    contentGeneratorConfig.apiKey =
      apiKey || getEnv(NVIDIA_NIM_API_KEY_ENV) || (await loadApiKey()) || '';
    contentGeneratorConfig.baseUrl =
      baseUrl || getEnv(NVIDIA_NIM_BASE_URL_ENV) || NVIDIA_NIM_DEFAULT_BASE_URL;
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
    const rawTargetModel = config.model?.trim() || gcConfig.getModel();
    const model = resolveModel(rawTargetModel, gcConfig);
    const customHeadersEnv = process.env['M31A_CUSTOM_HEADERS'] || undefined;
    const clientName = gcConfig.getClientName();
    const surface = determineSurface();

    let userAgent: string;
    if (clientName === 'acp-vscode' || surface === 'vscode') {
      const osTypeMap: Record<string, string> = {
        darwin: 'macOS',
        win32: 'Windows',
        linux: 'Linux',
      };
      const osType = osTypeMap[process.platform] || process.platform;
      const osVersion = os.release();
      const arch = process.arch;

      const vscodeVersion = process.env['TERM_PROGRAM_VERSION'] || 'unknown';
      let hostPath = `VSCode/${vscodeVersion}`;
      if (isCloudShell()) {
        const cloudShellVersion =
          process.env['CLOUD_SHELL_VERSION'] || 'unknown';
        hostPath += ` > CloudShell/${cloudShellVersion}`;
      }

      userAgent = `CloudCodeVSCode/${version} (aidev_client; os_type=${osType}; os_version=${osVersion}; arch=${arch}; host_path=${hostPath}; proxy_client=m31a)`;
    } else {
      const userAgentPrefix = clientName ? `M31A-${clientName}` : 'M31A';
      userAgent = `${userAgentPrefix}/${version}/${model} (${process.platform}; ${process.arch}; ${surface})`;
    }

    const customHeadersMap = parseCustomHeaders(customHeadersEnv);
    const baseHeaders: Record<string, string> = {
      'User-Agent': userAgent,
      ...customHeadersMap,
    };

    const registry = createProviderRegistry({
      providers: gcConfig.getProviders?.(),
      env: { ...process.env, ...(gcConfig.env ?? {}) },
    });
    const resolution = registry.resolve({
      explicitProviderId: config.provider ?? gcConfig.getProvider?.(),
      savedProvider: config.providerConfig ?? gcConfig.getProviderConfig?.(),
    });

    if (resolution.provider.id !== NVIDIA_NIM_PROVIDER_ID) {
      const targetBaseUrl = config.baseUrl || resolution.provider.baseUrl;
      validateBaseUrl(targetBaseUrl);
      const providerHeaders: Record<string, string> = {
        ...baseHeaders,
        ...(resolution.provider.headers ?? {}),
        ...(config.customHeaders ?? {}),
      };
      delete providerHeaders['x-goog-api-key'];
      const effectiveModel =
        config.model?.trim() ||
        resolution.provider.model?.trim() ||
        gcConfig.getModel?.()?.trim() ||
        '';
      const generator = createOpenAICompatibleContentGenerator({
        ...resolution.provider,
        apiKey: config.apiKey || resolution.provider.apiKey,
        baseUrl: targetBaseUrl,
        model: effectiveModel,
        headers: providerHeaders,
        proxy: config.proxy,
        fetchImpl: config.fetchImpl,
        modelCapabilities: config.modelCapabilities,
      });
      return new LoggingContentGenerator(generator, gcConfig);
    }

    // M31A default: NVIDIA NIM (OpenAI-compatible).
    if (config.authType === AuthType.USE_NVIDIA_NIM) {
      const resolvedBaseUrl =
        config.baseUrl ||
        process.env[NVIDIA_NIM_BASE_URL_ENV] ||
        NVIDIA_NIM_DEFAULT_BASE_URL;
      validateBaseUrl(resolvedBaseUrl);
      const nimCustomHeaders: Record<string, string> = {
        ...baseHeaders,
        ...(config.customHeaders ?? {}),
      };
      delete nimCustomHeaders['x-goog-api-key'];
      const configuredModel = rawTargetModel.trim();
      const isVirtualAlias =
        !configuredModel ||
        configuredModel === 'auto' ||
        configuredModel === 'pro' ||
        configuredModel === 'flash' ||
        configuredModel === 'flash-lite';
      const nim = new NvidiaNimContentGenerator({
        apiKey: config.apiKey ?? process.env[NVIDIA_NIM_API_KEY_ENV] ?? '',
        baseUrl: resolvedBaseUrl,
        model:
          process.env[NVIDIA_NIM_MODEL_ENV] ||
          (isVirtualAlias ? NVIDIA_NIM_DEFAULT_MODEL : configuredModel),
        customHeaders: nimCustomHeaders,
        proxy: config.proxy,
        fetchImpl: config.fetchImpl,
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
