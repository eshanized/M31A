import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Text } from 'ink';
import { AuthType, type Config } from '@m31a/core';
import { renderWithProviders } from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { DefaultAppLayout } from './DefaultAppLayout.js';
import { StreamingState } from '../types.js';
import { useAlternateBuffer } from '../hooks/useAlternateBuffer.js';

// Keep non-Sidebar layout slots deterministic so the real Sidebar integration
// is validated cleanly beside main content and composer.
vi.mock('../hooks/useAlternateBuffer.js', () => ({
  useAlternateBuffer: vi.fn(() => false),
}));

vi.mock('../hooks/useFlickerDetector.js', () => ({
  useFlickerDetector: vi.fn(),
}));

vi.mock('../components/MainContent.js', () => ({
  MainContent: () => <Text>Main conversation content</Text>,
}));

vi.mock('../components/Composer.js', () => ({
  Composer: () => <Text>{'> Type your message...'}</Text>,
}));

vi.mock('../components/Notifications.js', () => ({
  Notifications: () => null,
}));

vi.mock('../components/DialogManager.js', () => ({
  DialogManager: () => <Text>[Active Dialog]</Text>,
}));

vi.mock('../components/ExitWarning.js', () => ({
  ExitWarning: () => null,
}));

vi.mock('../components/CopyModeWarning.js', () => ({
  CopyModeWarning: () => null,
}));

vi.mock('../components/BackgroundTaskDisplay.js', () => ({
  BackgroundTaskDisplay: () => <Text>[Background Task Output]</Text>,
}));

function createMockConfig(): Config {
  return {
    getTargetDir: () => '/home/dev/workspace/M31A',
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
    getSkillManager: () => ({
      getSkills: () => [],
      getDisplayableSkills: () => [],
    }),
    getAccessibility: () => ({ enableLoadingPhrases: false }),
    toolRegistry: { getAllTools: () => [] },
  } as unknown as Config;
}

describe('<DefaultAppLayout /> with real <Sidebar />', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');
    vi.mocked(useAlternateBuffer).mockReturnValue(false);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const baseUiState = {
    branchName: 'master',
    currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    history: [{ id: 1, type: 'user' as const, text: 'hello' }],
    pendingHistoryItems: [],
    slashCommands: [],
    constrainHeight: false,
    availableTerminalHeight: 20,
    activePtyId: undefined,
    isBackgroundTaskVisible: true,
    isBackgroundTaskListOpen: false,
    embeddedShellFocused: false,
    dialogsVisible: false,
    customDialog: null,
    historyManager: {
      addItem: vi.fn(),
      history: [],
      updateItem: vi.fn(),
      clearItems: vi.fn(),
      loadHistory: vi.fn(),
    },
    m31aMdFileCount: 1,
    contextFileNames: ['M31A.md'],
    backgroundTaskCount: 0,
    showApprovalModeIndicator: undefined,
    sessionStats: {
      sessionId: '12345678-abcd-ef00',
      sessionStartTime: new Date('2026-12-16T10:00:00.000Z'),
      promptCount: 1,
      lastPromptTokenCount: 1500,
      metrics: {
        models: {},
        tools: {
          totalCalls: 0,
          totalSuccess: 0,
          totalFail: 0,
          totalDurationMs: 0,
          totalDecisions: { accept: 0, reject: 0, modify: 0, auto_accept: 0 },
          byName: {},
        },
        files: { totalLinesAdded: 0, totalLinesRemoved: 0 },
      },
    },
  };

  const settings = createMockSettings({
    ui: {
      showUserIdentity: false,
      sidebar: {
        items: ['workspace', 'git-branch', 'model-name', 'context-used'],
      },
    },
  });

  it('renders full real Sidebar in alternate buffer split layout', async () => {
    vi.mocked(useAlternateBuffer).mockReturnValue(true);

    const renderResult = await renderWithProviders(<DefaultAppLayout />, {
      config: createMockConfig(),
      settings,
      width: 100,
      uiState: {
        ...baseUiState,
        terminalWidth: 100,
        terminalHeight: 24,
        mainAreaWidth: 69,
        sidebarWidth: 30,
      },
    });

    const frame = renderResult.lastFrame();
    expect(frame).toContain('Main conversation content');
    expect(frame).toContain('Type your message...');
    expect(frame).toContain('M31A');
    expect(frame).toContain('Alt+S hide');
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders compact real Sidebar beside composer in inline layout', async () => {
    vi.mocked(useAlternateBuffer).mockReturnValue(false);

    const renderResult = await renderWithProviders(<DefaultAppLayout />, {
      config: createMockConfig(),
      settings,
      width: 100,
      uiState: {
        ...baseUiState,
        terminalWidth: 100,
        terminalHeight: 24,
        mainAreaWidth: 69,
        sidebarWidth: 30,
      },
    });

    const frame = renderResult.lastFrame();
    expect(frame).toContain('Main conversation content');
    expect(frame).toContain('M31A');
    expect(frame).not.toContain('Alt+S hide');
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('hides Sidebar when sidebarWidth is 0', async () => {
    vi.mocked(useAlternateBuffer).mockReturnValue(true);

    const renderResult = await renderWithProviders(<DefaultAppLayout />, {
      config: createMockConfig(),
      settings,
      width: 80,
      uiState: {
        ...baseUiState,
        terminalWidth: 80,
        terminalHeight: 20,
        mainAreaWidth: 80,
        sidebarWidth: 0,
      },
    });

    const frame = renderResult.lastFrame();
    expect(frame).not.toContain('Alt+S hide');
    expect(frame).toContain('Main conversation content');
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('renders active dialog beside full real Sidebar', async () => {
    vi.mocked(useAlternateBuffer).mockReturnValue(true);

    const renderResult = await renderWithProviders(<DefaultAppLayout />, {
      config: createMockConfig(),
      settings,
      width: 100,
      uiState: {
        ...baseUiState,
        terminalWidth: 100,
        terminalHeight: 24,
        mainAreaWidth: 69,
        sidebarWidth: 30,
        dialogsVisible: true,
        streamingState: StreamingState.Idle,
      },
    });

    const frame = renderResult.lastFrame();
    expect(frame).toContain('[Active Dialog]');
    expect(frame).toContain('Alt+S hide');
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
