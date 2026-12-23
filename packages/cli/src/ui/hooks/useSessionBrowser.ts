import { useState, useCallback } from 'react';
import type { HistoryItemWithoutId } from '../types.js';
import path from 'node:path';
import {
  coreEvents,
  convertSessionToClientHistory,
  uiTelemetryService,
  loadConversationRecord,
  importOpenCodeSession,
  ExternalImportRegistry,
  type ExternalSessionSummary,
  type HistoryTurn,
  type Config,
  type ResumedSessionData,
} from '@m31a/core';
import {
  convertSessionToHistoryFormats,
  type SessionInfo,
} from '../../utils/sessionUtils.js';

export { convertSessionToHistoryFormats };

import type { Part } from '@m31a/genai';

export const useSessionBrowser = (
  config: Config,
  onLoadHistory: (
    uiHistory: HistoryItemWithoutId[],
    clientHistory: Array<
      { role: 'user' | 'model'; parts: Part[] } | HistoryTurn
    >,
    resumedSessionData: ResumedSessionData,
  ) => Promise<void>,
  onTriggerContinuation?: (prompt: string) => void,
) => {
  const [isSessionBrowserOpen, setIsSessionBrowserOpen] = useState(false);
  const [sessionBrowserInitialView, setSessionBrowserInitialView] = useState<
    'native' | 'external'
  >('native');

  return {
    isSessionBrowserOpen,
    sessionBrowserInitialView,

    openSessionBrowser: useCallback(
      (initialView: 'native' | 'external' = 'native') => {
        setSessionBrowserInitialView(initialView);
        setIsSessionBrowserOpen(true);
      },
      [],
    ),

    closeSessionBrowser: useCallback(() => {
      setIsSessionBrowserOpen(false);
      setSessionBrowserInitialView('native');
    }, []),

    /**
     * Loads a conversation by ID, and reinitializes the chat recording service with it.
     */
    handleResumeSession: useCallback(
      async (session: SessionInfo) => {
        try {
          const chatsDir = path.join(
            config.storage.getProjectTempDir(),
            'chats',
          );

          const fileName = session.fileName;

          const originalFilePath = path.join(chatsDir, fileName);

          // Load up the conversation.
          const conversation = await loadConversationRecord(originalFilePath);
          if (!conversation) {
            throw new Error(
              `Failed to parse conversation from ${originalFilePath}`,
            );
          }

          const resumedSessionData = {
            conversation,
            filePath: originalFilePath,
          };

          // Keep the browser open until history restoration succeeds. If the
          // callback fails, the user retains their list and can choose another session.
          const historyData = convertSessionToHistoryFormats(
            conversation.messages,
            conversation.assistantAttempts,
          );
          const previousSessionId = config.getSessionId();
          try {
            // The client uses the resumed session identity while rebuilding its
            // recording context; roll it back if restoration does not complete.
            config.setSessionId(conversation.sessionId);
            await onLoadHistory(
              historyData.uiHistory,
              convertSessionToClientHistory(conversation.messages),
              resumedSessionData,
            );
          } catch (error) {
            config.setSessionId(previousSessionId);
            throw error;
          }

          uiTelemetryService.hydrate(conversation);
          setIsSessionBrowserOpen(false);
        } catch (error) {
          // Keep the browser and its current selection available so the user
          // can retry or choose another session after a restore failure.
          coreEvents.emitFeedback('error', 'Error resuming session:', error);
        }
      },
      [config, onLoadHistory],
    ),

    /**
     * Fetches the full OpenCode transcript, builds a continuation assessment,
     * imports it into a native M31A session, restores it, and starts continuation.
     */
    handleContinueExternalSession: useCallback(
      async (
        session: ExternalSessionSummary,
        targetProjectDirectory?: string,
      ) => {
        const discoveryService = config.getOpenCodeDiscoveryService?.();
        if (!discoveryService) {
          throw new Error('OpenCode discovery service is unavailable.');
        }

        const transcript = await discoveryService.fetchNormalizedTranscript(
          session.externalSessionId,
        );
        const importResult = await importOpenCodeSession(transcript, {
          targetProjectDirectory:
            targetProjectDirectory ?? session.projectDirectory,
        });

        const {
          resumedSessionData,
          activeClientHistory,
          readyForContinuation,
          readiness,
          continuationPrompt,
          projectDirectory,
        } = importResult;

        const historyData = convertSessionToHistoryFormats(
          resumedSessionData.conversation.messages,
          resumedSessionData.conversation.assistantAttempts,
        );
        const previousSessionId = config.getSessionId();
        try {
          config.setSessionId(resumedSessionData.conversation.sessionId);
          await onLoadHistory(
            historyData.uiHistory,
            activeClientHistory,
            resumedSessionData,
          );
        } catch (error) {
          config.setSessionId(previousSessionId);
          throw error;
        }

        // Commit telemetry and workspace state only after client and UI history
        // restoration have succeeded.
        uiTelemetryService.hydrate(resumedSessionData.conversation);
        if (projectDirectory) {
          config.getWorkspaceContext?.().addDirectories([projectDirectory]);
        }

        const registry = new ExternalImportRegistry();
        if (readyForContinuation) {
          await registry.markContinued(
            'opencode',
            transcript.session.sourceInstance,
            transcript.session.externalSessionId,
          );
        }

        setIsSessionBrowserOpen(false);

        if (!readyForContinuation) {
          // Incomplete/unverified handoffs are preserved for inspection but
          // never auto-continued. Distinguish incomplete inputs from a
          // merely unavailable assessment in the warning.
          const reasons =
            readiness?.reasons?.length > 0
              ? readiness.reasons.join(' ')
              : 'Continuation readiness was not established.';
          const label =
            readiness?.status === 'incomplete'
              ? 'imported but incomplete'
              : readiness?.status === 'awaiting_review'
                ? 'imported and awaiting review'
                : 'imported';
          coreEvents.emitFeedback(
            'warning',
            `Imported OpenCode session "${transcript.session.title}" (${label}); automatic continuation was not started. ${reasons} Review the recovered history before continuing.`,
          );
          return;
        }

        if (onTriggerContinuation) {
          onTriggerContinuation(continuationPrompt);
        }
      },
      [config, onLoadHistory, onTriggerContinuation],
    ),

    /**
     * Deletes a session by ID using the ChatRecordingService.
     */
    handleDeleteSession: useCallback(
      async (session: SessionInfo) => {
        // Note: Chat sessions are stored on disk using a filename derived from
        // the session, e.g. "session-<timestamp>-<sessionIdPrefix>.json".
        // The ChatRecordingService.deleteSession API expects this file basename
        // (without the ".json" extension), not the full session UUID.
        try {
          const chatRecordingService = config
            .getM31aClient()
            ?.getChatRecordingService();
          if (chatRecordingService) {
            await chatRecordingService.deleteSession(session.file);
          }
        } catch (error) {
          coreEvents.emitFeedback('error', 'Error deleting session:', error);
          throw error;
        }
      },
      [config],
    ),
  };
};
