import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  loadApiKey,
  saveApiKey,
  clearApiKey,
  loadProviderApiKey,
  saveProviderApiKey,
  clearProviderApiKey,
  resolveProviderApiKey,
  redactSecret,
  getProviderCredentialEntryName,
  getApiKeyStorageType,
  resetApiKeyCacheForTesting,
} from './apiKeyCredentialStorage.js';
import {
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
} from '../providers/types.js';

const getCredentialsMock = vi.hoisted(() => vi.fn());
const setCredentialsMock = vi.hoisted(() => vi.fn());
const deleteCredentialsMock = vi.hoisted(() => vi.fn());

vi.mock('../mcp/token-storage/hybrid-token-storage.js', () => ({
  HybridTokenStorage: vi.fn().mockImplementation(() => ({
    getCredentials: getCredentialsMock,
    setCredentials: setCredentialsMock,
    deleteCredentials: deleteCredentialsMock,
    getStorageType: vi.fn().mockResolvedValue('keychain'),
  })),
}));

describe('ApiKeyCredentialStorage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetApiKeyCacheForTesting();
  });

  it('reports the selected credential storage backend without reading a secret', async () => {
    await expect(getApiKeyStorageType()).resolves.toBe('keychain');
    expect(getCredentialsMock).not.toHaveBeenCalled();
  });

  it('should load an API key and cache it', async () => {
    getCredentialsMock.mockResolvedValue({
      serverName: 'default-api-key',
      token: {
        accessToken: 'test-key',
        tokenType: 'ApiKey',
      },
      updatedAt: Date.now(),
    });

    const apiKey1 = await loadApiKey();
    expect(apiKey1).toBe('test-key');
    expect(getCredentialsMock).toHaveBeenCalledTimes(1);

    const apiKey2 = await loadApiKey();
    expect(apiKey2).toBe('test-key');
    expect(getCredentialsMock).toHaveBeenCalledTimes(1); // Should be cached
  });

  it('should return null if no API key is stored and cache it', async () => {
    getCredentialsMock.mockResolvedValue(null);
    const apiKey1 = await loadApiKey();
    expect(apiKey1).toBeNull();
    expect(getCredentialsMock).toHaveBeenCalledTimes(1);

    const apiKey2 = await loadApiKey();
    expect(apiKey2).toBeNull();
    expect(getCredentialsMock).toHaveBeenCalledTimes(1); // Should be cached
  });

  it('should save an API key and clear cache', async () => {
    getCredentialsMock.mockResolvedValue({
      serverName: 'default-api-key',
      token: {
        accessToken: 'old-key',
        tokenType: 'ApiKey',
      },
      updatedAt: Date.now(),
    });

    await loadApiKey();
    expect(getCredentialsMock).toHaveBeenCalledTimes(1);

    await saveApiKey('new-key');
    expect(setCredentialsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: 'default-api-key',
        token: expect.objectContaining({
          accessToken: 'new-key',
          tokenType: 'ApiKey',
        }),
      }),
    );

    getCredentialsMock.mockResolvedValue({
      serverName: 'default-api-key',
      token: {
        accessToken: 'new-key',
        tokenType: 'ApiKey',
      },
      updatedAt: Date.now(),
    });

    await loadApiKey();
    expect(getCredentialsMock).toHaveBeenCalledTimes(2); // Should have fetched again
  });

  it('should clear an API key and clear cache', async () => {
    getCredentialsMock.mockResolvedValue({
      serverName: 'default-api-key',
      token: {
        accessToken: 'old-key',
        tokenType: 'ApiKey',
      },
      updatedAt: Date.now(),
    });

    await loadApiKey();
    expect(getCredentialsMock).toHaveBeenCalledTimes(1);

    await clearApiKey();
    expect(deleteCredentialsMock).toHaveBeenCalledWith('default-api-key');

    getCredentialsMock.mockResolvedValue(null);
    await loadApiKey();
    expect(getCredentialsMock).toHaveBeenCalledTimes(2); // Should have fetched again
  });

  it('should clear an API key and cache when saving empty key', async () => {
    await saveApiKey('');
    expect(deleteCredentialsMock).toHaveBeenCalledWith('default-api-key');
    expect(setCredentialsMock).not.toHaveBeenCalled();
  });

  it('should clear an API key and cache when saving null key', async () => {
    await saveApiKey(null);
    expect(deleteCredentialsMock).toHaveBeenCalledWith('default-api-key');
    expect(setCredentialsMock).not.toHaveBeenCalled();
  });

  it('should not throw when clearing an API key fails during saveApiKey', async () => {
    deleteCredentialsMock.mockRejectedValueOnce(new Error('Failed to delete'));
    await expect(saveApiKey('')).resolves.not.toThrow();
    expect(deleteCredentialsMock).toHaveBeenCalledWith('default-api-key');
  });

  it('should not throw when clearing an API key fails during clearApiKey', async () => {
    deleteCredentialsMock.mockRejectedValueOnce(new Error('Failed to delete'));
    await expect(clearApiKey()).resolves.not.toThrow();
    expect(deleteCredentialsMock).toHaveBeenCalledWith('default-api-key');
  });

  it('stores and resolves provider-scoped credentials with env precedence and redaction', async () => {
    expect(getProviderCredentialEntryName(NVIDIA_NIM_PROVIDER_ID)).toBe(
      'default-api-key',
    );
    expect(getProviderCredentialEntryName(GROQ_PROVIDER_ID)).toBe(
      'provider-api-key:groq',
    );
    expect(getProviderCredentialEntryName(OPENROUTER_PROVIDER_ID)).toBe(
      'provider-api-key:openrouter',
    );
    expect(getProviderCredentialEntryName(TOKENROUTER_PROVIDER_ID)).toBe(
      'provider-api-key:tokenrouter',
    );
    expect(getProviderCredentialEntryName(ORCAROUTER_PROVIDER_ID)).toBe(
      'provider-api-key:orcarouter',
    );
    expect(
      await resolveProviderApiKey(TOKENROUTER_PROVIDER_ID, {
        env: { TOKENROUTER_API_KEY: 'tr-env-key' },
      }),
    ).toEqual({
      apiKey: 'tr-env-key',
      source: 'env',
      envVar: 'TOKENROUTER_API_KEY',
    });
    expect(
      await resolveProviderApiKey(ORCAROUTER_PROVIDER_ID, {
        env: {
          ORCAROUTER_API_KEY: 'sk-orca-env-key',
          NVIDIA_API_KEY: 'nvapi-env',
        },
      }),
    ).toEqual({
      apiKey: 'sk-orca-env-key',
      source: 'env',
      envVar: 'ORCAROUTER_API_KEY',
    });

    await saveProviderApiKey(GROQ_PROVIDER_ID, 'gsk-stored-key');
    expect(setCredentialsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: 'provider-api-key:groq',
        token: expect.objectContaining({
          accessToken: 'gsk-stored-key',
        }),
      }),
    );

    getCredentialsMock.mockResolvedValueOnce({
      serverName: 'provider-api-key:groq',
      token: { accessToken: 'gsk-stored-key', tokenType: 'ApiKey' },
      updatedAt: Date.now(),
    });
    expect(await loadProviderApiKey(GROQ_PROVIDER_ID)).toBe('gsk-stored-key');

    await saveProviderApiKey(TOKENROUTER_PROVIDER_ID, 'tr-stored-key');
    expect(setCredentialsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: 'provider-api-key:tokenrouter',
        token: expect.objectContaining({ accessToken: 'tr-stored-key' }),
      }),
    );
    getCredentialsMock.mockResolvedValueOnce({
      serverName: 'provider-api-key:tokenrouter',
      token: { accessToken: 'tr-stored-key', tokenType: 'ApiKey' },
      updatedAt: Date.now(),
    });
    expect(await loadProviderApiKey(TOKENROUTER_PROVIDER_ID)).toBe(
      'tr-stored-key',
    );

    await saveProviderApiKey(ORCAROUTER_PROVIDER_ID, 'sk-orca-stored-key');
    expect(setCredentialsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverName: 'provider-api-key:orcarouter',
        token: expect.objectContaining({ accessToken: 'sk-orca-stored-key' }),
      }),
    );
    getCredentialsMock.mockResolvedValueOnce({
      serverName: 'provider-api-key:orcarouter',
      token: { accessToken: 'sk-orca-stored-key', tokenType: 'ApiKey' },
      updatedAt: Date.now(),
    });
    expect(await loadProviderApiKey(ORCAROUTER_PROVIDER_ID)).toBe(
      'sk-orca-stored-key',
    );

    // Env variable takes precedence over stored credential
    getCredentialsMock.mockResolvedValueOnce({
      serverName: 'provider-api-key:openrouter',
      token: { accessToken: 'sk-or-stored', tokenType: 'ApiKey' },
      updatedAt: Date.now(),
    });
    const envWins = await resolveProviderApiKey(OPENROUTER_PROVIDER_ID, {
      env: { OPENROUTER_API_KEY: 'sk-or-env' },
    });
    expect(envWins).toEqual({
      apiKey: 'sk-or-env',
      source: 'env',
      envVar: 'OPENROUTER_API_KEY',
    });

    // Storage fallback when env is absent
    const storageFallback = await resolveProviderApiKey(
      OPENROUTER_PROVIDER_ID,
      { env: {} },
    );
    expect(storageFallback).toEqual({
      apiKey: 'sk-or-stored',
      source: 'storage',
      envVar: 'OPENROUTER_API_KEY',
    });

    await clearProviderApiKey(GROQ_PROVIDER_ID);
    expect(deleteCredentialsMock).toHaveBeenCalledWith('provider-api-key:groq');
    await clearProviderApiKey(ORCAROUTER_PROVIDER_ID);
    expect(deleteCredentialsMock).toHaveBeenCalledWith(
      'provider-api-key:orcarouter',
    );

    getCredentialsMock.mockResolvedValueOnce({
      serverName: 'provider-api-key:tokenrouter',
      token: { accessToken: 'tr-stored-key', tokenType: 'ApiKey' },
      updatedAt: Date.now(),
    });
    const tokenRouterStorageFallback = await resolveProviderApiKey(
      TOKENROUTER_PROVIDER_ID,
      { env: {} },
    );
    expect(tokenRouterStorageFallback).toEqual({
      apiKey: 'tr-stored-key',
      source: 'storage',
      envVar: 'TOKENROUTER_API_KEY',
    });

    // Redaction strips Bearer tokens and exact secrets
    expect(
      redactSecret(
        'HTTP 401 Authorization: Bearer gsk-secret-123 failed for gsk-secret-123',
        'gsk-secret-123',
      ),
    ).toBe('HTTP 401 Authorization: Bearer [REDACTED] failed for [REDACTED]');
  });
});
