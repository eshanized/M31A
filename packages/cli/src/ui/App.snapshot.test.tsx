import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type React from 'react';
import { Text, useIsScreenReaderEnabled, type DOMElement } from 'ink';
import {
  AuthType,
  CoreToolCallStatus,
  WarningPriority,
  makeFakeConfig,
  type Config,
} from '@m31a/core';
import { renderWithProviders } from '../test-utils/render.js';
import { createMockSettings } from '../test-utils/settings.js';
import { App } from './App.js';
import { StreamingState, type HistoryItem } from './types.js';
import type { UIState } from './contexts/UIStateContext.js';
import type { BackgroundTask } from './hooks/useExecutionLifecycle.js';

vi.mock('ink', async (importOriginal) => {
  const original = await importOriginal<typeof import('ink')>();
  return {
    ...original,
    useIsScreenReaderEnabled: vi.fn(() => false),
  };
});

// Keep heavy interactive slots deterministic while rendering real App,
// DefaultAppLayout, ScreenReaderAppLayout, Sidebar, Notifications,
// HistoryItemDisplay, ToolConfirmationQueue, and QuittingDisplay.
vi.mock('./components/Composer.js', () => ({
  Composer: () => <Text>{'> Ask M31A anything...'}</Text>,
}));

vi.mock('./components/DialogManager.js', () => ({
  DialogManager: () => <Text>[Active Dialog Manager]</Text>,
}));

const FIXED_TIME = new Date('2026-12-16T10:00:00.000Z');

function createMockConfig({
  useAlternateBuffer = true,
  useBackgroundColor = false,
}: {
  useAlternateBuffer?: boolean;
  useBackgroundColor?: boolean;
} = {}): Config {
  const config = makeFakeConfig({
    useAlternateBuffer,
    useBackgroundColor,
    useTerminalBuffer: false,
  });
  vi.spyOn(config, 'getTargetDir').mockReturnValue('/home/dev/workspace/M31A');
  vi.spyOn(config, 'getProjectRoot').mockReturnValue(
    '/home/dev/workspace/M31A',
  );
  vi.spyOn(config, 'getDebugMode').mockReturnValue(false);
  vi.spyOn(config, 'getModel').mockReturnValue(
    'nvidia/nemotron-3-ultra-550b-a55b',
  );
  vi.spyOn(config, 'getActiveProvider').mockReturnValue('nvidia-nim');
  vi.spyOn(config, 'getProvider').mockReturnValue('nvidia-nim');
  vi.spyOn(config, 'getProviders').mockReturnValue({});
  vi.spyOn(config, 'isTrustedFolder').mockReturnValue(true);
  vi.spyOn(config, 'getMcpClientManager').mockReturnValue(undefined);
  vi.spyOn(config, 'getMcpServers').mockReturnValue({});
  vi.spyOn(config, 'getContentGeneratorConfig').mockReturnValue({
    authType: AuthType.USE_NVIDIA_NIM,
  } as ReturnType<Config['getContentGeneratorConfig']>);
  vi.spyOn(config, 'getSandboxEnabled').mockReturnValue(false);
  vi.spyOn(config, 'getSessionId').mockReturnValue('12345678-abcd-ef00');
  vi.spyOn(config, 'getScreenReader').mockReturnValue(false);
  vi.spyOn(config, 'getAccessibility').mockReturnValue({
    enableLoadingPhrases: false,
  });
  return config;
}

function createBaseUiState(overrides: Partial<UIState> = {}): Partial<UIState> {
  return {
    streamingState: StreamingState.Idle,
    cleanUiDetailsVisible: false,
    quittingMessages: null,
    dialogsVisible: false,
    customDialog: null,
    mainControlsRef: vi.fn(),
    rootUiRef: {
      current: null,
    } as unknown as React.MutableRefObject<DOMElement | null>,
    historyManager: {
      addItem: vi.fn(),
      history: [],
      updateItem: vi.fn(),
      clearItems: vi.fn(),
      loadHistory: vi.fn(),
    },
    history: [],
    pendingHistoryItems: [],
    pendingM31aHistoryItems: [],
    bannerData: { defaultText: '', warningText: '' },
    bannerVisible: false,
    backgroundTasks: new Map<number, BackgroundTask>(),
    activeBackgroundTaskPid: null,
    backgroundTaskHeight: 0,
    isBackgroundTaskVisible: false,
    isBackgroundTaskListOpen: false,
    embeddedShellFocused: false,
    constrainHeight: false,
    availableTerminalHeight: 24,
    branchName: 'master',
    currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    m31aMdFileCount: 1,
    contextFileNames: ['M31A.md'],
    backgroundTaskCount: 0,
    showFullTodos: false,
    showApprovalModeIndicator: undefined,
    initError: null,
    updateInfo: null,
    ctrlCPressedOnce: false,
    ctrlDPressedOnce: false,
    transientMessage: null,
    queueErrorMessage: null,
    showIsExpandableHint: false,
    sessionStats: {
      sessionId: '12345678-abcd-ef00',
      sessionStartTime: FIXED_TIME,
      promptCount: 1,
      lastPromptTokenCount: 2400,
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
    ...overrides,
  };
}

describe('<App /> shell visual snapshots', () => {
  beforeEach(() => {
    vi.stubEnv('NVIDIA_API_KEY', 'test-placeholder-nim-key');
    vi.mocked(useIsScreenReaderEnabled).mockReturnValue(false);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const altSettings = createMockSettings({
    ui: {
      useAlternateBuffer: true,
      showUserIdentity: false,
      sidebar: {
        items: ['workspace', 'git-branch', 'model-name', 'context-used'],
      },
    },
  });

  const inlineSettings = createMockSettings({
    ui: {
      useAlternateBuffer: false,
      showUserIdentity: false,
      sidebar: {
        items: ['workspace', 'git-branch', 'model-name', 'context-used'],
      },
    },
  });

  it('matches default alternate-buffer startup screen with full Sidebar', async () => {
    const renderResult = await renderWithProviders(<App />, {
      config: createMockConfig({ useAlternateBuffer: true }),
      settings: altSettings,
      width: 110,
      uiState: createBaseUiState({
        terminalWidth: 110,
        terminalHeight: 28,
        mainAreaWidth: 79,
        sidebarWidth: 30,
      }),
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches inline buffer with conversation history and compact Sidebar', async () => {
    const history: HistoryItem[] = [
      { id: 1, type: 'user', text: 'Summarize the Sidebar architecture.' },
      {
        id: 2,
        type: 'm31a',
        text: 'The `Sidebar` renders telemetry sections from `statusColumns.tsx` and optionally includes `McpSidebarSection`.',
      },
    ];
    const renderResult = await renderWithProviders(<App />, {
      config: createMockConfig({ useAlternateBuffer: false }),
      settings: inlineSettings,
      width: 100,
      uiState: createBaseUiState({
        terminalWidth: 100,
        terminalHeight: 24,
        mainAreaWidth: 69,
        sidebarWidth: 30,
        history,
      }),
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches layout with sidebar disabled and notifications visible', async () => {
    const renderResult = await renderWithProviders(<App />, {
      config: createMockConfig({ useAlternateBuffer: true }),
      settings: altSettings,
      width: 90,
      appState: {
        version: '2.6.3',
        startupWarnings: [
          {
            id: 'warn-1',
            message: 'Workspace config uses a deprecated key.',
            priority: WarningPriority.High,
          },
        ],
      },
      uiState: createBaseUiState({
        terminalWidth: 90,
        terminalHeight: 24,
        mainAreaWidth: 90,
        sidebarWidth: 0,
        updateInfo: {
          message: 'M31A v2.7.0 is available. Run npm update -g @m31a/cli.',
          update: {
            latest: '2.7.0',
            current: '2.6.3',
            type: 'minor',
            name: '@m31a/cli',
          },
        },
      }),
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches pending tool confirmation in app shell', async () => {
    const toolCalls = [
      {
        callId: 'call-1',
        name: 'run_shell_command',
        description: 'Run unit tests',
        status: CoreToolCallStatus.AwaitingApproval,
        resultDisplay: '',
        confirmationDetails: {
          type: 'exec' as const,
          title: 'Confirm execution',
          command: 'npm test',
          rootCommand: 'npm',
          rootCommands: ['npm'],
        },
      },
    ];

    const renderResult = await renderWithProviders(<App />, {
      config: createMockConfig({ useAlternateBuffer: true }),
      settings: altSettings,
      width: 100,
      uiState: createBaseUiState({
        terminalWidth: 100,
        terminalHeight: 26,
        mainAreaWidth: 100,
        sidebarWidth: 0,
        streamingState: StreamingState.WaitingForConfirmation,
        pendingHistoryItems: [{ type: 'tool_group', tools: toolCalls }],
        pendingM31aHistoryItems: [{ type: 'tool_group', tools: toolCalls }],
      }),
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches streaming response state with dialog hidden', async () => {
    const renderResult = await renderWithProviders(<App />, {
      config: createMockConfig({ useAlternateBuffer: true }),
      settings: altSettings,
      width: 100,
      uiState: createBaseUiState({
        terminalWidth: 100,
        terminalHeight: 24,
        mainAreaWidth: 100,
        sidebarWidth: 0,
        streamingState: StreamingState.Responding,
        pendingHistoryItems: [
          {
            type: 'm31a',
            text: 'Generating visual snapshot tests for all core UI components...',
          },
        ],
      }),
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches screen-reader layout snapshot', async () => {
    vi.mocked(useIsScreenReaderEnabled).mockReturnValue(true);

    const renderResult = await renderWithProviders(<App />, {
      config: createMockConfig({ useAlternateBuffer: true }),
      settings: altSettings,
      width: 84,
      persistentState: {
        get: ((key: string) =>
          key === 'hasSeenScreenReaderNudge' ? true : undefined) as never,
      },
      uiState: createBaseUiState({
        terminalWidth: 84,
        terminalHeight: 24,
        mainAreaWidth: 84,
        sidebarWidth: 0,
        history: [{ id: 1, type: 'user', text: 'List workspace files' }],
      }),
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches narrow and short terminal snapshot', async () => {
    const renderResult = await renderWithProviders(<App />, {
      config: createMockConfig({ useAlternateBuffer: false }),
      settings: inlineSettings,
      width: 58,
      uiState: createBaseUiState({
        terminalWidth: 58,
        terminalHeight: 16,
        mainAreaWidth: 58,
        sidebarWidth: 0,
      }),
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches application shutdown snapshot', async () => {
    const renderResult = await renderWithProviders(<App />, {
      config: createMockConfig({ useAlternateBuffer: false }),
      settings: inlineSettings,
      width: 80,
      uiState: createBaseUiState({
        terminalWidth: 80,
        terminalHeight: 20,
        mainAreaWidth: 80,
        sidebarWidth: 0,
        quittingMessages: [
          { id: 1, type: 'info', text: 'Session saved. Goodbye!' },
        ],
      }),
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
