/**
 * @fileoverview UI projection of the real execution lifecycle for the Agent
 * session path. ExecutionLifecycleService remains the source of truth: this
 * hook only mirrors backgrounded executions into reducer state so that the
 * shared background-task UI can render and act on them.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import {
  ExecutionLifecycleService,
  type AnsiOutput,
  type CompletionBehavior,
} from '@m31a/core';
import type { HistoryItemWithoutId } from '../types.js';
import {
  initialState,
  shellReducer,
  type BackgroundTask,
} from './shellReducer.js';

const RESTORE_VISIBILITY_DELAY_MS = 300;

export interface UseBackgroundExecutionOptions {
  addItemToHistory: (item: HistoryItemWithoutId, timestamp: number) => void;
  /** True while a foreground execution or confirmation is in progress. */
  isForegroundActive?: boolean;
}

/**
 * Tracks background executions and exposes the same control surface used by
 * the legacy stream hook. State is derived from real lifecycle events and
 * service calls; no background state is simulated here.
 */
export function useBackgroundExecution({
  addItemToHistory,
  isForegroundActive = false,
}: UseBackgroundExecutionOptions) {
  const [state, dispatch] = useReducer(shellReducer, initialState);
  const subscriptions = useRef(new Map<number, () => void>());
  const backgroundedPids = useRef(new Set<number>());
  const wasVisibleBeforeForeground = useRef(false);
  const restoreTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (isForegroundActive) {
      if (restoreTimeout.current) {
        clearTimeout(restoreTimeout.current);
        restoreTimeout.current = null;
      }
      if (
        state.isBackgroundTaskVisible &&
        !wasVisibleBeforeForeground.current
      ) {
        wasVisibleBeforeForeground.current = true;
        dispatch({ type: 'SET_VISIBILITY', visible: false });
      }
    } else if (wasVisibleBeforeForeground.current && !restoreTimeout.current) {
      // Avoid flicker between model turn segments by restoring shortly after
      // the foreground execution settles.
      restoreTimeout.current = setTimeout(() => {
        dispatch({ type: 'SET_VISIBILITY', visible: true });
        wasVisibleBeforeForeground.current = false;
        restoreTimeout.current = null;
      }, RESTORE_VISIBILITY_DELAY_MS);
    }
  }, [isForegroundActive, state.isBackgroundTaskVisible]);

  useEffect(
    () => () => {
      if (restoreTimeout.current) {
        clearTimeout(restoreTimeout.current);
        restoreTimeout.current = null;
      }
      for (const unsubscribe of subscriptions.current.values()) {
        unsubscribe();
      }
      subscriptions.current.clear();
    },
    [],
  );

  const registerBackgroundTask = useCallback(
    (
      pid: number,
      command: string,
      initialOutput: string | AnsiOutput,
      completionBehavior?: CompletionBehavior,
    ) => {
      if (subscriptions.current.has(pid)) {
        return;
      }
      backgroundedPids.current.add(pid);
      dispatch({
        type: 'REGISTER_TASK',
        pid,
        command,
        initialOutput,
        completionBehavior,
      });

      const exitUnsubscribe = ExecutionLifecycleService.onExit(pid, (code) => {
        dispatch({
          type: 'UPDATE_TASK',
          pid,
          update: { status: 'exited', exitCode: code },
        });
        if (completionBehavior !== 'silent') {
          dispatch({ type: 'DISMISS_TASK', pid });
        }
        const unsubscribe = subscriptions.current.get(pid);
        if (unsubscribe) {
          unsubscribe();
          subscriptions.current.delete(pid);
        }
        backgroundedPids.current.delete(pid);
      });

      const dataUnsubscribe = ExecutionLifecycleService.subscribe(
        pid,
        (event) => {
          if (event.type === 'data') {
            dispatch({
              type: 'APPEND_TASK_OUTPUT',
              pid,
              chunk: event.chunk,
            });
          } else if (event.type === 'binary_detected') {
            dispatch({ type: 'UPDATE_TASK', pid, update: { isBinary: true } });
          } else if (event.type === 'binary_progress') {
            dispatch({
              type: 'UPDATE_TASK',
              pid,
              update: {
                isBinary: true,
                binaryBytesReceived: event.bytesReceived,
              },
            });
          }
        },
      );

      subscriptions.current.set(pid, () => {
        exitUnsubscribe();
        dataUnsubscribe();
      });
    },
    [dispatch],
  );

  useEffect(() => {
    const listener = (info: {
      executionId: number;
      label: string;
      output: string;
      completionBehavior: CompletionBehavior;
    }) => {
      registerBackgroundTask(
        info.executionId,
        info.label,
        info.output,
        info.completionBehavior,
      );
    };
    ExecutionLifecycleService.onBackground(listener);
    return () => {
      ExecutionLifecycleService.offBackground(listener);
    };
  }, [registerBackgroundTask]);

  const toggleBackgroundTasks = useCallback(() => {
    if (state.backgroundTasks.size > 0) {
      const willBeVisible = !state.isBackgroundTaskVisible;
      dispatch({ type: 'TOGGLE_VISIBILITY' });
      if (willBeVisible && isForegroundActive) {
        wasVisibleBeforeForeground.current = true;
      } else {
        wasVisibleBeforeForeground.current = false;
      }
      if (willBeVisible) {
        dispatch({ type: 'SYNC_BACKGROUND_TASKS' });
      }
    } else {
      dispatch({ type: 'SET_VISIBILITY', visible: false });
      addItemToHistory(
        {
          type: 'info',
          text: 'No background tasks are currently active.',
        },
        Date.now(),
      );
    }
  }, [
    addItemToHistory,
    isForegroundActive,
    state.backgroundTasks.size,
    state.isBackgroundTaskVisible,
  ]);

  const backgroundCurrentExecution = useCallback((pid?: number) => {
    if (pid === undefined) {
      return false;
    }
    if (!ExecutionLifecycleService.isActive(pid)) {
      return false;
    }
    // Register the pid before backgrounding so the onBackground listener does
    // not create a duplicate task.
    backgroundedPids.current.add(pid);
    const backgrounded = ExecutionLifecycleService.background(pid);
    if (!backgrounded) {
      backgroundedPids.current.delete(pid);
    } else {
      wasVisibleBeforeForeground.current = false;
      if (restoreTimeout.current) {
        clearTimeout(restoreTimeout.current);
        restoreTimeout.current = null;
      }
    }
    return backgrounded;
  }, []);

  const dismissBackgroundTask = useCallback(
    async (pid: number) => {
      const task = state.backgroundTasks.get(pid);
      if (!task) {
        return;
      }
      if (task.status === 'running') {
        ExecutionLifecycleService.kill(pid);
      }
      dispatch({ type: 'DISMISS_TASK', pid });
      backgroundedPids.current.delete(pid);
      const unsubscribe = subscriptions.current.get(pid);
      if (unsubscribe) {
        unsubscribe();
        subscriptions.current.delete(pid);
      }
    },
    [state.backgroundTasks],
  );

  const backgroundTaskCount = useMemo(
    () =>
      Array.from(state.backgroundTasks.values()).filter(
        (task: BackgroundTask) => task.status === 'running',
      ).length,
    [state.backgroundTasks],
  );

  return {
    backgroundTasks: state.backgroundTasks,
    backgroundTaskCount,
    isBackgroundTaskVisible: state.isBackgroundTaskVisible,
    toggleBackgroundTasks,
    backgroundCurrentExecution,
    dismissBackgroundTask,
    registerBackgroundTask,
  };
}
