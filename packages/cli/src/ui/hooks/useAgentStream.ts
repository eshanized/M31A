import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import {
  getErrorMessage,
  MessageSenderType,
  debugLogger,
  m31aPartsToContentParts,
  displayContentToString,
  parseThought,
  CoreToolCallStatus,
  ToolErrorType,
  ApprovalMode,
  MessageBusType,
  ToolConfirmationOutcome,
  EDIT_TOOL_NAMES,
  SHELL_TOOL_NAME,
  hasRedirection,
  hasRedirectionAsync,
  isDefaultHasRedirection,
  getPlanModeExitMessage,
  isBackgroundExecutionData,
  Kind,
  type ThoughtSummary,
  type RetryAttemptPayload,
  type AgentEvent,
  type AgentProtocol,
  type AnyDeclarativeTool,
  type AnyToolInvocation,
  type CompletedToolCall,
  type Config,
  type Logger,
  type Part,
  type ToolCallRequestInfo,
} from '@m31a/core';
import type {
  HistoryItemWithoutId,
  LoopDetectionConfirmationRequest,
  IndividualToolCallDisplay,
  HistoryItemToolDisplayGroup,
} from '../types.js';
import { StreamingState, MessageType } from '../types.js';
import { findLastSafeSplitPoint } from '../utils/markdownUtilities.js';
import { getToolGroupBorderAppearance } from '../utils/borderStyles.js';
import { useBackgroundExecution } from './useBackgroundExecution.js';
import type { UseHistoryManagerReturn } from './useHistoryManager.js';
import { useSessionStats } from '../contexts/SessionContext.js';
import { useStateAndRef } from './useStateAndRef.js';
import { type MinimalTrackedToolCall } from './useTurnActivityMonitor.js';
import { useKeypress } from './useKeypress.js';

export const CANCELLED_TOOL_ERROR_MESSAGE =
  '[Operation Cancelled] Reason: User cancelled operation';

/**
 * Synthesizes a cancelled CompletedToolCall with a filler functionResponse part
 * so that aborted tool calls can be recorded cleanly in the session history.
 */
export function createCancelledToolCall(
  request: ToolCallRequestInfo,
  tool?: AnyDeclarativeTool,
  invocation?: AnyToolInvocation,
): CompletedToolCall {
  const fallbackToolName = request.name.trim() || 'generic_tool';
  return {
    status: CoreToolCallStatus.Cancelled,
    request,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    tool: (tool ?? {
      name: fallbackToolName,
      displayName: fallbackToolName,
    }) as AnyDeclarativeTool,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    invocation: (invocation ?? {
      getDescription: () => fallbackToolName,
    }) as AnyToolInvocation,
    response: {
      callId: request.callId,
      responseParts: [
        {
          functionResponse: {
            id: request.callId,
            name: request.name,
            response: {
              error: CANCELLED_TOOL_ERROR_MESSAGE,
            },
          },
        },
      ],
      resultDisplay: undefined,
      error: new Error(CANCELLED_TOOL_ERROR_MESSAGE),
      errorType: ToolErrorType.UNHANDLED_EXCEPTION,
    },
  };
}

export interface UseAgentStreamOptions {
  agent?: AgentProtocol;
  config?: Config;
  addItem: UseHistoryManagerReturn['addItem'];
  onCancelSubmit: (
    shouldRestorePrompt?: boolean,
    clearBuffer?: boolean,
  ) => void;
  isShellFocused?: boolean;
  isEditorDialogOpen?: boolean;
  logger?: Logger | null;
}

enum CancellationState {
  Idle = 'idle',
  Cancelling = 'cancelling',
}

/**
 * useAgentStream implements the interactive agent loop using an AgentProtocol.
 * It is completely agnostic to the specific agent implementation.
 */
export const useAgentStream = ({
  agent,
  config,
  addItem,
  onCancelSubmit,
  isShellFocused,
  isEditorDialogOpen,
  logger,
}: UseAgentStreamOptions) => {
  const [initError] = useState<string | null>(null);
  const [retryStatus] = useState<RetryAttemptPayload | null>(null);
  const [streamingState, setStreamingState] = useState<StreamingState>(
    StreamingState.Idle,
  );
  const [thought, setThought] = useState<ThoughtSummary | null>(null);
  const [lastOutputTime, setLastOutputTime] = useState<number>(Date.now());

  const currentStreamIdRef = useRef<string | null>(null);
  const userMessageTimestampRef = useRef<number>(0);
  const m31aMessageBufferRef = useRef<string>('');
  const [pendingHistoryItem, pendingHistoryItemRef, setPendingHistoryItem] =
    useStateAndRef<HistoryItemWithoutId | null>(null);

  const [trackedTools, trackedToolsRef, setTrackedTools] = useStateAndRef<
    IndividualToolCallDisplay[]
  >([]);
  const toolRequestArgsRef = useRef<Map<string, Record<string, unknown>>>(
    new Map(),
  );
  const cancellationStateRef = useRef<CancellationState>(
    CancellationState.Idle,
  );
  const cancelPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const [pushedToolCallIds, pushedToolCallIdsRef, setPushedToolCallIds] =
    useStateAndRef<Set<string>>(new Set());
  const [_isFirstToolInGroup, isFirstToolInGroupRef, setIsFirstToolInGroup] =
    useStateAndRef<boolean>(true);
  const [_hasEmittedBoxInTurn, hasEmittedBoxInTurnRef, setHasEmittedBoxInTurn] =
    useStateAndRef<boolean>(false);

  const { startNewPrompt } = useSessionStats();

  // Store the query/prompt so a loop-detection retry can resend the exact turn.
  const lastQueryRef = useRef<Part[] | string | null>(null);
  const lastPromptIdRef = useRef<string | undefined>(undefined);
  const previousApprovalModeRef = useRef<ApprovalMode | undefined>(
    config?.getApprovalMode?.(),
  );

  // PTY identifiers arrive on tool lifecycle events. Keep the most recently
  // executing one as the active PTY so focus/border/background shortcuts act
  // on the real execution instead of a placeholder.
  const foregroundPidRef = useRef<number | undefined>(undefined);
  const correlationIdsRef = useRef(new Map<string, string>());
  const submitQueryRef = useRef<
    | ((
        query: Part[] | string,
        options?: { isContinuation: boolean },
        prompt_id?: string,
      ) => Promise<void>)
    | null
  >(null);

  const activePtyId = useMemo(() => {
    const executing = trackedTools.find(
      (tc) =>
        tc.status === CoreToolCallStatus.Executing &&
        typeof tc.ptyId === 'number',
    );
    return (executing?.ptyId ?? foregroundPidRef.current);
  }, [trackedTools]);

  const isForegroundActive =
    streamingState === StreamingState.Responding ||
    streamingState === StreamingState.WaitingForConfirmation ||
    activePtyId !== undefined;

  const {
    backgroundTasks,
    backgroundTaskCount,
    isBackgroundTaskVisible,
    toggleBackgroundTasks,
    backgroundCurrentExecution,
    dismissBackgroundTask,
    registerBackgroundTask,
  } = useBackgroundExecution({ addItemToHistory: addItem, isForegroundActive });

  // Use the trackedTools to mock pendingToolCalls for inactivity monitors
  const pendingToolCalls = useMemo(
    (): MinimalTrackedToolCall[] =>
      trackedTools.map((t) => ({
        request: {
          name: t.originalRequestName || t.name,
          args: { command: t.description },
          callId: t.callId,
          isClientInitiated: t.isClientInitiated ?? false,
          prompt_id: '',
        },
        status: t.status,
        confirmationDetails: t.confirmationDetails,
      })),
    [trackedTools],
  );

  const [
    loopDetectionConfirmationRequest,
    setLoopDetectionConfirmationRequest,
  ] = useState<LoopDetectionConfirmationRequest | null>(null);

  const flushPendingText = useCallback(() => {
    if (pendingHistoryItemRef.current) {
      addItem(pendingHistoryItemRef.current, userMessageTimestampRef.current);
      setPendingHistoryItem(null);
      m31aMessageBufferRef.current = '';
    }
  }, [addItem, pendingHistoryItemRef, setPendingHistoryItem]);

  const cancelOngoingRequest = useCallback(
    async (clearBuffer: boolean = true): Promise<void> => {
      if (!agent) {
        return;
      }

      if (cancellationStateRef.current === CancellationState.Cancelling) {
        if (clearBuffer) {
          onCancelSubmit(false, true);
        }
        try {
          await cancelPromiseRef.current;
        } catch (error) {
          debugLogger.warn(`Error awaiting cancelTask: ${error}`);
        }
        return;
      }

      cancellationStateRef.current = CancellationState.Cancelling;
      const cancelTask = (async () => {
        try {
          let timeoutId: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              agent.abort(),
              new Promise<void>((resolve) => {
                timeoutId = setTimeout(resolve, 1000);
              }),
            ]);
          } finally {
            if (timeoutId !== undefined) {
              clearTimeout(timeoutId);
            }
          }

          const unpushedTools = trackedToolsRef.current.filter(
            (tc) => !pushedToolCallIdsRef.current.has(tc.callId),
          );

          if (unpushedTools.length > 0) {
            setTrackedTools((prev) =>
              prev.map((tc) => {
                if (
                  !pushedToolCallIdsRef.current.has(tc.callId) &&
                  tc.status !== CoreToolCallStatus.Success &&
                  tc.status !== CoreToolCallStatus.Error &&
                  tc.status !== CoreToolCallStatus.Cancelled
                ) {
                  return {
                    ...tc,
                    status: CoreToolCallStatus.Cancelled,
                  };
                }
                return tc;
              }),
            );
          }

          try {
            const client = config?.getM31aClient?.();
            const chat = client?.getChat?.();
            if (chat) {
              const seenCallIds = new Set<string>();
              const synthesizedCalls: CompletedToolCall[] = [];

              for (const tc of unpushedTools) {
                if (tc.isClientInitiated) {
                  continue;
                }
                seenCallIds.add(tc.callId);
                const name = tc.originalRequestName || tc.name;
                const args = toolRequestArgsRef.current.get(tc.callId) ?? {};
                synthesizedCalls.push(
                  createCancelledToolCall({
                    callId: tc.callId,
                    name,
                    args,
                    isClientInitiated: false,
                    prompt_id: '',
                  }),
                );
              }

              const clientHistory = client?.getHistory?.() ?? [];
              const lastTurn = clientHistory.at(-1);
              if (lastTurn?.role === 'model' && Array.isArray(lastTurn.parts)) {
                let index = 0;
                for (const part of lastTurn.parts) {
                  const fc = part.functionCall;
                  if (fc?.name) {
                    const callId =
                      fc.id ?? `${fc.name}-${Date.now()}-${index++}`;
                    if (!seenCallIds.has(callId)) {
                      seenCallIds.add(callId);
                      synthesizedCalls.push(
                        createCancelledToolCall({
                          callId,
                          name: fc.name,
                          args: fc.args ?? {},
                          isClientInitiated: false,
                          prompt_id: '',
                        }),
                      );
                    }
                  }
                }
              }

              if (synthesizedCalls.length > 0) {
                const currentModel =
                  client?.getCurrentSequenceModel?.() ??
                  config?.getModel?.() ??
                  '';
                chat.recordCompletedToolCalls(currentModel, synthesizedCalls);
              }
            }
          } catch (error) {
            debugLogger.warn(
              `Error recording cancelled tool calls in agent stream: ${error}`,
            );
          }

          setStreamingState(StreamingState.Idle);
          onCancelSubmit(false, clearBuffer);
        } finally {
          cancellationStateRef.current = CancellationState.Idle;
        }
      })();

      cancelPromiseRef.current = cancelTask;
      try {
        await cancelTask;
      } catch (error) {
        debugLogger.warn(`Error awaiting cancelTask: ${error}`);
      }
    },
    [
      agent,
      config,
      onCancelSubmit,
      pushedToolCallIdsRef,
      setStreamingState,
      setTrackedTools,
      trackedToolsRef,
    ],
  );

  const handleApprovalModeChange = useCallback(
    async (newApprovalMode: ApprovalMode) => {
      const client = config?.getM31aClient?.();

      // Mirror legacy Plan Mode exit behavior: notify the model so it knows
      // the restriction was lifted, but never fabricate a successful update.
      if (
        previousApprovalModeRef.current === ApprovalMode.PLAN &&
        newApprovalMode !== ApprovalMode.PLAN &&
        streamingState === StreamingState.Idle &&
        client
      ) {
        try {
          await client.addHistory({
            role: 'user',
            parts: [{ text: getPlanModeExitMessage(newApprovalMode, true) }],
          });
        } catch (error) {
          debugLogger.warn(
            `Failed to notify model of Plan Mode exit: ${getErrorMessage(error)}`,
          );
          addItem(
            {
              type: MessageType.ERROR,
              text: 'Failed to update the model about exiting Plan Mode. The model might be out of sync. Please consider restarting the session if you see unexpected behavior.',
            },
            userMessageTimestampRef.current,
          );
        }
      }
      previousApprovalModeRef.current = newApprovalMode;

      // The UI is authoritative for the requested mode; make sure the runtime
      // configuration actually reflects it (idempotent when already applied).
      if (
        config?.setApprovalMode &&
        config.getApprovalMode?.() !== newApprovalMode
      ) {
        config.setApprovalMode(newApprovalMode);
      }

      if (
        newApprovalMode !== ApprovalMode.YOLO &&
        newApprovalMode !== ApprovalMode.AUTO_EDIT
      ) {
        return;
      }

      let awaiting = trackedTools.filter(
        (tc) => tc.status === CoreToolCallStatus.AwaitingApproval,
      );

      if (newApprovalMode === ApprovalMode.AUTO_EDIT) {
        const filtered: typeof awaiting = [];
        for (const call of awaiting) {
          const name = call.originalRequestName || call.name;
          if (EDIT_TOOL_NAMES.has(name)) {
            filtered.push(call);
            continue;
          }
          if (name === SHELL_TOOL_NAME) {
            if (
              call.confirmationDetails?.type === 'exec' &&
              call.confirmationDetails.hasRedirection === true
            ) {
              filtered.push(call);
              continue;
            }
            const rawCommand = call.description;
            const redirected = rawCommand
              ? isDefaultHasRedirection(hasRedirection) &&
                typeof hasRedirectionAsync === 'function'
                ? await hasRedirectionAsync(rawCommand)
                : hasRedirection(rawCommand)
              : false;
            if (redirected) {
              filtered.push(call);
            }
          }
        }
        awaiting = filtered;
      }

      for (const call of awaiting) {
        const correlationId =
          correlationIdsRef.current.get(call.callId) ?? call.callId;
        if (!correlationId) {
          continue;
        }
        try {
          await config?.getMessageBus?.().publish({
            type: MessageBusType.TOOL_CONFIRMATION_RESPONSE,
            correlationId,
            confirmed: true,
            requiresUserConfirmation: false,
            outcome: ToolConfirmationOutcome.ProceedOnce,
          });
        } catch (error) {
          debugLogger.warn(
            `Failed to auto-approve tool call ${call.callId}:`,
            error,
          );
        }
      }
    },
    [addItem, config, streamingState, trackedTools],
  );

  const handleEvent = useCallback(
    (event: AgentEvent) => {
      setLastOutputTime(Date.now());
      switch (event.type) {
        case 'agent_start':
          setStreamingState(StreamingState.Responding);
          break;
        case 'agent_end':
          setStreamingState(StreamingState.Idle);
          flushPendingText();
          break;
        case 'message':
          if (event.role === 'agent') {
            for (const part of event.content) {
              if (part.type === 'text') {
                m31aMessageBufferRef.current += part.text;
                // Update pending history item with incremental text
                const splitPoint = findLastSafeSplitPoint(
                  m31aMessageBufferRef.current,
                );
                if (splitPoint === m31aMessageBufferRef.current.length) {
                  setPendingHistoryItem({
                    type: 'm31a',
                    text: m31aMessageBufferRef.current,
                  });
                } else {
                  const before = m31aMessageBufferRef.current.substring(
                    0,
                    splitPoint,
                  );
                  const after =
                    m31aMessageBufferRef.current.substring(splitPoint);
                  addItem(
                    { type: 'm31a', text: before },
                    userMessageTimestampRef.current,
                  );
                  m31aMessageBufferRef.current = after;
                  setPendingHistoryItem({
                    type: 'm31a_content',
                    text: after,
                  });
                }
              } else if (part.type === 'thought') {
                setThought(parseThought(part.thought));
              }
            }
          }
          break;
        case 'tool_request': {
          flushPendingText();
          toolRequestArgsRef.current.set(event.requestId, event.args);
          const correlationId = event._meta?.['correlationId'];
          if (typeof correlationId === 'string') {
            correlationIdsRef.current.set(event.requestId, correlationId);
          }
          const legacyState = event._meta?.legacyState;
          const displayName = legacyState?.displayName ?? event.name;
          const isOutputMarkdown = legacyState?.isOutputMarkdown ?? false;
          const desc = legacyState?.description ?? '';

          const fallbackKind = Kind.Other;

          const newCall: IndividualToolCallDisplay = {
            callId: event.requestId,
            name: displayName,
            originalRequestName: event.name,
            description: desc,
            display: event.display,
            status: CoreToolCallStatus.Scheduled,
            isClientInitiated: false,
            renderOutputAsMarkdown: isOutputMarkdown,
            kind: legacyState?.kind ?? fallbackKind,
            confirmationDetails: undefined,
            resultDisplay: undefined,
          };
          setTrackedTools((prev) => [...prev, newCall]);
          break;
        }
        case 'tool_update': {
          setTrackedTools((prev) =>
            prev.map((tc): IndividualToolCallDisplay => {
              if (tc.callId !== event.requestId) return tc;

              const legacyState = event._meta?.legacyState;
              const evtStatus = legacyState?.status;

              if (
                typeof legacyState?.pid === 'number' &&
                (evtStatus === 'executing' || evtStatus === undefined)
              ) {
                foregroundPidRef.current = legacyState.pid;
              } else if (
                foregroundPidRef.current === tc.ptyId &&
                (evtStatus === 'success' || evtStatus === 'error')
              ) {
                foregroundPidRef.current = undefined;
              }

              let status = tc.status;
              if (evtStatus === 'executing')
                status = CoreToolCallStatus.Executing;
              else if (evtStatus === 'error') status = CoreToolCallStatus.Error;
              else if (evtStatus === 'success')
                status = CoreToolCallStatus.Success;

              const display = event.display?.result;
              const liveOutput =
                displayContentToString(display) ?? tc.resultDisplay;
              const progressMessage =
                legacyState?.progressMessage ?? tc.progressMessage;
              const progress = legacyState?.progress ?? tc.progress;
              const progressTotal =
                legacyState?.progressTotal ?? tc.progressTotal;
              const ptyId = legacyState?.pid ?? tc.ptyId;
              const description = legacyState?.description ?? tc.description;

              return {
                ...tc,
                status,
                display: event.display
                  ? { ...tc.display, ...event.display }
                  : tc.display,
                resultDisplay: liveOutput,
                progressMessage,
                progress,
                progressTotal,
                ptyId,
                description,
              };
            }),
          );
          break;
        }
        case 'tool_response': {
          // Shell tools report backgrounded executions in structured response
          // data. Register them against the real lifecycle service so the
          // background task UI operates on the actual process.
          const data: unknown = event.data;
          if (isBackgroundExecutionData(data) && data.pid !== undefined) {
            registerBackgroundTask(
              data.pid,
              data.command ?? event.name,
              data.initialOutput ?? '',
              'notify',
            );
            if (foregroundPidRef.current === data.pid) {
              foregroundPidRef.current = undefined;
            }
          }
          setTrackedTools((prev) =>
            prev.map((tc): IndividualToolCallDisplay => {
              if (tc.callId !== event.requestId) return tc;

              const legacyState = event._meta?.legacyState;
              const outputFile = legacyState?.outputFile;
              const display = event.display?.result;
              const resultDisplay =
                displayContentToString(display) ?? tc.resultDisplay;

              return {
                ...tc,
                status: event.isError
                  ? CoreToolCallStatus.Error
                  : CoreToolCallStatus.Success,
                display: event.display
                  ? { ...tc.display, ...event.display }
                  : tc.display,
                resultDisplay,
                outputFile,
              };
            }),
          );
          break;
        }

        case 'error': {
          if (event._meta?.['code'] === 'LOOP_DETECTED') {
            flushPendingText();
            setLoopDetectionConfirmationRequest({
              onComplete: async (result: {
                userSelection: 'disable' | 'keep';
              }) => {
                setLoopDetectionConfirmationRequest(null);
                if (result.userSelection === 'disable') {
                  try {
                    config
                      ?.getM31aClient?.()
                      .getLoopDetectionService()
                      .disableForSession();
                  } catch (error) {
                    debugLogger.warn(
                      `Failed to disable loop detection: ${error}`,
                    );
                  }
                  addItem(
                    {
                      type: 'info',
                      text: 'Loop detection has been disabled for this session. Retrying request...',
                    },
                    userMessageTimestampRef.current,
                  );
                  if (
                    lastQueryRef.current !== null &&
                    lastPromptIdRef.current
                  ) {
                    await submitQueryRef.current?.(
                      lastQueryRef.current,
                      { isContinuation: true },
                      lastPromptIdRef.current,
                    );
                  }
                } else {
                  addItem(
                    {
                      type: 'info',
                      text: 'A potential loop was detected. This can happen due to repetitive tool calls or other model behavior. The request has been halted.',
                    },
                    userMessageTimestampRef.current,
                  );
                }
              },
            });
            break;
          }
          const message =
            event._meta?.['code'] === 'AGENT_EXECUTION_BLOCKED'
              ? `Agent execution blocked: ${event.message}`
              : event.message;
          addItem(
            { type: MessageType.ERROR, text: message },
            userMessageTimestampRef.current,
          );
          break;
        }

        case 'initialize':
        case 'session_update':
        case 'elicitation_request':
        case 'elicitation_response':
        case 'usage':
        case 'custom':
          // These events are currently not handled in the UI
          break;

        default:
          debugLogger.error('Unknown agent event type:', event);
          event satisfies never;
          break;
      }
    },
    [
      addItem,
      config,
      flushPendingText,
      registerBackgroundTask,
      setPendingHistoryItem,
      setTrackedTools,
      setStreamingState,
      setThought,
      setLastOutputTime,
    ],
  );

  useEffect(() => {
    const unsubscribe = agent?.subscribe(handleEvent);
    return () => unsubscribe?.();
  }, [agent, handleEvent]);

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

  const submitQuery = useCallback(
    async (
      query: Part[] | string,
      options?: { isContinuation: boolean },
      _prompt_id?: string,
    ) => {
      if (!agent) return;

      lastQueryRef.current = query;
      lastPromptIdRef.current = _prompt_id ?? config?.promptId;

      const timestamp = Date.now();
      setLastOutputTime(timestamp);
      userMessageTimestampRef.current = timestamp;

      m31aMessageBufferRef.current = '';

      if (!options?.isContinuation) {
        toolRequestArgsRef.current.clear();
        if (typeof query === 'string') {
          addItem({ type: MessageType.USER, text: query }, timestamp);
          void logger?.logMessage(MessageSenderType.USER, query);
        }
        startNewPrompt();
      }

      const parts = m31aPartsToContentParts(
        typeof query === 'string' ? [{ text: query }] : query,
      );

      try {
        const { streamId } = await agent.send({
          message: { content: parts },
        });
        currentStreamIdRef.current = streamId;
      } catch (err) {
        addItem(
          { type: MessageType.ERROR, text: getErrorMessage(err) },
          timestamp,
        );
      }
    },
    [agent, addItem, config, logger, startNewPrompt],
  );

  useEffect(() => {
    submitQueryRef.current = submitQuery;
  }, [submitQuery]);

  useEffect(() => {
    if (trackedTools.length > 0) {
      const isNewBatch = !trackedTools.some((tc) =>
        pushedToolCallIdsRef.current.has(tc.callId),
      );
      if (isNewBatch) {
        setPushedToolCallIds(new Set());
        setIsFirstToolInGroup(true);
      }
    } else if (streamingState === StreamingState.Idle) {
      setPushedToolCallIds(new Set());
      setIsFirstToolInGroup(true);
    }
  }, [
    trackedTools,
    pushedToolCallIdsRef,
    setPushedToolCallIds,
    setIsFirstToolInGroup,
    streamingState,
  ]);

  // Push completed tools to history
  useEffect(() => {
    if (trackedTools.length === 0) return;

    // We only push to history once all currently known tools in the turn are terminal.
    // This allows ToolGroupDisplay to correctly hoist ALL notices (topics) for the turn.
    const allTerminal = trackedTools.every(
      (tc) =>
        tc.status === 'success' ||
        tc.status === 'error' ||
        tc.status === 'cancelled',
    );

    const toolsToPush = trackedTools.filter(
      (tc) => !pushedToolCallIdsRef.current.has(tc.callId),
    );

    if (allTerminal && toolsToPush.length > 0) {
      const newPushed = new Set(pushedToolCallIdsRef.current);
      for (const tc of toolsToPush) {
        newPushed.add(tc.callId);
      }

      const appearance = getToolGroupBorderAppearance(
        { type: 'tool_group', tools: trackedTools },
        activePtyId,
        !!isShellFocused,
        [],
        backgroundTasks,
      );

      const hasBoxInBatch = toolsToPush.some(
        (tc) => tc.display?.format !== 'notice',
      );
      const shouldStartNewBlock =
        isFirstToolInGroupRef.current ||
        (!hasEmittedBoxInTurnRef.current && hasBoxInBatch);

      const historyItem: HistoryItemToolDisplayGroup = {
        type: 'tool_display_group',
        tools: toolsToPush.map((tc) => ({
          name: tc.name,
          description: tc.description,
          ...tc.display,
          status: tc.status,
          originalRequestName: tc.originalRequestName,
        })),
        borderTop: shouldStartNewBlock,
        borderBottom: true,
        ...appearance,
      };

      addItem(historyItem);
      setPushedToolCallIds(newPushed);

      if (hasBoxInBatch) {
        setHasEmittedBoxInTurn(true);
      }
      setIsFirstToolInGroup(false);
    }
  }, [
    trackedTools,
    pushedToolCallIdsRef,
    isFirstToolInGroupRef,
    hasEmittedBoxInTurnRef,
    setPushedToolCallIds,
    setIsFirstToolInGroup,
    setHasEmittedBoxInTurn,
    addItem,
    activePtyId,
    isShellFocused,
    backgroundTasks,
  ]);

  const pendingToolGroupItems = useMemo((): HistoryItemWithoutId[] => {
    const remainingTools = trackedTools.filter(
      (tc) => !pushedToolCallIdsRef.current.has(tc.callId),
    );

    const items: HistoryItemWithoutId[] = [];

    const appearance = getToolGroupBorderAppearance(
      { type: 'tool_group', tools: trackedTools },
      activePtyId,
      !!isShellFocused,
      [],
      backgroundTasks,
    );

    if (remainingTools.length > 0) {
      const hasBoxInPending = remainingTools.some(
        (tc) => tc.display?.format !== 'notice',
      );
      const shouldStartNewBlock =
        pushedToolCallIds.size === 0 ||
        (!hasEmittedBoxInTurnRef.current && hasBoxInPending);

      items.push({
        type: 'tool_display_group',
        tools: remainingTools.map((tc) => ({
          name: tc.name,
          description: tc.description,
          ...tc.display,
          status: tc.status,
          originalRequestName: tc.originalRequestName,
        })),
        borderTop: shouldStartNewBlock,
        borderBottom: false,
        ...appearance,
      });
    }

    const allTerminal =
      trackedTools.length > 0 &&
      trackedTools.every(
        (tc) =>
          tc.status === 'success' ||
          tc.status === 'error' ||
          tc.status === 'cancelled',
      );

    const allPushed =
      trackedTools.length > 0 &&
      trackedTools.every((tc) => pushedToolCallIds.has(tc.callId));

    const anyVisibleInHistory = pushedToolCallIds.size > 0;
    const anyVisibleInPending = remainingTools.length > 0;

    if (
      trackedTools.length > 0 &&
      !(allTerminal && allPushed) &&
      (anyVisibleInHistory || anyVisibleInPending)
    ) {
      items.push({
        type: 'tool_display_group',
        tools: [],
        borderTop: false,
        borderBottom: true,
        ...appearance,
      });
    }

    return items;
  }, [
    trackedTools,
    pushedToolCallIds,
    pushedToolCallIdsRef,
    hasEmittedBoxInTurnRef,
    activePtyId,
    isShellFocused,
    backgroundTasks,
  ]);

  const pendingHistoryItems = useMemo(
    () =>
      [pendingHistoryItem, ...pendingToolGroupItems].filter(
        (i): i is HistoryItemWithoutId => i !== undefined && i !== null,
      ),
    [pendingHistoryItem, pendingToolGroupItems],
  );

  return {
    streamingState,
    submitQuery,
    initError,
    pendingHistoryItems,
    thought,
    cancelOngoingRequest,
    pendingToolCalls,
    handleApprovalModeChange,
    activePtyId,
    loopDetectionConfirmationRequest,
    lastOutputTime,
    backgroundTaskCount,
    isBackgroundTaskVisible,
    toggleBackgroundTasks,
    backgroundCurrentExecution: () => {
      backgroundCurrentExecution(activePtyId);
    },
    backgroundTasks,
    retryStatus,
    dismissBackgroundTask,
  };
};
