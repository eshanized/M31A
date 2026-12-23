import { useCallback, useEffect, useRef, useState } from 'react';
import { coreEvents, convertSessionToClientHistory } from '@m31a/core';
import type { HistoryTurn, Config, ResumedSessionData } from '@m31a/core';
import type { HistoryItemWithoutId } from '../types.js';
import type { UseHistoryManagerReturn } from './useHistoryManager.js';
import { convertSessionToHistoryFormats } from './useSessionBrowser.js';
import type { Part } from '@m31a/genai';

interface UseSessionResumeParams {
  config: Config;
  historyManager: UseHistoryManagerReturn;
  refreshStatic: () => void;
  isM31aClientInitialized: boolean;
  setQuittingMessages: (messages: null) => void;
  resumedSessionData?: ResumedSessionData;
}

/**
 * Hook to handle session resumption logic.
 * Provides a callback to load history for resume and automatically
 * handles command-line resume on mount.
 */
export function useSessionResume({
  config,
  historyManager,
  refreshStatic,
  isM31aClientInitialized,
  setQuittingMessages,
  resumedSessionData,
}: UseSessionResumeParams) {
  const [isResuming, setIsResuming] = useState(false);

  // Use refs to avoid dependency chain that causes infinite loop
  const historyManagerRef = useRef(historyManager);
  const refreshStaticRef = useRef(refreshStatic);

  useEffect(() => {
    historyManagerRef.current = historyManager;
    refreshStaticRef.current = refreshStatic;
  });

  const loadHistoryForResume = useCallback(
    async (
      uiHistory: HistoryItemWithoutId[],
      clientHistory: Array<
        { role: 'user' | 'model'; parts: Part[] } | HistoryTurn
      >,
      resumedData: ResumedSessionData,
    ) => {
      if (!isM31aClientInitialized) {
        throw new Error('M31A client is not initialized');
      }

      setIsResuming(true);
      try {
        // Give the history to the M31A client first.
        const client = config.getM31aClient();
        if (!client) {
          throw new Error('M31A client is not initialized');
        }
        await client.resumeChat(clientHistory, resumedData);

        // Now that we have successfully resumed, load the history into the UI.
        const previousHistory = historyManagerRef.current.history;
        try {
          historyManagerRef.current.clearItems();
          uiHistory.forEach((item, index) => {
            historyManagerRef.current.addItem(item, index, true);
          });
          refreshStaticRef.current(); // Force Static component to re-render with the updated history.
        } catch (error) {
          historyManagerRef.current.loadHistory(previousHistory);
          throw error;
        }

        setQuittingMessages(null);

        // Restore directories last so failed UI restoration cannot leave the
        // workspace partially switched to the resumed session.
        if (
          resumedData.conversation.directories &&
          resumedData.conversation.directories.length > 0
        ) {
          const workspaceContext = config.getWorkspaceContext();
          // Add back any directories that were saved in the session
          // but filter out ones that no longer exist
          workspaceContext.addDirectories(resumedData.conversation.directories);
        }
      } finally {
        setIsResuming(false);
      }
    },
    [config, isM31aClientInitialized, setQuittingMessages],
  );

  // Handle interactive resume from the command line (-r/--resume without -p/--prompt-interactive).
  // Only if the client is initialized.
  const hasLoadedResumedSession = useRef(false);
  useEffect(() => {
    if (
      resumedSessionData &&
      isM31aClientInitialized &&
      !hasLoadedResumedSession.current
    ) {
      hasLoadedResumedSession.current = true;
      const historyData = convertSessionToHistoryFormats(
        resumedSessionData.conversation.messages,
        resumedSessionData.conversation.assistantAttempts,
      );
      void loadHistoryForResume(
        historyData.uiHistory,
        convertSessionToClientHistory(resumedSessionData.conversation.messages),
        resumedSessionData,
      ).catch((error: unknown) => {
        coreEvents.emitFeedback(
          'error',
          'Failed to resume session. Please try again.',
          error,
        );
      });
    }
  }, [resumedSessionData, isM31aClientInitialized, loadHistoryForResume]);

  return { loadHistoryForResume, isResuming };
}
