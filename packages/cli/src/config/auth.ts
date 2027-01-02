import {
  AuthType,
  NVIDIA_NIM_PROVIDER_ID,
  getProviderMetadata,
  isValidCloudflareAccountId,
  loadApiKey,
  loadProviderApiKey,
  normalizeProviderId,
  type Config,
} from '@m31a/core';
import { loadEnvironment, loadSettings } from './settings.js';

export async function validateProviderAuth(
  providerId: string,
  providerConfigApiKey?: string,
): Promise<string | null> {
  loadEnvironment(loadSettings().merged, process.cwd());
  const normalized = normalizeProviderId(providerId) || NVIDIA_NIM_PROVIDER_ID;
  const meta = getProviderMetadata(normalized);
  if (meta && !meta.requiresApiKey) {
    return null;
  }

  if (meta?.accountIdEnvVar) {
    const accountId = process.env[meta.accountIdEnvVar]?.trim() ?? '';
    if (!isValidCloudflareAccountId(accountId)) {
      return accountId
        ? `When using ${meta.displayName}, ${meta.accountIdEnvVar} must be a 32-character hexadecimal Cloudflare Account ID.`
        : `When using ${meta.displayName}, you must specify the ${meta.accountIdEnvVar} environment variable.`;
    }
  }

  const envVar = meta?.apiKeyEnvVar;
  const envKey = envVar ? process.env[envVar]?.trim() : undefined;
  const storedKey =
    normalized === NVIDIA_NIM_PROVIDER_ID
      ? await loadApiKey()
      : await loadProviderApiKey(normalized);
  const key = envKey || storedKey || providerConfigApiKey?.trim();

  if (!key) {
    const label = meta?.displayName ?? normalized;
    const hint = envVar
      ? `specify the ${envVar} environment variable or configure it via /auth or /model`
      : 'configure an API key';
    return `When using ${label}, you must ${hint}.`;
  }
  return null;
}

/**
 * Validates credentials for the active provider using the Config object.
 * Falls back to AuthType-based validation for backward compatibility with external auth.
 */
export async function validateAuthMethod(
  authMethod: string,
  config?: Config,
): Promise<string | null> {
  const settings = loadSettings();
  loadEnvironment(settings.merged, process.cwd());

  // If a Config object is provided, use the active provider for validation
  if (config) {
    const activeProvider = config.getActiveProvider?.();
    if (activeProvider) {
      return validateProviderAuth(
        activeProvider,
        config.getProviderConfig?.()?.apiKey,
      );
    }
    // If no active provider, fall through to legacy validation
  }

  // Legacy path for external auth or when config is not available
  if (authMethod === AuthType.USE_NVIDIA_NIM) {
    const key = process.env['NVIDIA_API_KEY'] || (await loadApiKey());
    if (!key) {
      return (
        'When using NVIDIA NIM, you must specify the NVIDIA_API_KEY environment variable.\\n' +
        'Update your environment and try again (no reload needed if using .env)!'
      );
    }
    return null;
  }

  if (settings.merged.security.auth.useExternal) {
    return null;
  }

  return 'Invalid auth method selected. M31A supports NVIDIA NIM, Groq, OpenRouter, TokenRouter, OrcaRouter, RapidRouter, Cloudflare Workers AI, and FreeAI. Configure the appropriate API key for your selected provider.';
}
