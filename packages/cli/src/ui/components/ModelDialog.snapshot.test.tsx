import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import {
  DEFAULT_M31A_MODEL,
  GROQ_PROVIDER_ID,
  M31A_MODEL_ALIAS_AUTO,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  AuthType,
  type Config,
  type ProviderCatalogueSnapshot,
} from '@m31a/core';
import { ModelDialog } from './ModelDialog.js';
import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import { createMockSettings } from '../../test-utils/settings.js';

const FIXED_NOW = new Date('2026-12-16T10:00:00.000Z').getTime();

function createSnapshots(): ProviderCatalogueSnapshot[] {
  return [
    {
      providerId: NVIDIA_NIM_PROVIDER_ID,
      displayName: 'NVIDIA NIM',
      status: 'connected',
      fromCache: true,
      isStale: false,
      fetchedAt: FIXED_NOW,
      models: [
        {
          id: DEFAULT_M31A_MODEL,
          providerId: NVIDIA_NIM_PROVIDER_ID,
          name: 'Nemotron 3 Ultra',
          contextLength: 262144,
          capabilities: { reasoning: true, toolCalling: true },
          status: 'active',
          availability: 'live',
          discoveredAt: FIXED_NOW,
        },
      ],
    },
    {
      providerId: GROQ_PROVIDER_ID,
      displayName: 'Groq',
      status: 'connected',
      fromCache: true,
      isStale: false,
      fetchedAt: FIXED_NOW,
      models: [
        {
          id: 'llama-3.3-70b-versatile',
          providerId: GROQ_PROVIDER_ID,
          name: 'Llama 3.3 70B Versatile',
          contextLength: 131072,
          capabilities: { reasoning: false, toolCalling: true },
          status: 'active',
          availability: 'live',
          discoveredAt: FIXED_NOW,
        },
      ],
    },
    {
      providerId: OPENROUTER_PROVIDER_ID,
      displayName: 'OpenRouter',
      status: 'not_configured',
      fromCache: false,
      isStale: false,
      error: {
        code: 'missing_api_key',
        message: 'OpenRouter API key not configured',
      },
      models: [
        {
          id: 'meta-llama/llama-3.3-70b-instruct:free',
          providerId: OPENROUTER_PROVIDER_ID,
          name: 'Llama 3.3 Free',
          contextLength: 131072,
          pricing: {
            inputPerMillion: 0,
            outputPerMillion: 0,
            currency: 'USD',
            isFree: true,
          },
          capabilities: { reasoning: false, toolCalling: true },
          status: 'active',
          availability: 'live',
          discoveredAt: FIXED_NOW,
        },
      ],
    },
    {
      providerId: TOKENROUTER_PROVIDER_ID,
      displayName: 'TokenRouter',
      status: 'connected',
      fromCache: true,
      isStale: false,
      fetchedAt: FIXED_NOW,
      models: [
        {
          id: 'deepseek/deepseek-v4.1-flash-1017-free',
          providerId: TOKENROUTER_PROVIDER_ID,
          name: 'DeepSeek V4.1 Flash 1017',
          contextLength: 1048576,
          pricing: {
            inputPerMillion: 0,
            outputPerMillion: 0,
            currency: 'USD',
            isFree: true,
          },
          capabilities: { reasoning: true, toolCalling: true, vision: false },
          status: 'active',
          availability: 'live',
          discoveredAt: FIXED_NOW,
        },
      ],
    },
  ];
}

describe('<ModelDialog /> visual snapshots', () => {
  const mockGetAllProviderModels = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW + 5 * 60_000);
    vi.resetAllMocks();
    mockGetAllProviderModels.mockResolvedValue(createSnapshots());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function createMockConfig(overrides: Partial<Config> = {}): Config {
    return {
      selectModel: vi.fn().mockResolvedValue(undefined),
      setModel: vi.fn(),
      getModel: () => M31A_MODEL_ALIAS_AUTO,
      getActiveProvider: () => NVIDIA_NIM_PROVIDER_ID,
      getProvider: () => NVIDIA_NIM_PROVIDER_ID,
      getProviders: () => ({}),
      getThinkingEffort: () => 'default',
      setThinkingEffort: vi.fn(),
      getContextWindowOverride: () => undefined,
      setContextWindowOverride: vi.fn(),
      getSessionId: () => '12345678-abcd-ef00',
      getModelCatalogueService: () =>
        ({
          getAllProviderModels: mockGetAllProviderModels,
        }) as unknown as ReturnType<Config['getModelCatalogueService']>,
      ...overrides,
    } as unknown as Config;
  }

  async function renderModelDialog({
    width = 100,
    configOverrides = {},
    settingsModel = {},
  }: {
    width?: number;
    configOverrides?: Partial<Config>;
    settingsModel?: Record<string, unknown>;
  } = {}) {
    const settings = createMockSettings({
      security: { auth: { selectedType: AuthType.USE_NVIDIA_NIM } },
      model: settingsModel,
    });
    const config = createMockConfig(configOverrides);
    let result!: Awaited<ReturnType<typeof renderWithProviders>>;
    await act(async () => {
      result = await renderWithProviders(<ModelDialog onClose={vi.fn()} />, {
        config,
        settings,
        width,
      });
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(20);
    });
    return result;
  }

  it('matches initial provider catalogue snapshot', async () => {
    const renderResult = await renderModelDialog({ width: 100 });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('Nemotron 3 Ultra');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches Free category tab snapshot', async () => {
    const renderResult = await renderModelDialog({ width: 100 });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('Nemotron 3 Ultra');
    });
    await act(async () => {
      renderResult.stdin.write('\u001B[C');
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('DeepSeek V4.1 Flash 1017');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches empty search results snapshot', async () => {
    const renderResult = await renderModelDialog({ width: 100 });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('Nemotron 3 Ultra');
    });
    await act(async () => {
      renderResult.stdin.write('zzzz-no-such-model');
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('zzzz-no-such-model');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches thinking effort subview snapshot', async () => {
    const renderResult = await renderModelDialog({ width: 100 });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('Nemotron 3 Ultra');
    });
    await act(async () => {
      renderResult.stdin.write('Thinking effort');
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('Thinking effort');
    });
    await act(async () => {
      renderResult.stdin.write('\r');
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('Thinking Effort');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches narrow terminal model catalogue snapshot', async () => {
    const renderResult = await renderModelDialog({ width: 64 });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('Nemotron 3 Ultra');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
