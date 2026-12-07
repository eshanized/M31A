import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { renderWithProviders } from '../../test-utils/render.js';
import * as SessionContext from '../contexts/SessionContext.js';
import { type SessionStatsState } from '../contexts/SessionContext.js';
import { Banner } from './Banner.js';
import { AppHeader } from './AppHeader.js';
import { ModelDialog } from './ModelDialog.js';
import { StatsDisplay } from './StatsDisplay.js';

// Mock the theme module
vi.mock('../semantic-colors.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../semantic-colors.js')>();
  return {
    ...original,
    theme: {
      ...original.theme,
      background: {
        ...original.theme.background,
        focus: '#004000',
      },
      ui: {
        ...original.theme.ui,
        focus: '#00ff00',
        gradient: [], // Empty array to potentially trigger the crash
      },
    },
  };
});

// Mock the context to provide controlled data for testing
vi.mock('../contexts/SessionContext.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionContext>();
  return {
    ...actual,
    useSessionStats: vi.fn(),
  };
});

const mockSessionStats: SessionStatsState = {
  sessionId: 'test-session',
  sessionStartTime: new Date(),
  lastPromptTokenCount: 0,
  promptCount: 0,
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
};

const useSessionStatsMock = vi.mocked(SessionContext.useSessionStats);
useSessionStatsMock.mockReturnValue({
  stats: mockSessionStats,
  getPromptCount: () => 0,
  startNewPrompt: vi.fn(),
});

describe('Gradient Crash Regression Tests', () => {
  it('<AppHeader /> should not crash when theme.ui.gradient is empty', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <AppHeader version="1.0.0" />,
      {
        width: 120,
      },
    );
    expect(lastFrame()).toBeDefined();
    unmount();
  });

  it('<ModelDialog /> should not crash when theme.ui.gradient is empty', async () => {
    let result!: Awaited<ReturnType<typeof renderWithProviders>>;
    await act(async () => {
      result = await renderWithProviders(
        <ModelDialog onClose={async () => {}} />,
        {
          width: 120,
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(result.lastFrame()).toBeDefined();
    await act(async () => {
      result.unmount();
    });
  });

  it('<Banner /> should not crash when theme.ui.gradient is empty', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <Banner bannerText="Test Banner" isWarning={false} width={80} />,
      {
        width: 120,
      },
    );
    expect(lastFrame()).toBeDefined();
    unmount();
  });

  it('<StatsDisplay /> should not crash when theme.ui.gradient is empty', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <StatsDisplay duration="1s" title="My Stats" />,
      {
        width: 120,
        uiState: {
          sessionStats: mockSessionStats,
        },
      },
    );
    expect(lastFrame()).toBeDefined();
    // Ensure title is rendered
    expect(lastFrame()).toContain('My Stats');
    unmount();
  });
});
