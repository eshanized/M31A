import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders } from '../../test-utils/render.js';
import {
  SessionBrowserView,
  useSessionBrowserState,
} from './SessionBrowser.js';
import type { SessionInfo } from '../../utils/sessionUtils.js';

vi.mock('../hooks/useTerminalSize.js', () => ({
  useTerminalSize: () => ({ columns: 90, rows: 24 }),
}));

const FIXED_TIME = '2026-12-16T10:00:00.000Z';

function makeSession(overrides: Partial<SessionInfo>): SessionInfo {
  return {
    id: 'session-1',
    file: 'session-1',
    fileName: 'session-1.json',
    startTime: FIXED_TIME,
    lastUpdated: FIXED_TIME,
    messageCount: 8,
    displayName: 'Audit UI snapshots',
    firstUserMessage: 'Audit UI snapshots across M31A',
    isCurrentSession: false,
    index: 0,
    ...overrides,
  };
}

function Harness({
  sessions = [],
  loading = false,
  error = null,
  searchQuery = '',
  isSearchMode = false,
  pendingDeleteSession = null,
  terminalWidth = 90,
}: {
  sessions?: SessionInfo[];
  loading?: boolean;
  error?: string | null;
  searchQuery?: string;
  isSearchMode?: boolean;
  pendingDeleteSession?: SessionInfo | null;
  terminalWidth?: number;
}) {
  const state = useSessionBrowserState(sessions, loading, error);
  const patchedState = {
    ...state,
    terminalWidth,
    searchQuery,
    isSearchMode,
    pendingDeleteSession,
  };
  return <SessionBrowserView state={patchedState} />;
}

describe('<SessionBrowserView /> visual snapshots', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T10:30:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('matches empty state snapshot', async () => {
    const renderResult = await renderWithProviders(<Harness sessions={[]} />, {
      width: 90,
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches loading state snapshot', async () => {
    const renderResult = await renderWithProviders(<Harness loading />, {
      width: 90,
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches error state snapshot', async () => {
    const renderResult = await renderWithProviders(
      <Harness error="Failed to read session directory: permission denied" />,
      { width: 90 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches session list with current session and delete confirmation', async () => {
    const current = makeSession({
      id: 'session-cur',
      displayName: 'Current workspace session',
      isCurrentSession: true,
      messageCount: 14,
      index: 0,
    });
    const other = makeSession({
      id: 'session-old',
      displayName: 'Refactor provider discovery',
      messageCount: 32,
      lastUpdated: '2026-12-15T09:00:00.000Z',
      index: 1,
    });

    const renderResult = await renderWithProviders(
      <Harness sessions={[current, other]} />,
      { width: 90 },
    );
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();

    const confirmResult = await renderWithProviders(
      <Harness sessions={[current, other]} pendingDeleteSession={other} />,
      { width: 90 },
    );
    await expect(confirmResult).toMatchSvgSnapshot();
    confirmResult.unmount();
  });

  it('matches search mode and narrow terminal snapshots', async () => {
    const sessions = [
      makeSession({
        id: 'session-a',
        displayName: 'Snapshot audit and sidebar visual coverage',
        index: 0,
      }),
      makeSession({
        id: 'session-b',
        displayName: 'Fix MCP OAuth refresh bug',
        index: 1,
      }),
    ];

    const searchResult = await renderWithProviders(
      <Harness sessions={sessions} isSearchMode searchQuery="sidebar" />,
      { width: 90 },
    );
    await expect(searchResult).toMatchSvgSnapshot();
    searchResult.unmount();

    const narrowResult = await renderWithProviders(
      <Harness sessions={sessions} terminalWidth={56} />,
      { width: 56 },
    );
    await expect(narrowResult).toMatchSvgSnapshot();
    narrowResult.unmount();
  });
});
