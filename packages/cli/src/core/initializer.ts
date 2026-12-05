import {
  AuthType,
  loadApiKey,
  loadProviderApiKey,
  getProviderMetadata,
  NVIDIA_NIM_PROVIDER_ID,
  type Config,
  StartSessionEvent,
  logCliConfiguration,
  startupProfiler,
} from '@m31a/core';
import { type LoadedSettings } from '../config/settings.js';
import { performInitialAuth } from './auth.js';
import { validateTheme } from './theme.js';

export interface InitializationResult {
  authError: string | null;
  themeError: string | null;
  shouldOpenAuthDialog: boolean;
  m31aMdFileCount: number;
}

/**
 * Checks if the active provider has valid credentials configured.
 * Uses the same precedence as validateProviderAuth: env var, secure storage, provider config.
 */
async function hasValidProviderCredentials(config: Config): Promise<boolean> {
  const activeProvider = config.getActiveProvider?.() ?? NVIDIA_NIM_PROVIDER_ID;
  const meta = getProviderMetadata(activeProvider);
  if (meta && !meta.requiresApiKey) {
    return true;
  }

  const envVar = meta?.apiKeyEnvVar;
  const envKey = envVar ? process.env[envVar]?.trim() : undefined;
  if (envKey) {
    return true;
  }

  const storedKey =
    activeProvider === NVIDIA_NIM_PROVIDER_ID
      ? await loadApiKey()
      : await loadProviderApiKey(activeProvider);
  if (storedKey?.trim()) {
    return true;
  }

  const providerConfigKey = config.getProviderConfig?.()?.apiKey?.trim();
  if (providerConfigKey) {
    return true;
  }

  return false;
}

/**
 * Orchestrates the application's startup initialization.
 * This runs BEFORE the React UI is rendered.
 * @param config The application config.
 * @param settings The loaded application settings.
 * @returns The results of the initialization.
 */
export async function initializeApp(
  config: Config,
  settings: LoadedSettings,
): Promise<InitializationResult> {
  const authHandle = startupProfiler.start('authenticate');
  const configuredAuthType = settings.merged.security.auth.selectedType;
  const hasApiKey = await hasValidProviderCredentials(config);
  const authTypeToUse =
    configuredAuthType || (hasApiKey ? AuthType.USE_NVIDIA_NIM : undefined);
  const { authError } = await performInitialAuth(config, authTypeToUse);
  authHandle?.end();
  const themeError = validateTheme(settings);

  const shouldOpenAuthDialog = !!authError;

  logCliConfiguration(
    config,
    new StartSessionEvent(config, config.getToolRegistry()),
  );

  return {
    authError,
    themeError,
    shouldOpenAuthDialog,
    m31aMdFileCount: config.getM31aMdFileCount(),
  };
}
