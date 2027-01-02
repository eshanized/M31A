import {
  AuthType,
  NVIDIA_NIM_PROVIDER_ID,
  GROQ_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  FREEAI_PROVIDER_ID,
  type Config,
} from '@m31a/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateAuthMethod, validateProviderAuth } from './auth.js';

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    loadApiKey: vi.fn().mockResolvedValue(null),
    loadProviderApiKey: vi.fn().mockResolvedValue(null),
    getProviderMetadata: vi.fn((id: string) => {
      const normalized = id.toLowerCase();
      if (normalized === NVIDIA_NIM_PROVIDER_ID) {
        return {
          apiKeyEnvVar: 'NVIDIA_API_KEY',
          displayName: 'NVIDIA NIM',
          requiresApiKey: true,
        };
      }
      if (normalized === GROQ_PROVIDER_ID) {
        return {
          apiKeyEnvVar: 'GROQ_API_KEY',
          displayName: 'Groq',
          requiresApiKey: true,
        };
      }
      if (normalized === OPENROUTER_PROVIDER_ID) {
        return {
          apiKeyEnvVar: 'OPENROUTER_API_KEY',
          displayName: 'OpenRouter',
          requiresApiKey: true,
        };
      }
      if (normalized === TOKENROUTER_PROVIDER_ID) {
        return {
          apiKeyEnvVar: 'TOKENROUTER_API_KEY',
          displayName: 'TokenRouter',
          requiresApiKey: true,
        };
      }
      if (normalized === ORCAROUTER_PROVIDER_ID) {
        return {
          apiKeyEnvVar: 'ORCAROUTER_API_KEY',
          displayName: 'OrcaRouter',
          requiresApiKey: true,
        };
      }
      if (normalized === FREEAI_PROVIDER_ID) {
        return {
          apiKeyEnvVar: 'FREEAI_API_KEY',
          displayName: 'FreeAI',
          requiresApiKey: true,
        };
      }
      if (normalized === CLOUDFLARE_WORKERS_AI_PROVIDER_ID) {
        return {
          apiKeyEnvVar: 'CLOUDFLARE_API_TOKEN',
          accountIdEnvVar: 'CLOUDFLARE_ACCOUNT_ID',
          displayName: 'Cloudflare Workers AI',
          requiresApiKey: true,
        };
      }
      return undefined;
    }),
  };
});

vi.mock('./settings.js', () => ({
  loadEnvironment: vi.fn(),
  loadSettings: vi.fn().mockReturnValue({
    merged: {
      security: {
        auth: {
          useExternal: false,
          enforcedType: undefined,
        },
      },
    },
  }),
}));

describe('validateProviderAuth', () => {
  beforeEach(() => {
    vi.stubEnv('NVIDIA_API_KEY', undefined);
    vi.stubEnv('GROQ_API_KEY', undefined);
    vi.stubEnv('OPENROUTER_API_KEY', undefined);
    vi.stubEnv('TOKENROUTER_API_KEY', undefined);
    vi.stubEnv('ORCAROUTER_API_KEY', undefined);
    vi.stubEnv('FREEAI_API_KEY', undefined);
    vi.stubEnv('CLOUDFLARE_API_TOKEN', undefined);
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('requires a Cloudflare Account ID independently of the API token', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-test-token');
    const error = await validateProviderAuth(CLOUDFLARE_WORKERS_AI_PROVIDER_ID);
    expect(error).toContain('CLOUDFLARE_ACCOUNT_ID');
  });

  it('accepts Cloudflare auth when both the Account ID and API token are configured', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-test-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '0123456789abcdef0123456789abcdef');
    expect(
      await validateProviderAuth(CLOUDFLARE_WORKERS_AI_PROVIDER_ID),
    ).toBeNull();
  });

  it('rejects malformed Cloudflare Account IDs', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-test-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'bad-account-id');
    const error = await validateProviderAuth(CLOUDFLARE_WORKERS_AI_PROVIDER_ID);
    expect(error).toContain('32-character hexadecimal');
  });

  it('should return null for NVIDIA NIM when NVIDIA_API_KEY is set', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-test-key');
    expect(await validateProviderAuth(NVIDIA_NIM_PROVIDER_ID)).toBeNull();
  });

  it('should return error for NVIDIA NIM when no API key is available', async () => {
    const error = await validateProviderAuth(NVIDIA_NIM_PROVIDER_ID);
    expect(error).toContain('NVIDIA NIM');
    expect(error).toContain('NVIDIA_API_KEY');
  });

  it('should return null for Groq when GROQ_API_KEY is set', async () => {
    vi.stubEnv('GROQ_API_KEY', 'gsk-test-key');
    expect(await validateProviderAuth(GROQ_PROVIDER_ID)).toBeNull();
  });

  it('should return error for Groq when no API key is available', async () => {
    const error = await validateProviderAuth(GROQ_PROVIDER_ID);
    expect(error).toContain('Groq');
    expect(error).toContain('GROQ_API_KEY');
  });

  it('should return null for OpenRouter when OPENROUTER_API_KEY is set', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test-key');
    expect(await validateProviderAuth(OPENROUTER_PROVIDER_ID)).toBeNull();
  });

  it('should return error for OpenRouter when no API key is available', async () => {
    const error = await validateProviderAuth(OPENROUTER_PROVIDER_ID);
    expect(error).toContain('OpenRouter');
    expect(error).toContain('OPENROUTER_API_KEY');
  });

  it('should validate TokenRouter from its provider-specific environment variable', async () => {
    vi.stubEnv('TOKENROUTER_API_KEY', 'tr-test-key');
    expect(await validateProviderAuth(TOKENROUTER_PROVIDER_ID)).toBeNull();
  });

  it('should return a TokenRouter-specific error when no API key is available', async () => {
    const error = await validateProviderAuth(TOKENROUTER_PROVIDER_ID);
    expect(error).toContain('TokenRouter');
    expect(error).toContain('TOKENROUTER_API_KEY');
  });

  it('should validate OrcaRouter from ORCAROUTER_API_KEY', async () => {
    vi.stubEnv('ORCAROUTER_API_KEY', 'sk-orca-test-key');
    expect(await validateProviderAuth(ORCAROUTER_PROVIDER_ID)).toBeNull();
  });

  it('should return an OrcaRouter-specific error when no API key is available', async () => {
    const error = await validateProviderAuth(ORCAROUTER_PROVIDER_ID);
    expect(error).toContain('OrcaRouter');
    expect(error).toContain('ORCAROUTER_API_KEY');
  });

  it('should validate FreeAI from FREEAI_API_KEY', async () => {
    vi.stubEnv('FREEAI_API_KEY', 'fai-test-key');
    expect(await validateProviderAuth(FREEAI_PROVIDER_ID)).toBeNull();
  });

  it('should return a FreeAI-specific error when no API key is available', async () => {
    const error = await validateProviderAuth(FREEAI_PROVIDER_ID);
    expect(error).toContain('FreeAI');
    expect(error).toContain('FREEAI_API_KEY');
  });
});

describe('validateAuthMethod (legacy path without config)', () => {
  beforeEach(() => {
    vi.stubEnv('NVIDIA_API_KEY', undefined);
    vi.stubEnv('NVIDIA_NIM_BASE_URL', undefined);
    vi.stubEnv('LEGACY_PROJECT', undefined);
    vi.stubEnv('LEGACY_LOCATION', undefined);
    vi.stubEnv('LEGACY_API_KEY', undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should return null for USE_NVIDIA_NIM if NVIDIA_API_KEY is set', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-test-key');
    expect(await validateAuthMethod(AuthType.USE_NVIDIA_NIM)).toBeNull();
  });

  it('should return an error message for USE_NVIDIA_NIM if NVIDIA_API_KEY is not set', async () => {
    expect(await validateAuthMethod(AuthType.USE_NVIDIA_NIM)).toBe(
      'When using NVIDIA NIM, you must specify the NVIDIA_API_KEY environment variable.\\n' +
        'Update your environment and try again (no reload needed if using .env)!',
    );
  });

  it('should reject an invalid auth method with updated message', async () => {
    const error = await validateAuthMethod('invalid-method' as AuthType);
    expect(error).toContain(
      'M31A supports NVIDIA NIM, Groq, OpenRouter, TokenRouter, OrcaRouter, RapidRouter, Cloudflare Workers AI, and FreeAI',
    );
  });
});

describe('validateAuthMethod (with config for provider-aware validation)', () => {
  beforeEach(() => {
    vi.stubEnv('NVIDIA_API_KEY', undefined);
    vi.stubEnv('GROQ_API_KEY', undefined);
    vi.stubEnv('OPENROUTER_API_KEY', undefined);
    vi.stubEnv('TOKENROUTER_API_KEY', undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should validate active provider NVIDIA NIM from config', async () => {
    const mockConfig: Partial<Config> = {
      getActiveProvider: vi.fn().mockReturnValue(NVIDIA_NIM_PROVIDER_ID),
      getProviderConfig: vi.fn().mockReturnValue(undefined),
    };
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-test-key');
    expect(
      await validateAuthMethod(AuthType.USE_NVIDIA_NIM, mockConfig as Config),
    ).toBeNull();
  });

  it('should validate active provider Groq from config', async () => {
    const mockConfig: Partial<Config> = {
      getActiveProvider: vi.fn().mockReturnValue(GROQ_PROVIDER_ID),
      getProviderConfig: vi.fn().mockReturnValue(undefined),
    };
    vi.stubEnv('GROQ_API_KEY', 'gsk-test-key');
    expect(
      await validateAuthMethod(AuthType.USE_NVIDIA_NIM, mockConfig as Config),
    ).toBeNull();
  });

  it('should validate active provider OpenRouter from config', async () => {
    const mockConfig: Partial<Config> = {
      getActiveProvider: vi.fn().mockReturnValue(OPENROUTER_PROVIDER_ID),
      getProviderConfig: vi.fn().mockReturnValue(undefined),
    };
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test-key');
    expect(
      await validateAuthMethod(AuthType.USE_NVIDIA_NIM, mockConfig as Config),
    ).toBeNull();
  });

  it('should validate active provider TokenRouter from config', async () => {
    const mockConfig: Partial<Config> = {
      getActiveProvider: vi.fn().mockReturnValue(TOKENROUTER_PROVIDER_ID),
      getProviderConfig: vi.fn().mockReturnValue(undefined),
    };
    vi.stubEnv('TOKENROUTER_API_KEY', 'tr-test-key');
    expect(
      await validateAuthMethod(AuthType.USE_NVIDIA_NIM, mockConfig as Config),
    ).toBeNull();
  });

  it('should return error for Groq when no API key', async () => {
    const mockConfig: Partial<Config> = {
      getActiveProvider: vi.fn().mockReturnValue(GROQ_PROVIDER_ID),
      getProviderConfig: vi.fn().mockReturnValue(undefined),
    };
    const error = await validateAuthMethod(
      AuthType.USE_NVIDIA_NIM,
      mockConfig as Config,
    );
    expect(error).toContain('Groq');
    expect(error).toContain('GROQ_API_KEY');
  });
});
