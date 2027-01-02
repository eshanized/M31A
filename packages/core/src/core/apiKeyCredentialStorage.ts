import { HybridTokenStorage } from '../mcp/token-storage/hybrid-token-storage.js';
import {
  TokenStorageType,
  type OAuthCredentials,
} from '../mcp/token-storage/types.js';
import { debugLogger } from '../utils/debugLogger.js';
import { createCache } from '../utils/cache.js';
import {
  NVIDIA_NIM_PROVIDER_ID,
  getProviderMetadata,
  normalizeProviderId,
} from '../providers/types.js';

const KEYCHAIN_SERVICE_NAME = 'm31a-api-key';
const DEFAULT_API_KEY_ENTRY = 'default-api-key';
const PROVIDER_KEY_ENTRY_PREFIX = 'provider-api-key:';

let storage: HybridTokenStorage | null = null;

function getStorage(): HybridTokenStorage {
  if (!storage) {
    storage = new HybridTokenStorage(KEYCHAIN_SERVICE_NAME);
  }
  return storage;
}

/**
 * Reports the credential backend selected by the runtime without reading
 * or returning any stored secret.
 */
export async function getApiKeyStorageType(): Promise<
  'keychain' | 'encrypted_file'
> {
  const storageType = await getStorage().getStorageType();
  return storageType === TokenStorageType.KEYCHAIN
    ? 'keychain'
    : 'encrypted_file';
}

// Cache to store the results of loadApiKey / loadProviderApiKey to avoid redundant keychain access.
const apiKeyCache = createCache<string, Promise<string | null>>({
  storage: 'map',
  defaultTtl: 30000, // 30 seconds
});

/**
 * Resets the API key cache. Used exclusively for test isolation.
 * @internal
 */
export function resetApiKeyCacheForTesting() {
  apiKeyCache.clear();
}

/**
 * Returns the credential storage entry key for a provider.
 * NVIDIA NIM keeps using `default-api-key` for backwards compatibility.
 */
export function getProviderCredentialEntryName(providerId: string): string {
  const normalized = normalizeProviderId(providerId);
  if (!normalized || normalized === NVIDIA_NIM_PROVIDER_ID) {
    return DEFAULT_API_KEY_ENTRY;
  }
  return `${PROVIDER_KEY_ENTRY_PREFIX}${normalized}`;
}

/**
 * Redacts a secret/token if present in a string (e.g. error messages or logs).
 */
export function redactSecret(text: string, secret?: string): string {
  let sanitized = text
    .replace(/(Authorization\s*:\s*Bearer\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(
      /((?:x-api-key|api[_-]?key|x-goog-api-key|proxy-authorization)\s*[:=]\s*["']?)[^\s"',;]+/gi,
      '$1[REDACTED]',
    )
    .replace(
      /([?&](?:api[_-]?key|key|token|access_token|secret)=)[^&\s]+/gi,
      '$1[REDACTED]',
    )
    .replace(
      /\b(?:nvapi|sk|pk|xai|gsk|fai|ghp|gho|ghu|ghs|glpat)[-_][A-Za-z0-9_-]{8,}\b/gi,
      '[REDACTED]',
    )
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]');
  if (secret && secret.length >= 4) {
    sanitized = sanitized.split(secret).join('[REDACTED]');
  }
  return sanitized;
}

/**
 * Load cached API key for a specific provider (or NVIDIA NIM by default).
 */
export async function loadProviderApiKey(
  providerId: string = NVIDIA_NIM_PROVIDER_ID,
): Promise<string | null> {
  const entryName = getProviderCredentialEntryName(providerId);
  return apiKeyCache.getOrCreate(entryName, async () => {
    try {
      const credentials = await getStorage().getCredentials(entryName);

      if (credentials?.token?.accessToken) {
        return credentials.token.accessToken;
      }

      return null;
    } catch (error: unknown) {
      // Log other errors without exposing secrets so user can re-enter key.
      debugLogger.error(
        `Failed to load API key for provider "${normalizeProviderId(providerId) || NVIDIA_NIM_PROVIDER_ID}" from storage:`,
        error instanceof Error ? error.message : String(error),
      );
      return null;
    }
  });
}

/**
 * Save API key for a specific provider.
 */
export async function saveProviderApiKey(
  providerId: string,
  apiKey: string | null | undefined,
): Promise<void> {
  const entryName = getProviderCredentialEntryName(providerId);
  apiKeyCache.delete(entryName);
  const trimmed = apiKey?.trim();
  if (!trimmed) {
    try {
      await getStorage().deleteCredentials(entryName);
    } catch (error: unknown) {
      debugLogger.warn(
        `Failed to delete API key for provider "${normalizeProviderId(providerId) || NVIDIA_NIM_PROVIDER_ID}" from storage:`,
        error instanceof Error ? error.message : String(error),
      );
    }
    return;
  }

  // Wrap API key in OAuthCredentials format as required by HybridTokenStorage
  const credentials: OAuthCredentials = {
    serverName: entryName,
    token: {
      accessToken: trimmed,
      tokenType: 'ApiKey',
    },
    updatedAt: Date.now(),
  };

  await getStorage().setCredentials(credentials);
}

/**
 * Clear cached API key for a specific provider.
 */
export async function clearProviderApiKey(
  providerId: string = NVIDIA_NIM_PROVIDER_ID,
): Promise<void> {
  const entryName = getProviderCredentialEntryName(providerId);
  apiKeyCache.delete(entryName);
  try {
    await getStorage().deleteCredentials(entryName);
  } catch (error: unknown) {
    debugLogger.error(
      `Failed to clear API key for provider "${normalizeProviderId(providerId) || NVIDIA_NIM_PROVIDER_ID}" from storage:`,
      error instanceof Error ? error.message : String(error),
    );
  }
}

export type ResolvedApiKeySource =
  'explicit' | 'env' | 'storage' | 'config' | 'none';

export interface ResolveProviderApiKeyOptions {
  explicitApiKey?: string;
  env?: Record<string, string | undefined>;
  providerConfigApiKey?: string;
  skipStorage?: boolean;
}

export interface ResolvedProviderApiKey {
  apiKey: string;
  source: ResolvedApiKeySource;
  envVar?: string;
}

/**
 * Resolves credentials by provider ID with precedence:
 *   1. Explicit API key argument
 *   2. Provider-specific environment variable (e.g. NVIDIA_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, TOKENROUTER_API_KEY)
 *   3. Secure keychain / encrypted storage entry for that provider
 *   4. Custom provider config apiKey
 */
export async function resolveProviderApiKey(
  providerId: string,
  options: ResolveProviderApiKeyOptions = {},
): Promise<ResolvedProviderApiKey> {
  const normalizedId = normalizeProviderId(providerId);
  const metadata = getProviderMetadata(normalizedId);
  const envVar = metadata?.apiKeyEnvVar;
  const env = options.env ?? process.env;

  const explicit = options.explicitApiKey?.trim();
  if (explicit) {
    return { apiKey: explicit, source: 'explicit', envVar };
  }

  if (envVar) {
    const envVal = env[envVar]?.trim();
    if (envVal) {
      return { apiKey: envVal, source: 'env', envVar };
    }
  }

  if (!options.skipStorage) {
    const stored = (await loadProviderApiKey(normalizedId))?.trim();
    if (stored) {
      return { apiKey: stored, source: 'storage', envVar };
    }
  }

  const configKey = options.providerConfigApiKey?.trim();
  if (configKey) {
    return { apiKey: configKey, source: 'config', envVar };
  }

  return { apiKey: '', source: 'none', envVar };
}

/**
 * Load cached NVIDIA NIM API key (legacy wrapper).
 */
export async function loadApiKey(): Promise<string | null> {
  return loadProviderApiKey(NVIDIA_NIM_PROVIDER_ID);
}

/**
 * Save NVIDIA NIM API key (legacy wrapper).
 */
export async function saveApiKey(
  apiKey: string | null | undefined,
): Promise<void> {
  return saveProviderApiKey(NVIDIA_NIM_PROVIDER_ID, apiKey);
}

/**
 * Clear cached NVIDIA NIM API key (legacy wrapper).
 */
export async function clearApiKey(): Promise<void> {
  return clearProviderApiKey(NVIDIA_NIM_PROVIDER_ID);
}
