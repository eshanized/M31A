import { api } from 'sdk';
import {
  callUserGateway,
  getPairedRecord,
  reply,
  runCancelAction,
  runNewSessionAction,
  runResultAction,
  runResumeSessionAction,
  runSelectWorkspaceAction,
  runSessionsListAction,
  runStatusAction,
  runSummaryAction,
  runWorkspacesAction,
} from '../lib/actions.js';
import {
  formatHelpText,
  formatWelcomeText,
  parseApprovalCallbackData,
  parseUiCallbackData,
} from '../lib/commands.js';
import {
  claimUpdate,
  completeUpdateClaim,
  failUpdateClaim,
  maybeRunRetentionCleanup,
} from '../lib/updates.js';

async function answerCallback(callbackQueryId, text, showAlert = false) {
  try {
    await api.answerCallbackQuery({
      callback_query_id: callbackQueryId,
      text: typeof text === 'string' ? text.slice(0, 190) : '',
      ...(showAlert ? { show_alert: true } : {}),
    });
  } catch {
    // Ignore Bot API answer failure if callback query already timed out.
  }
}

export default async function handleCallbackQuery(query, ctx) {
  if (!query || !query.id || !query.from) {
    return;
  }

  const userId = query.from.id;
  const message = query.message;
  const chat = message?.chat;
  const updateId = ctx?.update?.update_id;

  if (query.from.is_bot) {
    await answerCallback(query.id, 'Bots cannot perform remote actions.', true);
    return;
  }

  if (!chat || chat.type !== 'private') {
    await answerCallback(
      query.id,
      'Actions are only permitted in private chats.',
      true,
    );
    return;
  }

  const claim = await claimUpdate(updateId, userId, 'callback_query');
  if (!claim.claimed) {
    await answerCallback(
      query.id,
      claim.reason === 'in_progress'
        ? 'Request already in progress.'
        : 'Already processed.',
    );
    return;
  }

  let answered = false;
  const answerOnce = async (text, showAlert = false) => {
    if (answered) {
      return;
    }
    answered = true;
    await answerCallback(query.id, text, showAlert);
  };

  try {
    const approval = parseApprovalCallbackData(query.data);
    const uiAction = approval ? null : parseUiCallbackData(query.data);

    if (!approval && !uiAction) {
      const msg =
        typeof query.data === 'string' && query.data.startsWith('ap:')
          ? 'Invalid approval payload.'
          : 'Unsupported or invalid callback action.';
      await answerOnce(msg, true);
      await completeUpdateClaim(updateId, claim.claimToken, 'invalid_callback');
      return;
    }

    const paired = await getPairedRecord(userId);

    if (uiAction?.action === 'help') {
      await reply(chat.id, formatHelpText());
      await answerOnce('Showing commands.');
      await completeUpdateClaim(updateId, claim.claimToken, 'ui:help');
      await maybeRunRetentionCleanup();
      return;
    }

    if (uiAction?.action === 'pair_help') {
      await reply(
        chat.id,
        formatWelcomeText(Boolean(paired), paired?.selectedWorkspaceId),
      );
      await answerOnce('Showing setup guide.');
      await completeUpdateClaim(updateId, claim.claimToken, 'ui:pair_help');
      await maybeRunRetentionCleanup();
      return;
    }

    if (!paired || paired.chatId !== chat.id) {
      await answerOnce(
        'Unauthorized account. Pair via /pair <code> first.',
        true,
      );
      await completeUpdateClaim(updateId, claim.claimToken, 'unauthorized');
      return;
    }

    if (approval) {
      const res = await callUserGateway(
        paired,
        'POST',
        `/v1/approvals/${encodeURIComponent(approval.approvalId)}`,
        {
          idempotencyKey:
            updateId !== undefined ? `apr_${updateId}` : undefined,
          body: {
            telegramUserId: userId,
            chatId: chat.id,
            updateId,
            decision: approval.decision,
          },
        },
      );

      let label;
      if (res.ok) {
        label =
          approval.decision === 'allow_once' ? 'Allowed once' : 'Rejected';
        await answerOnce(label);
      } else if (res.status === 409) {
        label = `Failed: ${res.error || 'Already resolved'}`;
        await answerOnce(res.error || 'Approval already resolved.', true);
      } else {
        label = `Failed: ${res.error}`;
        await answerOnce(res.error || 'Approval failed.', true);
      }

      if (message?.message_id) {
        const baseText =
          typeof message.text === 'string' && message.text.trim()
            ? message.text.trim()
            : 'M31A Permission Request';
        try {
          await api.editMessageText({
            chat_id: chat.id,
            message_id: message.message_id,
            text: `${baseText}\n\nDecision: ${label}`.slice(0, 3900),
            reply_markup: { inline_keyboard: [] },
          });
        } catch {
          // Gateway notifier may have already edited the message.
        }
      }

      await completeUpdateClaim(
        updateId,
        claim.claimToken,
        `approval:${approval.decision}:${res.status}`,
      );
      await maybeRunRetentionCleanup();
      return;
    }

    let actionResult;
    let successToast = 'Done.';
    let failureFallback = 'Action failed.';

    switch (uiAction.action) {
      case 'st':
        actionResult = await runStatusAction({
          userId,
          chatId: chat.id,
          paired,
          targetTaskId: uiAction.target,
        });
        successToast = 'Status updated.';
        failureFallback = 'Task status unavailable.';
        break;

      case 'can':
        actionResult = await runCancelAction({
          userId,
          chatId: chat.id,
          updateId,
          paired,
          targetId: uiAction.target,
        });
        successToast = actionResult.alreadyTerminal
          ? 'Task already finished.'
          : 'Cancellation requested.';
        failureFallback = 'Cancel failed.';
        break;

      case 'out':
        actionResult = await runResultAction({
          userId,
          chatId: chat.id,
          paired,
          targetId: uiAction.target,
        });
        successToast = 'Full output sent.';
        failureFallback = 'Result unavailable.';
        break;

      case 'sum':
        actionResult = await runSummaryAction({
          userId,
          chatId: chat.id,
          paired,
          targetId: uiAction.target,
        });
        successToast = 'Summary sent.';
        failureFallback = 'Summary unavailable.';
        break;

      case 'status':
        actionResult = await runStatusAction({
          userId,
          chatId: chat.id,
          paired,
        });
        successToast = 'Gateway status updated.';
        failureFallback = 'Status unavailable.';
        break;

      case 'new':
        actionResult = await runNewSessionAction({
          userId,
          chatId: chat.id,
          updateId,
          paired,
        });
        successToast = 'Created fresh session.';
        failureFallback = 'Could not create session.';
        break;

      case 'sessions':
        actionResult = await runSessionsListAction({
          userId,
          chatId: chat.id,
          paired,
        });
        successToast = 'Sessions listed.';
        failureFallback = 'Could not list sessions.';
        break;

      case 'res':
        actionResult = await runResumeSessionAction({
          userId,
          chatId: chat.id,
          updateId,
          paired,
          sessionId: uiAction.target,
        });
        successToast = 'Session resumed.';
        failureFallback = 'Could not resume session.';
        break;

      case 'workspaces':
        actionResult = await runWorkspacesAction({
          userId,
          chatId: chat.id,
          paired,
        });
        successToast = 'Workspaces listed.';
        failureFallback = 'Could not list workspaces.';
        break;

      case 'ws':
        actionResult = await runSelectWorkspaceAction({
          userId,
          chatId: chat.id,
          paired,
          targetId: uiAction.target,
        });
        successToast = `Selected ${uiAction.target}.`;
        failureFallback = 'Could not select workspace.';
        break;

      default:
        await answerOnce('Unsupported callback action.', true);
        await completeUpdateClaim(updateId, claim.claimToken, 'unsupported_ui');
        return;
    }

    if (actionResult.ok) {
      await answerOnce(successToast);
    } else {
      await answerOnce(actionResult.error || failureFallback, true);
    }

    await completeUpdateClaim(
      updateId,
      claim.claimToken,
      `ui:${uiAction.action}:${actionResult.ok ? 'ok' : 'err'}`,
    );
    await maybeRunRetentionCleanup();
  } catch (err) {
    await failUpdateClaim(
      updateId,
      claim.claimToken,
      err instanceof Error ? err.message : String(err),
    ).catch(() => undefined);
    await answerOnce('Failed to process callback action.', true);
    throw err;
  }
}
