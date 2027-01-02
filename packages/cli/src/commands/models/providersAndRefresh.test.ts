import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import stripAnsi from 'strip-ansi';
import {
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_PROVIDER_ID,
  FREEAI_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  type Config,
  type ProviderCatalogueSnapshot,
} from '@m31a/core';
import { loadSettings, type LoadedSettings } from '../../config/settings.js';
import { loadCliConfig } from '../../config/config.js';
import { handleProviders } from './providers.js';
import { handleRefresh } from './refresh.js';
import { handleList } from './list.js';
import { buildAvailableModels } from '../../acp/acpUtils.js';

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    resolveProviderApiKey: vi.fn(
      async (
        providerId: string,
        options: Parameters<typeof actual.resolveProviderApiKey>[1] = {},
      ) =>
        actual.resolveProviderApiKey(providerId, {
          ...options,
          skipStorage: true,
        }),
    ),
  };
});
vi.mock('../../config/settings.js');
vi.mock('../../config/config.js');
vi.mock('../../acp/acpUtils.js');
vi.mock('../../m31a.js', () => ({
  initializeOutputListenersAndFlush: vi.fn(),
}));

describe('models providers / refresh / provider-filtered list commands', () => {
  const mockLoadSettings = vi.mocked(loadSettings);
  const mockLoadCliConfig = vi.mocked(loadCliConfig);
  const mockBuildAvailableModels = vi.mocked(buildAvailableModels);
  let stdoutSpy: MockInstance<typeof process.stdout.write>;
  let capturedStdout = '';

  const nimSnapshot: ProviderCatalogueSnapshot = {
    providerId: NVIDIA_NIM_PROVIDER_ID,
    displayName: 'NVIDIA NIM',
    status: 'connected',
    fromCache: false,
    isStale: false,
    fetchedAt: 1700000000000,
    models: [
      {
        id: 'nvidia/nemotron-3-ultra-550b-a55b',
        providerId: NVIDIA_NIM_PROVIDER_ID,
        name: 'Nemotron 3 Ultra',
        contextLength: 262144,
        capabilities: { toolCalling: true, reasoning: true },
        status: 'active',
        availability: 'live',
        discoveredAt: 1700000000000,
      },
    ],
  };

  const groqSnapshot: ProviderCatalogueSnapshot = {
    providerId: GROQ_PROVIDER_ID,
    displayName: 'Groq',
    status: 'auth_failed',
    fromCache: false,
    isStale: false,
    error: {
      code: 'invalid_credentials',
      message: 'Groq authentication failed (401)',
      status: 401,
    },
    models: [],
  };

  const tokenRouterSnapshot: ProviderCatalogueSnapshot = {
    providerId: TOKENROUTER_PROVIDER_ID,
    displayName: 'TokenRouter',
    status: 'not_configured',
    fromCache: false,
    isStale: false,
    models: [],
  };

  const openRouterSnapshot: ProviderCatalogueSnapshot = {
    providerId: OPENROUTER_PROVIDER_ID,
    displayName: 'OpenRouter',
    status: 'connected',
    fromCache: false,
    isStale: false,
    fetchedAt: 1700000000000,
    models: [
      {
        id: 'meta-llama/llama-3.3-70b-instruct:free',
        providerId: OPENROUTER_PROVIDER_ID,
        name: 'Llama 3.3 70B Free',
        contextLength: 131072,
        pricing: {
          inputPerMillion: 0,
          outputPerMillion: 0,
          currency: 'USD',
          isFree: true,
        },
        capabilities: { toolCalling: true, reasoning: false },
        status: 'active',
        availability: 'live',
        discoveredAt: 1700000000000,
      },
    ],
  };

  const orcaRouterSnapshot: ProviderCatalogueSnapshot = {
    providerId: ORCAROUTER_PROVIDER_ID,
    displayName: 'OrcaRouter',
    status: 'connected',
    fromCache: false,
    isStale: false,
    fetchedAt: 1700000000000,
    models: [
      {
        id: 'orcarouter/auto',
        providerId: ORCAROUTER_PROVIDER_ID,
        name: 'OrcaRouter Auto',
        contextLength: 1000000,
        capabilities: { toolCalling: true, reasoning: true },
        status: 'active',
        availability: 'live',
        discoveredAt: 1700000000000,
      },
    ],
  };

  const mockRefreshProvider = vi.fn();
  const mockRefreshAll = vi.fn();
  const mockGetProviderModels = vi.fn();
  const mockGetAllProviderModels = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    capturedStdout = '';
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-test');
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test');
    vi.stubEnv('TOKENROUTER_API_KEY', 'tr-test');
    vi.stubEnv('ORCAROUTER_API_KEY', 'sk-orca-test');
    vi.stubEnv('RAPIDROUTER_API_KEY', '');
    vi.stubEnv('FREEAI_API_KEY', '');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');

    stdoutSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk) => {
        capturedStdout += typeof chunk === 'string' ? chunk : chunk.toString();
        return true;
      });

    mockLoadSettings.mockReturnValue({
      merged: { security: { auth: { selectedType: 'nvidia-nim' } } },
    } as unknown as LoadedSettings);

    mockRefreshProvider.mockResolvedValue(openRouterSnapshot);
    mockRefreshAll.mockResolvedValue([
      nimSnapshot,
      groqSnapshot,
      openRouterSnapshot,
      orcaRouterSnapshot,
      tokenRouterSnapshot,
    ]);
    mockGetProviderModels.mockResolvedValue(openRouterSnapshot);
    mockGetAllProviderModels.mockResolvedValue([
      nimSnapshot,
      groqSnapshot,
      openRouterSnapshot,
      orcaRouterSnapshot,
      tokenRouterSnapshot,
    ]);

    mockLoadCliConfig.mockResolvedValue({
      getActiveProvider: () => NVIDIA_NIM_PROVIDER_ID,
      getProvider: () => NVIDIA_NIM_PROVIDER_ID,
      getProviders: () => ({}),
      env: {},
      storage: { initialize: vi.fn().mockResolvedValue(undefined) },
      getModelCatalogueService: () => ({
        refreshProvider: mockRefreshProvider,
        refreshAll: mockRefreshAll,
        getProviderModels: mockGetProviderModels,
        getAllProviderModels: mockGetAllProviderModels,
      }),
    } as unknown as Config);

    mockBuildAvailableModels.mockReturnValue({
      availableModels: [],
      currentModelId: 'auto',
    });
  });

  afterEach(() => {
    stdoutSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it('lists all eight built-in providers and custom providers in JSON and text formats', async () => {
    await handleProviders({ outputFormat: 'json' });
    const parsed = JSON.parse(capturedStdout) as {
      providers: Array<{ id: string; active: boolean; configured: boolean }>;
    };
    expect(parsed.providers.map((p) => p.id)).toEqual([
      NVIDIA_NIM_PROVIDER_ID,
      GROQ_PROVIDER_ID,
      OPENROUTER_PROVIDER_ID,
      TOKENROUTER_PROVIDER_ID,
      ORCAROUTER_PROVIDER_ID,
      RAPIDROUTER_PROVIDER_ID,
      FREEAI_PROVIDER_ID,
      CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
    ]);
    expect(parsed.providers[0]).toMatchObject({
      id: NVIDIA_NIM_PROVIDER_ID,
      active: true,
      configured: true,
    });
    expect(parsed.providers[1]).toMatchObject({
      id: GROQ_PROVIDER_ID,
      active: false,
      configured: false,
    });
    expect(parsed.providers[2]).toMatchObject({
      id: OPENROUTER_PROVIDER_ID,
      active: false,
      configured: true,
    });
    expect(parsed.providers[3]).toMatchObject({
      id: TOKENROUTER_PROVIDER_ID,
      active: false,
      configured: true,
      credentialSource: 'env',
    });
    expect(parsed.providers[4]).toMatchObject({
      id: ORCAROUTER_PROVIDER_ID,
      active: false,
      configured: true,
      credentialSource: 'env',
    });
    // No RapidRouter key stubbed in this suite: not configured.
    expect(parsed.providers[5]).toMatchObject({
      id: RAPIDROUTER_PROVIDER_ID,
      active: false,
      configured: false,
    });
    // No FreeAI key stubbed in this suite: not configured.
    expect(parsed.providers[6]).toMatchObject({
      id: FREEAI_PROVIDER_ID,
      active: false,
      configured: false,
    });
    // No Cloudflare token/account stubbed in this suite: not configured.
    expect(parsed.providers[7]).toMatchObject({
      id: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      active: false,
      configured: false,
    });

    capturedStdout = '';
    await handleProviders({ outputFormat: 'text' });
    const text = stripAnsi(capturedStdout);
    expect(text).toContain('NVIDIA NIM');
    expect(text).toContain('Groq');
    expect(text).toContain('OpenRouter');
    expect(text).toContain('TokenRouter');
    expect(text).toContain('OrcaRouter');
    expect(text).toContain('RapidRouter');
    expect(text).toContain('FreeAI');
    expect(text).toContain('Cloudflare Workers AI');
    expect(text).toContain('ORCAROUTER_API_KEY');
    expect(text).toContain('FREEAI_API_KEY');
  });

  it('marks Cloudflare configured only when both token and a valid Account ID are set', async () => {
    const readCloudflareConfigured = async (): Promise<boolean> => {
      capturedStdout = '';
      await handleProviders({ outputFormat: 'json' });
      const parsed = JSON.parse(capturedStdout) as {
        providers: Array<{ id: string; configured: boolean }>;
      };
      return (
        parsed.providers.find((p) => p.id === CLOUDFLARE_WORKERS_AI_PROVIDER_ID)
          ?.configured ?? false
      );
    };

    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-test-token');
    expect(await readCloudflareConfigured()).toBe(false);

    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'not-valid');
    expect(await readCloudflareConfigured()).toBe(false);

    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '0123456789abcdef0123456789abcdef');
    expect(await readCloudflareConfigured()).toBe(true);
  });

  it('refreshes single provider or --all providers with isolated per-provider error reporting', async () => {
    await handleRefresh({
      provider: OPENROUTER_PROVIDER_ID,
      outputFormat: 'json',
    });
    expect(mockRefreshProvider).toHaveBeenCalledWith(OPENROUTER_PROVIDER_ID);
    const singleJson = JSON.parse(capturedStdout) as {
      providers: Array<{
        providerId: string;
        status: string;
        modelCount: number;
      }>;
    };
    expect(singleJson.providers).toEqual([
      expect.objectContaining({
        providerId: OPENROUTER_PROVIDER_ID,
        status: 'connected',
        modelCount: 1,
      }),
    ]);

    capturedStdout = '';
    await handleRefresh({ all: true, outputFormat: 'json' });
    expect(mockRefreshAll).toHaveBeenCalledTimes(1);
    const allJson = JSON.parse(capturedStdout) as {
      providers: Array<{
        providerId: string;
        status: string;
        modelCount: number;
      }>;
    };
    expect(allJson.providers).toHaveLength(5);
    expect(allJson.providers[1]).toMatchObject({
      providerId: GROQ_PROVIDER_ID,
      status: 'auth_failed',
      modelCount: 0,
    });
    expect(allJson.providers[2]).toMatchObject({
      providerId: OPENROUTER_PROVIDER_ID,
      status: 'connected',
      modelCount: 1,
    });
    expect(allJson.providers[3]).toMatchObject({
      providerId: ORCAROUTER_PROVIDER_ID,
      status: 'connected',
      modelCount: 1,
    });
    expect(allJson.providers[4]).toMatchObject({
      providerId: TOKENROUTER_PROVIDER_ID,
      status: 'not_configured',
      modelCount: 0,
    });
  });

  it('lists models filtered by --provider or across --all providers in structured JSON', async () => {
    await handleList({
      provider: OPENROUTER_PROVIDER_ID,
      outputFormat: 'json',
      refresh: true,
    });
    expect(mockGetProviderModels).toHaveBeenCalledWith(OPENROUTER_PROVIDER_ID, {
      forceRefresh: true,
    });
    const singleList = JSON.parse(capturedStdout) as {
      providers: ProviderCatalogueSnapshot[];
    };
    expect(singleList.providers).toHaveLength(1);
    const firstProvider = singleList.providers[0];
    expect(firstProvider?.models[0]?.pricing?.isFree).toBe(true);

    capturedStdout = '';
    await handleList({ outputFormat: 'json' });
    expect(mockGetAllProviderModels).toHaveBeenCalledWith({
      forceRefresh: false,
    });
    const defaultList = JSON.parse(capturedStdout) as {
      providers: ProviderCatalogueSnapshot[];
    };
    expect(
      defaultList.providers.map((snapshot) => snapshot.providerId),
    ).toEqual([
      NVIDIA_NIM_PROVIDER_ID,
      GROQ_PROVIDER_ID,
      OPENROUTER_PROVIDER_ID,
      ORCAROUTER_PROVIDER_ID,
      TOKENROUTER_PROVIDER_ID,
    ]);

    capturedStdout = '';
    await handleList({
      all: true,
      outputFormat: 'text',
    });
    const multiText = stripAnsi(capturedStdout);
    expect(multiText).toContain('NVIDIA NIM (nvidia-nim)');
    expect(multiText).toContain('Groq (groq)');
    expect(multiText).toContain('OpenRouter (openrouter)');
    expect(multiText).toContain('TokenRouter (tokenrouter)');
    expect(multiText).toContain('OrcaRouter (orcarouter)');
    expect(multiText).toContain('meta-llama/llama-3.3-70b-instruct:free');

    capturedStdout = '';
    await handleList({
      all: true,
      free: true,
      outputFormat: 'text',
    });
    const freeOnlyText = stripAnsi(capturedStdout);
    expect(freeOnlyText).toContain('meta-llama/llama-3.3-70b-instruct:free');
    expect(freeOnlyText).not.toContain('z-ai/glm-5.2');
  });
});
