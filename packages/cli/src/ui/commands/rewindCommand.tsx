import {
  CommandKind,
  type CommandContext,
  type SlashCommand,
  type SlashCommandActionReturn,
} from './types.js';
import { RewindViewer } from '../components/RewindViewer.js';
import { type HistoryItem } from '../types.js';
import { convertSessionToHistoryFormats } from '../hooks/useSessionBrowser.js';
import { revertFileChanges } from '../utils/rewindFileOps.js';
import { RewindOutcome } from '../components/RewindConfirmation.js';
import {
  checkExhaustive,
  coreEvents,
  debugLogger,
  logRewind,
  RewindEvent,
  type ChatRecordingService,
  type M31aClient,
  convertSessionToClientHistory,
} from '@m31a/core';

/**
 * Helper function to handle the core logic of rewinding a conversation.
 * This function encapsulates the steps needed to rewind the conversation,
 * update the client and UI history, and clear the component.
 *
 * @param context The command context.
 * @param client M31A client
 * @param recordingService The chat recording service.
 * @param messageId The ID of the message to rewind to.
 * @param newText The new text for the input field after rewinding.
 */
async function rewindConversation(
  context: CommandContext,
  client: M31aClient,
  recordingService: ChatRecordingService,
  messageId: string,
  newText: string,
) {
  try {
    const config = context.services.agentContext?.config;
    if (!config) {
      throw new Error('Config not found');
    }

    // Rewind is now a non-destructive fork: the selected prompt is excluded
    // from the new branch and restored into the input field for editing.
    const resumedSessionData = await recordingService.forkAtAsync(messageId);
    if (!resumedSessionData) {
      const errorMsg = 'Could not create a branch from this conversation point';
      debugLogger.error(errorMsg);
      context.ui.removeComponent();
      coreEvents.emitFeedback('error', errorMsg);
      return;
    }

    const messages = resumedSessionData.conversation.messages ?? [];
    const { uiHistory } = convertSessionToHistoryFormats(
      messages,
      resumedSessionData.conversation.assistantAttempts,
    );
    const clientHistory = convertSessionToClientHistory(messages);
    const previousSessionId = config.getSessionId();

    try {
      config.setSessionId(resumedSessionData.conversation.sessionId);
      await client.resumeChat(clientHistory, resumedSessionData);
    } catch (error) {
      config.setSessionId(previousSessionId);
      throw error;
    }

    client.clearCurrentSequenceModel?.();

    // Reset transient model availability and active model drift for the new branch.
    config.getModelAvailabilityService?.()?.reset();
    const configuredModel = config.getModel?.();
    if (configuredModel) {
      config.setActiveModel?.(configuredModel);
    }
    await config.getMemoryContextManager()?.refresh();

    const historyWithIds = uiHistory.map(
      (item, idx) =>
        ({
          ...item,
          id: idx + 1,
        }) as HistoryItem,
    );

    context.ui.removeComponent();
    context.ui.loadHistory(historyWithIds, newText);
  } catch (error) {
    // If an error occurs, we still want to remove the component if possible
    context.ui.removeComponent();
    coreEvents.emitFeedback(
      'error',
      error instanceof Error ? error.message : 'Unknown error during rewind',
    );
  }
}

export const rewindCommand: SlashCommand = {
  name: 'rewind',
  description: 'Jump back to a specific message and restart the conversation',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: (context) => {
    const agentContext = context.services.agentContext;
    const config = agentContext?.config;
    if (!config)
      return {
        type: 'message',
        messageType: 'error',
        content: 'Config not found',
      };

    const client = agentContext.m31aClient;
    if (!client)
      return {
        type: 'message',
        messageType: 'error',
        content: 'Client not initialized',
      };

    const recordingService = client.getChatRecordingService();
    if (!recordingService)
      return {
        type: 'message',
        messageType: 'error',
        content: 'Recording service unavailable',
      };

    const buildRewindActionReturn = (
      conversation: ReturnType<ChatRecordingService['getConversation']>,
    ): SlashCommandActionReturn => {
      if (!conversation)
        return {
          type: 'message',
          messageType: 'info',
          content: 'No conversation found.',
        };

      const hasUserInteractions = (conversation.messages ?? []).some(
        (msg) => msg.type === 'user',
      );
      if (!hasUserInteractions) {
        return {
          type: 'message',
          messageType: 'info',
          content: 'Nothing to rewind to.',
        };
      }

      return {
        type: 'custom_dialog',
        component: (
          <RewindViewer
            conversation={conversation}
            onExit={() => {
              context.ui.removeComponent();
            }}
            onRewind={async (messageId, newText, outcome) => {
              if (outcome !== RewindOutcome.Cancel) {
                logRewind(config, new RewindEvent(outcome));
              }
              switch (outcome) {
                case RewindOutcome.Cancel:
                  context.ui.removeComponent();
                  return;

                case RewindOutcome.RevertOnly:
                  if (conversation) {
                    await revertFileChanges(conversation, messageId);
                  }
                  context.ui.removeComponent();
                  coreEvents.emitFeedback('info', 'File changes reverted.');
                  return;

                case RewindOutcome.RewindAndRevert:
                  if (conversation) {
                    await revertFileChanges(conversation, messageId);
                  }
                  await rewindConversation(
                    context,
                    client,
                    recordingService,
                    messageId,
                    newText,
                  );
                  return;

                case RewindOutcome.RewindOnly:
                  await rewindConversation(
                    context,
                    client,
                    recordingService,
                    messageId,
                    newText,
                  );
                  return;

                default:
                  checkExhaustive(outcome);
              }
            }}
          />
        ),
      };
    };

    if (recordingService.getConversationAsync) {
      return recordingService
        .getConversationAsync()
        .then(buildRewindActionReturn);
    }

    return buildRewindActionReturn(recordingService.getConversation());
  },
};
