import {
  AuthType,
  NVIDIA_NIM_PROVIDER_ID,
  getProviderMetadata,
  loadApiKey,
  loadProviderApiKey,
  normalizeProviderId,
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

export async function validateAuthMethod(
  authMethod: string,
): Promise<string | null> {
  loadEnvironment(loadSettings().merged, process.cwd());

  if (authMethod === AuthType.USE_NVIDIA_NIM) {
    const key = process.env['NVIDIA_API_KEY'] || (await loadApiKey());
    if (!key) {
      return (
        'When using NVIDIA NIM, you must specify the NVIDIA_API_KEY environment variable.\n' +
        'Update your environment and try again (no reload needed if using .env)!'
      );
    }
    return null;
  }

  return 'Invalid auth method selected. M31A uses NVIDIA NIM only (NVIDIA_API_KEY).';
}
