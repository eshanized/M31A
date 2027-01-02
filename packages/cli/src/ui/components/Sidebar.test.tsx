import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useIsScreenReaderEnabled } from 'ink';
import { renderWithProviders } from '../../test-utils/render.js';
import { Sidebar } from './Sidebar.js';
import { Icons } from '../icons/index.js';
import { getProviderKeyStatuses } from './statusColumns.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { ApprovalMode, AuthType, type Config } from '@m31a/core';

vi.mock('ink', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ink')>();
  return {
    ...actual,
    useIsScreenReaderEnabled: vi.fn(() => false),
  };
});

function createMockConfig(overrides: Record<string, unknown> = {}): Config {
  return {
    getTargetDir: () => '/home/user/workspace/M31A',
    getDebugMode: () => false,
    getModel: () => 'nvidia/nemotron-3-ultra-550b-a55b',
    isTrustedFolder: () => true,
    getMcpClientManager: () => undefined,
    getMcpServers: () => ({}),
    getPromptRegistry: () => ({ getAllPrompts: () => [] }),
    getExtensionRegistryURI: () => undefined,
    getContentGeneratorConfig: () => ({ authType: AuthType.USE_NVIDIA_NIM }),
    getSandboxEnabled: () => false,
    getSessionId: () => '12345678-abcd-ef00',
    ...overrides,
  } as unknown as Config;
}

const mockConfig = createMockConfig();

describe('<Sidebar />', () => {
  beforeEach(() => {
    vi.mocked(useIsScreenReaderEnabled).mockReturnValue(false);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('renders full-height vertical M31A sidebar with workspace telemetry', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={30} />,
      {
        config: mockConfig,
        settings: createMockSettings({}),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          branchName: 'master',
          history: [{ id: 1, type: 'user', text: 'hi' }],
          sessionStats: {
            sessionId: '12345678-abcd-ef00',
            sessionStartTime: new Date(),
            promptCount: 1,
            lastPromptTokenCount: 1200,
            metrics: {
              models: {},
              tools: {
                totalCalls: 0,
                totalSuccess: 0,
                totalFail: 0,
                totalDurationMs: 0,
                totalDecisions: {
                  accept: 0,
                  reject: 0,
                  modify: 0,
                  auto_accept: 0,
                },
                byName: {},
              },
              files: { totalLinesAdded: 0, totalLinesRemoved: 0 },
            },
          },
        },
      },
    );

    const frame = lastFrame();
    expect(frame).toContain('M31A');
    expect(frame).toContain('NIM');
    expect(frame).toContain('master');
    expect(frame).toContain('turns');
    expect(frame).toMatch(/turns[\s\S]*\b1\b/);
    expect(frame).toContain('Alt+S hide');
    expect(frame).toContain('nvidia/nemotron-3-ultra');
    expect(frame).not.toContain('/model');
    expect(frame).not.toContain('/settings · /sidebar');
    unmount();
  });

  it('shows absolute context usage that fits the sidebar value width', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={30} />,
      {
        config: mockConfig,
        settings: createMockSettings({
          ui: {
            sidebar: {
              items: [
                'workspace',
                'git-branch',
                'sandbox',
                'model-name',
                'context-used',
              ],
            },
          },
        }),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          branchName: 'master',
          history: [{ id: 1, type: 'user', text: 'hi' }],
          sessionStats: {
            sessionId: '12345678-abcd-ef00',
            sessionStartTime: new Date(),
            promptCount: 1,
            lastPromptTokenCount: 1200,
            metrics: {
              models: {},
              tools: {
                totalCalls: 0,
                totalSuccess: 0,
                totalFail: 0,
                totalDurationMs: 0,
                totalDecisions: {
                  accept: 0,
                  reject: 0,
                  modify: 0,
                  auto_accept: 0,
                },
                byName: {},
              },
              files: { totalLinesAdded: 0, totalLinesRemoved: 0 },
            },
          },
        },
      },
    );

    const frame = lastFrame();
    // Width 30 leaves 19 columns for the value after the "context" label:
    // used/total and percentage fit, the remaining figure is omitted.
    expect(frame).toContain('1.2k /');
    expect(frame).toContain('(0%)');
    expect(frame).not.toContain('left');
    unmount();
  });

  it('renders compact sidebar without bottom shortcut row', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={30} compact />,
      {
        config: mockConfig,
        settings: createMockSettings({}),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          branchName: 'master',
          history: [],
        },
      },
    );

    const frame = lastFrame();
    expect(frame).toContain('M31A');
    expect(frame).not.toContain('turns:');
    unmount();
  });

  it('does not render model, session ID, or context usage when omitted from sidebar items', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={32} />,
      {
        config: mockConfig,
        settings: createMockSettings({
          ui: { sidebar: { items: ['workspace'] } },
        }),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          history: [{ id: 1, type: 'user', text: 'hi' }],
          sessionStats: {
            sessionId: '12345678-abcd-ef00',
            sessionStartTime: new Date(),
            promptCount: 1,
            lastPromptTokenCount: 1200,
            metrics: {
              models: {},
              tools: {
                totalCalls: 0,
                totalSuccess: 0,
                totalFail: 0,
                totalDurationMs: 0,
                totalDecisions: {
                  accept: 0,
                  reject: 0,
                  modify: 0,
                  auto_accept: 0,
                },
                byName: {},
              },
              files: { totalLinesAdded: 0, totalLinesRemoved: 0 },
            },
          },
        },
      },
    );

    const frame = lastFrame();
    expect(frame).toContain('M31A');
    expect(frame).not.toContain('nemotron');
    expect(frame).not.toContain('ses:12345678');
    expect(frame).not.toContain('context');
    unmount();
  });

  it('returns null when screen reader is enabled', async () => {
    vi.mocked(useIsScreenReaderEnabled).mockReturnValue(true);
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={30} />,
      {
        config: mockConfig,
        settings: createMockSettings({}),
      },
    );

    expect(lastFrame({ allowEmpty: true })).toBe('');
    unmount();
  });

  it('shows NVIDIA NIM key status without leaking key and runtime mode badges', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-super-secret-token');
    vi.stubEnv('M31A_REDUCED_MOTION', '1');
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={32} />,
      {
        config: mockConfig,
        settings: createMockSettings({}),
        inputState: {
          shellModeActive: true,
          copyModeEnabled: true,
        },
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          history: [],
        },
      },
    );

    const frame = lastFrame();
    expect(frame).toContain(`NIM · key ${Icons.success}`);
    expect(frame).not.toContain('nvapi-super-secret');
    expect(frame).toContain('[! shell]');
    expect(frame).toContain('[copy]');
    expect(frame).toContain('[reduced-motion]');
    vi.unstubAllEnvs();
    unmount();
  });

  it('shows total and thinking tokens in both modes only when token-count is selected', async () => {
    const models = {
      'nvidia/nemotron-3-ultra-550b-a55b': {
        api: { totalRequests: 2, totalErrors: 0, totalLatencyMs: 500 },
        tokens: {
          input: 800,
          prompt: 800,
          candidates: 700,
          total: 1500,
          cached: 0,
          thoughts: 320,
          tool: 0,
        },
        roles: {},
      },
    };
    const sessionStats = {
      sessionId: '12345678-abcd-ef00',
      sessionStartTime: new Date(),
      promptCount: 2,
      lastPromptTokenCount: 800,
      metrics: {
        models,
        tools: {
          totalCalls: 0,
          totalSuccess: 0,
          totalFail: 0,
          totalDurationMs: 0,
          totalDecisions: {
            accept: 0,
            reject: 0,
            modify: 0,
            auto_accept: 0,
          },
          byName: {},
        },
        files: { totalLinesAdded: 0, totalLinesRemoved: 0 },
      },
    };

    const tokenSettings = createMockSettings({
      ui: { sidebar: { items: ['workspace', 'token-count'] } },
    });
    const fullRender = await renderWithProviders(<Sidebar width={30} />, {
      config: mockConfig,
      settings: tokenSettings,
      uiState: {
        currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
        history: [],
        sessionStats,
      },
    });
    expect(fullRender.lastFrame()).toContain('tokens');
    expect(fullRender.lastFrame()).toContain('1.5k');
    expect(fullRender.lastFrame()).toContain('320 think');
    fullRender.unmount();

    const compactRender = await renderWithProviders(
      <Sidebar width={30} compact />,
      {
        config: mockConfig,
        settings: tokenSettings,
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          history: [],
          sessionStats,
        },
      },
    );
    expect(compactRender.lastFrame()).toContain('tokens:');
    expect(compactRender.lastFrame()).toContain('1.5k tok');
    expect(compactRender.lastFrame()).toContain('think:');
    expect(compactRender.lastFrame()).toContain('320 tok');
    compactRender.unmount();

    // Without the token-count item, neither total nor thinking tokens are
    // reintroduced by a fallback.
    const omittedRender = await renderWithProviders(<Sidebar width={30} />, {
      config: mockConfig,
      settings: createMockSettings({
        ui: { sidebar: { items: ['workspace'] } },
      }),
      uiState: {
        currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
        history: [],
        sessionStats,
      },
    });
    expect(omittedRender.lastFrame()).not.toContain('1.5k');
    expect(omittedRender.lastFrame()).not.toContain('think');
    expect(omittedRender.lastFrame()).not.toContain('320 tok');
    expect(omittedRender.lastFrame()).not.toContain('320 think');
    omittedRender.unmount();
  });

  it('omits the token row in compact mode when no tokens have been used yet', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={30} compact />,
      {
        config: mockConfig,
        settings: createMockSettings({
          ui: { sidebar: { items: ['token-count'] } },
        }),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          history: [],
        },
      },
    );

    const frame = lastFrame();
    expect(frame).not.toContain('0 tok');
    expect(frame).not.toContain('think:');
    unmount();
  });

  it('formats approval mode labels consistently instead of raw enum names', async () => {
    const defaultRender = await renderWithProviders(<Sidebar width={30} />, {
      config: mockConfig,
      settings: createMockSettings({}),
      uiState: {
        showApprovalModeIndicator: ApprovalMode.DEFAULT,
        history: [],
      },
    });
    expect(defaultRender.lastFrame()).toContain('[act]');
    expect(defaultRender.lastFrame()).not.toContain('[default]');
    defaultRender.unmount();

    const autoEditRender = await renderWithProviders(<Sidebar width={30} />, {
      config: mockConfig,
      settings: createMockSettings({}),
      uiState: {
        showApprovalModeIndicator: ApprovalMode.AUTO_EDIT,
        history: [],
      },
    });
    expect(autoEditRender.lastFrame()).toContain('[auto-edit]');
    expect(autoEditRender.lastFrame()).not.toContain('[autoEdit]');
    autoEditRender.unmount();
  });

  it('uses restrained workspace label and quiet left divider without 4-sided box', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={26} />,
      {
        config: mockConfig,
        settings: createMockSettings({}),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          branchName: 'master',
          history: [],
        },
      },
    );

    const frame = lastFrame();
    expect(frame).toContain('/home/.../M31A');
    expect(frame).toContain('master');
    expect(frame).not.toContain('workspace (/directory)');
    expect(frame).not.toContain('┏');
    expect(frame).not.toContain('┗');
    expect(frame).toContain('│');
    unmount();
  });

  it('shows only the active provider badge and never leaks key values', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-secret-key');
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-secret-key');
    vi.stubEnv('FREEAI_API_KEY', '');

    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={34} />,
      {
        config: mockConfig,
        settings: createMockSettings({}),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          terminalHeight: 32,
          history: [],
        },
      },
    );

    const frame = lastFrame();
    expect(frame).toContain(`NIM · key ${Icons.success}`);
    expect(frame).not.toContain('api keys (');
    expect(frame).not.toContain('Groq');
    expect(frame).not.toContain('TokenRouter');
    expect(frame).not.toContain('Cloudflare Workers AI');
    expect(frame).not.toContain('nvapi-secret-key');
    expect(frame).not.toContain('sk-or-secret-key');
    unmount();
  });

  it('counts Cloudflare configured via config-env Account ID when process env lacks it', () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf-secret-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', undefined);
    const cfg = createMockConfig({
      env: { CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef' },
    });
    const statuses = getProviderKeyStatuses(cfg, {});
    expect(
      statuses.find((s) => s.id === 'cloudflare-workers-ai')?.configured,
    ).toBe(true);

    // Neither process env nor config env provides the Account ID: the
    // fallback empty string is not a valid account ID.
    const withoutAccount = getProviderKeyStatuses(createMockConfig(), {});
    expect(
      withoutAccount.find((s) => s.id === 'cloudflare-workers-ai')?.configured,
    ).toBe(false);

    // A provider-config entry for the builtin supplies its API key via
    // customCfg (defined-side of the optional chain).
    const withCustomCfg = createMockConfig({
      env: { CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef' },
      getProviders: () => ({
        'cloudflare-workers-ai': {
          id: 'cloudflare-workers-ai',
          displayName: 'Cloudflare Workers AI',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'cf-custom-key',
        },
      }),
    });
    const withCustom = getProviderKeyStatuses(withCustomCfg, {});
    expect(
      withCustom.find((s) => s.id === 'cloudflare-workers-ai')?.configured,
    ).toBe(true);
  });

  it('does not render an API key list in compact mode', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-secret-key');
    vi.stubEnv('GROQ_API_KEY', 'gsk-secret-key');

    const compactRender = await renderWithProviders(
      <Sidebar width={32} compact />,
      {
        config: mockConfig,
        settings: createMockSettings({}),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          history: [],
        },
      },
    );
    const compactFrame = compactRender.lastFrame();
    expect(compactFrame).toContain(`NIM · key ${Icons.success}`);
    expect(compactFrame).not.toContain('keys:');
    expect(compactFrame).not.toContain('api keys');
    compactRender.unmount();
  });

  it('hides provider badge, session status, and footer when display toggles are off', async () => {
    vi.stubEnv('NVIDIA_API_KEY', 'nvapi-secret-key');
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={34} />,
      {
        config: mockConfig,
        settings: createMockSettings({
          ui: {
            sidebar: {
              showProviderBadge: false,
              showSessionStatus: false,
              showFooter: false,
            },
          },
        }),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          terminalHeight: 32,
          m31aMdFileCount: 1,
          contextFileNames: ['M31A.md'],
          history: [{ id: 1, type: 'user', text: 'hi' }],
        },
      },
    );

    const frame = lastFrame();
    expect(frame).toContain('M31A');
    expect(frame).not.toMatch(/NIM · key/);
    expect(frame).not.toContain('SETUP');
    expect(frame).not.toContain('api keys (');
    expect(frame).not.toContain('M31A.md file');
    expect(frame).not.toContain('turns:');
    expect(frame).not.toContain('Alt+S hide');
    unmount();
  });

  it('recognizes stored keychain keys and catalogue snapshots in getProviderKeyStatuses', () => {
    const cfg = createMockConfig({
      getActiveProvider: () => 'groq',
      getModelCatalogueService: () => ({
        getSnapshotSync: (id: string) =>
          id === 'tokenrouter' ? { status: 'connected' } : undefined,
      }),
    });

    const statuses = getProviderKeyStatuses(cfg, {
      'nvidia-nim': true,
    });
    const byId = new Map(statuses.map((s) => [s.id, s]));

    expect(byId.get('nvidia-nim')?.configured).toBe(true);
    expect(byId.get('groq')?.active).toBe(true);
    expect(byId.get('groq')?.configured).toBe(false);
    expect(byId.get('openrouter')?.configured).toBe(false);
    expect(byId.get('tokenrouter')?.configured).toBe(true);
  });
});
