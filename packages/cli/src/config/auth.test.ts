import { AuthType } from '@m31a/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateAuthMethod } from './auth.js';

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    loadApiKey: vi.fn().mockResolvedValue(null),
  };
});

vi.mock('./settings.js', () => ({
  loadEnvironment: vi.fn(),
  loadSettings: vi.fn().mockReturnValue({
    merged: vi.fn().mockReturnValue({}),
  }),
}));

describe('validateAuthMethod', () => {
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

  it.each([
    {
      description:
        'should return null for USE_NVIDIA_NIM if NVIDIA_API_KEY is set',
      authType: AuthType.USE_NVIDIA_NIM,
      envs: { NVIDIA_API_KEY: 'nvapi-test-key' },
      expected: null,
    },
    {
      description:
        'should return an error message for USE_NVIDIA_NIM if NVIDIA_API_KEY is not set',
      authType: AuthType.USE_NVIDIA_NIM,
      envs: {},
      expected:
        'When using NVIDIA NIM, you must specify the NVIDIA_API_KEY environment variable.\n' +
        'Update your environment and try again (no reload needed if using .env)!',
    },
    {
      description: 'should reject legacy oauth-personal auth type',
      authType: 'oauth-personal' as AuthType,
      envs: {},
      expected:
        'Invalid auth method selected. M31A uses NVIDIA NIM only (NVIDIA_API_KEY).',
    },
    {
      description: 'should reject COMPUTE_ADC',
      authType: 'compute-default-credentials' as AuthType,
      envs: {},
      expected:
        'Invalid auth method selected. M31A uses NVIDIA NIM only (NVIDIA_API_KEY).',
    },
    {
      description: 'should reject USE_M31A',
      authType: 'm31a-api-key' as AuthType,
      envs: { NVIDIA_API_KEY: 'test-key' },
      expected:
        'Invalid auth method selected. M31A uses NVIDIA NIM only (NVIDIA_API_KEY).',
    },
    {
      description: 'should reject USE_VERTEX_AI',
      authType: 'vertex-ai' as AuthType,
      envs: { LEGACY_API_KEY: 'test-api-key' },
      expected:
        'Invalid auth method selected. M31A uses NVIDIA NIM only (NVIDIA_API_KEY).',
    },
    {
      description: 'should reject an invalid auth method',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      authType: 'invalid-method' as any,
      envs: {},
      expected:
        'Invalid auth method selected. M31A uses NVIDIA NIM only (NVIDIA_API_KEY).',
    },
  ])('$description', async ({ authType, envs, expected }) => {
    for (const [key, value] of Object.entries(envs)) {
      vi.stubEnv(key, value as string);
    }
    expect(await validateAuthMethod(authType)).toBe(expected);
  });
});
