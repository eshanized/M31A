import { HybridTokenStorage } from '../mcp/token-storage/hybrid-token-storage.js';
import {
  TokenStorageType,
  type OAuthCredentials,
} from '../mcp/token-storage/types.js';
import { debugLogger } from '../utils/debugLogger.js';
import { createCache } from '../utils/cache.js';

const KEYCHAIN_SERVICE_NAME = 'm31a-api-key';
const DEFAULT_API_KEY_ENTRY = 'default-api-key';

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

// Cache to store the results of loadApiKey to avoid redundant keychain access.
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
 * Load cached API key
 */
export async function loadApiKey(): Promise<string | null> {
  return apiKeyCache.getOrCreate(DEFAULT_API_KEY_ENTRY, async () => {
    try {
      const credentials = await getStorage().getCredentials(
        DEFAULT_API_KEY_ENTRY,
      );

      if (credentials?.token?.accessToken) {
        return credentials.token.accessToken;
      }

      return null;
    } catch (error: unknown) {
      // Log other errors but don't crash, just return null so user can re-enter key
      debugLogger.error('Failed to load API key from storage:', error);
      return null;
    }
  });
}

/**
 * Save API key
 */
export async function saveApiKey(
  apiKey: string | null | undefined,
): Promise<void> {
  apiKeyCache.delete(DEFAULT_API_KEY_ENTRY);
  if (!apiKey || apiKey.trim() === '') {
    try {
      await getStorage().deleteCredentials(DEFAULT_API_KEY_ENTRY);
    } catch (error: unknown) {
      // Ignore errors when deleting, as it might not exist
      debugLogger.warn('Failed to delete API key from storage:', error);
    }
    return;
  }

  // Wrap API key in OAuthCredentials format as required by HybridTokenStorage
  const credentials: OAuthCredentials = {
    serverName: DEFAULT_API_KEY_ENTRY,
    token: {
      accessToken: apiKey,
      tokenType: 'ApiKey',
    },
    updatedAt: Date.now(),
  };

  await getStorage().setCredentials(credentials);
}

/**
 * Clear cached API key
 */
export async function clearApiKey(): Promise<void> {
  apiKeyCache.delete(DEFAULT_API_KEY_ENTRY);
  try {
    await getStorage().deleteCredentials(DEFAULT_API_KEY_ENTRY);
  } catch (error: unknown) {
    debugLogger.error('Failed to clear API key from storage:', error);
  }
}
