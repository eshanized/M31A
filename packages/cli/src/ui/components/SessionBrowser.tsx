import type React from 'react';
import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { useKeypress } from '../hooks/useKeypress.js';
import * as fs from 'node:fs';
import path from 'node:path';
import {
  isFtsAvailable,
  loadConversationRecord,
  partListUnionToString,
  updateStoredSessionHistoryMetadata,
  ExternalImportRegistry,
  type Config,
  type ExternalSessionSummary,
  type HistorySessionMetadata,
  type OpenCodeDiscoverySnapshot,
} from '@m31a/core';
import type { SessionInfo } from '../../utils/sessionUtils.js';
import {
  formatRelativeTime,
  getSessionFiles,
} from '../../utils/sessionUtils.js';
import { Icon, getIconGlyph, useIconMode } from '../icons/index.js';

/**
 * Props for the main SessionBrowser component.
 */
export interface SessionBrowserProps {
  /** Application configuration object */
  config: Config;
  /** Callback when user selects a session to resume */
  onResumeSession: (session: SessionInfo) => void;
  /** Callback when user selects an external OpenCode session to continue in M31A */
  onContinueExternalSession?: (
    session: ExternalSessionSummary,
    targetProjectDirectory?: string,
  ) => Promise<void>;
  /** Callback when user deletes a session */
  onDeleteSession: (session: SessionInfo) => Promise<void>;
  /** Callback when user exits the session browser */
  onExit: () => void;
  /**
   * Which view to show first: native M31A sessions (default) or the
   * external OpenCode sessions view (used by `/opencode`).
   */
  initialViewMode?: 'native' | 'external';
}

/**
 * Centralized state interface for SessionBrowser component.
 * Eliminates prop drilling by providing all state in a single object.
 */
export interface SessionBrowserState {
  // Data state
  /** All loaded sessions */
  sessions: SessionInfo[];
  /** Sessions after filtering and sorting */
  filteredAndSortedSessions: SessionInfo[];
  /** Whether the browser is showing archived sessions instead of active ones. */
  showArchived: boolean;
  /** Selected read-only transcript preview. */
  previewSession: SessionInfo | null;
  previewText: string;
  previewLoading: boolean;

  // UI state
  /** Whether sessions are currently loading */
  loading: boolean;
  /** Error message if loading failed */
  error: string | null;
  /** Index of currently selected session */
  activeIndex: number;
  /** Current scroll offset for pagination */
  scrollOffset: number;
  /** Terminal width for layout calculations */
  terminalWidth: number;

  // Search state
  /** Current search query string */
  searchQuery: string;
  /** Whether user is in search input mode */
  isSearchMode: boolean;
  /** Whether full content loading has completed or failed for this search. */
  hasLoadedFullContent: boolean;
  /** Whether full conversation content is currently being loaded for search. */
  loadingFullContent: boolean;
  /** Error from loading full conversation content for search. */
  searchError: string | null;
  /** Session awaiting explicit delete confirmation. */
  pendingDeleteSession: SessionInfo | null;
  /** Delete error that should not replace the session list. */
  deleteError: string | null;
  /** Retry counter for initial session-list loading. */
  loadRetryCount: number;

  // Sort state
  /** Current sort criteria */
  sortOrder: 'date' | 'messages' | 'name';
  /** Whether sort order is reversed */
  sortReverse: boolean;

  // Computed values
  /** Total number of filtered sessions */
  totalSessions: number;
  /** Start index for current page */
  startIndex: number;
  /** End index for current page */
  endIndex: number;
  /** Sessions visible on current page */
  visibleSessions: SessionInfo[];

  // State setters
  /** Update sessions array */
  setSessions: React.Dispatch<React.SetStateAction<SessionInfo[]>>;
  setShowArchived: React.Dispatch<React.SetStateAction<boolean>>;
  setPreviewSession: React.Dispatch<React.SetStateAction<SessionInfo | null>>;
  setPreviewText: React.Dispatch<React.SetStateAction<string>>;
  setPreviewLoading: React.Dispatch<React.SetStateAction<boolean>>;
  /** Update loading state */
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  /** Update error state */
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  /** Update active session index */
  setActiveIndex: React.Dispatch<React.SetStateAction<number>>;
  /** Update scroll offset */
  setScrollOffset: React.Dispatch<React.SetStateAction<number>>;
  /** Update search query */
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  /** Update search mode state */
  setIsSearchMode: React.Dispatch<React.SetStateAction<boolean>>;
  /** Update sort order */
  setSortOrder: React.Dispatch<
    React.SetStateAction<'date' | 'messages' | 'name'>
  >;
  /** Update sort reverse flag */
  setSortReverse: React.Dispatch<React.SetStateAction<boolean>>;
  setHasLoadedFullContent: React.Dispatch<React.SetStateAction<boolean>>;
  setLoadingFullContent: React.Dispatch<React.SetStateAction<boolean>>;
  setSearchError: React.Dispatch<React.SetStateAction<string | null>>;
  setPendingDeleteSession: React.Dispatch<
    React.SetStateAction<SessionInfo | null>
  >;
  setDeleteError: React.Dispatch<React.SetStateAction<string | null>>;
  setLoadRetryCount: React.Dispatch<React.SetStateAction<number>>;

  // External OpenCode session discovery state
  externalDiscoverySupported?: boolean;
  viewMode?: 'native' | 'external';
  setViewMode?: React.Dispatch<React.SetStateAction<'native' | 'external'>>;
  externalSnapshot?: OpenCodeDiscoverySnapshot | null;
  setExternalSnapshot?: React.Dispatch<
    React.SetStateAction<OpenCodeDiscoverySnapshot | null>
  >;
  externalSessions?: ExternalSessionSummary[];
  setExternalSessions?: React.Dispatch<
    React.SetStateAction<ExternalSessionSummary[]>
  >;
  externalActiveIndex?: number;
  setExternalActiveIndex?: React.Dispatch<React.SetStateAction<number>>;
  externalScrollOffset?: number;
  setExternalScrollOffset?: React.Dispatch<React.SetStateAction<number>>;
  externalPreviewSession?: ExternalSessionSummary | null;
  setExternalPreviewSession?: React.Dispatch<
    React.SetStateAction<ExternalSessionSummary | null>
  >;
  externalPreviewText?: string;
  setExternalPreviewText?: React.Dispatch<React.SetStateAction<string>>;
  externalPreviewLoading?: boolean;
  setExternalPreviewLoading?: React.Dispatch<React.SetStateAction<boolean>>;
  externalDetailsSession?: ExternalSessionSummary | null;
  setExternalDetailsSession?: React.Dispatch<
    React.SetStateAction<ExternalSessionSummary | null>
  >;
  externalContinuing?: boolean;
  setExternalContinuing?: React.Dispatch<React.SetStateAction<boolean>>;
  externalContinueError?: string | null;
  setExternalContinueError?: React.Dispatch<
    React.SetStateAction<string | null>
  >;
  externalProjectPrompt?: {
    session: ExternalSessionSummary;
    input: string;
    reason: string;
  } | null;
  setExternalProjectPrompt?: React.Dispatch<
    React.SetStateAction<{
      session: ExternalSessionSummary;
      input: string;
      reason: string;
    } | null>
  >;
  onRefreshExternal?: () => void;
  onPreviewExternal?: (session: ExternalSessionSummary) => void;
  onTriggerContinueExternal?: (
    session: ExternalSessionSummary,
    targetDir?: string,
  ) => void;
}

const SESSIONS_PER_PAGE = 20;
// Approximate total width reserved for non-message columns and separators
// (prefix, index, message count, age, pipes, and padding) in a session row.
// If the SessionItem layout changes, update this accordingly.
const FIXED_SESSION_COLUMNS_WIDTH = 30;

import {
  SearchModeDisplay,
  NavigationHelpDisplay,
  NoResultsDisplay,
} from './SessionBrowser/SessionBrowserNav.js';
import { SessionListHeader } from './SessionBrowser/SessionListHeader.js';
import { SessionBrowserLoading } from './SessionBrowser/SessionBrowserLoading.js';
import { SessionBrowserError } from './SessionBrowser/SessionBrowserError.js';
import { SessionBrowserEmpty } from './SessionBrowser/SessionBrowserEmpty.js';
import { ExternalSessionsPanel } from './SessionBrowser/ExternalSessionsPanel.js';
import {
  sortSessions,
  filterSessions,
  parseFtsSnippet,
  reconcileSessionSelectionAfterUpdate,
  searchSessionsWithFts,
} from './SessionBrowser/utils.js';

/**
 * Table header component with column labels and scroll indicators.
 */
const SessionTableHeader = ({
  state,
}: {
  state: SessionBrowserState;
}): React.JSX.Element => (
  <Box flexDirection="row" marginTop={1}>
    <Text>
      {state.scrollOffset > 0 ? <Icon name="chevronUp" trailingSpace /> : '  '}
    </Text>

    <Box width={5} flexShrink={0}>
      <Text color={theme.text.secondary} bold>
        Index
      </Text>
    </Box>
    <Text color={theme.text.secondary}> │ </Text>
    <Box width={4} flexShrink={0}>
      <Text color={theme.text.secondary} bold>
        Msgs
      </Text>
    </Box>
    <Text color={theme.text.secondary}> │ </Text>
    <Box width={4} flexShrink={0}>
      <Text color={theme.text.secondary} bold>
        Age
      </Text>
    </Box>
    <Text color={theme.text.secondary}> │ </Text>
    <Box flexShrink={0}>
      <Text color={theme.text.secondary} bold>
        {state.searchQuery ? 'Match' : 'Name'}
      </Text>
    </Box>
  </Box>
);

/**
 * Match snippet display component for search results.
 */
const MatchSnippetDisplay = ({
  session,
  textColor,
}: {
  session: SessionInfo;
  textColor: (color?: string) => string;
}): React.JSX.Element | null => {
  if (!session.matchSnippets || session.matchSnippets.length === 0) {
    return null;
  }

  const firstMatch = session.matchSnippets[0];
  const rolePrefix =
    firstMatch.role === 'user'
      ? 'You:   '
      : firstMatch.role === 'mixed'
        ? 'Both:  '
        : firstMatch.role === 'summary'
          ? 'Summary: '
          : 'M31A:  ';
  const roleColor = textColor(
    firstMatch.role === 'user'
      ? theme.status.success
      : firstMatch.role === 'summary'
        ? theme.text.accent
        : theme.text.link,
  );

  return (
    <>
      <Text color={roleColor} bold>
        {rolePrefix}{' '}
      </Text>
      {firstMatch.before}
      <Text color={textColor(theme.status.error)} bold>
        {firstMatch.match}
      </Text>
      {firstMatch.after}
    </>
  );
};

/**
 * Individual session row component.
 */
const SessionItem = ({
  session,
  state,
  terminalWidth,
  formatRelativeTime,
}: {
  session: SessionInfo;
  state: SessionBrowserState;
  terminalWidth: number;
  formatRelativeTime: (dateString: string, style: 'short' | 'long') => string;
}): React.JSX.Element => {
  const originalIndex =
    state.startIndex + state.visibleSessions.indexOf(session);
  const isActive = originalIndex === state.activeIndex;
  const isDisabled = session.isCurrentSession;
  const textColor = (c: string = theme.text.primary) => {
    if (isDisabled) {
      return theme.text.secondary;
    }
    return isActive ? theme.ui.focus : c;
  };

  const iconMode = useIconMode();
  const prefix = isActive ? `${getIconGlyph('expand', iconMode)} ` : '  ';
  const pinMarker = session.history?.pinned
    ? `${getIconGlyph('favorite', iconMode)} `
    : '';
  const branchMarker = session.history?.branch
    ? `${getIconGlyph('branch', iconMode)} `
    : '';
  const branchLabel = session.history?.branch?.name;
  const tagLabel = (session.history?.tags ?? [])
    .map((tag) => `#${tag}`)
    .join(' ');
  let additionalInfo = '';
  let matchDisplay = null;

  // Add "(current)" label for the current session
  if (session.isCurrentSession) {
    additionalInfo = ' (current)';
  }

  // Show match snippets if searching and matches exist
  if (
    state.searchQuery &&
    session.matchSnippets &&
    session.matchSnippets.length > 0
  ) {
    matchDisplay = (
      <MatchSnippetDisplay session={session} textColor={textColor} />
    );

    if (session.matchCount && session.matchCount > 1) {
      additionalInfo += ` (+${session.matchCount - 1} more)`;
    }
  }

  // Reserve a few characters for metadata like " (current)" so the name doesn't wrap awkwardly.
  const reservedForMeta = additionalInfo ? additionalInfo.length + 1 : 0;
  const availableMessageWidth = Math.max(
    20,
    terminalWidth - FIXED_SESSION_COLUMNS_WIDTH - reservedForMeta,
  );

  const sessionTitle = branchLabel
    ? `${session.displayName} · ${branchLabel}`
    : session.displayName;
  const truncatedMessage =
    matchDisplay ||
    (sessionTitle.length === 0 ? (
      <Text color={textColor(theme.ui.comment)}>(No messages)</Text>
    ) : sessionTitle.length > availableMessageWidth ? (
      sessionTitle.slice(0, availableMessageWidth - 1) + '…'
    ) : (
      sessionTitle
    ));

  return (
    <Box
      flexDirection="row"
      backgroundColor={isActive ? theme.background.focus : undefined}
    >
      <Text color={isDisabled ? theme.ui.comment : textColor()}>{prefix}</Text>
      <Box width={5}>
        <Text color={isDisabled ? theme.ui.comment : textColor()}>
          #{originalIndex + 1}
        </Text>
      </Box>
      <Text
        color={isDisabled ? theme.ui.comment : textColor(theme.text.secondary)}
      >
        {' '}
        │{' '}
      </Text>
      <Box width={4}>
        <Text color={isDisabled ? theme.ui.comment : textColor()}>
          {session.messageCount}
        </Text>
      </Box>
      <Text
        color={isDisabled ? theme.ui.comment : textColor(theme.text.secondary)}
      >
        {' '}
        │{' '}
      </Text>
      <Box width={4}>
        <Text color={isDisabled ? theme.ui.comment : textColor()}>
          {formatRelativeTime(session.lastUpdated, 'short')}
        </Text>
      </Box>
      <Text
        color={isDisabled ? theme.ui.comment : textColor(theme.text.secondary)}
      >
        {' '}
        │{' '}
      </Text>
      <Box flexGrow={1}>
        <Text
          color={isDisabled ? theme.ui.comment : textColor(theme.ui.comment)}
        >
          {pinMarker}
          {branchMarker}
          {truncatedMessage}
          {tagLabel && (
            <Text color={textColor(theme.text.accent)}> {tagLabel}</Text>
          )}
          {additionalInfo && (
            <Text color={textColor(theme.ui.comment)} bold={false}>
              {additionalInfo}
            </Text>
          )}
        </Text>
      </Box>
    </Box>
  );
};

/**
 * Session list container component.
 */
const SessionList = ({
  state,
  formatRelativeTime,
}: {
  state: SessionBrowserState;
  formatRelativeTime: (dateString: string, style: 'short' | 'long') => string;
}): React.JSX.Element => (
  <Box flexDirection="column">
    {/* Table Header */}
    <Box flexDirection="column">
      {!state.isSearchMode && <NavigationHelpDisplay state={state} />}
      <SessionTableHeader state={state} />
    </Box>

    {state.visibleSessions.map((session) => (
      <SessionItem
        key={session.id}
        session={session}
        state={state}
        terminalWidth={state.terminalWidth}
        formatRelativeTime={formatRelativeTime}
      />
    ))}

    <Icon
      name="collapse"
      color={
        state.endIndex < state.totalSessions
          ? theme.text.secondary
          : theme.ui.comment
      }
    />
  </Box>
);

/**
 * Hook to manage all SessionBrowser state.
 */
export const useSessionBrowserState = (
  initialSessions: SessionInfo[] = [],
  initialLoading = true,
  initialError: string | null = null,
  initialViewMode: 'native' | 'external' = 'native',
): SessionBrowserState => {
  const { columns: terminalWidth } = useTerminalSize();
  const [sessions, setSessions] = useState<SessionInfo[]>(initialSessions);
  const [loading, setLoading] = useState(initialLoading);
  const [error, setError] = useState<string | null>(initialError);
  const [activeIndex, setActiveIndex] = useState(0);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [sortOrder, setSortOrder] = useState<'date' | 'messages' | 'name'>(
    'date',
  );
  const [sortReverse, setSortReverse] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchMode, setIsSearchMode] = useState(false);
  const [hasLoadedFullContent, setHasLoadedFullContent] = useState(false);
  const [loadingFullContent, setLoadingFullContent] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [pendingDeleteSession, setPendingDeleteSession] =
    useState<SessionInfo | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [loadRetryCount, setLoadRetryCount] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [previewSession, setPreviewSession] = useState<SessionInfo | null>(
    null,
  );
  const [previewText, setPreviewText] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [viewMode, setViewMode] = useState<'native' | 'external'>(
    initialViewMode,
  );
  const [externalSnapshot, setExternalSnapshot] =
    useState<OpenCodeDiscoverySnapshot | null>(null);
  const [externalSessions, setExternalSessions] = useState<
    ExternalSessionSummary[]
  >([]);
  const [externalActiveIndex, setExternalActiveIndex] = useState(0);
  const [externalScrollOffset, setExternalScrollOffset] = useState(0);
  const [externalPreviewSession, setExternalPreviewSession] =
    useState<ExternalSessionSummary | null>(null);
  const [externalPreviewText, setExternalPreviewText] = useState('');
  const [externalPreviewLoading, setExternalPreviewLoading] = useState(false);
  const [externalDetailsSession, setExternalDetailsSession] =
    useState<ExternalSessionSummary | null>(null);
  const [externalContinuing, setExternalContinuing] = useState(false);
  const [externalContinueError, setExternalContinueError] = useState<
    string | null
  >(null);
  const [externalProjectPrompt, setExternalProjectPrompt] = useState<{
    session: ExternalSessionSummary;
    input: string;
    reason: string;
  } | null>(null);

  const filteredAndSortedSessions = useMemo(() => {
    const archiveFiltered = sessions.filter(
      (session) => Boolean(session.history?.archived) === showArchived,
    );
    const filtered = filterSessions(archiveFiltered, searchQuery);
    return sortSessions(filtered, sortOrder, sortReverse).sort(
      (a, b) =>
        Number(Boolean(b.history?.pinned)) - Number(Boolean(a.history?.pinned)),
    );
  }, [sessions, searchQuery, sortOrder, sortReverse, showArchived]);

  // Reset full content flag when search is cleared
  useEffect(() => {
    if (!searchQuery) {
      setHasLoadedFullContent(false);
      setSearchError(null);
    }
  }, [searchQuery]);

  const totalSessions = filteredAndSortedSessions.length;
  const startIndex = scrollOffset;
  const endIndex = Math.min(scrollOffset + SESSIONS_PER_PAGE, totalSessions);
  const visibleSessions = filteredAndSortedSessions.slice(startIndex, endIndex);

  const state: SessionBrowserState = {
    sessions,
    setSessions,
    showArchived,
    setShowArchived,
    previewSession,
    setPreviewSession,
    previewText,
    setPreviewText,
    previewLoading,
    setPreviewLoading,
    loading,
    setLoading,
    error,
    setError,
    activeIndex,
    setActiveIndex,
    scrollOffset,
    setScrollOffset,
    searchQuery,
    setSearchQuery,
    isSearchMode,
    setIsSearchMode,
    hasLoadedFullContent,
    setHasLoadedFullContent,
    loadingFullContent,
    setLoadingFullContent,
    searchError,
    setSearchError,
    pendingDeleteSession,
    setPendingDeleteSession,
    deleteError,
    setDeleteError,
    loadRetryCount,
    setLoadRetryCount,
    sortOrder,
    setSortOrder,
    sortReverse,
    setSortReverse,
    terminalWidth,
    filteredAndSortedSessions,
    totalSessions,
    startIndex,
    endIndex,
    visibleSessions,
    viewMode,
    setViewMode,
    externalSnapshot,
    setExternalSnapshot,
    externalSessions,
    setExternalSessions,
    externalActiveIndex,
    setExternalActiveIndex,
    externalScrollOffset,
    setExternalScrollOffset,
    externalPreviewSession,
    setExternalPreviewSession,
    externalPreviewText,
    setExternalPreviewText,
    externalPreviewLoading,
    setExternalPreviewLoading,
    externalDetailsSession,
    setExternalDetailsSession,
    externalContinuing,
    setExternalContinuing,
    externalContinueError,
    setExternalContinueError,
    externalProjectPrompt,
    setExternalProjectPrompt,
  };

  return state;
};

/**
 * Hook to load sessions on mount.
 */
const useLoadSessions = (config: Config, state: SessionBrowserState) => {
  const {
    setSessions,
    setLoading,
    setError,
    isSearchMode,
    searchQuery,
    hasLoadedFullContent,
    setHasLoadedFullContent,
    setLoadingFullContent,
    setSearchError,
    loadRetryCount,
  } = state;

  useEffect(() => {
    let cancelled = false;

    const loadSessions = async () => {
      const searching = isSearchMode && searchQuery.trim().length > 0;
      const ftsAvailable = isFtsAvailable();
      // On Node 20 the fallback loads the transcript once, then keystrokes
      // filter the in-memory messages. Do not reread every session per key.
      if (searching && !ftsAvailable && hasLoadedFullContent) {
        return;
      }
      if (searching) {
        setLoadingFullContent(true);
        setSearchError(null);
        setSessions([]);
      } else {
        setLoading(true);
        setError(null);
        setLoadingFullContent(false);
        setHasLoadedFullContent(false);
        setSearchError(null);
      }

      try {
        const chatsDir = path.join(config.storage.getProjectTempDir(), 'chats');

        if (!searching) {
          const sessionData = await getSessionFiles(
            chatsDir,
            config.getSessionId(),
            { includeArchived: true },
          );
          if (!cancelled) {
            setSessions(sessionData);
          }
          return;
        }

        if (ftsAvailable) {
          // Read lightweight metadata for display, then use the project-scoped
          // FTS index for matches. This avoids loading every full transcript.
          const [sessionData, hits] = await Promise.all([
            getSessionFiles(chatsDir, config.getSessionId(), {
              includeArchived: true,
            }),
            searchSessionsWithFts(chatsDir, searchQuery, {
              limit: 50,
              projectRoot: config.getTargetDir(),
            }),
          ]);
          if (!cancelled) {
            const sessionsById = new Map(
              sessionData.map((session) => [session.id, session]),
            );
            const matches = hits.flatMap((hit) => {
              const session = sessionsById.get(hit.sessionId);
              if (!session) return [];
              const matchSnippets = parseFtsSnippet(hit.snippet, hit.role);
              return [
                {
                  ...session,
                  fullContent: hit.snippet,
                  matchSnippets,
                  matchCount: matchSnippets.length,
                },
              ];
            });
            setSessions(matches);
          }
        } else {
          // Node 20 does not expose node:sqlite. Preserve the existing local
          // search fallback on runtimes where FTS5 is unavailable.
          const sessionData = await getSessionFiles(
            chatsDir,
            config.getSessionId(),
            { includeFullContent: true, includeArchived: true },
          );
          if (!cancelled) {
            setSessions(sessionData);
          }
        }

        if (!cancelled) {
          setHasLoadedFullContent(true);
        }
      } catch (err) {
        if (!cancelled) {
          const message =
            err instanceof Error
              ? err.message
              : 'Failed to load session history';
          if (searching) {
            setSearchError(message);
            setHasLoadedFullContent(true);
          } else {
            setError(message);
          }
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          setLoadingFullContent(false);
        }
      }
    };

    void loadSessions();
    return () => {
      cancelled = true;
    };
  }, [
    config,
    isSearchMode,
    searchQuery,
    hasLoadedFullContent,
    loadRetryCount,
    setSessions,
    setLoading,
    setError,
    setHasLoadedFullContent,
    setLoadingFullContent,
    setSearchError,
  ]);
};

/**
 * Hook to handle selection movement.
 */
export const useMoveSelection = (state: SessionBrowserState) => {
  const {
    totalSessions,
    activeIndex,
    scrollOffset,
    setActiveIndex,
    setScrollOffset,
  } = state;

  return useCallback(
    (delta: number) => {
      const newIndex = Math.max(
        0,
        Math.min(totalSessions - 1, activeIndex + delta),
      );
      setActiveIndex(newIndex);

      // Adjust scroll offset if needed
      if (newIndex < scrollOffset) {
        setScrollOffset(newIndex);
      } else if (newIndex >= scrollOffset + SESSIONS_PER_PAGE) {
        setScrollOffset(newIndex - SESSIONS_PER_PAGE + 1);
      }
    },
    [totalSessions, activeIndex, scrollOffset, setActiveIndex, setScrollOffset],
  );
};

/**
 * Hook to handle sort order cycling.
 */
export const useCycleSortOrder = (state: SessionBrowserState) => {
  const { sortOrder, setSortOrder } = state;

  return useCallback(() => {
    const orders: Array<'date' | 'messages' | 'name'> = [
      'date',
      'messages',
      'name',
    ];
    const currentIndex = orders.indexOf(sortOrder);
    const nextIndex = (currentIndex + 1) % orders.length;
    setSortOrder(orders[nextIndex]);
  }, [sortOrder, setSortOrder]);
};

/**
 * Hook to handle SessionBrowser input.
 */
export const useSessionBrowserInput = (
  state: SessionBrowserState,
  moveSelection: (delta: number) => void,
  cycleSortOrder: () => void,
  onResumeSession: (session: SessionInfo) => void,
  onDeleteSession: (session: SessionInfo) => Promise<void>,
  onExit: () => void,
  onPreviewSession: (session: SessionInfo) => void,
  onUpdateMetadata: (
    session: SessionInfo,
    updates: Partial<
      Pick<HistorySessionMetadata, 'pinned' | 'archived' | 'tags'>
    >,
  ) => Promise<void>,
) => {
  const latestStateRef = useRef(state);
  latestStateRef.current = state;

  useKeypress(
    (key) => {
      // External project directory confirmation/selection prompt takes input precedence
      if (state.viewMode === 'external' && state.externalProjectPrompt) {
        if (key.name === 'escape') {
          state.setExternalProjectPrompt?.(null);
          return true;
        }
        if (key.name === 'enter') {
          const prompt = state.externalProjectPrompt;
          const targetDir = prompt.input.trim();
          state.setExternalProjectPrompt?.(null);
          if (targetDir) {
            state.onTriggerContinueExternal?.(prompt.session, targetDir);
          }
          return true;
        }
        if (key.name === 'backspace') {
          state.setExternalProjectPrompt?.((prev) =>
            prev ? { ...prev, input: prev.input.slice(0, -1) } : null,
          );
          return true;
        }
        if (
          key.sequence &&
          key.sequence.length === 1 &&
          !key.alt &&
          !key.ctrl &&
          !key.cmd
        ) {
          state.setExternalProjectPrompt?.((prev) =>
            prev ? { ...prev, input: prev.input + key.sequence } : null,
          );
          return true;
        }
        return true;
      }

      // External OpenCode sessions view input handling
      if (state.viewMode === 'external') {
        const extSessions = state.externalSessions ?? [];
        const extIdx = state.externalActiveIndex ?? 0;
        const extScroll = state.externalScrollOffset ?? 0;
        const moveExt = (delta: number) => {
          const next = Math.max(
            0,
            Math.min(extSessions.length - 1, extIdx + delta),
          );
          state.setExternalActiveIndex?.(next);
          if (next < extScroll) {
            state.setExternalScrollOffset?.(next);
          } else if (next >= extScroll + 15) {
            state.setExternalScrollOffset?.(next - 14);
          }
        };

        if (key.sequence === 'e' || key.name === 'tab') {
          state.setViewMode?.('native');
          return true;
        }
        if (key.sequence === 'q' || key.sequence === 'Q') {
          onExit();
          return true;
        }
        if (key.name === 'escape') {
          if (state.externalPreviewSession) {
            state.setExternalPreviewSession?.(null);
          } else if (state.externalDetailsSession) {
            state.setExternalDetailsSession?.(null);
          } else {
            onExit();
          }
          return true;
        }
        if (key.name === 'up') {
          moveExt(-1);
          return true;
        }
        if (key.name === 'down') {
          moveExt(1);
          return true;
        }
        if (key.name === 'pageup') {
          moveExt(-15);
          return true;
        }
        if (key.name === 'pagedown') {
          moveExt(15);
          return true;
        }
        if (key.sequence === 'R' || (key.ctrl && key.name === 'r')) {
          state.onRefreshExternal?.();
          return true;
        }
        const selectedExt = extSessions[extIdx];
        if (!selectedExt) {
          return true;
        }
        if (key.sequence === 'i') {
          state.onPreviewExternal?.(selectedExt);
          return true;
        }
        if (key.sequence === 'D') {
          state.setExternalDetailsSession?.((cur) =>
            cur?.externalSessionId === selectedExt.externalSessionId
              ? null
              : selectedExt,
          );
          return true;
        }
        if (key.name === 'enter' || key.sequence === 'c') {
          if (!state.externalContinuing) {
            state.onTriggerContinueExternal?.(selectedExt);
          }
          return true;
        }
        return true;
      }

      // Toggle from native view to external OpenCode sessions view
      if (
        state.externalDiscoverySupported &&
        !state.isSearchMode &&
        !state.pendingDeleteSession &&
        !state.error &&
        (key.sequence === 'e' || key.name === 'tab')
      ) {
        state.setViewMode?.('external');
        return true;
      }

      // Initial list failures have a dedicated retry/exit path.
      if (state.error) {
        if (key.sequence === 'r' || key.sequence === 'R') {
          state.setLoading(true);
          state.setError(null);
          state.setLoadRetryCount((count) => count + 1);
          return true;
        }
        if (
          key.sequence === 'q' ||
          key.sequence === 'Q' ||
          key.name === 'escape'
        ) {
          onExit();
          return true;
        }
        return true;
      }

      // Deleting a saved conversation always requires a second confirmation.
      if (state.pendingDeleteSession) {
        const sessionToDelete = state.pendingDeleteSession;
        if (key.sequence?.toLowerCase() === 'y' || key.name === 'enter') {
          state.setPendingDeleteSession(null);
          state.setDeleteError(null);
          void onDeleteSession(sessionToDelete)
            .then(() => {
              const latest = latestStateRef.current;
              const nextSessions = latest.sessions.filter(
                (session) => session.id !== sessionToDelete.id,
              );
              latest.setSessions(nextSessions);
              const selection = reconcileSessionSelectionAfterUpdate({
                sessions: nextSessions,
                selectedSessionId: sessionToDelete.id,
                previousIndex: latest.activeIndex,
                previousScrollOffset: latest.scrollOffset,
                showArchived: latest.showArchived,
                searchQuery: latest.searchQuery,
                sortOrder: latest.sortOrder,
                sortReverse: latest.sortReverse,
              });
              latest.setActiveIndex(selection.activeIndex);
              latest.setScrollOffset(selection.scrollOffset);
              latest.setPreviewSession((current) =>
                current?.id === sessionToDelete.id ? null : current,
              );
            })
            .catch((error: unknown) => {
              state.setDeleteError(
                'Failed to delete session: ' +
                  (error instanceof Error ? error.message : 'Unknown error') +
                  '. The conversation is still listed.',
              );
            });
          return true;
        }
        if (key.sequence?.toLowerCase() === 'n' || key.name === 'escape') {
          state.setPendingDeleteSession(null);
          return true;
        }
        return true;
      }

      if (state.isSearchMode) {
        // Search-specific input handling.  Only control/symbols here.
        if (key.ctrl && key.name === 'r') {
          state.setHasLoadedFullContent(false);
          state.setSearchError(null);
          state.setLoadRetryCount((count) => count + 1);
          return true;
        }
        if (key.name === 'escape') {
          state.setIsSearchMode(false);
          state.setSearchQuery('');
          state.setActiveIndex(0);
          state.setScrollOffset(0);
          return true;
        } else if (key.name === 'backspace') {
          state.setSearchQuery((prev) => prev.slice(0, -1));
          state.setActiveIndex(0);
          state.setScrollOffset(0);
          return true;
        } else if (key.name === 'enter') {
          const selectedSession =
            state.filteredAndSortedSessions[state.activeIndex];
          if (selectedSession?.isCurrentSession) {
            onExit();
          } else if (selectedSession) {
            onResumeSession(selectedSession);
          }
          return true;
        } else if (
          key.sequence &&
          key.sequence.length === 1 &&
          !key.alt &&
          !key.ctrl &&
          !key.cmd
        ) {
          state.setSearchQuery((prev) => prev + key.sequence);
          state.setActiveIndex(0);
          state.setScrollOffset(0);
          return true;
        }
      } else {
        // Navigation mode input handling.  We're keeping the letter-based controls for non-search
        // mode only, because the letters need to act as input for the search.
        if (key.sequence === 'g') {
          state.setActiveIndex(0);
          state.setScrollOffset(0);
          return true;
        } else if (key.sequence === 'G') {
          state.setActiveIndex(Math.max(0, state.totalSessions - 1));
          state.setScrollOffset(
            Math.max(0, state.totalSessions - SESSIONS_PER_PAGE),
          );
          return true;
        }
        // Inspect a session without changing the current conversation.
        else if (key.sequence === 'i') {
          const selected = state.filteredAndSortedSessions[state.activeIndex];
          if (selected) onPreviewSession(selected);
          return true;
        }
        // History organization controls.
        else if (key.sequence === 'p') {
          const selected = state.filteredAndSortedSessions[state.activeIndex];
          if (selected && !selected.isCurrentSession) {
            void onUpdateMetadata(selected, {
              pinned: !selected.history?.pinned,
            }).catch((error: unknown) => {
              state.setDeleteError(
                `Could not update pin state: ${error instanceof Error ? error.message : 'Unknown error'}`,
              );
            });
          }
          return true;
        } else if (key.sequence === 'a') {
          const selected = state.filteredAndSortedSessions[state.activeIndex];
          if (selected && !selected.isCurrentSession) {
            void onUpdateMetadata(selected, {
              archived: !selected.history?.archived,
            }).catch((error: unknown) => {
              state.setDeleteError(
                `Could not update archive state: ${error instanceof Error ? error.message : 'Unknown error'}`,
              );
            });
          }
          return true;
        } else if (key.sequence === 'v') {
          state.setShowArchived(!state.showArchived);
          state.setActiveIndex(0);
          state.setScrollOffset(0);
          return true;
        }
        // Sorting controls.
        else if (key.sequence === 's') {
          cycleSortOrder();
          return true;
        } else if (key.sequence === 'r') {
          state.setSortReverse(!state.sortReverse);
          return true;
        }
        // Searching and exit controls.
        else if (key.sequence === '/') {
          state.setIsSearchMode(true);
          return true;
        } else if (
          key.sequence === 'q' ||
          key.sequence === 'Q' ||
          key.name === 'escape'
        ) {
          onExit();
          return true;
        }
        // The first keypress opens confirmation; deletion is never immediate.
        else if (key.sequence === 'x' || key.sequence === 'X') {
          const selectedSession =
            state.filteredAndSortedSessions[state.activeIndex];
          if (selectedSession && !selectedSession.isCurrentSession) {
            state.setDeleteError(null);
            state.setPendingDeleteSession(selectedSession);
          }
          return true;
        }
        // less-like u/d controls.
        else if (key.sequence === 'u') {
          moveSelection(-Math.round(SESSIONS_PER_PAGE / 2));
          return true;
        } else if (key.sequence === 'd') {
          moveSelection(Math.round(SESSIONS_PER_PAGE / 2));
          return true;
        }
      }

      // Handling regardless of search mode.
      if (
        key.name === 'enter' &&
        state.filteredAndSortedSessions[state.activeIndex]
      ) {
        const selectedSession =
          state.filteredAndSortedSessions[state.activeIndex];
        if (selectedSession.isCurrentSession) {
          onExit();
        } else {
          onResumeSession(selectedSession);
        }
        return true;
      } else if (key.name === 'up') {
        moveSelection(-1);
        return true;
      } else if (key.name === 'down') {
        moveSelection(1);
        return true;
      } else if (key.name === 'pageup') {
        moveSelection(-SESSIONS_PER_PAGE);
        return true;
      } else if (key.name === 'pagedown') {
        moveSelection(SESSIONS_PER_PAGE);
        return true;
      }
      return false;
    },
    { isActive: true },
  );
};

export function SessionBrowserView({
  state,
}: {
  state: SessionBrowserState;
}): React.JSX.Element {
  if (state.viewMode === 'external' && state.externalDiscoverySupported) {
    return (
      <ExternalSessionsPanel
        state={state}
        formatRelativeTime={formatRelativeTime}
      />
    );
  }

  if (state.loading) {
    return <SessionBrowserLoading />;
  }

  if (state.error) {
    return <SessionBrowserError state={state} />;
  }

  if (state.sessions.length === 0) {
    if (state.externalDiscoverySupported) {
      const extCount = state.externalSessions?.length ?? 0;
      return (
        <Box flexDirection="column" paddingX={1}>
          <SessionBrowserEmpty />
          <Text color={theme.text.accent}>
            OpenCode External Sessions: {extCount} discovered · Press e or Tab
            to browse & continue in M31A
          </Text>
        </Box>
      );
    }
    return <SessionBrowserEmpty />;
  }
  return (
    <Box flexDirection="column" paddingX={1}>
      <SessionListHeader state={state} />
      {state.externalDiscoverySupported && !state.isSearchMode && (
        <Text color={theme.text.secondary}>
          Source: Native M31A │ OpenCode External Sessions:{' '}
          <Text bold color={theme.text.accent}>
            {state.externalSessions?.length ?? 0} discovered
          </Text>{' '}
          (press <Text bold>e</Text> or <Text bold>Tab</Text> to view)
        </Text>
      )}

      {state.pendingDeleteSession && (
        <Box
          marginTop={1}
          paddingX={1}
          flexDirection="column"
          borderStyle="round"
          borderColor={theme.status.warning}
        >
          <Text bold color={theme.status.warning}>
            Permanently delete this conversation?
          </Text>
          <Text>
            {state.pendingDeleteSession.displayName || '(No messages)'}
          </Text>
          <Text color={theme.text.secondary}>
            {state.pendingDeleteSession.messageCount} messages
          </Text>
          <Text color={theme.text.secondary}>
            Last active:{' '}
            {formatRelativeTime(state.pendingDeleteSession.lastUpdated, 'long')}
          </Text>
          <Text color={theme.text.secondary}>
            Press y or Enter to delete · n or Esc to cancel
          </Text>
        </Box>
      )}

      {state.deleteError && (
        <Text color={theme.status.error}>{state.deleteError}</Text>
      )}

      {state.isSearchMode && <SearchModeDisplay state={state} />}
      {state.isSearchMode && state.loadingFullContent && (
        <Text color={theme.text.secondary}>
          Loading conversation content for full-text search…
        </Text>
      )}
      {state.isSearchMode && state.searchError && (
        <Text color={theme.status.error}>
          Could not load full conversation content: {state.searchError} Press
          Ctrl+R to retry.
        </Text>
      )}

      {state.totalSessions === 0 ? (
        <NoResultsDisplay state={state} />
      ) : (
        <SessionList state={state} formatRelativeTime={formatRelativeTime} />
      )}

      {state.previewSession && (
        <Box
          marginTop={1}
          paddingX={1}
          paddingY={1}
          borderStyle="round"
          borderColor={theme.border.default}
          flexDirection="column"
        >
          <Text bold>
            Preview: {state.previewSession.displayName || '(No title)'}
          </Text>
          {state.previewSession.history?.branch && (
            <Text color={theme.text.secondary}>
              Branch {state.previewSession.history.branch.name}
              {state.previewSession.history.branch.parentBranchId
                ? ` · forked from ${
                    state.sessions.find(
                      (session) =>
                        session.id ===
                        state.previewSession?.history?.branch?.parentBranchId,
                    )?.displayName ??
                    state.previewSession.history.branch.parentBranchId
                  }`
                : ''}
            </Text>
          )}
          {state.previewLoading ? (
            <Text color={theme.text.secondary}>
              Loading transcript preview…
            </Text>
          ) : (
            <Text>{state.previewText || '(No visible messages)'}</Text>
          )}
          <Text color={theme.text.secondary}>
            Press i to close preview · Enter to resume
          </Text>
        </Box>
      )}
    </Box>
  );
}

export function SessionBrowser({
  config,
  onResumeSession,
  onContinueExternalSession,
  onDeleteSession,
  onExit,
  initialViewMode,
}: SessionBrowserProps): React.JSX.Element {
  // Use all our custom hooks
  const state = useSessionBrowserState([], true, null, initialViewMode);
  const discoveryService =
    typeof config.getOpenCodeDiscoveryService === 'function'
      ? config.getOpenCodeDiscoveryService()
      : undefined;
  state.externalDiscoverySupported = Boolean(discoveryService);

  useLoadSessions(config, state);
  const moveSelection = useMoveSelection(state);
  const cycleSortOrder = useCycleSortOrder(state);
  const setSessions = state.setSessions;
  const setPreviewSession = state.setPreviewSession;
  const setPreviewText = state.setPreviewText;
  const setPreviewLoading = state.setPreviewLoading;
  const previewSession = state.previewSession;
  const setActiveIndex = state.setActiveIndex;
  const setScrollOffset = state.setScrollOffset;
  const setExternalSnapshot = state.setExternalSnapshot;
  const setExternalSessions = state.setExternalSessions;
  const setExternalPreviewSession = state.setExternalPreviewSession;
  const setExternalPreviewText = state.setExternalPreviewText;
  const setExternalPreviewLoading = state.setExternalPreviewLoading;
  const externalPreviewSession = state.externalPreviewSession;
  const setExternalContinuing = state.setExternalContinuing;
  const setExternalContinueError = state.setExternalContinueError;
  const setExternalProjectPrompt = state.setExternalProjectPrompt;
  const latestStateRef = useRef(state);
  latestStateRef.current = state;

  // Enrich discovered OpenCode sessions with native import status without blocking UI
  const applyExternalSnapshot = useCallback(
    async (snap: OpenCodeDiscoverySnapshot) => {
      setExternalSnapshot?.(snap);
      try {
        const registry = new ExternalImportRegistry();
        const records = await registry.listAll();
        const byKey = new Map(
          records.map((r) => [
            `${r.sourceInstance}::${r.externalSessionId}`,
            r,
          ]),
        );
        const enriched = snap.sessions.map((s) => {
          const rec = byKey.get(`${s.sourceInstance}::${s.externalSessionId}`);
          if (!rec) {
            return { ...s, importStatus: 'not_imported' as const };
          }
          const isIncompleteImport =
            (rec.transcriptCompleteness !== undefined &&
              rec.transcriptCompleteness !== 'complete') ||
            (rec.inboxState !== undefined &&
              rec.inboxState !== 'complete' &&
              rec.inboxState !== 'empty');
          const importStatus =
            rec.sourceFingerprint !== s.sourceFingerprint
              ? ('source_updated' as const)
              : rec.continuedInM31a
                ? ('continued' as const)
                : isIncompleteImport
                  ? ('imported_incomplete' as const)
                  : ('imported' as const);
          return {
            ...s,
            importStatus,
            importedNativeSessionId: rec.nativeSessionId,
          };
        });
        setExternalSessions?.(enriched);
      } catch {
        setExternalSessions?.(snap.sessions);
      }
    },
    [setExternalSnapshot, setExternalSessions],
  );

  useEffect(() => {
    if (!discoveryService) {
      return;
    }
    let cancelled = false;
    const handleUpdate = (snap: OpenCodeDiscoverySnapshot) => {
      if (!cancelled) {
        void applyExternalSnapshot(snap);
      }
    };
    discoveryService.on('updated', handleUpdate);

    void discoveryService.loadCachedMetadata().then((cached) => {
      if (!cancelled) {
        void applyExternalSnapshot(cached);
      }
    });
    void discoveryService.refreshInBackground('session_browser_open');

    return () => {
      cancelled = true;
      discoveryService.off('updated', handleUpdate);
    };
  }, [discoveryService, applyExternalSnapshot]);

  state.onRefreshExternal = useCallback(() => {
    if (!discoveryService) return;
    setExternalContinueError?.(null);
    void discoveryService.discoverSessions({ force: true, trigger: 'manual' });
  }, [discoveryService, setExternalContinueError]);

  state.onPreviewExternal = useCallback(
    (session: ExternalSessionSummary) => {
      setExternalPreviewSession?.((cur) =>
        cur?.externalSessionId === session.externalSessionId ? null : session,
      );
      setExternalPreviewText?.('');
    },
    [setExternalPreviewSession, setExternalPreviewText],
  );

  useEffect(() => {
    if (!discoveryService || !externalPreviewSession) {
      setExternalPreviewLoading?.(false);
      setExternalPreviewText?.('');
      return;
    }
    let cancelled = false;
    setExternalPreviewLoading?.(true);
    void discoveryService
      .fetchNormalizedTranscript(externalPreviewSession.externalSessionId)
      .then((transcript) => {
        if (cancelled) return;
        const lines: string[] = [];
        for (const msg of transcript.messages.slice(-10)) {
          if (msg.kind === 'user' && msg.text) {
            lines.push(
              `You: ${msg.text.length > 260 ? `${msg.text.slice(0, 257)}…` : msg.text}`,
            );
          } else if (msg.kind === 'assistant') {
            if (msg.text) {
              lines.push(
                `OpenCode: ${msg.text.length > 260 ? `${msg.text.slice(0, 257)}…` : msg.text}`,
              );
            }
            if (msg.toolActivities.length > 0) {
              const toolsDesc = msg.toolActivities
                .map((t) => `${t.name}[${t.state}]`)
                .join(', ');
              lines.push(`  [Tools (read-only): ${toolsDesc}]`);
            }
            if (msg.isIncomplete || msg.error) {
              lines.push(
                `  [INTERRUPTED: ${msg.error?.message ?? 'incomplete turn'}]`,
              );
            }
          } else if (msg.kind === 'shell' && msg.shellCommand) {
            lines.push(
              `  [Shell (read-only): ${msg.shellCommand}${msg.shellExitCode !== undefined ? ` exit=${msg.shellExitCode}` : ''}]`,
            );
          }
        }
        setExternalPreviewText?.(lines.join('\n\n'));
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setExternalPreviewText?.(
            err instanceof Error
              ? `Preview unavailable: ${err.message}`
              : 'Preview unavailable.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setExternalPreviewLoading?.(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    discoveryService,
    externalPreviewSession,
    setExternalPreviewLoading,
    setExternalPreviewText,
  ]);

  state.onTriggerContinueExternal = useCallback(
    (session: ExternalSessionSummary, confirmedTargetDir?: string) => {
      if (!onContinueExternalSession) {
        setExternalContinueError?.(
          'External session continuation handler is not configured.',
        );
        return;
      }

      if (!confirmedTargetDir) {
        const sourceDir = session.projectDirectory?.trim();
        const currentRoot = config.getProjectRoot?.() ?? process.cwd();
        let sourceDirExists = false;
        if (sourceDir) {
          try {
            sourceDirExists = fs.statSync(sourceDir).isDirectory();
          } catch {
            sourceDirExists = false;
          }
        }

        if (!sourceDir || !sourceDirExists) {
          setExternalProjectPrompt?.({
            session,
            input: currentRoot,
            reason: sourceDir
              ? `Original OpenCode project directory "${sourceDir}" does not exist or is inaccessible. Enter an existing directory to associate:`
              : 'OpenCode session has no project directory metadata. Enter a project directory explicitly:',
          });
          return;
        }

        if (path.resolve(sourceDir) !== path.resolve(currentRoot)) {
          setExternalProjectPrompt?.({
            session,
            input: sourceDir,
            reason: `Session directory (${sourceDir}) differs from current workspace (${currentRoot}). Confirm target directory:`,
          });
          return;
        }
      }

      const targetDir = confirmedTargetDir ?? session.projectDirectory;
      setExternalContinueError?.(null);
      setExternalContinuing?.(true);
      void onContinueExternalSession(session, targetDir)
        .catch((err: unknown) => {
          setExternalContinueError?.(
            err instanceof Error ? err.message : String(err),
          );
        })
        .finally(() => {
          setExternalContinuing?.(false);
        });
    },
    [
      config,
      onContinueExternalSession,
      setExternalContinueError,
      setExternalContinuing,
      setExternalProjectPrompt,
    ],
  );

  const updateMetadata = useCallback(
    async (
      session: SessionInfo,
      updates: Partial<
        Pick<HistorySessionMetadata, 'pinned' | 'archived' | 'tags'>
      >,
    ) => {
      const updated = await updateStoredSessionHistoryMetadata(
        config,
        session.id,
        updates,
      );
      if (!updated) {
        throw new Error('The stored conversation could not be found.');
      }
      const latest = latestStateRef.current;
      const applyUpdate = (items: SessionInfo[]) =>
        items.map((item) =>
          item.id === session.id
            ? { ...item, history: { ...item.history, ...updates } }
            : item,
        );
      setSessions(applyUpdate);

      const selection = reconcileSessionSelectionAfterUpdate({
        sessions: applyUpdate(latest.sessions),
        selectedSessionId: session.id,
        previousIndex: latest.activeIndex,
        previousScrollOffset: latest.scrollOffset,
        showArchived: latest.showArchived,
        searchQuery: latest.searchQuery,
        sortOrder: latest.sortOrder,
        sortReverse: latest.sortReverse,
      });
      setActiveIndex(selection.activeIndex);
      setScrollOffset(selection.scrollOffset);
      setPreviewSession((current) =>
        current?.id === session.id
          ? { ...current, history: { ...current.history, ...updates } }
          : current,
      );
    },
    [config, setSessions, setActiveIndex, setScrollOffset, setPreviewSession],
  );
  const openPreview = useCallback(
    (session: SessionInfo) => {
      setPreviewSession((current) =>
        current?.id === session.id ? null : session,
      );
      setPreviewText('');
    },
    [setPreviewSession, setPreviewText],
  );

  useEffect(() => {
    const session = previewSession;
    if (!session) {
      setPreviewLoading(false);
      setPreviewText('');
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);
    const chatsDir = path.join(config.storage.getProjectTempDir(), 'chats');
    const filePath = path.join(chatsDir, session.fileName);

    void loadConversationRecord(filePath)
      .then((conversation) => {
        if (!conversation) {
          throw new Error('The conversation could not be read.');
        }
        const preview = conversation.messages
          .filter((message) => {
            const text = partListUnionToString(
              message.displayContent ?? message.content,
            ).trim();
            return (
              text.length > 0 &&
              !text.startsWith('<session_context>') &&
              !text.startsWith('<hook_context>')
            );
          })
          .slice(-8)
          .map((message) => {
            const role = message.type === 'user' ? 'You' : 'M31A';
            const content = partListUnionToString(
              message.displayContent ?? message.content,
            ).trim();
            const shortened =
              content.length > 280 ? `${content.slice(0, 277)}…` : content;
            return `${role}: ${shortened}`;
          })
          .join('\n\n');
        if (!cancelled) setPreviewText(preview);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setPreviewText(
            error instanceof Error
              ? `Preview unavailable: ${error.message}`
              : 'Preview unavailable.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [config, previewSession, setPreviewLoading, setPreviewText]);

  useSessionBrowserInput(
    state,
    moveSelection,
    cycleSortOrder,
    onResumeSession,
    onDeleteSession,
    onExit,
    openPreview,
    updateMetadata,
  );

  return <SessionBrowserView state={state} />;
}
