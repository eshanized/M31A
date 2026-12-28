import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import {
  M31aEventType as ServerM31aEventType,
  getErrorMessage,
  isNodeError,
  MessageSenderType,
  logUserPrompt,
  GitService,
  UnauthorizedError,
  UserPromptEvent,
  uiTelemetryService,
  DEFAULT_M31A_FLASH_MODEL,
  logConversationFinishedEvent,
  ConversationFinishedEvent,
  ApprovalMode,
  parseAndFormatApiError,
  ToolConfirmationOutcome,
  MessageBusType,
  promptIdContext,
  tokenLimit,
  debugLogger,
  runInDevTraceSpan,
  EDIT_TOOL_NAMES,
  SHELL_TOOL_NAME,
  hasRedirection,
  hasRedirectionAsync,
  isDefaultHasRedirection,
  processRestorableToolCalls,
  ToolErrorType,
  coreEvents,
  CoreEvent,
  CoreToolCallStatus,
  buildUserSteeringHintPrompt,
  M31aCliOperation,
  getPlanModeExitMessage,
  isBackgroundExecutionData,
  ACTIVATE_SKILL_TOOL_NAME,
  IMPACT_ANALYSIS_TOOL_NAME,
  isRenderedInHistory,
  buildToolVisibilityContext,
  UPDATE_TOPIC_TOOL_NAME,
  UPDATE_TOPIC_DISPLAY_NAME,
  THINKING_ONLY_COMPRESS_SUGGESTION,
  MAX_TOKENS_EXCEEDED_SUGGESTION,
  SAFETY_BLOCKED_MESSAGE,
  RECITATION_BLOCKED_MESSAGE,
  OTHER_BLOCKED_MESSAGE,
  TRUE_EMPTY_RESPONSE_MESSAGE,
  LlmRole,
  ThoughtStreamAccumulator,
  ROOT_SCHEDULER_ID,
} from '@m31a/core';
import type {
  CompletedToolCall,
  Config,
  EditorType,
  M31aClient,
  ServerM31aChatCompressedEvent,
  ServerM31aContentEvent as ContentEvent,
  ServerM31aFinishedEvent,
  ServerM31aStreamEvent as M31aEvent,
  ServerM31aInvalidStreamEvent,
  ThoughtSummary,
  ToolCallRequestInfo,
  ToolCallResponseInfo,
  M31aErrorEventValue,
  RetryAttemptPayload,
  ConfirmSkillActivationsFn,
  SkillConfirmationDecision,
  ToolConfirmationResponse,
  SerializableConfirmationDetails,
} from '@m31a/core';
import { type Part, type PartListUnion, FinishReason } from '@m31a/genai';
import type {
  HistoryItem,
  HistoryItemThinking,
  HistoryItemWithoutId,
  HistoryItemToolGroup,
  HistoryItemInfo,
  IndividualToolCallDisplay,
  SlashCommandProcessorResult,
  HistoryItemModel,
} from '../types.js';
import {
  StreamingState,
  MessageType,
  mapCoreStatusToDisplayStatus,
  ToolCallStatus,
} from '../types.js';
import { isAtCommand, isSlashCommand } from '../utils/commandUtils.js';
import { useExecutionLifecycle } from './useExecutionLifecycle.js';
import { handleAtCommand } from './atCommandProcessor.js';
import { findLastSafeSplitPoint } from '../utils/markdownUtilities.js';
import { useStateAndRef } from './useStateAndRef.js';
import type { UseHistoryManagerReturn } from './useHistoryManager.js';
import { useLogger } from './useLogger.js';
import { SHELL_COMMAND_NAME } from '../constants.js';
import { mapToDisplay as mapTrackedToolCallsToDisplay } from './toolMapping.js';
import { isCompactTool } from '../components/messages/ToolGroupMessage.js';
import {
  useToolScheduler,
  type TrackedToolCall,
  type TrackedCompletedToolCall,
  type TrackedCancelledToolCall,
  type TrackedWaitingToolCall,
  type TrackedScheduledToolCall,
  type TrackedExecutingToolCall,
} from './useToolScheduler.js';
import { theme } from '../semantic-colors.js';
import { getToolGroupBorderAppearance } from '../utils/borderStyles.js';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { useSessionStats } from '../contexts/SessionContext.js';
import { useKeypress } from './useKeypress.js';
import { createCancelledToolCall } from './useAgentStream.js';
import type { LoadedSettings } from '../../config/settings.js';

type ToolResponseWithParts = ToolCallResponseInfo & {
  llmContent?: PartListUnion;
};

interface BackgroundedToolInfo {
  pid: number;
  command: string;
  initialOutput: string;
}

const isTopicTool = (name: string): boolean =>
  name === UPDATE_TOPIC_TOOL_NAME || name === UPDATE_TOPIC_DISPLAY_NAME;

enum StreamProcessingStatus {
  Completed,
  UserCancelled,
  Error,
}

enum CancellationState {
  Idle = 'idle',
  Cancelling = 'cancelling',
}

const SUPPRESSED_TOOL_ERRORS_NOTE =
  'Some internal tool attempts failed before this final error. Press F12 for diagnostics, or run /settings and change "Error Verbosity" to full for details.';
const LOW_VERBOSITY_FAILURE_NOTE =
  'This request failed. Press F12 for diagnostics, or run /settings and change "Error Verbosity" to full for full details.';

function getBackgroundedToolInfo(
  toolCall: TrackedCompletedToolCall | TrackedCancelledToolCall,
): BackgroundedToolInfo | undefined {
  const response = toolCall.response as ToolResponseWithParts;
  const rawData: unknown = response?.data;
  if (!isBackgroundExecutionData(rawData)) {
    return undefined;
  }

  if (rawData.pid === undefined) {
    return undefined;
  }

  return {
    pid: rawData.pid,
    command: rawData.command ?? toolCall.request.name,
    initialOutput: rawData.initialOutput ?? '',
  };
}

function isBackgroundableExecutingToolCall(
  toolCall: TrackedToolCall,
): toolCall is TrackedExecutingToolCall {
  return (
    toolCall.status === CoreToolCallStatus.Executing &&
    typeof toolCall.pid === 'number'
  );
}

function showCitations(settings: LoadedSettings): boolean {
  const enabled = settings.merged.ui.showCitations;
  if (enabled !== undefined) {
    return enabled;
  }
  return true;
}

/**
 * Calculates the current streaming state based on tool call status and responding flag.
 */
function calculateStreamingState(
  isResponding: boolean,
  toolCalls: TrackedToolCall[],
): StreamingState {
  if (
    toolCalls.some((tc) => tc.status === CoreToolCallStatus.AwaitingApproval)
  ) {
    return StreamingState.WaitingForConfirmation;
  }

  const isAnyToolActive = toolCalls.some((tc) => {
    // These statuses indicate active processing
    if (
      tc.status === CoreToolCallStatus.Executing ||
      tc.status === CoreToolCallStatus.Scheduled ||
      tc.status === CoreToolCallStatus.Validating
    ) {
      return true;
    }

    // Terminal statuses (success, error, cancelled) still count as "Responding"
    // if the result hasn't been submitted back to M31A yet.
    if (
      tc.status === CoreToolCallStatus.Success ||
      tc.status === CoreToolCallStatus.Error ||
      tc.status === CoreToolCallStatus.Cancelled
    ) {
      return !(tc as TrackedCompletedToolCall | TrackedCancelledToolCall)
        .responseSubmittedToM31a;
    }

    return false;
  });

  if (isResponding || isAnyToolActive) {
    return StreamingState.Responding;
  }

  return StreamingState.Idle;
}

function getSkillActivityStatusLabel(status: string, error?: string): string {
  switch (status) {
    case 'available':
      return 'Available';
    case 'requested':
      return 'Loading';
    case 'awaiting_approval':
      return 'Waiting for approval';
    case 'attached':
      return 'Attached';
    case 'loaded':
      return 'Loaded';
    case 'failed':
      return error ? `Failed: ${error}` : 'Failed';
    case 'cancelled':
      return 'Cancelled';
    case 'not_activated':
      return 'Available, not activated';
    default:
      return 'Unknown';
  }
}

/**
 * Manages the M31A stream, including user input, command processing,
 * API interaction, and tool call lifecycle.
 */
export const useM31aStream = (
  m31aClient: M31aClient,
  history: HistoryItem[],
  addItem: UseHistoryManagerReturn['addItem'],
  config: Config,
  settings: LoadedSettings,
  onDebugMessage: (message: string) => void,
  handleSlashCommand: (
    cmd: PartListUnion,
  ) => Promise<SlashCommandProcessorResult | false>,
  shellModeActive: boolean,
  getPreferredEditor: () => EditorType | undefined,
  onAuthError: (error: string) => void,
  _performMemoryRefresh: () => Promise<void>,
  modelSwitchedFromQuotaError: boolean,
  setModelSwitchedFromQuotaError: React.Dispatch<React.SetStateAction<boolean>>,
  onCancelSubmit: (
    shouldRestorePrompt?: boolean,
    clearBuffer?: boolean,
  ) => void,
  setShellInputFocused: (value: boolean) => void,
  terminalWidth: number,
  terminalHeight: number,
  isShellFocused?: boolean,
  consumeUserHint?: () => string | null,
  isEditorDialogOpen?: boolean,
) => {
  const [initError, setInitError] = useState<string | null>(null);
  const [retryStatus, setRetryStatus] = useState<RetryAttemptPayload | null>(
    null,
  );
  const isLowErrorVerbosity = settings.merged.ui?.errorVerbosity !== 'full';
  const suppressedToolErrorCountRef = useRef(0);
  const suppressedToolErrorNoteShownRef = useRef(false);
  const lowVerbosityFailureNoteShownRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const turnCancelledRef = useRef(false);
  const pendingToolCallRequestsRef = useRef<ToolCallRequestInfo[]>([]);
  const activeSchedulePromiseRef = useRef<Promise<unknown> | null>(null);
  const cancellationStateRef = useRef<CancellationState>(
    CancellationState.Idle,
  );
  const cancelPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const activeQueryIdRef = useRef<string | null>(null);
  const lastQueryRef = useRef<PartListUnion | null>(null);
  const lastPromptIdRef = useRef<string | null>(null);
  const previousApprovalModeRef = useRef<ApprovalMode>(
    config.getApprovalMode(),
  );
  const [isResponding, isRespondingRef, setIsResponding] =
    useStateAndRef<boolean>(false);
  const [thought, thoughtRef, setThought] =
    useStateAndRef<ThoughtSummary | null>(null);
  const thoughtAccumulatorRef = useRef<ThoughtStreamAccumulator>(
    new ThoughtStreamAccumulator(),
  );
  const prevPendingThoughtItemsRef = useRef<
    Array<Omit<HistoryItemThinking, 'id'>>
  >([]);
  const thoughtSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const latestThoughtsTokenCountRef = useRef<number | undefined>(undefined);
  const [pendingThoughtItems, setPendingThoughtItems] = useState<
    Array<Omit<HistoryItemThinking, 'id'>>
  >([]);
  const [pendingHistoryItem, pendingHistoryItemRef, setPendingHistoryItem] =
    useStateAndRef<HistoryItemWithoutId | null>(null);

  const clearThoughtSyncTimer = useCallback(() => {
    if (thoughtSyncTimerRef.current !== null) {
      clearTimeout(thoughtSyncTimerRef.current);
      thoughtSyncTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearThoughtSyncTimer, [clearThoughtSyncTimer]);

  const syncPendingThoughtItems = useCallback(() => {
    const acc = thoughtAccumulatorRef.current;
    if (acc.length === 0) {
      if (prevPendingThoughtItemsRef.current.length > 0) {
        prevPendingThoughtItemsRef.current = [];
        setPendingThoughtItems([]);
      }
      return;
    }
    const entries = acc.getEntries();
    const tokenCounts = acc.getTokenCounts(latestThoughtsTokenCountRef.current);
    const prev = prevPendingThoughtItemsRef.current;
    let changed = prev.length !== entries.length;
    const nextItems = new Array<Omit<HistoryItemThinking, 'id'>>(
      entries.length,
    );
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const count = tokenCounts[i];
      const prevItem = prev[i];
      const prevCount = prevItem?.tokenCount ?? 0;
      if (prevItem && prevItem.thought === entry && prevCount === count) {
        nextItems[i] = prevItem;
      } else {
        changed = true;
        nextItems[i] = {
          type: 'thinking' as const,
          thought: entry,
          ...(count > 0 ? { tokenCount: count } : {}),
        };
      }
    }
    if (!changed) {
      return;
    }
    prevPendingThoughtItemsRef.current = nextItems;
    setPendingThoughtItems(nextItems);
  }, []);

  const flushPendingThoughts = useCallback(
    (thoughtsTokenCount?: number) => {
      clearThoughtSyncTimer();
      const acc = thoughtAccumulatorRef.current;
      if (acc.length === 0) {
        return;
      }
      const entries = acc.getEntries();
      const resolvedTokens =
        thoughtsTokenCount ?? latestThoughtsTokenCountRef.current;
      const tokenCounts = acc.getTokenCounts(resolvedTokens);
      for (let i = 0; i < entries.length; i++) {
        const tokenCount = tokenCounts[i];
        addItem({
          type: 'thinking',
          thought: entries[i],
          ...(tokenCount !== undefined && tokenCount > 0 ? { tokenCount } : {}),
        } as HistoryItemThinking);
      }
      acc.clear();
      latestThoughtsTokenCountRef.current = undefined;
      prevPendingThoughtItemsRef.current = [];
      setPendingThoughtItems([]);
    },
    [addItem, clearThoughtSyncTimer],
  );

  const [lastM31aActivityTime, setLastM31aActivityTime] = useState<number>(0);
  const lastM31aActivityUpdateRef = useRef<number>(0);
  const markM31aActivity = useCallback(() => {
    const now = Date.now();
    if (now - lastM31aActivityUpdateRef.current >= 250) {
      lastM31aActivityUpdateRef.current = now;
      setLastM31aActivityTime(now);
    }
  }, []);
  const [pushedToolCallIds, pushedToolCallIdsRef, setPushedToolCallIds] =
    useStateAndRef<Set<string>>(new Set());
  const [_isFirstToolInGroup, isFirstToolInGroupRef, setIsFirstToolInGroup] =
    useStateAndRef<boolean>(true);
  const { startNewPrompt, getPromptCount } = useSessionStats();
  const logger = useLogger(config);
  const gitService = useMemo(() => {
    if (!config.getProjectRoot()) {
      return;
    }
    return new GitService(config.getProjectRoot(), config.storage);
  }, [config]);

  useEffect(() => {
    const handleRetryAttempt = (payload: RetryAttemptPayload) => {
      if (
        turnCancelledRef.current ||
        !isRespondingRef.current ||
        payload.role !== LlmRole.MAIN ||
        !lastPromptIdRef.current ||
        payload.promptId !== lastPromptIdRef.current
      ) {
        return;
      }
      setRetryStatus(payload);
    };
    coreEvents.on(CoreEvent.RetryAttempt, handleRetryAttempt);
    return () => {
      coreEvents.off(CoreEvent.RetryAttempt, handleRetryAttempt);
    };
  }, [isRespondingRef]);

  const [
    toolCalls,
    scheduleToolCalls,
    markToolsAsSubmitted,
    setToolCallsForDisplay,
    cancelAllToolCalls,
    lastToolOutputTime,
  ] = useToolScheduler(
    async (completedToolCallsFromScheduler) => {
      // This onComplete is called when ALL scheduled tools for a given batch are done.
      pendingToolCallRequestsRef.current = [];
      if (completedToolCallsFromScheduler.length > 0) {
        // Add only the tools that haven't been pushed to history yet.
        const toolsToPush = completedToolCallsFromScheduler.filter(
          (tc) => !pushedToolCallIdsRef.current.has(tc.request.callId),
        );
        if (toolsToPush.length > 0) {
          const isCompactModeEnabled =
            settings.merged.ui?.compactToolOutput === true;
          const firstToolToPush = toolsToPush[0];
          const tcIndex = toolCalls.indexOf(firstToolToPush);
          const prevTool = tcIndex > 0 ? toolCalls[tcIndex - 1] : null;

          let borderTop = isFirstToolInGroupRef.current;
          if (!borderTop && prevTool) {
            // If the first tool in this push is non-compact but follows a compact tool,
            // we must start a new border group.
            const currentIsCompact = isCompactTool(
              mapTrackedToolCallsToDisplay(firstToolToPush).tools[0],
              isCompactModeEnabled,
            );
            const prevWasCompact = isCompactTool(
              mapTrackedToolCallsToDisplay(prevTool).tools[0],
              isCompactModeEnabled,
            );
            if (!currentIsCompact && prevWasCompact) {
              borderTop = true;
            }
          }

          addItem(
            mapTrackedToolCallsToDisplay(toolsToPush as TrackedToolCall[], {
              borderTop,
              borderBottom: true,
              borderColor: theme.border.default,
              borderDimColor: false,
            }),
          );
        }

        // Clear the live-updating display now that the final state is in history.
        setToolCallsForDisplay([]);

        // Record tool calls with full metadata before sending responses.
        let normalizedCompletedCalls = completedToolCallsFromScheduler;
        try {
          const client = m31aClient ?? config.getM31aClient();
          const currentModel =
            client?.getCurrentSequenceModel?.() ?? config.getModel();
          normalizedCompletedCalls = completedToolCallsFromScheduler.map(
            (tc) => {
              if (
                tc.status === CoreToolCallStatus.Cancelled &&
                (!tc.response?.responseParts ||
                  tc.response.responseParts.length === 0)
              ) {
                return {
                  ...tc,
                  response: createCancelledToolCall(
                    tc.request,
                    tc.tool,
                    tc.invocation,
                  ).response,
                };
              }
              return tc;
            },
          );
          client
            ?.getChat?.()
            ?.recordCompletedToolCalls(currentModel, normalizedCompletedCalls);
        } catch (error) {
          debugLogger.warn(
            `Error recording completed tool call information: ${error}`,
          );
        }

        // Handle tool response submission immediately when tools complete
        await handleCompletedTools(normalizedCompletedCalls);
      }
    },
    config,
    getPreferredEditor,
  );

  const activeBackgroundExecutionId = useMemo(() => {
    const executingBackgroundableTool = toolCalls.find(
      isBackgroundableExecutingToolCall,
    );
    return executingBackgroundableTool?.pid;
  }, [toolCalls]);

  const onExec = useCallback(
    async (done: Promise<void>) => {
      setIsResponding(true);
      await done;
      setIsResponding(false);
    },
    [setIsResponding],
  );

  const {
    handleShellCommand,
    activeShellPtyId,
    lastShellOutputTime,
    backgroundTaskCount,
    isBackgroundTaskVisible,
    toggleBackgroundTasks,
    backgroundCurrentExecution,
    registerBackgroundTask,
    dismissBackgroundTask,
    backgroundTasks,
  } = useExecutionLifecycle(
    addItem,
    setPendingHistoryItem,
    onExec,
    onDebugMessage,
    config,
    m31aClient,
    setShellInputFocused,
    terminalWidth,
    terminalHeight,
    activeBackgroundExecutionId,
  );

  const streamingState = useMemo(
    () => calculateStreamingState(isResponding, toolCalls),
    [isResponding, toolCalls],
  );

  // Reset tracking when a new batch of tools starts
  useEffect(() => {
    if (toolCalls.length > 0) {
      const isNewBatch = !toolCalls.some((tc) =>
        pushedToolCallIdsRef.current.has(tc.request.callId),
      );
      if (isNewBatch) {
        setPushedToolCallIds(new Set());
        setIsFirstToolInGroup(true);
      }
    } else if (streamingState === StreamingState.Idle) {
      // Clear when idle to be ready for next turn
      setPushedToolCallIds(new Set());
      setIsFirstToolInGroup(true);
    }
  }, [
    toolCalls,
    pushedToolCallIdsRef,
    setPushedToolCallIds,
    setIsFirstToolInGroup,
    streamingState,
  ]);

  // Push completed tools to history as they finish
  useEffect(() => {
    const isFinished = (tc: TrackedToolCall) =>
      tc.status === 'success' ||
      tc.status === 'error' ||
      tc.status === 'cancelled';

    const toolsToPush: TrackedToolCall[] = [];
    for (const tc of toolCalls) {
      if (pushedToolCallIdsRef.current.has(tc.request.callId)) continue;

      if (isFinished(tc)) {
        // Calls that share a group ID are presented together, so wait until
        // every call in the group has finished before pushing any of them.
        const { groupId } = tc.request;
        if (
          groupId !== undefined &&
          toolCalls.some(
            (other) => other.request.groupId === groupId && !isFinished(other),
          )
        ) {
          break;
        }

        toolsToPush.push(tc);
      } else {
        // Stop at first non-terminal tool to preserve order
        break;
      }
    }

    if (toolsToPush.length > 0) {
      const newPushed = new Set(pushedToolCallIdsRef.current);
      const isFirstInThisPush = isFirstToolInGroupRef.current;
      const isCompactModeEnabled =
        settings.merged.ui?.compactToolOutput === true;

      const groups: TrackedToolCall[][] = [];
      let currentGroupId: string | undefined;

      for (const tc of toolsToPush) {
        newPushed.add(tc.request.callId);

        // Calls that share a group ID are adjacent and go into one history item.
        const { groupId } = tc.request;
        if (groupId !== undefined && groupId === currentGroupId) {
          groups[groups.length - 1].push(tc);
        } else {
          groups.push([tc]);
        }
        currentGroupId = groupId;
      }

      for (let i = 0; i < groups.length; i++) {
        const group = groups[i];
        const isFirstInBatch = i === 0 && isFirstInThisPush;
        const lastTcInGroup = group[group.length - 1];
        const tcIndexInBatch = toolCalls.indexOf(lastTcInGroup);
        const isLastInBatch = tcIndexInBatch === toolCalls.length - 1;

        const nextTcInBatch =
          tcIndexInBatch < toolCalls.length - 1
            ? toolCalls[tcIndexInBatch + 1]
            : null;
        const prevTcInBatch =
          toolCalls.indexOf(group[0]) > 0
            ? toolCalls[toolCalls.indexOf(group[0]) - 1]
            : null;

        const historyItem = mapTrackedToolCallsToDisplay(group, {
          ...getToolGroupBorderAppearance(
            { type: 'tool_group', tools: toolCalls },
            activeShellPtyId,
            !!isShellFocused,
            [],
            backgroundTasks,
          ),
        });

        // Determine if this group starts with a compact tool
        const currentIsCompact =
          historyItem.tools.length === 1 &&
          isCompactTool(historyItem.tools[0], isCompactModeEnabled);

        let nextIsCompact = false;
        if (nextTcInBatch) {
          const nextHistoryItem = mapTrackedToolCallsToDisplay(nextTcInBatch);
          nextIsCompact =
            nextHistoryItem.tools.length === 1 &&
            isCompactTool(nextHistoryItem.tools[0], isCompactModeEnabled);
        }

        let prevWasCompact = false;
        if (prevTcInBatch) {
          const prevHistoryItem = mapTrackedToolCallsToDisplay(prevTcInBatch);
          prevWasCompact =
            prevHistoryItem.tools.length === 1 &&
            isCompactTool(prevHistoryItem.tools[0], isCompactModeEnabled);
        }

        historyItem.borderTop =
          isFirstInBatch || (!currentIsCompact && prevWasCompact);
        historyItem.borderBottom = currentIsCompact
          ? isLastInBatch && !nextIsCompact
          : isLastInBatch || nextIsCompact;

        addItem(historyItem);
      }

      setPushedToolCallIds(newPushed);

      // If this batch ONLY contains topics, and we were the first in the group,
      // the NEXT batch is still effectively the first VISIBLE bordered tool in the group.
      if (
        isFirstToolInGroupRef.current &&
        toolsToPush.every((tc) => isTopicTool(tc.request.name))
      ) {
        // Keep it true!
      } else {
        setIsFirstToolInGroup(false);
      }
    }
  }, [
    toolCalls,
    pushedToolCallIdsRef,
    isFirstToolInGroupRef,
    setPushedToolCallIds,
    setIsFirstToolInGroup,
    addItem,
    activeShellPtyId,
    isShellFocused,
    backgroundTasks,
    settings.merged.ui?.compactToolOutput,
  ]);
  const pendingToolGroupItems = useMemo((): HistoryItemWithoutId[] => {
    const remainingTools = toolCalls.filter(
      (tc) => !pushedToolCallIds.has(tc.request.callId),
    );

    const items: HistoryItemWithoutId[] = [];

    const appearance = getToolGroupBorderAppearance(
      { type: 'tool_group', tools: toolCalls },
      activeShellPtyId,
      !!isShellFocused,
      [],
      backgroundTasks,
    );

    if (remainingTools.length > 0) {
      // Should we draw a top border? Yes if NO previous tools were drawn,
      // OR if ALL previously drawn tools were topics (which don't draw top borders).
      let needsTopBorder = pushedToolCallIds.size === 0;
      if (!needsTopBorder) {
        const allPushedWereTopics = toolCalls
          .filter((tc) => pushedToolCallIds.has(tc.request.callId))
          .every((tc) => isTopicTool(tc.request.name));
        if (allPushedWereTopics) {
          needsTopBorder = true;
        }
      }

      items.push(
        mapTrackedToolCallsToDisplay(remainingTools, {
          borderTop: needsTopBorder,
          borderBottom: false, // Stay open to connect with the slice below
          ...appearance,
        }),
      );
    }
    // Always show a bottom border slice if we have ANY tools in the batch
    // and we haven't finished pushing the whole batch to history yet.
    // Once all tools are terminal and pushed, the last history item handles the closing border.
    const allTerminal =
      toolCalls.length > 0 &&
      toolCalls.every(
        (tc) =>
          tc.status === 'success' ||
          tc.status === 'error' ||
          tc.status === 'cancelled',
      );

    const allPushed =
      toolCalls.length > 0 &&
      toolCalls.every((tc) => pushedToolCallIds.has(tc.request.callId));

    const isToolVisible = (tc: TrackedToolCall) => {
      // AskUser tools and Plan Mode write/edit are handled by this logic
      if (!isRenderedInHistory(buildToolVisibilityContext(tc))) {
        return false;
      }

      // ToolGroupMessage explicitly hides Confirming tools because they are
      // rendered in the interactive ToolConfirmationQueue instead.
      const displayStatus = mapCoreStatusToDisplayStatus(tc.status);
      if (displayStatus === ToolCallStatus.Confirming) {
        return false;
      }

      // ToolGroupMessage now shows all non-canceled tools, so they are visible
      // in pending and we need to draw the closing border for them.
      return true;
    };

    let lastVisibleIsCompact = false;
    const isCompactModeEnabled = settings.merged.ui?.compactToolOutput === true;
    for (let i = toolCalls.length - 1; i >= 0; i--) {
      if (isToolVisible(toolCalls[i])) {
        const mapped = mapTrackedToolCallsToDisplay(toolCalls[i]);
        lastVisibleIsCompact = mapped.tools[0]
          ? isCompactTool(mapped.tools[0], isCompactModeEnabled)
          : false;
        break;
      }
    }

    if (
      toolCalls.length > 0 &&
      !(allTerminal && allPushed) &&
      toolCalls.some(isToolVisible) &&
      !lastVisibleIsCompact
    ) {
      items.push({
        type: 'tool_group' as const,
        tools: [] as IndividualToolCallDisplay[],
        borderTop: false,
        borderBottom: true,
        ...appearance,
      });
    }

    return items;
  }, [
    toolCalls,
    pushedToolCallIds,
    activeShellPtyId,
    isShellFocused,
    backgroundTasks,
    settings.merged.ui?.compactToolOutput,
  ]);

  const loopDetectedRef = useRef(false);
  // Guards against showing the per-turn skill summary twice when a turn is
  // retried under the same prompt_id after a terminal event (e.g. loop
  // detection). The journal write itself is idempotent.
  const skillActivityFinalizedForRef = useRef<string | undefined>(undefined);
  const autoNudgeAttemptCountRef = useRef<number>(0);
  const MAX_AUTO_NUDGE_ATTEMPTS = 2;
  const submitQueryRef = useRef<
    | ((
        query: PartListUnion,
        options?: { isContinuation: boolean },
        prompt_id?: string,
      ) => Promise<void>)
    | null
  >(null);
  const [
    loopDetectionConfirmationRequest,
    setLoopDetectionConfirmationRequest,
  ] = useState<{
    onComplete: (result: { userSelection: 'disable' | 'keep' }) => void;
  } | null>(null);

  const activePtyId =
    activeShellPtyId ?? activeBackgroundExecutionId ?? undefined;

  const prevActiveShellPtyIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      turnCancelledRef.current &&
      prevActiveShellPtyIdRef.current !== null &&
      activeShellPtyId === null
    ) {
      addItem({ type: MessageType.INFO, text: 'Request cancelled.' });
      setIsResponding(false);
    }
    prevActiveShellPtyIdRef.current = activeShellPtyId;
  }, [activeShellPtyId, addItem, setIsResponding]);

  useEffect(() => {
    if (
      config.getApprovalMode() === ApprovalMode.YOLO &&
      streamingState === StreamingState.Idle
    ) {
      const lastUserMessageIndex = history.findLastIndex(
        (item: HistoryItem) => item.type === MessageType.USER,
      );

      const turnCount =
        lastUserMessageIndex === -1 ? 0 : history.length - lastUserMessageIndex;

      if (turnCount > 0) {
        logConversationFinishedEvent(
          config,
          new ConversationFinishedEvent(config.getApprovalMode(), turnCount),
        );
      }
    }
  }, [streamingState, config, history]);

  useEffect(() => {
    if (!isResponding) {
      setRetryStatus(null);
    }
  }, [isResponding]);

  const maybeAddSuppressedToolErrorNote = useCallback(
    (userMessageTimestamp?: number) => {
      if (!isLowErrorVerbosity) {
        return;
      }
      if (suppressedToolErrorCountRef.current === 0) {
        return;
      }
      if (suppressedToolErrorNoteShownRef.current) {
        return;
      }

      addItem(
        {
          type: MessageType.INFO,
          text: SUPPRESSED_TOOL_ERRORS_NOTE,
        },
        userMessageTimestamp,
      );
      suppressedToolErrorNoteShownRef.current = true;
    },
    [addItem, isLowErrorVerbosity],
  );

  const maybeAddLowVerbosityFailureNote = useCallback(
    (userMessageTimestamp?: number) => {
      if (!isLowErrorVerbosity || config.getDebugMode()) {
        return;
      }
      if (
        lowVerbosityFailureNoteShownRef.current ||
        suppressedToolErrorNoteShownRef.current
      ) {
        return;
      }

      addItem(
        {
          type: MessageType.INFO,
          text: LOW_VERBOSITY_FAILURE_NOTE,
        },
        userMessageTimestamp,
      );
      lowVerbosityFailureNoteShownRef.current = true;
    },
    [addItem, config, isLowErrorVerbosity],
  );

  const cancelOngoingRequest = useCallback(
    async (clearBuffer: boolean = true): Promise<void> => {
      // If we are already cancelled, do nothing
      if (turnCancelledRef.current) {
        if (clearBuffer) {
          onCancelSubmit(false, true);
        }
        if (cancellationStateRef.current === CancellationState.Cancelling) {
          try {
            await cancelPromiseRef.current;
          } catch (error) {
            debugLogger.warn(
              `Error awaiting schedulePromise on cancel: ${error}`,
            );
          }
        }
        return;
      }

      const hasActiveTools =
        pendingToolCallRequestsRef.current.length > 0 ||
        toolCalls.some(
          (tc) =>
            tc.status === CoreToolCallStatus.Executing ||
            tc.status === CoreToolCallStatus.Scheduled ||
            tc.status === CoreToolCallStatus.Validating ||
            tc.status === CoreToolCallStatus.AwaitingApproval,
        );

      // If we are not responding, not waiting for confirmation, and have no active tools,
      // there is nothing to abort.
      if (
        streamingState === StreamingState.Idle &&
        !isRespondingRef.current &&
        !hasActiveTools
      ) {
        // Even if we are "idle", if we are called with clearBuffer=true (Ctrl+C),
        // we still want to clear the buffer.
        if (clearBuffer) {
          onCancelSubmit(false, true);
        }
        return;
      }

      turnCancelledRef.current = true;
      setRetryStatus(null);

      // A full cancellation means no tools have produced a final result yet.
      // This determines if we show a generic "Request cancelled" message.
      const isFullCancellation = !toolCalls.some(
        (tc) => tc.status === 'success' || tc.status === 'error',
      );

      // Ensure we have an abort controller, creating one if it doesn't exist.
      if (!abortControllerRef.current) {
        abortControllerRef.current = new AbortController();
      }

      // The order is important here.
      // 1. Fire the signal to interrupt any active async operations.
      abortControllerRef.current.abort();
      // 2. Call the imperative cancel to clear the queue of pending tools.
      cancelAllToolCalls(abortControllerRef.current.signal);

      // 3. Immediately synthesize and record filler/cancelled functionResponses in
      // session history so that even if the process exits or a tool hangs, the
      // session log does not end with an unanswered model functionCall turn.
      try {
        const client = m31aClient ?? config.getM31aClient?.();
        const chat = client?.getChat?.();
        if (chat) {
          const seenCallIds = new Set<string>();
          const synthesizedCalls: CompletedToolCall[] = [];

          for (const tc of toolCalls) {
            if (tc.request.isClientInitiated) {
              continue;
            }
            const isAlreadySubmitted =
              (tc.status === CoreToolCallStatus.Success ||
                tc.status === CoreToolCallStatus.Error ||
                tc.status === CoreToolCallStatus.Cancelled) &&
              (tc as TrackedCompletedToolCall | TrackedCancelledToolCall)
                .responseSubmittedToM31a;
            if (isAlreadySubmitted) {
              seenCallIds.add(tc.request.callId);
              continue;
            }

            seenCallIds.add(tc.request.callId);
            if (
              (tc.status === CoreToolCallStatus.Success ||
                tc.status === CoreToolCallStatus.Error ||
                tc.status === CoreToolCallStatus.Cancelled) &&
              (tc.response?.responseParts?.length ?? 0) > 0
            ) {
              synthesizedCalls.push(tc as CompletedToolCall);
            } else {
              synthesizedCalls.push(
                createCancelledToolCall(
                  tc.request,
                  tc.tool,
                  'invocation' in tc ? tc.invocation : undefined,
                ),
              );
            }
          }

          for (const req of pendingToolCallRequestsRef.current) {
            if (req.isClientInitiated || seenCallIds.has(req.callId)) {
              continue;
            }
            seenCallIds.add(req.callId);
            synthesizedCalls.push(createCancelledToolCall(req));
          }
          pendingToolCallRequestsRef.current = [];

          const clientHistory = client?.getHistory?.() ?? [];
          const lastTurn = clientHistory.at(-1);
          if (lastTurn?.role === 'model' && Array.isArray(lastTurn.parts)) {
            let index = 0;
            for (const part of lastTurn.parts) {
              const fc = part.functionCall;
              if (fc?.name) {
                const callId = fc.id ?? `${fc.name}-${Date.now()}-${index++}`;
                if (!seenCallIds.has(callId)) {
                  seenCallIds.add(callId);
                  synthesizedCalls.push(
                    createCancelledToolCall({
                      callId,
                      name: fc.name,
                      args: fc.args ?? {},
                      isClientInitiated: false,
                      prompt_id: lastPromptIdRef.current ?? '',
                    }),
                  );
                }
              }
            }
          }

          if (synthesizedCalls.length > 0) {
            const currentModel =
              client?.getCurrentSequenceModel?.() ?? config.getModel?.() ?? '';
            chat.recordCompletedToolCalls(currentModel, synthesizedCalls);
          }
        }
      } catch (error) {
        debugLogger.warn(
          `Error recording cancelled tool calls on abort: ${error}`,
        );
      }

      flushPendingThoughts();
      if (pendingHistoryItemRef.current) {
        // If it is a shell command, we update the status to Canceled and clear the output
        // to avoid artifacts, then add it to history immediately.
        if (
          pendingHistoryItemRef.current.type === 'tool_group' &&
          pendingHistoryItemRef.current.tools.some(
            (t) => t.name === SHELL_COMMAND_NAME,
          )
        ) {
          const toolGroup = pendingHistoryItemRef.current;
          const updatedTools = toolGroup.tools.map((tool) => {
            if (tool.name === SHELL_COMMAND_NAME) {
              return {
                ...tool,
                status: CoreToolCallStatus.Cancelled,
                resultDisplay: tool.resultDisplay,
              };
            }
            return tool;
          });
          const newToolGroup: HistoryItemToolGroup = {
            ...toolGroup,
            tools: updatedTools,
          };
          addItem(newToolGroup);
        } else {
          addItem(pendingHistoryItemRef.current);
        }
      }
      setPendingHistoryItem(null);

      // If it was a full cancellation, add the info message now.
      // Otherwise, we let handleCompletedTools figure out the next step,
      // which might involve sending partial results back to the model.
      if (isFullCancellation) {
        // If shell is active, we delay this message to ensure correct ordering
        // (Shell item first, then Info message).
        if (!activeShellPtyId) {
          addItem({
            type: MessageType.INFO,
            text: 'Request cancelled.',
          });
          setIsResponding(false);
        }
      }

      onCancelSubmit(false, clearBuffer);
      setShellInputFocused(false);

      const schedulePromise = activeSchedulePromiseRef.current;
      if (schedulePromise) {
        cancellationStateRef.current = CancellationState.Cancelling;
        const cancelTask = (async () => {
          let timeoutId: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              Promise.resolve(schedulePromise).catch(() => {}),
              new Promise<void>((resolve) => {
                timeoutId = setTimeout(resolve, 1000);
              }),
            ]);
          } finally {
            if (timeoutId !== undefined) {
              clearTimeout(timeoutId);
            }
            cancellationStateRef.current = CancellationState.Idle;
          }
        })();
        cancelPromiseRef.current = cancelTask;
        try {
          await cancelTask;
        } catch (error) {
          debugLogger.warn(
            `Error awaiting schedulePromise on cancel: ${error}`,
          );
        }
      }
    },
    [
      streamingState,
      addItem,
      flushPendingThoughts,
      setPendingHistoryItem,
      onCancelSubmit,
      pendingHistoryItemRef,
      isRespondingRef,
      setShellInputFocused,
      cancelAllToolCalls,
      toolCalls,
      activeShellPtyId,
      setIsResponding,
      m31aClient,
      config,
    ],
  );

  useKeypress(
    (key) => {
      if (key.name === 'escape' && !isShellFocused && !isEditorDialogOpen) {
        void cancelOngoingRequest(false);
        return true;
      }
      return false;
    },
    {
      isActive:
        !isEditorDialogOpen &&
        (streamingState === StreamingState.Responding ||
          streamingState === StreamingState.WaitingForConfirmation),
    },
  );

  const createConfirmSkillActivations = useCallback(
    (promptId: string): ConfirmSkillActivationsFn =>
      async (items, signal) => {
        if (items.length === 0) {
          return { approved: true, decisions: [] };
        }
        if (signal.aborted) {
          return { approved: false, cancelled: true };
        }

        const messageBus = config.getMessageBus?.();
        if (!messageBus) {
          return {
            approved: false,
            cancelled: false,
            error:
              'Skill confirmation requires an active message bus in interactive mode.',
          };
        }

        const batchId = Date.now();
        const pendingEntries = items.map((item, index) => {
          const callId = `client-skill-confirm-${batchId}-${index}-${Math.random().toString(16).slice(2)}`;
          const correlationId = randomUUID();
          const waitingCall: TrackedWaitingToolCall = {
            status: CoreToolCallStatus.AwaitingApproval,
            request: {
              callId,
              name: ACTIVATE_SKILL_TOOL_NAME,
              args: { name: item.skill.name },
              isClientInitiated: true,
              prompt_id: promptId,
              schedulerId: ROOT_SCHEDULER_ID,
            },
            // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
            tool: {
              name: ACTIVATE_SKILL_TOOL_NAME,
              displayName: 'Activate Skill',
            } as unknown as TrackedWaitingToolCall['tool'],
            // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
            invocation: {
              getDescription: () =>
                `"${item.skill.name}": ${item.skill.description}`,
            } as unknown as TrackedWaitingToolCall['invocation'],
            correlationId,
            confirmationDetails:
              item.confirmationDetails as SerializableConfirmationDetails,
            schedulerId: ROOT_SCHEDULER_ID,
          };
          return {
            skillName: item.skill.name,
            correlationId,
            waitingCall,
          };
        });

        setToolCallsForDisplay(
          pendingEntries.map((entry) => entry.waitingCall),
        );

        return new Promise((resolve) => {
          const decisions: SkillConfirmationDecision[] = [];
          const pendingByCorrelation = new Map<
            string,
            (typeof pendingEntries)[number]
          >(pendingEntries.map((entry) => [entry.correlationId, entry]));
          let settled = false;

          const cleanup = () => {
            messageBus.unsubscribe(
              MessageBusType.TOOL_CONFIRMATION_RESPONSE,
              handleResponse,
            );
            signal.removeEventListener('abort', handleAbort);
            setToolCallsForDisplay([]);
          };

          const finish = (
            result: Awaited<ReturnType<ConfirmSkillActivationsFn>>,
          ) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(result);
          };

          const handleAbort = () => {
            finish({ approved: false, cancelled: true });
          };

          const handleResponse = (response: ToolConfirmationResponse) => {
            const entry = pendingByCorrelation.get(response.correlationId);
            if (!entry) return;

            const outcome =
              response.outcome ??
              (response.confirmed
                ? ToolConfirmationOutcome.ProceedOnce
                : ToolConfirmationOutcome.Cancel);

            if (outcome === ToolConfirmationOutcome.Cancel) {
              const rawReason =
                response.payload &&
                'reason' in response.payload &&
                typeof response.payload.reason === 'string'
                  ? response.payload.reason.trim()
                  : undefined;
              finish({
                approved: false,
                cancelled: true,
                cancelReason: rawReason || undefined,
              });
              return;
            }

            pendingByCorrelation.delete(response.correlationId);
            decisions.push({ skillName: entry.skillName, outcome });

            if (pendingByCorrelation.size === 0) {
              finish({ approved: true, decisions });
              return;
            }

            setToolCallsForDisplay((prev) =>
              prev.map((tc) => {
                if (
                  tc.request.callId === entry.waitingCall.request.callId &&
                  tc.status === CoreToolCallStatus.AwaitingApproval
                ) {
                  const scheduledCall: TrackedScheduledToolCall = {
                    status: CoreToolCallStatus.Scheduled,
                    request: tc.request,
                    tool: tc.tool,
                    invocation: tc.invocation,
                    schedulerId: tc.schedulerId,
                  };
                  return scheduledCall;
                }
                return tc;
              }),
            );
          };

          signal.addEventListener('abort', handleAbort, { once: true });
          messageBus.subscribe(
            MessageBusType.TOOL_CONFIRMATION_RESPONSE,
            handleResponse,
          );
        });
      },
    [config, setToolCallsForDisplay],
  );

  const prepareQueryForM31a = useCallback(
    async (
      query: PartListUnion,
      userMessageTimestamp: number,
      abortSignal: AbortSignal,
      prompt_id: string,
    ): Promise<{
      queryToSend: PartListUnion | null;
      shouldProceed: boolean;
    }> => {
      if (turnCancelledRef.current) {
        return { queryToSend: null, shouldProceed: false };
      }
      if (typeof query === 'string' && query.trim().length === 0) {
        return { queryToSend: null, shouldProceed: false };
      }

      let localQueryToSendToM31a: PartListUnion | null = null;

      if (typeof query === 'string') {
        const trimmedQuery = query.trim();
        await logger?.logMessage(MessageSenderType.USER, trimmedQuery);

        if (!shellModeActive) {
          // Handle UI-only commands first
          const slashCommandResult = isSlashCommand(trimmedQuery)
            ? await handleSlashCommand(trimmedQuery)
            : false;

          if (slashCommandResult) {
            switch (slashCommandResult.type) {
              case 'schedule_tool': {
                const { toolName, toolArgs, postSubmitPrompt } =
                  slashCommandResult;
                const toolCallRequest: ToolCallRequestInfo = {
                  callId: `${toolName}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
                  name: toolName,
                  args: toolArgs,
                  isClientInitiated: true,
                  prompt_id,
                };
                await scheduleToolCalls([toolCallRequest], abortSignal);

                if (postSubmitPrompt) {
                  localQueryToSendToM31a = postSubmitPrompt;
                  return {
                    queryToSend: localQueryToSendToM31a,
                    shouldProceed: true,
                  };
                }

                return { queryToSend: null, shouldProceed: false };
              }
              case 'submit_prompt': {
                localQueryToSendToM31a = slashCommandResult.content;

                return {
                  queryToSend: localQueryToSendToM31a,
                  shouldProceed: true,
                };
              }
              case 'handled': {
                return { queryToSend: null, shouldProceed: false };
              }
              default: {
                const unreachable: never = slashCommandResult;
                throw new Error(
                  `Unhandled slash command result type: ${unreachable}`,
                );
              }
            }
          }
        }

        if (shellModeActive) {
          handleShellCommand(trimmedQuery, abortSignal);
          return { queryToSend: null, shouldProceed: false };
        }

        // Handle @-commands (which might involve tool calls)
        if (isAtCommand(trimmedQuery)) {
          // Add user's turn before @ command processing for correct UI ordering.
          addItem(
            { type: MessageType.USER, text: trimmedQuery },
            userMessageTimestamp,
          );

          const atCommandResult = await handleAtCommand({
            query: trimmedQuery,
            config,
            addItem,
            onDebugMessage,
            messageId: userMessageTimestamp,
            promptId: prompt_id,
            signal: abortSignal,
            escapePastedAtSymbols: settings.merged.ui?.escapePastedAtSymbols,
            confirmSkillActivations: createConfirmSkillActivations(prompt_id),
          });
          if (atCommandResult.error) {
            onDebugMessage(atCommandResult.error);
            return { queryToSend: null, shouldProceed: false };
          }
          localQueryToSendToM31a = atCommandResult.processedQuery;
        } else {
          // Normal query for M31A
          addItem(
            { type: MessageType.USER, text: trimmedQuery },
            userMessageTimestamp,
          );
          localQueryToSendToM31a = trimmedQuery;
        }
      } else {
        // It's a function response (PartListUnion that isn't a string)
        localQueryToSendToM31a = query;
      }

      if (localQueryToSendToM31a === null) {
        onDebugMessage(
          'Query processing resulted in null, not sending to M31A.',
        );
        return { queryToSend: null, shouldProceed: false };
      }
      return { queryToSend: localQueryToSendToM31a, shouldProceed: true };
    },
    [
      config,
      addItem,
      onDebugMessage,
      handleShellCommand,
      handleSlashCommand,
      logger,
      shellModeActive,
      scheduleToolCalls,
      createConfirmSkillActivations,
      settings,
    ],
  );

  // --- Stream Event Handlers ---

  const handleContentEvent = useCallback(
    (
      eventValue: ContentEvent['value'],
      currentM31aMessageBuffer: string,
      userMessageTimestamp: number,
    ): string => {
      setRetryStatus(null);
      if (turnCancelledRef.current) {
        // Prevents additional output after a user initiated cancel.
        return '';
      }
      let newM31aMessageBuffer = currentM31aMessageBuffer + eventValue;
      if (
        pendingHistoryItemRef.current?.type !== 'm31a' &&
        pendingHistoryItemRef.current?.type !== 'm31a_content'
      ) {
        // Flush any pending item before starting M31A content
        if (pendingHistoryItemRef.current) {
          flushPendingThoughts();
          addItem(pendingHistoryItemRef.current, userMessageTimestamp);
        }
        setPendingHistoryItem({ type: 'm31a', text: '' });
        newM31aMessageBuffer = eventValue;
      }
      // Split large messages for better rendering performance. Ideally,
      // we should maximize the amount of output sent to <Static />.
      const splitPoint = findLastSafeSplitPoint(newM31aMessageBuffer);
      if (splitPoint === newM31aMessageBuffer.length) {
        // Update the existing message with accumulated content
        setPendingHistoryItem((item) => ({
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
          type: item?.type as 'm31a' | 'm31a_content',
          text: newM31aMessageBuffer,
        }));
      } else {
        // This indicates that we need to split up this M31A Message.
        // Splitting a message is primarily a performance consideration. There is a
        // <Static> component at the root of App.tsx which takes care of rendering
        // content statically or dynamically. Everything but the last message is
        // treated as static in order to prevent re-rendering an entire message history
        // multiple times per-second (as streaming occurs). Prior to this change you'd
        // see heavy flickering of the terminal. This ensures that larger messages get
        // broken up so that there are more "statically" rendered.
        const beforeText = newM31aMessageBuffer.substring(0, splitPoint);
        const afterText = newM31aMessageBuffer.substring(splitPoint);
        if (beforeText.length > 0) {
          flushPendingThoughts();
          addItem(
            {
              // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
              type: pendingHistoryItemRef.current?.type as
                'm31a' | 'm31a_content',
              text: beforeText,
            },
            userMessageTimestamp,
          );
        }
        setPendingHistoryItem({ type: 'm31a_content', text: afterText });
        newM31aMessageBuffer = afterText;
      }
      return newM31aMessageBuffer;
    },
    [
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
    ],
  );

  const handleThoughtEvent = useCallback(
    (eventValue: ThoughtSummary, _userMessageTimestamp: number) => {
      setRetryStatus(null);
      const acc = thoughtAccumulatorRef.current;
      const wasEmpty = acc.length === 0;
      acc.append(eventValue);

      if (
        thoughtRef.current === null ||
        (eventValue.subject !== '' &&
          thoughtRef.current.subject !== eventValue.subject)
      ) {
        setThought(acc.getLatestEntry() ?? eventValue);
      }

      if (wasEmpty) {
        clearThoughtSyncTimer();
        syncPendingThoughtItems();
      } else if (thoughtSyncTimerRef.current === null) {
        thoughtSyncTimerRef.current = setTimeout(() => {
          thoughtSyncTimerRef.current = null;
          syncPendingThoughtItems();
        }, 50);
      }
    },
    [clearThoughtSyncTimer, setThought, syncPendingThoughtItems, thoughtRef],
  );

  const handleUserCancelledEvent = useCallback(
    (userMessageTimestamp: number) => {
      if (turnCancelledRef.current) {
        return;
      }
      flushPendingThoughts();
      if (pendingHistoryItemRef.current) {
        if (pendingHistoryItemRef.current.type === 'tool_group') {
          const updatedTools = pendingHistoryItemRef.current.tools.map(
            (tool) =>
              tool.status === CoreToolCallStatus.Validating ||
              tool.status === CoreToolCallStatus.Scheduled ||
              tool.status === CoreToolCallStatus.AwaitingApproval ||
              tool.status === CoreToolCallStatus.Executing
                ? { ...tool, status: CoreToolCallStatus.Cancelled }
                : tool,
          );

          const pendingItem: HistoryItemToolGroup = {
            ...pendingHistoryItemRef.current,
            tools: updatedTools,
          };
          addItem(pendingItem, userMessageTimestamp);
        } else {
          addItem(pendingHistoryItemRef.current, userMessageTimestamp);
        }
        setPendingHistoryItem(null);
      }
      addItem(
        { type: MessageType.INFO, text: 'User cancelled the request.' },
        userMessageTimestamp,
      );
      setIsResponding(false);
      setThought(null); // Reset thought when user cancels
    },
    [
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
      setThought,
      setIsResponding,
    ],
  );

  const handleErrorEvent = useCallback(
    (eventValue: M31aErrorEventValue, userMessageTimestamp: number) => {
      flushPendingThoughts();
      if (pendingHistoryItemRef.current) {
        addItem(pendingHistoryItemRef.current, userMessageTimestamp);
        setPendingHistoryItem(null);
      }
      maybeAddSuppressedToolErrorNote(userMessageTimestamp);
      addItem(
        {
          type: MessageType.ERROR,
          text: parseAndFormatApiError(
            eventValue.error,
            config.getContentGeneratorConfig()?.authType,
            undefined,
            config.getModel(),
            DEFAULT_M31A_FLASH_MODEL,
          ),
        },
        userMessageTimestamp,
      );
      maybeAddLowVerbosityFailureNote(userMessageTimestamp);
      setThought(null); // Reset thought when there's an error
    },
    [
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
      config,
      setThought,
      maybeAddSuppressedToolErrorNote,
      maybeAddLowVerbosityFailureNote,
    ],
  );

  const handleInvalidStreamEvent = useCallback(
    (
      eventValue: ServerM31aInvalidStreamEvent['value'],
      userMessageTimestamp: number,
    ) => {
      flushPendingThoughts();
      if (pendingHistoryItemRef.current) {
        addItem(pendingHistoryItemRef.current, userMessageTimestamp);
        setPendingHistoryItem(null);
      }
      maybeAddSuppressedToolErrorNote(userMessageTimestamp);

      let text =
        eventValue?.message?.trim() || 'Invalid stream received from model';
      if (eventValue?.type === 'NO_RESPONSE_TEXT') {
        text = TRUE_EMPTY_RESPONSE_MESSAGE;
      } else if (eventValue?.type === 'THINKING_ONLY_RESPONSE') {
        text = THINKING_ONLY_COMPRESS_SUGGESTION;
      } else if (eventValue?.type === 'MAX_TOKENS_EXCEEDED') {
        text = MAX_TOKENS_EXCEEDED_SUGGESTION;
      } else if (eventValue?.type === 'SAFETY_BLOCKED') {
        text = SAFETY_BLOCKED_MESSAGE;
      } else if (eventValue?.type === 'RECITATION_BLOCKED') {
        text = RECITATION_BLOCKED_MESSAGE;
      } else if (eventValue?.type === 'OTHER_BLOCKED') {
        text = OTHER_BLOCKED_MESSAGE;
      }

      // Log semantic error telemetry without double-counting requests
      uiTelemetryService.recordSemanticValidationError(
        m31aClient.getCurrentSequenceModel() ?? config.getModel(),
        eventValue?.type || 'INVALID_STREAM',
      );

      addItem(
        {
          type: MessageType.ERROR,
          text,
        },
        userMessageTimestamp,
      );
      maybeAddLowVerbosityFailureNote(userMessageTimestamp);
      setThought(null); // Reset thought when there's an error
    },
    [
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
      setThought,
      maybeAddSuppressedToolErrorNote,
      maybeAddLowVerbosityFailureNote,
      config,
      m31aClient,
    ],
  );

  const handleCitationEvent = useCallback(
    (text: string, userMessageTimestamp: number) => {
      if (!showCitations(settings)) {
        return;
      }

      flushPendingThoughts();
      if (pendingHistoryItemRef.current) {
        addItem(pendingHistoryItemRef.current, userMessageTimestamp);
        setPendingHistoryItem(null);
      }
      addItem({ type: MessageType.INFO, text }, userMessageTimestamp);
    },
    [
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
      settings,
    ],
  );

  const handleFinishedEvent = useCallback(
    (event: ServerM31aFinishedEvent, userMessageTimestamp: number) => {
      const thoughtsTokenCount = event.value.usageMetadata?.thoughtsTokenCount;
      if (thoughtsTokenCount !== undefined) {
        latestThoughtsTokenCountRef.current = thoughtsTokenCount;
      }
      flushPendingThoughts(thoughtsTokenCount);

      const finishReason = event.value.reason;
      if (!finishReason) {
        return;
      }

      const finishReasonMessages: Partial<
        Record<FinishReason, string | undefined>
      > = {
        [FinishReason.FINISH_REASON_UNSPECIFIED]: undefined,
        [FinishReason.STOP]: undefined,
        [FinishReason.MAX_TOKENS]: 'Response truncated due to token limits.',
        [FinishReason.SAFETY]: 'Response stopped due to safety reasons.',
        [FinishReason.RECITATION]: 'Response stopped due to recitation policy.',
        [FinishReason.LANGUAGE]:
          'Response stopped due to unsupported language.',
        [FinishReason.BLOCKLIST]: 'Response stopped due to forbidden terms.',
        [FinishReason.PROHIBITED_CONTENT]:
          'Response stopped due to prohibited content.',
        [FinishReason.SPII]:
          'Response stopped due to sensitive personally identifiable information.',
        [FinishReason.OTHER]: 'Response stopped for other reasons.',
        [FinishReason.MALFORMED_FUNCTION_CALL]:
          'Response stopped due to malformed function call.',
        [FinishReason.IMAGE_SAFETY]:
          'Response stopped due to image safety violations.',
        [FinishReason.UNEXPECTED_TOOL_CALL]:
          'Response stopped due to unexpected tool call.',
        [FinishReason.IMAGE_PROHIBITED_CONTENT]:
          'Response stopped due to prohibited image content.',
        [FinishReason.NO_IMAGE]:
          'Response stopped because no image was generated.',
      };

      const message = finishReasonMessages[finishReason];
      if (message) {
        addItem(
          {
            type: 'warning',
            text: message,
          },
          userMessageTimestamp,
        );
      }
    },
    [addItem, flushPendingThoughts],
  );

  const handleChatCompressionEvent = useCallback(
    (
      eventValue: ServerM31aChatCompressedEvent['value'],
      userMessageTimestamp: number,
    ) => {
      flushPendingThoughts();
      if (pendingHistoryItemRef.current) {
        addItem(pendingHistoryItemRef.current, userMessageTimestamp);
        setPendingHistoryItem(null);
      }

      const contextOverride = config.getContextWindowOverride?.();
      const limit =
        contextOverride !== undefined
          ? tokenLimit(config.getModel(), contextOverride)
          : tokenLimit(config.getModel());
      const originalPercentage = Math.round(
        ((eventValue?.originalTokenCount ?? 0) / limit) * 100,
      );
      const newPercentage = Math.round(
        ((eventValue?.newTokenCount ?? 0) / limit) * 100,
      );

      addItem(
        {
          type: MessageType.INFO,
          text: `Context compressed from ${originalPercentage}% to ${newPercentage}%.`,
          secondaryText: `Change threshold in /settings.`,
          color: theme.status.warning,
          marginBottom: 1,
        } as HistoryItemInfo,
        userMessageTimestamp,
      );
    },
    [
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
      config,
    ],
  );

  const handleMaxSessionTurnsEvent = useCallback(
    () =>
      addItem({
        type: 'info',
        text:
          `The session has reached the maximum number of turns: ${config.getMaxSessionTurns()}. ` +
          `Please update this limit in your setting.json file.`,
      }),
    [addItem, config],
  );

  const handleContextWindowWillOverflowEvent = useCallback(
    (estimatedRequestTokenCount: number, remainingTokenCount: number) => {
      onCancelSubmit(true);

      const contextOverride = config.getContextWindowOverride?.();
      const limit =
        contextOverride !== undefined
          ? tokenLimit(config.getModel(), contextOverride)
          : tokenLimit(config.getModel());

      const isMoreThan25PercentUsed =
        limit > 0 && remainingTokenCount < limit * 0.75;

      let text = `Sending this message (${estimatedRequestTokenCount} tokens) might exceed the context window limit (${remainingTokenCount.toLocaleString()} tokens left).`;

      if (isMoreThan25PercentUsed) {
        text +=
          ' Please try reducing the size of your message or use the `/compress` command to compress the chat history.';
      }

      addItem({
        type: 'info',
        text,
      });
    },
    [addItem, onCancelSubmit, config],
  );

  const handleChatModelEvent = useCallback(
    (eventValue: string, userMessageTimestamp: number) => {
      if (!settings.merged.ui.showModelInfoInChat) {
        return;
      }
      flushPendingThoughts();
      if (pendingHistoryItemRef.current) {
        addItem(pendingHistoryItemRef.current, userMessageTimestamp);
        setPendingHistoryItem(null);
      }
      addItem(
        {
          type: 'model',
          model: eventValue,
        } as HistoryItemModel,
        userMessageTimestamp,
      );
    },
    [
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
      settings,
    ],
  );

  const handleAgentExecutionStoppedEvent = useCallback(
    (
      reason: string,
      userMessageTimestamp: number,
      systemMessage?: string,
      contextCleared?: boolean,
    ) => {
      flushPendingThoughts();
      if (pendingHistoryItemRef.current) {
        addItem(pendingHistoryItemRef.current, userMessageTimestamp);
        setPendingHistoryItem(null);
      }
      addItem(
        {
          type: MessageType.INFO,
          text: `Agent execution stopped: ${systemMessage?.trim() || reason}`,
        },
        userMessageTimestamp,
      );
      maybeAddLowVerbosityFailureNote(userMessageTimestamp);
      if (contextCleared) {
        addItem(
          {
            type: MessageType.INFO,
            text: 'Conversation context has been cleared.',
          },
          userMessageTimestamp,
        );
      }
      setIsResponding(false);
    },
    [
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
      setIsResponding,
      maybeAddLowVerbosityFailureNote,
    ],
  );

  const handleAgentExecutionBlockedEvent = useCallback(
    (
      reason: string,
      userMessageTimestamp: number,
      systemMessage?: string,
      contextCleared?: boolean,
    ) => {
      flushPendingThoughts();
      if (pendingHistoryItemRef.current) {
        addItem(pendingHistoryItemRef.current, userMessageTimestamp);
        setPendingHistoryItem(null);
      }
      addItem(
        {
          type: MessageType.WARNING,
          text: `Agent execution blocked: ${systemMessage?.trim() || reason}`,
        },
        userMessageTimestamp,
      );
      maybeAddLowVerbosityFailureNote(userMessageTimestamp);
      if (contextCleared) {
        addItem(
          {
            type: MessageType.INFO,
            text: 'Conversation context has been cleared.',
          },
          userMessageTimestamp,
        );
      }
    },
    [
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
      maybeAddLowVerbosityFailureNote,
    ],
  );

  const processM31aStreamEvents = useCallback(
    async (
      stream: AsyncIterable<M31aEvent>,
      userMessageTimestamp: number,
      signal: AbortSignal,
      isContinuation?: boolean,
      prompt_id?: string,
    ): Promise<StreamProcessingStatus> => {
      let m31aMessageBuffer = '';
      const toolCallRequests: ToolCallRequestInfo[] = [];
      let hasTerminalEvent = false;
      let hasFinishedEvent = false;
      // Finalize skill activity exactly once per completed main-agent turn:
      // advertised-but-unused skills become "not_activated" in the journal and
      // the per-turn summary is shown. Terminal paths other than Finished
      // (error, cancellation, stopped/blocked, loop detection) finalize too,
      // so skills do not remain stuck at "available".
      const finalizeSkillActivityTurn = () => {
        if (!prompt_id || skillActivityFinalizedForRef.current === prompt_id) {
          return;
        }
        skillActivityFinalizedForRef.current = prompt_id;
        const recordingService = m31aClient?.getChatRecordingService?.();
        recordingService?.recordSkillActivityTurnCompleted?.(prompt_id, 'main');
        const skillActivity =
          recordingService?.getSkillActivityForTurn?.(prompt_id, 'main') ?? [];
        if (skillActivity.length > 0) {
          const summary = skillActivity.map((entry) => {
            const source =
              entry.source === 'user-attachment' ? '@skill' : 'agent';
            const status = getSkillActivityStatusLabel(
              entry.status,
              entry.error,
            );
            return `${entry.skillName} — ${status} (${source})`;
          });
          addItem(
            {
              type: MessageType.INFO,
              text: `Skill activity: ${summary.join('; ')}`,
            },
            userMessageTimestamp,
          );
        }
      };
      for await (const event of stream) {
        if (
          event.type !== ServerM31aEventType.Thought &&
          thoughtRef.current !== null
        ) {
          setThought(null);
        }

        switch (event.type) {
          case ServerM31aEventType.Thought:
            markM31aActivity();
            handleThoughtEvent(event.value, userMessageTimestamp);
            break;
          case ServerM31aEventType.Content:
            markM31aActivity();
            m31aMessageBuffer = handleContentEvent(
              event.value,
              m31aMessageBuffer,
              userMessageTimestamp,
            );
            break;
          case ServerM31aEventType.ToolCallRequest:
            setRetryStatus(null);
            toolCallRequests.push(event.value);
            pendingToolCallRequestsRef.current.push(event.value);
            break;
          case ServerM31aEventType.UserCancelled:
            handleUserCancelledEvent(userMessageTimestamp);
            pendingToolCallRequestsRef.current = [];
            finalizeSkillActivityTurn();
            return StreamProcessingStatus.UserCancelled;
          case ServerM31aEventType.Error:
            hasTerminalEvent = true;
            handleErrorEvent(event.value, userMessageTimestamp);
            break;
          case ServerM31aEventType.AgentExecutionStopped:
            hasTerminalEvent = true;
            handleAgentExecutionStoppedEvent(
              event.value.reason,
              userMessageTimestamp,
              event.value.systemMessage,
              event.value.contextCleared,
            );
            break;
          case ServerM31aEventType.AgentExecutionBlocked:
            hasTerminalEvent = true;
            handleAgentExecutionBlockedEvent(
              event.value.reason,
              userMessageTimestamp,
              event.value.systemMessage,
              event.value.contextCleared,
            );
            break;
          case ServerM31aEventType.ChatCompressed:
            handleChatCompressionEvent(event.value, userMessageTimestamp);
            break;
          case ServerM31aEventType.ToolCallConfirmation:
          case ServerM31aEventType.ToolCallResponse:
            // do nothing
            break;
          case ServerM31aEventType.MaxSessionTurns:
            hasTerminalEvent = true;
            handleMaxSessionTurnsEvent();
            break;
          case ServerM31aEventType.ContextWindowWillOverflow:
            hasTerminalEvent = true;
            handleContextWindowWillOverflowEvent(
              event.value.estimatedRequestTokenCount,
              event.value.remainingTokenCount,
            );
            break;
          case ServerM31aEventType.Finished:
            hasTerminalEvent = true;
            hasFinishedEvent = true;
            handleFinishedEvent(event, userMessageTimestamp);
            break;
          case ServerM31aEventType.Citation:
            handleCitationEvent(event.value, userMessageTimestamp);
            break;
          case ServerM31aEventType.ModelInfo:
            handleChatModelEvent(event.value, userMessageTimestamp);
            break;
          case ServerM31aEventType.LoopDetected:
            // handle later because we want to move pending history to history
            // before we add loop detected message to history
            loopDetectedRef.current = true;
            break;
          case ServerM31aEventType.Retry:
            // Handled transparently by the backend stream retries.
            break;
          case ServerM31aEventType.InvalidStream:
            hasTerminalEvent = true;
            handleInvalidStreamEvent(event.value, userMessageTimestamp);
            break;
          default: {
            // enforces exhaustive switch-case
            const unreachable: never = event;
            return unreachable;
          }
        }
      }
      if (signal.aborted || turnCancelledRef.current) {
        pendingToolCallRequestsRef.current = [];
        finalizeSkillActivityTurn();
        return StreamProcessingStatus.UserCancelled;
      }
      flushPendingThoughts();
      if (toolCallRequests.length > 0) {
        if (pendingHistoryItemRef.current) {
          addItem(pendingHistoryItemRef.current, userMessageTimestamp);
          setPendingHistoryItem(null);
        }
        const schedulePromise = Promise.resolve(
          scheduleToolCalls(toolCallRequests, signal),
        );
        activeSchedulePromiseRef.current = schedulePromise;
        try {
          await schedulePromise;
        } finally {
          if (activeSchedulePromiseRef.current === schedulePromise) {
            activeSchedulePromiseRef.current = null;
          }
          pendingToolCallRequestsRef.current = [];
        }
      } else {
        const hasVisibleText = m31aMessageBuffer.trim().length > 0;
        const shouldAutoNudge =
          isContinuation &&
          !hasVisibleText &&
          !hasTerminalEvent &&
          !loopDetectedRef.current &&
          autoNudgeAttemptCountRef.current < MAX_AUTO_NUDGE_ATTEMPTS;
        if (shouldAutoNudge) {
          autoNudgeAttemptCountRef.current += 1;
          const nudgeMessage =
            '[System: You successfully executed a tool but returned an empty response. Please analyze the tool output and explain your progress or final answer.]';

          // Automatically continue the query with the nudge
          // eslint-disable-next-line @typescript-eslint/no-floating-promises
          submitQueryRef.current?.(
            [{ text: nudgeMessage }],
            { isContinuation: true },
            prompt_id,
          );
        } else if (
          hasFinishedEvent ||
          hasTerminalEvent ||
          loopDetectedRef.current
        ) {
          finalizeSkillActivityTurn();
        }
      }
      return StreamProcessingStatus.Completed;
    },
    [
      handleContentEvent,
      handleThoughtEvent,
      markM31aActivity,
      thoughtRef,
      handleUserCancelledEvent,
      handleErrorEvent,
      scheduleToolCalls,
      handleChatCompressionEvent,
      handleFinishedEvent,
      handleMaxSessionTurnsEvent,
      handleContextWindowWillOverflowEvent,
      handleCitationEvent,
      handleChatModelEvent,
      handleAgentExecutionStoppedEvent,
      handleAgentExecutionBlockedEvent,
      handleInvalidStreamEvent,
      addItem,
      flushPendingThoughts,
      pendingHistoryItemRef,
      setPendingHistoryItem,
      setThought,
      m31aClient,
    ],
  );
  const submitQuery = useCallback(
    async (
      query: PartListUnion,
      options?: { isContinuation: boolean },
      prompt_id?: string,
    ) =>
      runInDevTraceSpan(
        {
          operation: options?.isContinuation
            ? M31aCliOperation.SystemPrompt
            : M31aCliOperation.UserPrompt,
          sessionId: config.getSessionId(),
        },
        async ({ metadata: spanMetadata }) => {
          spanMetadata.input = query;

          if (
            (isRespondingRef.current ||
              streamingState === StreamingState.Responding ||
              streamingState === StreamingState.WaitingForConfirmation) &&
            !options?.isContinuation
          )
            return;
          const queryId = `${Date.now()}-${Math.random()}`;
          activeQueryIdRef.current = queryId;

          const userMessageTimestamp = Date.now();

          // Reset quota error flag when starting a new query (not a continuation)
          if (!options?.isContinuation) {
            pendingToolCallRequestsRef.current = [];
            autoNudgeAttemptCountRef.current = 0;
            setModelSwitchedFromQuotaError(false);
            config.setQuotaErrorOccurred(false);
            suppressedToolErrorCountRef.current = 0;
            suppressedToolErrorNoteShownRef.current = false;
            lowVerbosityFailureNoteShownRef.current = false;
          }

          abortControllerRef.current = new AbortController();
          const abortSignal = abortControllerRef.current.signal;
          turnCancelledRef.current = false;

          if (!prompt_id) {
            prompt_id = config.getSessionId() + '########' + getPromptCount();
          }
          return promptIdContext.run(prompt_id, async () => {
            const { queryToSend, shouldProceed } = await prepareQueryForM31a(
              query,
              userMessageTimestamp,
              abortSignal,
              prompt_id!,
            );

            if (
              !shouldProceed ||
              queryToSend === null ||
              turnCancelledRef.current ||
              abortSignal.aborted
            ) {
              if (turnCancelledRef.current || abortSignal.aborted) {
                pendingToolCallRequestsRef.current = [];
              }
              return;
            }

            if (!options?.isContinuation) {
              if (typeof queryToSend === 'string') {
                // logging the text prompts only for now
                const promptText = queryToSend;
                logUserPrompt(
                  config,
                  new UserPromptEvent(
                    promptText.length,
                    prompt_id!,
                    config.getContentGeneratorConfig()?.authType,
                    promptText,
                  ),
                );
              }
              startNewPrompt();
              setThought(null); // Reset thought when starting a new prompt
              clearThoughtSyncTimer();
              thoughtAccumulatorRef.current.clear();
              prevPendingThoughtItemsRef.current = [];
              latestThoughtsTokenCountRef.current = undefined;
              setPendingThoughtItems([]);
            }

            // Store query and prompt_id for potential retry on loop detection
            lastQueryRef.current = queryToSend;
            lastPromptIdRef.current = prompt_id!;

            setRetryStatus(null);
            setIsResponding(true);
            setInitError(null);

            try {
              if (typeof query === 'string' && query.trim()) {
                m31aClient.setPendingAuthoritativeUserRequest?.(
                  prompt_id!,
                  query,
                );
              }
              const stream = m31aClient.sendMessageStream(
                queryToSend,
                abortSignal,
                prompt_id!,
                undefined,
                query,
              );
              const processingStatus = await processM31aStreamEvents(
                stream,
                userMessageTimestamp,
                abortSignal,
                options?.isContinuation,
                prompt_id,
              );

              if (processingStatus === StreamProcessingStatus.UserCancelled) {
                return;
              }

              if (pendingHistoryItemRef.current) {
                addItem(pendingHistoryItemRef.current, userMessageTimestamp);
                setPendingHistoryItem(null);
              }
              if (loopDetectedRef.current) {
                loopDetectedRef.current = false;
                // Show the confirmation dialog to choose whether to disable loop detection
                setLoopDetectionConfirmationRequest({
                  onComplete: async (result: {
                    userSelection: 'disable' | 'keep';
                  }) => {
                    setLoopDetectionConfirmationRequest(null);

                    if (result.userSelection === 'disable') {
                      config
                        .getM31aClient()
                        .getLoopDetectionService()
                        .disableForSession();
                      addItem({
                        type: 'info',
                        text: `Loop detection has been disabled for this session. Retrying request...`,
                      });

                      if (lastQueryRef.current && lastPromptIdRef.current) {
                        await submitQuery(
                          lastQueryRef.current,
                          { isContinuation: true },
                          lastPromptIdRef.current,
                        );
                      }
                    } else {
                      addItem({
                        type: 'info',
                        text: `A potential loop was detected. This can happen due to repetitive tool calls or other model behavior. The request has been halted.`,
                      });
                    }
                  },
                });
              }
            } catch (error: unknown) {
              pendingToolCallRequestsRef.current = [];
              spanMetadata.error = error;
              if (error instanceof UnauthorizedError) {
                onAuthError('Session expired or is unauthorized.');
              } else if (!isNodeError(error) || error.name !== 'AbortError') {
                maybeAddSuppressedToolErrorNote(userMessageTimestamp);
                addItem(
                  {
                    type: MessageType.ERROR,
                    text: parseAndFormatApiError(
                      getErrorMessage(error) || 'Unknown error',
                      config.getContentGeneratorConfig()?.authType,
                      undefined,
                      config.getModel(),
                      DEFAULT_M31A_FLASH_MODEL,
                    ),
                  },
                  userMessageTimestamp,
                );
                maybeAddLowVerbosityFailureNote(userMessageTimestamp);
              }
            } finally {
              if (activeQueryIdRef.current === queryId) {
                setIsResponding(false);
              }
            }
          });
        },
      ),
    [
      streamingState,
      setModelSwitchedFromQuotaError,
      prepareQueryForM31a,
      processM31aStreamEvents,
      pendingHistoryItemRef,
      addItem,
      setPendingHistoryItem,
      setInitError,
      m31aClient,
      onAuthError,
      config,
      startNewPrompt,
      getPromptCount,
      setThought,
      maybeAddSuppressedToolErrorNote,
      maybeAddLowVerbosityFailureNote,
      isRespondingRef,
      setIsResponding,
      clearThoughtSyncTimer,
    ],
  );
  submitQueryRef.current = submitQuery;

  const handleApprovalModeChange = useCallback(
    async (newApprovalMode: ApprovalMode) => {
      if (
        previousApprovalModeRef.current === ApprovalMode.PLAN &&
        newApprovalMode !== ApprovalMode.PLAN &&
        streamingState === StreamingState.Idle
      ) {
        if (m31aClient) {
          try {
            await m31aClient.addHistory({
              role: 'user',
              parts: [
                {
                  text: getPlanModeExitMessage(newApprovalMode, true),
                },
              ],
            });
          } catch (error) {
            onDebugMessage(
              `Failed to notify model of Plan Mode exit: ${getErrorMessage(error)}`,
            );
            addItem({
              type: MessageType.ERROR,
              text: 'Failed to update the model about exiting Plan Mode. The model might be out of sync. Please consider restarting the session if you see unexpected behavior.',
            });
          }
        }
      }
      previousApprovalModeRef.current = newApprovalMode;

      // Auto-approve pending tool calls when switching to auto-approval modes
      if (
        newApprovalMode === ApprovalMode.YOLO ||
        newApprovalMode === ApprovalMode.AUTO_EDIT
      ) {
        let awaitingApprovalCalls = toolCalls.filter(
          (call): call is TrackedWaitingToolCall =>
            call.status === 'awaiting_approval' && !call.request.forcedAsk,
        );

        // For AUTO_EDIT mode, only approve edit tools (replace, write_file)
        // or shell commands with redirection (which act as edits).
        if (newApprovalMode === ApprovalMode.AUTO_EDIT) {
          const filteredCalls: TrackedWaitingToolCall[] = [];
          for (const call of awaitingApprovalCalls) {
            if (EDIT_TOOL_NAMES.has(call.request.name)) {
              filteredCalls.push(call);
              continue;
            }

            if (call.request.name === SHELL_TOOL_NAME) {
              if (
                call.confirmationDetails?.type === 'exec' &&
                typeof call.confirmationDetails.hasRedirection === 'boolean'
              ) {
                if (call.confirmationDetails.hasRedirection) {
                  filteredCalls.push(call);
                }
                continue;
              }

              const rawCommand = call.request.args['command'];
              const command =
                typeof rawCommand === 'string' ? rawCommand : undefined;
              const redirected = command
                ? typeof isDefaultHasRedirection === 'function' &&
                  isDefaultHasRedirection(hasRedirection) &&
                  typeof hasRedirectionAsync === 'function'
                  ? await hasRedirectionAsync(command)
                  : hasRedirection(command)
                : false;
              if (redirected) {
                filteredCalls.push(call);
              }
            }
          }
          awaitingApprovalCalls = filteredCalls;
        }

        // Process pending tool calls sequentially to reduce UI chaos
        for (const call of awaitingApprovalCalls) {
          if (call.correlationId) {
            try {
              await config.getMessageBus().publish({
                type: MessageBusType.TOOL_CONFIRMATION_RESPONSE,
                correlationId: call.correlationId,
                confirmed: true,
                requiresUserConfirmation: false,
                outcome: ToolConfirmationOutcome.ProceedOnce,
              });
            } catch (error) {
              debugLogger.warn(
                `Failed to auto-approve tool call ${call.request.callId}:`,
                error,
              );
            }
          }
        }
      }
    },
    [config, toolCalls, m31aClient, streamingState, addItem, onDebugMessage],
  );

  const handleCompletedTools = useCallback(
    async (completedToolCallsFromScheduler: TrackedToolCall[]) => {
      const completedAndReadyToSubmitTools =
        completedToolCallsFromScheduler.filter(
          (
            tc: TrackedToolCall,
          ): tc is TrackedCompletedToolCall | TrackedCancelledToolCall => {
            const isTerminalState =
              tc.status === 'success' ||
              tc.status === 'error' ||
              tc.status === 'cancelled';

            if (isTerminalState) {
              const completedOrCancelledCall = tc as
                TrackedCompletedToolCall | TrackedCancelledToolCall;
              return (
                completedOrCancelledCall.response?.responseParts !== undefined
              );
            }
            return false;
          },
        );

      if (turnCancelledRef.current) {
        setIsResponding(false);
        pendingToolCallRequestsRef.current = [];
        const m31aTools = completedAndReadyToSubmitTools.filter(
          (t) => !t.request.isClientInitiated,
        );
        if (m31aClient && m31aTools.length > 0) {
          const combinedParts = m31aTools.flatMap(
            (toolCall) => toolCall.response.responseParts,
          );
          if (combinedParts.length > 0) {
            // eslint-disable-next-line @typescript-eslint/no-floating-promises
            m31aClient.addHistory({
              role: 'user',
              parts: combinedParts,
            });
          }
        }
        const callIdsToMarkAsSubmitted = toolCalls.map(
          (toolCall) => toolCall.request.callId,
        );
        markToolsAsSubmitted(callIdsToMarkAsSubmitted);
        return;
      }

      // Finalize any client-initiated tools as soon as they are done.
      const clientTools = completedAndReadyToSubmitTools.filter(
        (t) => t.request.isClientInitiated,
      );
      if (clientTools.length > 0) {
        markToolsAsSubmitted(clientTools.map((t) => t.request.callId));

        if (m31aClient) {
          for (const tool of clientTools) {
            // Only manually record skill activations and Impact analyses in
            // the chat history. Other client-initiated tools update context
            // and don't strictly need to be in the history. Impact results
            // must be recorded because the postSubmitPrompt that follows
            // instructs the model to interpret that evidence.
            if (
              tool.request.name !== ACTIVATE_SKILL_TOOL_NAME &&
              tool.request.name !== IMPACT_ANALYSIS_TOOL_NAME
            ) {
              continue;
            }

            // Add both the call (model turn) and the result (user turn) to history.
            // Client-initiated calls are essentially "synthetic" turns that let
            // subsequent model calls understand what just happened in the UI.
            await m31aClient.addHistory({
              role: 'model',
              parts: [
                {
                  functionCall: {
                    name: tool.request.name,
                    args: tool.request.args,
                  },
                },
              ],
            });
            await m31aClient.addHistory({
              role: 'user',
              parts: tool.response.responseParts,
            });
          }
        }
      }

      for (const toolCall of completedAndReadyToSubmitTools) {
        const backgroundedTool = getBackgroundedToolInfo(toolCall);
        if (backgroundedTool) {
          registerBackgroundTask(
            backgroundedTool.pid,
            backgroundedTool.command,
            backgroundedTool.initialOutput,
          );
        }
      }

      const m31aTools = completedAndReadyToSubmitTools.filter(
        (t) => !t.request.isClientInitiated,
      );

      if (isLowErrorVerbosity) {
        // Low-mode suppression applies only to model-initiated tool failures.
        suppressedToolErrorCountRef.current += m31aTools.filter(
          (tc) => tc.status === CoreToolCallStatus.Error,
        ).length;
      }

      if (m31aTools.length === 0) {
        return;
      }

      // Check if any tool requested to stop execution immediately
      const stopExecutionTool = m31aTools.find(
        (tc) => tc.response.errorType === ToolErrorType.STOP_EXECUTION,
      );

      if (stopExecutionTool && stopExecutionTool.response.error) {
        maybeAddSuppressedToolErrorNote();
        addItem({
          type: MessageType.INFO,
          text: `Agent execution stopped: ${stopExecutionTool.response.error.message}`,
        });
        maybeAddLowVerbosityFailureNote();
        setIsResponding(false);

        const callIdsToMarkAsSubmitted = m31aTools.map(
          (toolCall) => toolCall.request.callId,
        );
        markToolsAsSubmitted(callIdsToMarkAsSubmitted);
        return;
      }

      // If all the tools were cancelled, don't submit a response to M31A.
      // Note: we ignore the topic tool because the user doesn't have a chance to decline it.
      const declinableTools = m31aTools.filter(
        (tc) => !isTopicTool(tc.request.name),
      );
      const allDeclinableToolsCancelled =
        declinableTools.length > 0 &&
        declinableTools.every(
          (tc) => tc.status === CoreToolCallStatus.Cancelled,
        );
      const allToolsCancelled =
        m31aTools.length > 0 &&
        m31aTools.every((tc) => tc.status === CoreToolCallStatus.Cancelled);

      if (allDeclinableToolsCancelled || allToolsCancelled) {
        // If the turn was cancelled via the imperative escape key flow,
        // the cancellation message is added there. We check the ref to avoid duplication.
        if (!turnCancelledRef.current) {
          addItem({
            type: MessageType.INFO,
            text: 'Request cancelled.',
          });
        }
        setIsResponding(false);

        // Only roll back the unanswered model function call turn for this
        // cancelled batch. The originating user prompt and any tool rounds
        // that already completed (and may have changed files) stay in history.
        m31aClient?.discardTrailingUnansweredToolCallTurn();

        const callIdsToMarkAsSubmitted = m31aTools.map(
          (toolCall) => toolCall.request.callId,
        );
        markToolsAsSubmitted(callIdsToMarkAsSubmitted);
        return;
      }

      const responsesToSend: Part[] = m31aTools.flatMap(
        (toolCall) => toolCall.response.responseParts,
      );

      const callIdsToMarkAsSubmitted = m31aTools.map(
        (toolCall) => toolCall.request.callId,
      );

      markToolsAsSubmitted(callIdsToMarkAsSubmitted);

      // Don't continue if model was switched due to quota error, but still
      // record the responses: the matching functionCall is already in history,
      // and leaving it unpaired corrupts every subsequent request. Any pending
      // steering hint is deliberately left unconsumed so it rides along with
      // the next query the user actually submits.
      if (modelSwitchedFromQuotaError) {
        if (m31aClient && responsesToSend.length > 0) {
          await m31aClient.addHistory({
            role: 'user',
            parts: responsesToSend,
          });
        }
        return;
      }

      if (turnCancelledRef.current) {
        setIsResponding(false);
        pendingToolCallRequestsRef.current = [];
        if (m31aClient && responsesToSend.length > 0) {
          await m31aClient.addHistory({
            role: 'user',
            parts: responsesToSend,
          });
        }
        return;
      }

      if (consumeUserHint) {
        const userHint = consumeUserHint();
        if (userHint && userHint.trim().length > 0) {
          const hintText = userHint.trim();
          responsesToSend.unshift({
            text: buildUserSteeringHintPrompt(hintText),
          });
        }
      }

      const prompt_ids = m31aTools.map(
        (toolCall) => toolCall.request.prompt_id,
      );

      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      submitQuery(
        responsesToSend,
        {
          isContinuation: true,
        },
        prompt_ids[0],
      );
    },
    [
      submitQuery,
      markToolsAsSubmitted,
      m31aClient,
      modelSwitchedFromQuotaError,
      addItem,
      registerBackgroundTask,
      consumeUserHint,
      isLowErrorVerbosity,
      maybeAddSuppressedToolErrorNote,
      maybeAddLowVerbosityFailureNote,
      setIsResponding,
      toolCalls,
    ],
  );

  const pendingHistoryItems = useMemo(
    () =>
      [
        ...pendingThoughtItems,
        pendingHistoryItem,
        ...pendingToolGroupItems,
      ].filter((i): i is HistoryItemWithoutId => i !== undefined && i !== null),
    [pendingThoughtItems, pendingHistoryItem, pendingToolGroupItems],
  );

  useEffect(() => {
    const saveRestorableToolCalls = async () => {
      if (!config.getCheckpointingEnabled()) {
        return;
      }
      const restorableToolCalls = toolCalls.filter(
        (toolCall) =>
          EDIT_TOOL_NAMES.has(toolCall.request.name) &&
          toolCall.status === CoreToolCallStatus.AwaitingApproval,
      );

      if (restorableToolCalls.length > 0) {
        if (!gitService) {
          onDebugMessage(
            'Checkpointing is enabled but Git service is not available. Failed to create snapshot. Ensure Git is installed and working properly.',
          );
          return;
        }

        const { checkpointsToWrite, errors } = await processRestorableToolCalls<
          HistoryItem[]
        >(
          restorableToolCalls.map((call) => call.request),
          gitService,
          m31aClient,
          history,
        );

        if (errors.length > 0) {
          errors.forEach(onDebugMessage);
        }

        if (checkpointsToWrite.size > 0) {
          const checkpointDir = config.storage.getProjectTempCheckpointsDir();
          try {
            await fs.mkdir(checkpointDir, { recursive: true });
            for (const [fileName, content] of checkpointsToWrite) {
              const filePath = path.join(checkpointDir, fileName);
              await fs.writeFile(filePath, content);
            }
          } catch (error) {
            onDebugMessage(
              `Failed to write checkpoint file: ${getErrorMessage(error)}`,
            );
          }
        }
      }
    };
    // eslint-disable-next-line @typescript-eslint/no-floating-promises
    saveRestorableToolCalls();
  }, [toolCalls, config, onDebugMessage, gitService, history, m31aClient]);

  const lastOutputTime = Math.max(
    lastToolOutputTime,
    lastShellOutputTime,
    lastM31aActivityTime,
  );

  return {
    streamingState,
    submitQuery,
    initError,
    pendingHistoryItems,
    thought,
    cancelOngoingRequest,
    pendingToolCalls: toolCalls,
    handleApprovalModeChange,
    activePtyId,
    loopDetectionConfirmationRequest,
    lastOutputTime,
    backgroundTaskCount,
    isBackgroundTaskVisible,
    toggleBackgroundTasks,
    backgroundCurrentExecution,
    backgroundTasks,
    dismissBackgroundTask,
    retryStatus,
  };
};
