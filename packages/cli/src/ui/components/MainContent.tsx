import { Box, Static, useIsScreenReaderEnabled } from 'ink';
import { CoreToolCallStatus } from '@m31a/core';
import { HistoryItemDisplay } from './HistoryItemDisplay.js';
import { UIStateContext, useUIState } from '../contexts/UIStateContext.js';
import { useAppContext } from '../contexts/AppContext.js';
import { AppHeader } from './AppHeader.js';
import { StartScreen } from './StartScreen.js';

import { useAlternateBuffer } from '../hooks/useAlternateBuffer.js';
import { useStaticHistoryStartIndex } from '../hooks/useStaticHistoryStartIndex.js';
import { useConfig } from '../contexts/ConfigContext.js';
import {
  SCROLL_TO_ITEM_END,
  type VirtualizedListRef,
} from './shared/VirtualizedList.js';
import { ScrollableList } from './shared/ScrollableList.js';
import { useMemo, memo, useCallback, useEffect, useRef } from 'react';
import { MAX_M31A_MESSAGE_LINES } from '../constants.js';
import { useConfirmingTool } from '../hooks/useConfirmingTool.js';
import { ToolConfirmationQueue } from './ToolConfirmationQueue.js';
import { appEvents, AppEvent } from '../../utils/events.js';
import type { HistoryItem, HistoryItemWithoutId } from '../types.js';

function getThinkingGroupTokenCount(
  items: readonly HistoryItemWithoutId[],
  startIndex: number,
): number | undefined {
  let total = 0;
  let hasAny = false;
  for (let j = startIndex; j < items.length; j++) {
    const current = items[j];
    if (current.type !== 'thinking') {
      break;
    }
    if (current.tokenCount !== undefined) {
      total += current.tokenCount;
      hasAny = true;
    }
  }
  return hasAny ? total : undefined;
}

const MemoizedHistoryItemDisplay = memo(HistoryItemDisplay);
const MemoizedAppHeader = memo(AppHeader);

interface PendingHistoryItemProps {
  item: HistoryItemWithoutId;
  pendingId: number;
  terminalWidth: number;
  availableTerminalHeight?: number;
  isFirstThinking: boolean;
  isFirstAfterThinking: boolean;
  isToolGroupBoundary: boolean;
  thinkingTokenCount?: number;
}

const PendingHistoryItemBase = ({
  item,
  pendingId,
  terminalWidth,
  availableTerminalHeight,
  isFirstThinking,
  isFirstAfterThinking,
  isToolGroupBoundary,
  thinkingTokenCount,
}: PendingHistoryItemProps) => {
  const itemWithId = useMemo(
    () => ({ ...item, id: pendingId }) as HistoryItem,
    [item, pendingId],
  );

  return (
    <MemoizedHistoryItemDisplay
      availableTerminalHeight={availableTerminalHeight}
      terminalWidth={terminalWidth}
      item={itemWithId}
      isPending={true}
      isExpandable={true}
      isFirstThinking={isFirstThinking}
      isFirstAfterThinking={isFirstAfterThinking}
      isToolGroupBoundary={isToolGroupBoundary}
      thinkingTokenCount={thinkingTokenCount}
    />
  );
};

const PendingHistoryItem = memo(PendingHistoryItemBase);
PendingHistoryItem.displayName = 'PendingHistoryItem';

interface AugmentedHistoryEntry {
  item: HistoryItem;
  isExpandable: boolean;
  isFirstThinking: boolean;
  isFirstAfterThinking: boolean;
  isToolGroupBoundary: boolean;
  thinkingTokenCount?: number;
}

const EMPTY_VIRTUALIZED_DATA: Array<
  | { type: 'header' }
  | { type: 'history'; item: HistoryItem; element: React.ReactElement }
  | { type: 'pending' }
> = [];

const ToolConfirmationQueueWithBudget = ({
  confirmingTool,
  budget,
}: {
  confirmingTool: Parameters<typeof ToolConfirmationQueue>[0]['confirmingTool'];
  budget: number | undefined;
}) => {
  const uiState = useUIState();
  const overriddenUiState = useMemo(
    () => ({
      ...uiState,
      availableTerminalHeight: budget,
    }),
    [uiState, budget],
  );

  return (
    <UIStateContext.Provider value={overriddenUiState}>
      <ToolConfirmationQueue
        key="confirmation-queue"
        confirmingTool={confirmingTool}
      />
    </UIStateContext.Provider>
  );
};

const STATIC_HISTORY_ITEM_TYPES: ReadonlySet<HistoryItem['type']> = new Set([
  'user',
  'user_shell',
  'm31a',
  'm31a_content',
  'info',
  'warning',
  'error',
  'hint',
  'thinking',
  'about',
  'help',
  'stats',
  'model_stats',
  'tool_stats',
  'heatmap_stats',
  'model',
  'quit',
  'extensions_list',
  'tools_list',
  'skills_list',
  'agents_list',
  'chat_list',
]);

// Limit M31A messages to a very high number of lines to mitigate performance
// issues in the worst case if we somehow get an enormous response.
// This threshold is arbitrary but should be high enough to never impact normal
// usage.
export const MainContent = () => {
  const { version } = useAppContext();
  const uiState = useUIState();
  const isAlternateBufferOrTerminalBuffer = useAlternateBuffer();
  const isScreenReaderEnabled = useIsScreenReaderEnabled();
  const config = useConfig();
  const useTerminalBuffer = config.getUseTerminalBuffer();
  const isAlternateBuffer = config.getUseAlternateBuffer();

  const confirmingTool = useConfirmingTool();
  const showConfirmationQueue = Boolean(confirmingTool);
  const confirmingToolCallId = confirmingTool?.tool.callId;

  const scrollableListRef = useRef<VirtualizedListRef<unknown>>(null);

  useEffect(() => {
    if (showConfirmationQueue && scrollableListRef.current) {
      const scrollState = scrollableListRef.current.getScrollState?.();
      const isAtBottom = scrollState
        ? scrollState.scrollHeight -
            scrollState.innerHeight -
            scrollState.scrollTop <=
          1
        : true;
      if (isAtBottom) {
        scrollableListRef.current.scrollToEnd();
      }
    }
  }, [showConfirmationQueue, confirmingToolCallId]);

  useEffect(() => {
    const handleScroll = () => {
      scrollableListRef.current?.scrollToEnd();
    };
    appEvents.on(AppEvent.ScrollToBottom, handleScroll);
    return () => {
      appEvents.off(AppEvent.ScrollToBottom, handleScroll);
    };
  }, []);

  const {
    pendingHistoryItems,
    mainAreaWidth,
    staticAreaMaxItemHeight,
    availableTerminalHeight,
    cleanUiDetailsVisible,
    mouseMode,
  } = uiState;
  const showHeaderDetails = cleanUiDetailsVisible;

  const lastUserPromptIndex = useMemo(() => {
    for (let i = uiState.history.length - 1; i >= 0; i--) {
      const type = uiState.history[i].type;
      if (type === 'user' || type === 'user_shell') {
        return i;
      }
    }
    return -1;
  }, [uiState.history]);

  const committedCacheRef = useRef<{
    augmented: AugmentedHistoryEntry[];
    elements: React.ReactElement[];
    terminalWidth: number;
    staticAreaMaxItemHeight: number;
    commands: typeof uiState.slashCommands;
    constrainHeight: boolean;
  }>({
    augmented: [],
    elements: [],
    terminalWidth: -1,
    staticAreaMaxItemHeight: -1,
    commands: undefined,
    constrainHeight: false,
  });

  const { augmentedHistory, historyItems } = useMemo(() => {
    const prev = committedCacheRef.current;
    const canReuseElementProps =
      prev.terminalWidth === mainAreaWidth &&
      prev.staticAreaMaxItemHeight === staticAreaMaxItemHeight &&
      prev.commands === uiState.slashCommands &&
      prev.constrainHeight === uiState.constrainHeight;

    const len = uiState.history.length;
    const nextAugmented = new Array<AugmentedHistoryEntry>(len);
    const nextElements = new Array<React.ReactElement>(len);

    for (let i = 0; i < len; i++) {
      const item = uiState.history[i];
      const prevType = i > 0 ? uiState.history[i - 1]?.type : undefined;
      const isFirstThinking =
        item.type === 'thinking' && prevType !== 'thinking';
      const isFirstAfterThinking =
        item.type !== 'thinking' && prevType === 'thinking';
      const isToolGroupBoundary =
        (item.type !== 'tool_group' && prevType === 'tool_group') ||
        (item.type === 'tool_group' && prevType !== 'tool_group');
      const thinkingTokenCount = isFirstThinking
        ? getThinkingGroupTokenCount(uiState.history, i)
        : undefined;
      const isExpandable = i > lastUserPromptIndex;

      const prevEntry = prev.augmented[i];
      if (
        prevEntry &&
        prevEntry.item === item &&
        prevEntry.isExpandable === isExpandable &&
        prevEntry.isFirstThinking === isFirstThinking &&
        prevEntry.isFirstAfterThinking === isFirstAfterThinking &&
        prevEntry.isToolGroupBoundary === isToolGroupBoundary &&
        prevEntry.thinkingTokenCount === thinkingTokenCount
      ) {
        nextAugmented[i] = prevEntry;
        if (canReuseElementProps && prev.elements[i]) {
          nextElements[i] = prev.elements[i];
          continue;
        }
      } else {
        nextAugmented[i] = {
          item,
          isExpandable,
          isFirstThinking,
          isFirstAfterThinking,
          isToolGroupBoundary,
          thinkingTokenCount,
        };
      }

      nextElements[i] = (
        <MemoizedHistoryItemDisplay
          terminalWidth={mainAreaWidth}
          availableTerminalHeight={
            uiState.constrainHeight || !isExpandable
              ? staticAreaMaxItemHeight
              : undefined
          }
          availableTerminalHeightM31a={MAX_M31A_MESSAGE_LINES}
          key={item.id}
          item={item}
          isPending={false}
          commands={uiState.slashCommands}
          isExpandable={isExpandable}
          isFirstThinking={isFirstThinking}
          isFirstAfterThinking={isFirstAfterThinking}
          isToolGroupBoundary={isToolGroupBoundary}
          thinkingTokenCount={thinkingTokenCount}
        />
      );
    }

    committedCacheRef.current = {
      augmented: nextAugmented,
      elements: nextElements,
      terminalWidth: mainAreaWidth,
      staticAreaMaxItemHeight,
      commands: uiState.slashCommands,
      constrainHeight: uiState.constrainHeight,
    };

    return { augmentedHistory: nextAugmented, historyItems: nextElements };
  }, [
    uiState.history,
    lastUserPromptIndex,
    mainAreaWidth,
    staticAreaMaxItemHeight,
    uiState.slashCommands,
    uiState.constrainHeight,
  ]);

  const staticHistoryStartIndex = useStaticHistoryStartIndex({
    history: uiState.history,
    historyRemountKey: uiState.historyRemountKey,
    terminalWidth: uiState.terminalWidth,
    terminalHeight: uiState.terminalHeight,
    contentWidth: mainAreaWidth,
    enabled: !isAlternateBufferOrTerminalBuffer,
  });

  const pendingItems = useMemo(() => {
    const hasConfirmationQueue = Boolean(
      showConfirmationQueue && confirmingTool,
    );
    const isVisiblePendingItem = (item: (typeof pendingHistoryItems)[number]) =>
      item.type !== 'tool_group' ||
      item.tools.some((t) => t.status !== CoreToolCallStatus.AwaitingApproval);
    const visiblePendingCount =
      pendingHistoryItems.filter(isVisiblePendingItem).length;
    const shouldPartitionHeight =
      !isAlternateBufferOrTerminalBuffer &&
      hasConfirmationQueue &&
      visiblePendingCount > 0;
    const pendingCount = Math.max(1, visiblePendingCount);

    const rawPendingBudget =
      availableTerminalHeight !== undefined
        ? shouldPartitionHeight
          ? Math.floor(availableTerminalHeight * 0.4)
          : availableTerminalHeight
        : undefined;

    // In alternate buffer mode, we bypass partitioning the height because the list is
    // scrollable and virtualized, allowing each item to use the full budget.
    // Otherwise, we distribute the height budget among pending items using the
    // Largest Remainder Method so all available space is utilized without overflowing.
    const basePendingItemHeight =
      rawPendingBudget !== undefined
        ? Math.floor(rawPendingBudget / pendingCount)
        : undefined;
    const pendingHeightRemainder =
      rawPendingBudget !== undefined ? rawPendingBudget % pendingCount : 0;
    const perPendingItemHeights =
      rawPendingBudget !== undefined && basePendingItemHeight !== undefined
        ? Array.from({ length: pendingCount }, (_, index) =>
            isAlternateBufferOrTerminalBuffer
              ? rawPendingBudget
              : Math.max(
                  basePendingItemHeight +
                    (index < pendingHeightRemainder ? 1 : 0),
                  1,
                ),
          )
        : undefined;
    const totalAllocatedPendingHeight =
      perPendingItemHeights !== undefined
        ? perPendingItemHeights.reduce((sum, height) => sum + height, 0)
        : 0;

    // Calculate confirmationQueueBudget by subtracting the actual allocated pending height
    // from availableTerminalHeight to prevent terminal overflows.
    // We enforce a minimum height of 1 when partitioning to prevent overflows on small terminals.
    const confirmationQueueBudget =
      availableTerminalHeight !== undefined
        ? shouldPartitionHeight
          ? Math.max(availableTerminalHeight - totalAllocatedPendingHeight, 1)
          : availableTerminalHeight
        : undefined;

    let visiblePendingIndex = 0;

    return (
      <Box flexDirection="column" key="pending-items-group">
        {pendingHistoryItems.map((item, i) => {
          const isVisible = isVisiblePendingItem(item);
          const itemHeightIndex = isVisible
            ? visiblePendingIndex++
            : Math.min(visiblePendingIndex, pendingCount - 1);
          const perPendingItemHeight = perPendingItemHeights?.[itemHeightIndex];
          const prevType =
            i === 0
              ? uiState.history.at(-1)?.type
              : pendingHistoryItems[i - 1]?.type;
          const isFirstThinking =
            item.type === 'thinking' && prevType !== 'thinking';
          const isFirstAfterThinking =
            item.type !== 'thinking' && prevType === 'thinking';
          const isToolGroupBoundary =
            (item.type !== 'tool_group' && prevType === 'tool_group') ||
            (item.type === 'tool_group' && prevType !== 'tool_group');
          const thinkingTokenCount = isFirstThinking
            ? getThinkingGroupTokenCount(pendingHistoryItems, i)
            : undefined;

          return (
            <PendingHistoryItem
              key={`pending-${i}`}
              availableTerminalHeight={
                uiState.constrainHeight ? perPendingItemHeight : undefined
              }
              terminalWidth={mainAreaWidth}
              item={item}
              pendingId={-(i + 1)}
              isFirstThinking={isFirstThinking}
              isFirstAfterThinking={isFirstAfterThinking}
              isToolGroupBoundary={isToolGroupBoundary}
              thinkingTokenCount={thinkingTokenCount}
            />
          );
        })}
        {showConfirmationQueue && confirmingTool && (
          <ToolConfirmationQueueWithBudget
            confirmingTool={confirmingTool}
            budget={confirmationQueueBudget}
          />
        )}
      </Box>
    );
  }, [
    pendingHistoryItems,
    isAlternateBufferOrTerminalBuffer,
    uiState.constrainHeight,
    availableTerminalHeight,
    mainAreaWidth,
    showConfirmationQueue,
    confirmingTool,
    uiState.history,
  ]);

  const virtualizedData = useMemo(
    () =>
      isAlternateBufferOrTerminalBuffer
        ? [
            { type: 'header' as const },
            ...augmentedHistory.map((data, index) => ({
              type: 'history' as const,
              item: data.item,
              element: historyItems[index],
            })),
            { type: 'pending' as const },
          ]
        : EMPTY_VIRTUALIZED_DATA,
    [isAlternateBufferOrTerminalBuffer, augmentedHistory, historyItems],
  );

  const renderItem = useCallback(
    ({ item }: { item: (typeof virtualizedData)[number] }) => {
      if (item.type === 'header') {
        return (
          <MemoizedAppHeader
            key="app-header"
            version={version}
            showDetails={showHeaderDetails}
          />
        );
      } else if (item.type === 'history') {
        return item.element;
      } else {
        return pendingItems;
      }
    },
    [showHeaderDetails, version, pendingItems],
  );

  const estimatedItemHeight = useCallback(() => 100, []);

  const keyExtractor = useCallback(
    (item: (typeof virtualizedData)[number], _index: number) => {
      if (item.type === 'header') {
        return `header-${showHeaderDetails}-${uiState.bannerVisible}-${uiState.bannerData?.defaultText ?? ''}-${uiState.bannerData?.warningText ?? ''}-${uiState.updateInfo?.isUpdating}-${uiState.historyRemountKey}`;
      }
      if (item.type === 'history') {
        return `${item.item.id}-${uiState.renderMarkdown}-${uiState.historyRemountKey}`;
      }
      return 'pending';
    },
    [
      showHeaderDetails,
      uiState.bannerVisible,
      uiState.bannerData?.defaultText,
      uiState.bannerData?.warningText,
      uiState.renderMarkdown,
      uiState.historyRemountKey,
      uiState.updateInfo?.isUpdating,
    ],
  );

  const isStaticItem = useCallback(
    (item: (typeof virtualizedData)[number]) => {
      if (item.type === 'header') {
        return !uiState.updateInfo?.isUpdating;
      }
      if (item.type === 'history') {
        return STATIC_HISTORY_ITEM_TYPES.has(item.item.type);
      }
      return false;
    },
    [uiState.updateInfo?.isUpdating],
  );

  const scrollableList = useMemo(() => {
    if (isAlternateBufferOrTerminalBuffer) {
      return (
        <ScrollableList
          ref={scrollableListRef}
          hasFocus={
            !uiState.isEditorDialogOpen && !uiState.embeddedShellFocused
          }
          width={mainAreaWidth}
          data={virtualizedData}
          renderItem={renderItem}
          estimatedItemHeight={estimatedItemHeight}
          keyExtractor={keyExtractor}
          initialScrollIndex={SCROLL_TO_ITEM_END}
          initialScrollOffsetInIndex={SCROLL_TO_ITEM_END}
          renderStatic={useTerminalBuffer}
          isStaticItem={useTerminalBuffer ? isStaticItem : undefined}
          overflowToBackbuffer={useTerminalBuffer && !isAlternateBuffer}
          scrollbar={mouseMode}
        />
        // TODO(jacobr): consider adding stableScrollback={!config.getUseAlternateBuffer()}
        // as that will reduce the # of cases where we will have to clear the
        // scrollback buffer due to the scrollback size changing but we need to
        // work out ensuring we only attempt it within a smaller range of
        // scrollback vals. Right now it sometimes triggers adding more white
        // space than it should.
      );
    }
    return null;
  }, [
    isAlternateBufferOrTerminalBuffer,
    uiState.isEditorDialogOpen,
    uiState.embeddedShellFocused,
    mainAreaWidth,
    virtualizedData,
    renderItem,
    estimatedItemHeight,
    keyExtractor,
    useTerminalBuffer,
    isStaticItem,
    mouseMode,
    isAlternateBuffer,
  ]);

  if (!uiState.isConfigInitialized) {
    return null;
  }

  const isStartupOnlyHistory =
    uiState.history.length > 0 &&
    uiState.history.every((item) => item.type === 'warning');

  const showStartScreen =
    !isScreenReaderEnabled &&
    !confirmingTool &&
    uiState.pendingHistoryItems.length === 0 &&
    (uiState.history.length === 0 || isStartupOnlyHistory);

  if (showStartScreen) {
    const startScreenNode = (
      <StartScreen
        version={version}
        showDetails={showHeaderDetails}
        centered={isAlternateBufferOrTerminalBuffer}
      />
    );

    if (isStartupOnlyHistory && historyItems.length > 0) {
      return (
        <Box
          flexDirection="column"
          width="100%"
          flexGrow={isAlternateBufferOrTerminalBuffer ? 1 : undefined}
        >
          {historyItems}
          {startScreenNode}
        </Box>
      );
    }

    return startScreenNode;
  }

  if (isAlternateBufferOrTerminalBuffer) {
    return scrollableList;
  }

  return (
    <>
      <Static
        key={uiState.historyRemountKey}
        items={[
          // A remount after a width change re-prints only the latest history;
          // earlier items, including the header, stay in the scrollback.
          ...(staticHistoryStartIndex === 0
            ? [<AppHeader key="app-header" version={version} />]
            : []),
          ...historyItems.slice(staticHistoryStartIndex),
        ]}
      >
        {(item) => item}
      </Static>
      {pendingItems}
    </>
  );
};
