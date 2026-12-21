import React, { useCallback, useRef, useState, useEffect } from 'react';
import { Box, Text, ResizeObserver, type DOMElement } from 'ink';
import { isUserVisibleHook, type ThoughtSummary } from '@m31a/core';
import stripAnsi from 'strip-ansi';
import { type ActiveHook } from '../types.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { useInputState } from '../contexts/InputContext.js';
import { theme } from '../semantic-colors.js';
import { GENERIC_WORKING_LABEL } from '../textConstants.js';
import { INTERACTIVE_SHELL_WAITING_PHRASE } from '../hooks/usePhraseCycler.js';
import { LoadingIndicator } from './LoadingIndicator.js';
import { StatusDisplay } from './StatusDisplay.js';
import { ContextUsageDisplay } from './ContextUsageDisplay.js';
import { ApprovalModeIndicator } from './ApprovalModeIndicator.js';
import { ShellModeIndicator } from './ShellModeIndicator.js';
import { RawMarkdownIndicator } from './RawMarkdownIndicator.js';
import { useReducedMotion } from '../hooks/useReducedMotion.js';
import { useComposerStatus } from '../hooks/useComposerStatus.js';
import { Icon } from '../icons/index.js';

/**
 * Layout constants to prevent magic numbers.
 */
const LAYOUT = {
  STATUS_MIN_HEIGHT: 1,
  HINT_LEFT_MARGIN: 2,
  HINT_RIGHT_MARGIN_NARROW: 0,
  HINT_RIGHT_MARGIN_WIDE: 1,
  INDICATOR_LEFT_MARGIN: 1,
  CONTEXT_DISPLAY_TOP_MARGIN_NARROW: 1,
  CONTEXT_DISPLAY_LEFT_MARGIN_NARROW: 1,
  CONTEXT_DISPLAY_LEFT_MARGIN_WIDE: 0,
  COLLISION_GAP: 10,
};

interface StatusRowProps {
  showUiDetails: boolean;
  isNarrow: boolean;
  terminalWidth: number;
  hideContextSummary: boolean;
  hideUiDetailsForSuggestions: boolean;
  hasPendingActionRequired: boolean;
  statusPhrase?: string;
}

interface StatusNodeProps {
  showWit: boolean;
  thought: ThoughtSummary | null;
  elapsedTime: number;
  currentWittyPhrase: string | undefined;
  activeHooks: ActiveHook[];
  showLoadingIndicator: boolean;
  errorVerbosity: 'low' | 'full' | undefined;
  statusPhrase?: string | undefined;
  terminalWidth?: number;
  onResize?: (width: number) => void;
}

/**
 * Renders the loading or hook execution status.
 */
export const StatusNode: React.FC<StatusNodeProps> = React.memo(
  ({
    showWit,
    thought,
    elapsedTime,
    currentWittyPhrase,
    activeHooks,
    showLoadingIndicator,
    errorVerbosity,
    statusPhrase,
    terminalWidth,
    onResize,
  }: StatusNodeProps) => {
    const observerRef = useRef<ResizeObserver | null>(null);

    useEffect(
      () => () => {
        observerRef.current?.disconnect();
      },
      [],
    );

    const onRefChange = useCallback(
      (node: DOMElement | null) => {
        if (observerRef.current) {
          observerRef.current.disconnect();
          observerRef.current = null;
        }

        if (node && onResize) {
          const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry) {
              onResize(Math.round(entry.contentRect.width));
            }
          });
          observer.observe(node);
          observerRef.current = observer;
        }
      },
      [onResize],
    );

    if (activeHooks.length === 0 && !showLoadingIndicator && !statusPhrase) {
      return null;
    }

    let currentLoadingPhrase: string | undefined = undefined;
    let currentThought: ThoughtSummary | null = null;

    if (activeHooks.length > 0) {
      const userVisibleHooks = activeHooks.filter((h) =>
        isUserVisibleHook(h.source),
      );

      if (userVisibleHooks.length > 0) {
        const label =
          userVisibleHooks.length > 1 ? 'Executing Hooks' : 'Executing Hook';
        const displayNames = userVisibleHooks.map((h) => {
          let name = stripAnsi(h.name);
          if (h.index && h.total && h.total > 1) {
            name += ` (${h.index}/${h.total})`;
          }
          return name;
        });
        currentLoadingPhrase = `${label}: ${displayNames.join(', ')}`;
      } else {
        currentLoadingPhrase = GENERIC_WORKING_LABEL;
      }
    } else {
      // Sanitize thought subject to prevent terminal injection
      currentThought = thought
        ? { ...thought, subject: stripAnsi(thought.subject) }
        : null;
    }

    return (
      <Box ref={onRefChange}>
        <LoadingIndicator
          inline
          showWit={showWit}
          errorVerbosity={errorVerbosity}
          thought={currentThought}
          currentLoadingPhrase={currentLoadingPhrase}
          statusPhrase={statusPhrase}
          elapsedTime={elapsedTime}
          forceRealStatusOnly={false}
          wittyPhrase={currentWittyPhrase}
          terminalWidth={terminalWidth}
        />
      </Box>
    );
  },
);
StatusNode.displayName = 'StatusNode';

export const StatusRow: React.FC<StatusRowProps> = React.memo(
  ({
    showUiDetails,
    isNarrow,
    terminalWidth,
    hideContextSummary,
    hideUiDetailsForSuggestions,
    hasPendingActionRequired,
    statusPhrase: propStatusPhrase,
  }: StatusRowProps) => {
    const uiState = useUIState();
    const statusPhrase = propStatusPhrase ?? uiState.statusPhrase;
    const inputState = useInputState();
    const settings = useSettings();
    const reducedMotion = useReducedMotion();
    const {
      isInteractiveShellWaiting,
      showLoadingIndicator,
      showWit,
      modeContentObj,
      showMinimalContext,
    } = useComposerStatus();

    const [statusWidth, setStatusWidth] = useState(0);
    const [hintWidth, setHintWidth] = useState(0);
    const hintObserverRef = useRef<ResizeObserver | null>(null);

    useEffect(
      () => () => {
        hintObserverRef.current?.disconnect();
      },
      [],
    );

    const onHintRefChange = useCallback((node: DOMElement | null) => {
      if (hintObserverRef.current) {
        hintObserverRef.current.disconnect();
        hintObserverRef.current = null;
      }

      if (node) {
        const observer = new ResizeObserver((entries) => {
          const entry = entries[0];
          if (entry) {
            const width = Math.round(entry.contentRect.width);
            // Only update if width > 0 to prevent layout feedback loops
            // when the hint is hidden. This ensures we always use the
            // intrinsic width for collision detection.
            if (width > 0) {
              setHintWidth(width);
            }
          }
        });
        observer.observe(node);
        hintObserverRef.current = observer;
      }
    }, []);

    const hintContentStr =
      settings.merged.ui?.showShortcutsHint &&
      !hideUiDetailsForSuggestions &&
      !hasPendingActionRequired &&
      inputState.buffer.text.length === 0
        ? showUiDetails
          ? '? for shortcuts'
          : 'press tab twice for more'
        : undefined;

    const hasStatus =
      showLoadingIndicator ||
      uiState.activeHooks.length > 0 ||
      Boolean(statusPhrase);
    const effectiveStatusWidth = hasStatus ? statusWidth : 0;

    // Collision detection using measured widths
    const willCollideHint =
      effectiveStatusWidth + hintWidth + LAYOUT.COLLISION_GAP > terminalWidth;

    const showHintLine = Boolean(
      !hasPendingActionRequired &&
      hintContentStr &&
      !willCollideHint &&
      !isNarrow,
    );

    const showRow1Minimal =
      showLoadingIndicator ||
      uiState.activeHooks.length > 0 ||
      showHintLine ||
      Boolean(statusPhrase);
    const showRow2Minimal =
      (Boolean(modeContentObj) && !hideUiDetailsForSuggestions) ||
      showMinimalContext;

    const showRow2 = showUiDetails || showRow2Minimal;
    const hasRow1ContentForFullUi = hasStatus || isInteractiveShellWaiting;
    const showRow1 = showUiDetails ? hasRow1ContentForFullUi : showRow1Minimal;
    const inlineIdleShortcutHint =
      showUiDetails && showRow2 && !showRow1 && showHintLine;

    const onStatusResize = useCallback((width: number) => {
      if (width > 0) setStatusWidth(width);
    }, []);

    const statusNode = (
      <StatusNode
        showWit={showWit}
        thought={uiState.thought}
        elapsedTime={uiState.elapsedTime}
        currentWittyPhrase={uiState.currentWittyPhrase}
        activeHooks={uiState.activeHooks}
        showLoadingIndicator={showLoadingIndicator}
        errorVerbosity={
          settings.merged.ui?.errorVerbosity as 'low' | 'full' | undefined
        }
        statusPhrase={statusPhrase}
        terminalWidth={terminalWidth}
        onResize={onStatusResize}
      />
    );

    const renderHintNode = () => {
      if (!hintContentStr) return null;

      const color = uiState.shortcutsHelpVisible
        ? theme.text.accent
        : theme.text.secondary;

      return (
        <Box
          flexDirection="row"
          justifyContent="flex-end"
          ref={onHintRefChange}
        >
          <Text color={color} wrap="truncate-end">
            {hintContentStr}
          </Text>
        </Box>
      );
    };

    if (!showUiDetails && !showRow1Minimal && !showRow2Minimal) {
      return <Box height={LAYOUT.STATUS_MIN_HEIGHT} />;
    }

    return (
      <Box flexDirection="column" width="100%">
        {/* Row 1: Status & Shortcut Hint */}
        {showRow1 && (
          <Box
            width="100%"
            flexDirection="row"
            alignItems="center"
            justifyContent="space-between"
            minHeight={LAYOUT.STATUS_MIN_HEIGHT}
          >
            <Box flexDirection="row" flexGrow={1} flexShrink={1}>
              {!showUiDetails && showRow1Minimal ? (
                <Box flexDirection="row" columnGap={1}>
                  {statusNode}
                  {!showUiDetails && showRow2Minimal && modeContentObj && (
                    <Box>
                      <Text color={modeContentObj.color}>
                        <Icon
                          name="active"
                          color={modeContentObj.color}
                          trailingSpace
                        />
                        {modeContentObj.text}
                      </Text>
                    </Box>
                  )}
                </Box>
              ) : isInteractiveShellWaiting ? (
                <Box width="100%" marginLeft={LAYOUT.INDICATOR_LEFT_MARGIN}>
                  <Text color={theme.status.warning}>
                    {INTERACTIVE_SHELL_WAITING_PHRASE}
                  </Text>
                </Box>
              ) : (
                <Box
                  flexDirection="row"
                  alignItems={isNarrow ? 'flex-start' : 'center'}
                  flexGrow={1}
                  flexShrink={0}
                  marginLeft={LAYOUT.INDICATOR_LEFT_MARGIN}
                >
                  {statusNode}
                </Box>
              )}
            </Box>

            <Box
              flexShrink={0}
              marginLeft={showHintLine ? LAYOUT.HINT_LEFT_MARGIN : 0}
              marginRight={
                showHintLine
                  ? isNarrow
                    ? LAYOUT.HINT_RIGHT_MARGIN_NARROW
                    : LAYOUT.HINT_RIGHT_MARGIN_WIDE
                  : 0
              }
              position={showHintLine ? 'relative' : 'absolute'}
              {...(showHintLine ? {} : { top: -100, left: -100 })}
            >
              {/*
                We always render the hint node so it can be measured by ResizeObserver.
                When hidden, we use absolute positioning so it can still be measured
                but doesn't affect the layout of Row 1. This prevents layout loops.
            */}
              {!isNarrow && hintContentStr && renderHintNode()}
            </Box>
          </Box>
        )}

        {/* Row 2: Modes & Context */}
        {showRow2 && (
          <Box
            width="100%"
            flexDirection={isNarrow ? 'column' : 'row'}
            alignItems={isNarrow ? 'flex-start' : 'center'}
            justifyContent="space-between"
          >
            <Box
              flexDirection="row"
              alignItems="center"
              marginLeft={LAYOUT.INDICATOR_LEFT_MARGIN}
            >
              {showUiDetails ? (
                <>
                  {!hideUiDetailsForSuggestions &&
                    !inputState.shellModeActive && (
                      <ApprovalModeIndicator
                        approvalMode={uiState.showApprovalModeIndicator}
                        allowPlanMode={uiState.allowPlanMode}
                      />
                    )}
                  {inputState.shellModeActive && (
                    <Box marginLeft={LAYOUT.INDICATOR_LEFT_MARGIN}>
                      <ShellModeIndicator />
                    </Box>
                  )}
                  {!uiState.renderMarkdown && (
                    <Box marginLeft={LAYOUT.INDICATOR_LEFT_MARGIN}>
                      <RawMarkdownIndicator />
                    </Box>
                  )}
                  {inputState.copyModeEnabled && (
                    <Box marginLeft={LAYOUT.INDICATOR_LEFT_MARGIN}>
                      <Text bold color={theme.status.warning}>
                        [copy]
                      </Text>
                    </Box>
                  )}
                  {reducedMotion && (
                    <Box marginLeft={LAYOUT.INDICATOR_LEFT_MARGIN}>
                      <Text color={theme.text.secondary}>[reduced-motion]</Text>
                    </Box>
                  )}
                </>
              ) : (
                showRow2Minimal &&
                modeContentObj && (
                  <Text color={modeContentObj.color}>
                    <Icon
                      name="active"
                      color={modeContentObj.color}
                      trailingSpace
                    />
                    {modeContentObj.text}
                  </Text>
                )
              )}
            </Box>
            <Box
              marginTop={
                isNarrow ? LAYOUT.CONTEXT_DISPLAY_TOP_MARGIN_NARROW : 0
              }
              flexDirection="row"
              alignItems="center"
              marginLeft={
                isNarrow
                  ? LAYOUT.CONTEXT_DISPLAY_LEFT_MARGIN_NARROW
                  : LAYOUT.CONTEXT_DISPLAY_LEFT_MARGIN_WIDE
              }
            >
              {(showUiDetails || showMinimalContext) &&
                ((uiState.sidebarWidth ?? 0) === 0 ||
                  Boolean(process.env['M31A_SYSTEM_MD'])) && (
                  <StatusDisplay hideContextSummary={hideContextSummary} />
                )}
              {showMinimalContext && !showUiDetails && (
                <Box marginLeft={LAYOUT.INDICATOR_LEFT_MARGIN}>
                  <ContextUsageDisplay
                    promptTokenCount={uiState.sessionStats.lastPromptTokenCount}
                    model={
                      typeof uiState.currentModel === 'string'
                        ? uiState.currentModel
                        : undefined
                    }
                    terminalWidth={terminalWidth}
                    showAbsolute={false}
                  />
                </Box>
              )}
              {inlineIdleShortcutHint && (
                <Box
                  marginLeft={LAYOUT.INDICATOR_LEFT_MARGIN}
                  marginRight={LAYOUT.HINT_RIGHT_MARGIN_WIDE}
                >
                  {renderHintNode()}
                </Box>
              )}
            </Box>
          </Box>
        )}
      </Box>
    );
  },
);
StatusRow.displayName = 'StatusRow';
