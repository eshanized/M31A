import { describe, it, expect, vi, beforeEach } from 'vitest';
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
  type ModelSelection,
  type ModelSlashCommandEvent,
  type ProviderCatalogueSnapshot,
} from '@m31a/core';
import { ModelDialog } from './ModelDialog.js';
import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import { createMockSettings } from '../../test-utils/settings.js';

const mockGetDisplayString = vi.fn();
const mockLogModelSlashCommand = vi.fn();
const mockModelSlashCommandEvent = vi.fn();

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    getAutoModelDescription: () =>
      `Let M31A use the default model: ${actual.DEFAULT_M31A_MODEL}`,
    getDisplayString: (val: string) => mockGetDisplayString(val),
    logModelSlashCommand: (config: Config, event: ModelSlashCommandEvent) =>
      mockLogModelSlashCommand(config, event),
    ModelSlashCommandEvent: class {
      constructor(model: string) {
        mockModelSlashCommandEvent(model);
      }
    },
  };
});

function createSampleSnapshots(): ProviderCatalogueSnapshot[] {
  const now = Date.now();
  return [
    {
      providerId: NVIDIA_NIM_PROVIDER_ID,
      displayName: 'NVIDIA NIM',
      status: 'connected',
      fromCache: true,
      isStale: false,
      fetchedAt: now,
      models: [
        {
          id: DEFAULT_M31A_MODEL,
          providerId: NVIDIA_NIM_PROVIDER_ID,
          name: 'Nemotron 3 Ultra',
          contextLength: 262144,
          capabilities: { reasoning: true, toolCalling: true },
          status: 'active',
          availability: 'live',
          discoveredAt: now,
        },
      ],
    },
    {
      providerId: GROQ_PROVIDER_ID,
      displayName: 'Groq',
      status: 'connected',
      fromCache: true,
      isStale: false,
      fetchedAt: now,
      models: [
        {
          id: 'llama-3.3-70b-versatile',
          providerId: GROQ_PROVIDER_ID,
          name: 'Llama 3.3 70B Versatile',
          contextLength: 131072,
          capabilities: { reasoning: false, toolCalling: true },
          status: 'active',
          availability: 'live',
          discoveredAt: now,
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
          discoveredAt: now,
        },
      ],
    },
    {
      providerId: TOKENROUTER_PROVIDER_ID,
      displayName: 'TokenRouter',
      status: 'connected',
      fromCache: true,
      isStale: false,
      fetchedAt: now,
      models: [
        {
          id: 'z-ai/glm-5.3',
          providerId: TOKENROUTER_PROVIDER_ID,
          name: 'GLM 5.3',
          contextLength: 1000000,
          pricing: {
            inputPerMillion: 0.77,
            outputPerMillion: 2.42,
            currency: 'USD',
            isFree: false,
          },
          capabilities: { reasoning: true, toolCalling: true, vision: false },
          status: 'active',
          availability: 'live',
          discoveredAt: now,
        },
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
          discoveredAt: now,
        },
      ],
    },
  ];
}

describe('<ModelDialog />', () => {
  const mockSelectModel = vi.fn();
  const mockSetModel = vi.fn();
  const mockGetModel = vi.fn();
  const mockOnClose = vi.fn();
  const mockGetAllProviderModels = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    mockGetModel.mockReturnValue(M31A_MODEL_ALIAS_AUTO);
    mockSelectModel.mockResolvedValue(undefined);
    mockGetAllProviderModels.mockResolvedValue(createSampleSnapshots());
    mockGetDisplayString.mockImplementation((val: string) =>
      val === 'auto' ? 'Auto' : val,
    );
  });

  function createMockConfig(overrides: Partial<Config> = {}): Config {
    return {
      selectModel: mockSelectModel,
      setModel: mockSetModel,
      getModel: mockGetModel,
      getActiveProvider: () => NVIDIA_NIM_PROVIDER_ID,
      getProvider: () => NVIDIA_NIM_PROVIDER_ID,
      getProviders: () => ({}),
      getThinkingEffort: () => 'default',
      setThinkingEffort: vi.fn(),
      getContextWindowOverride: () => undefined,
      setContextWindowOverride: vi.fn(),
      getSessionId: () => 'test-session-id',
      getModelCatalogueService: () =>
        ({
          getAllProviderModels: mockGetAllProviderModels,
        }) as unknown as ReturnType<Config['getModelCatalogueService']>,
      ...overrides,
    } as unknown as Config;
  }

  async function renderDialog(
    configOverride: Partial<Config> = {},
    settingsModelOverride: Record<string, unknown> = {},
  ) {
    const settings = createMockSettings({
      security: {
        auth: {
          selectedType: AuthType.USE_NVIDIA_NIM,
        },
      },
      model: settingsModelOverride,
    });
    const config = createMockConfig(configOverride);
    let result!: Awaited<ReturnType<typeof renderWithProviders>>;
    await act(async () => {
      result = await renderWithProviders(
        <ModelDialog onClose={mockOnClose} />,
        { config, settings },
      );
      await result.waitUntilReady();
      await Promise.resolve();
    });
    return { ...result, settings, config };
  }

  it('renders provider groups, active summary, and loads cached catalogues without network calls on open', async () => {
    const { lastFrame, unmount } = await renderDialog();

    await waitFor(() => {
      const output = lastFrame();
      expect(output).toContain('Select Model');
      expect(output).toContain('Remember model for future sessions: false');
      expect(output).toContain('NVIDIA NIM');
      expect(output).toContain('Nemotron 3 Ultra');
    });
    expect(mockGetAllProviderModels).toHaveBeenCalledWith({ cacheOnly: true });
    unmount();
  });

  it('supports fuzzy search across providers and selects a Groq model via selectModel', async () => {
    const { lastFrame, stdin, waitUntilReady, unmount } = await renderDialog();

    // Wait for initial snapshots to settle
    await waitFor(() => {
      expect(lastFrame()).toContain('Nemotron 3 Ultra');
    });

    const initialCallCount = mockGetAllProviderModels.mock.calls.length;

    // Live type-to-filter is active immediately on open without pressing `/`
    await act(async () => {
      stdin.write('llama-3.3-70b-versatile');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(lastFrame()).toContain('Llama 3.3 70B Versatile');
    });
    expect(mockGetAllProviderModels.mock.calls.length).toBe(initialCallCount);

    // Submit filtered selection
    await act(async () => {
      stdin.write('\r');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(mockSelectModel).toHaveBeenCalledWith(
        {
          providerId: GROQ_PROVIDER_ID,
          modelId: 'llama-3.3-70b-versatile',
        } satisfies ModelSelection,
        expect.objectContaining({
          isTemporary: true,
        }),
      );
      expect(mockOnClose).toHaveBeenCalled();
    });
    unmount();
  });

  it('toggles persist mode with Tab and persists selection when enabled', async () => {
    const { lastFrame, stdin, waitUntilReady, unmount } = await renderDialog();

    expect(lastFrame()).toContain('Remember model for future sessions: false');

    await act(async () => {
      stdin.write('\t');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(lastFrame()).toContain('Remember model for future sessions: true');
    });

    // Initial selection is `Auto` on NVIDIA NIM; pressing Enter confirms
    await act(async () => {
      stdin.write('\r');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(mockSelectModel).toHaveBeenCalledWith(
        {
          providerId: NVIDIA_NIM_PROVIDER_ID,
          modelId: M31A_MODEL_ALIAS_AUTO,
        },
        expect.objectContaining({
          isTemporary: false,
        }),
      );
      expect(mockOnClose).toHaveBeenCalled();
    });
    unmount();
  });

  it('toggles favorites with `*` and shows favorites section', async () => {
    const { lastFrame, stdin, waitUntilReady, settings, unmount } =
      await renderDialog();

    await waitFor(() => {
      expect(lastFrame()).toContain('Nemotron 3 Ultra');
    });

    // Move down from Auto to Nemotron 3 Ultra
    await act(async () => {
      stdin.write('\u001B[B');
    });
    await waitUntilReady();

    // Press `*` to star highlighted model
    await act(async () => {
      stdin.write('*');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(lastFrame()).toContain('FAVORITES');
      const favs = (
        settings.merged.model as { favorites?: ModelSelection[] } | undefined
      )?.favorites;
      expect(favs).toEqual([
        {
          providerId: NVIDIA_NIM_PROVIDER_ID,
          modelId: DEFAULT_M31A_MODEL,
        },
      ]);
    });
    unmount();
  });

  it('refreshes catalogues when pressing Ctrl+R', async () => {
    const { stdin, waitUntilReady, unmount } = await renderDialog();

    await waitFor(() => {
      expect(mockGetAllProviderModels).toHaveBeenCalledWith({
        cacheOnly: true,
      });
    });

    await act(async () => {
      stdin.write('\u0012');
      await Promise.resolve();
    });
    await act(async () => {
      await waitUntilReady();
    });

    await waitFor(() => {
      expect(mockGetAllProviderModels).toHaveBeenCalledWith({
        forceRefresh: true,
      });
    });
    unmount();
  });

  it('clears search on first Escape and closes dialog on Escape when search is empty', async () => {
    const { lastFrame, stdin, waitUntilReady, unmount } = await renderDialog();

    await act(async () => {
      stdin.write('groq');
    });
    await waitUntilReady();
    expect(lastFrame()).toContain('groq');

    await act(async () => {
      stdin.write('\u001B');
    });
    await waitUntilReady();
    expect(mockOnClose).not.toHaveBeenCalled();

    await act(async () => {
      stdin.write('\u001B');
    });
    await waitUntilReady();

    expect(mockOnClose).toHaveBeenCalled();
    unmount();
  });

  it('renders custom model entry subview and submits non-NVIDIA custom model IDs', async () => {
    const { lastFrame, stdin, waitUntilReady, unmount } = await renderDialog();

    await waitFor(() => {
      expect(lastFrame()).toContain('Nemotron 3 Ultra');
    });

    // Type immediately to filter to Groq custom model action
    await act(async () => {
      stdin.write('Custom Groq');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(lastFrame()).toContain('Custom Groq model ID');
    });

    await act(async () => {
      stdin.write('\r');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(lastFrame()).toContain('Enter Groq model identifier');
    });

    await act(async () => {
      stdin.write('deepseek-r1-distill-llama-70b');
    });
    await waitUntilReady();

    await act(async () => {
      stdin.write('\r');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(mockSelectModel).toHaveBeenCalledWith(
        {
          providerId: GROQ_PROVIDER_ID,
          modelId: 'deepseek-r1-distill-llama-70b',
        },
        expect.objectContaining({ isTemporary: true }),
      );
      expect(mockOnClose).toHaveBeenCalled();
    });
    unmount();
  }, 15_000);

  it('renders thinking effort and context window subviews', async () => {
    const mockSetThinkingEffort = vi.fn();
    const { lastFrame, stdin, waitUntilReady, unmount } = await renderDialog({
      setThinkingEffort: mockSetThinkingEffort,
    });

    await waitFor(() => {
      expect(lastFrame()).toContain('Nemotron 3 Ultra');
    });

    // Filter directly to Thinking effort action
    await act(async () => {
      stdin.write('Thinking effort');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(lastFrame()).toContain('Thinking effort');
    });

    await act(async () => {
      stdin.write('\r');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(lastFrame()).toContain('Thinking Effort');
      expect(lastFrame()).toContain('high');
    });

    // Escape goes back to browse view without closing dialog
    await act(async () => {
      stdin.write('\u001B');
    });
    await waitUntilReady();

    await waitFor(() => {
      expect(lastFrame()).toContain('Select Model');
    });
    expect(mockOnClose).not.toHaveBeenCalled();
    unmount();
  }, 15_000);

  it('switches to the Free category tab with Right arrow and shows free TokenRouter models with metadata', async () => {
    const { lastFrame, stdin, waitUntilReady, unmount } = await renderDialog();

    await waitFor(() => {
      const output = lastFrame();
      expect(output).toContain('Free');
      expect(output).toContain('Nemotron 3 Ultra');
    });

    // Switch from All tab to Free tab
    await act(async () => {
      stdin.write('\u001B[C');
    });
    await waitUntilReady();

    await waitFor(() => {
      const output = lastFrame();
      expect(output).toContain('[Free]');
      expect(output).toContain('DeepSeek V4.1 Flash 1017');
      expect(output).toContain('Llama 3.3 Free');
      expect(output).not.toContain('GLM 5.3');
      expect(output).not.toContain('Nemotron 3 Ultra');
    });
    unmount();
  }, 15_000);
});
