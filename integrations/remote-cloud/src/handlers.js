import {
  parseApprovalCallbackData,
  parseCloudPairInput,
  parseTelegramCommand,
  parseUiCallbackData,
  splitTelegramMessage,
} from './commands.js';
import {
  escapeHtml,
  formatHelpMessage,
  formatNotPairedMessage,
  formatPairGuideMessage,
  formatPairSuccessMessage,
  formatResultMessage,
  formatSessionsMessage,
  formatSingleTaskStatusMessage,
  formatStatusMessage,
  formatSummaryMessage,
  formatTaskAcceptedMessage,
  formatWelcomeMessage,
  formatWorkspacesMessage,
} from './formatters.js';

export function createCloudHandlers({
  store,
  telegramApi,
  dispatchToGateway,
  logger = () => {},
}) {
  async function sendPayload(chatId, payload) {
    const resp = await telegramApi.sendMessage({
      chat_id: chatId,
      text: payload.text,
      ...(payload.parseMode ? { parse_mode: payload.parseMode } : {}),
      ...(payload.replyMarkup ? { reply_markup: payload.replyMarkup } : {}),
    });
    if (resp && resp.ok === false) {
      logger(
        `sendMessage failed (${resp.error_code ?? 'unknown'}): ${resp.description ?? 'unknown error'}`,
      );
    }
    return resp;
  }

  async function replyPlain(chatId, text, replyMarkup) {
    const chunks = splitTelegramMessage(text);
    for (let i = 0; i < chunks.length; i += 1) {
      const isLast = i === chunks.length - 1;
      await sendPayload(chatId, {
        text: chunks[i],
        ...(isLast && replyMarkup ? { replyMarkup } : {}),
      });
    }
  }

  async function replyFormatted(chatId, spec) {
    if (Array.isArray(spec)) {
      for (const item of spec) {
        await sendPayload(chatId, item);
      }
      return;
    }
    await sendPayload(chatId, spec);
  }

  async function answerCallback(callbackQueryId, text, showAlert = false) {
    try {
      await telegramApi.answerCallbackQuery({
        callback_query_id: callbackQueryId,
        text,
        show_alert: showAlert,
      });
    } catch {
      // Non-fatal if Telegram already timed out the callback query.
    }
  }

  async function performPair({
    userId,
    chatId,
    updateId,
    senderLabel,
    argsText,
  }) {
    const parsedPair = parseCloudPairInput(argsText);
    if (!parsedPair) {
      await replyFormatted(chatId, formatPairGuideMessage());
      return;
    }

    const res = await dispatchToGateway(
      parsedPair.gatewayId,
      'POST',
      '/v1/pair',
      {
        idempotencyKey: updateId !== undefined ? `tg_${updateId}` : undefined,
        body: {
          telegramUserId: userId,
          chatId,
          updateId,
          code: parsedPair.code,
          ...(senderLabel ? { label: senderLabel } : {}),
        },
      },
    );

    if (!res.ok) {
      await replyPlain(chatId, `Pairing failed: ${res.error}`);
      return;
    }

    const wsRes = await dispatchToGateway(
      parsedPair.gatewayId,
      'GET',
      `/v1/workspaces?telegramUserId=${userId}`,
    );
    const workspaces = wsRes.ok ? (wsRes.data?.workspaces ?? []) : [];
    const selectedWorkspaceId =
      Array.isArray(workspaces) && workspaces.length === 1
        ? workspaces[0].id
        : null;

    const now = Date.now();
    store.upsertPairedUser({
      telegramUserId: userId,
      chatId,
      gatewayId: parsedPair.gatewayId,
      selectedWorkspaceId,
      activeSessionId: null,
      pairedAt: now,
      updatedAt: now,
    });

    await replyFormatted(
      chatId,
      formatPairSuccessMessage({
        gatewayId: parsedPair.gatewayId,
        selectedWorkspaceId,
        workspaces,
      }),
    );
  }

  async function showWorkspaces({ userId, chatId, paired }) {
    const res = await dispatchToGateway(
      paired.gatewayId,
      'GET',
      `/v1/workspaces?telegramUserId=${userId}`,
    );
    if (!res.ok) {
      await replyPlain(chatId, `Unable to fetch workspaces: ${res.error}`);
      return;
    }
    await replyFormatted(
      chatId,
      formatWorkspacesMessage(
        res.data?.workspaces ?? [],
        paired.selectedWorkspaceId,
      ),
    );
  }

  async function selectWorkspace({ userId, chatId, paired, target }) {
    if (!target) {
      await replyPlain(
        chatId,
        'Usage: /use <workspace-id>\nRun /workspaces to see available workspaces.',
      );
      return false;
    }
    const res = await dispatchToGateway(
      paired.gatewayId,
      'GET',
      `/v1/workspaces?telegramUserId=${userId}`,
    );
    if (!res.ok) {
      await replyPlain(chatId, `Unable to validate workspace: ${res.error}`);
      return false;
    }
    const workspaces = res.data?.workspaces ?? [];
    const matched = workspaces.find(
      (ws) => ws.id.toLowerCase() === target.toLowerCase(),
    );
    if (!matched) {
      await replyPlain(
        chatId,
        `Workspace "${target}" is not registered on your local M31A gateway.\nRun /workspaces to list authorized workspaces.`,
      );
      return false;
    }

    const shouldResetSession =
      paired.selectedWorkspaceId &&
      paired.selectedWorkspaceId.toLowerCase() !== matched.id.toLowerCase();

    store.upsertPairedUser({
      telegramUserId: userId,
      chatId,
      selectedWorkspaceId: matched.id,
      ...(shouldResetSession ? { activeSessionId: null } : {}),
      updatedAt: Date.now(),
    });

    await replyFormatted(chatId, {
      text: [
        `<b>✅ Active Workspace Updated</b>`,
        '',
        `<b>📁 Workspace:</b> <code>${escapeHtml(matched.id)}</code> (${escapeHtml(matched.name)})`,
        `<b>📂 Path:</b> <code>${escapeHtml(matched.displayPath)}</code>`,
        ...(shouldResetSession
          ? ['', '<i>Previous session cleared for workspace switch.</i>']
          : []),
      ].join('\n'),
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '✨ New Session', callback_data: 'ui:new' },
            { text: '📊 Status', callback_data: 'ui:status' },
          ],
          [{ text: '📁 All Workspaces', callback_data: 'ui:workspaces' }],
        ],
      },
    });
    return true;
  }

  async function createNewSession({ userId, chatId, updateId, paired, title }) {
    if (!paired.selectedWorkspaceId) {
      await replyPlain(
        chatId,
        'Select a workspace first with /workspaces and /use <workspace>.',
      );
      return;
    }
    const res = await dispatchToGateway(
      paired.gatewayId,
      'POST',
      '/v1/sessions',
      {
        idempotencyKey: updateId !== undefined ? `tg_${updateId}` : undefined,
        body: {
          telegramUserId: userId,
          chatId,
          updateId,
          workspaceId: paired.selectedWorkspaceId,
          ...(title ? { title } : {}),
        },
      },
    );
    if (!res.ok || !res.data?.session?.sessionId) {
      await replyPlain(
        chatId,
        `Failed to create session: ${res.error ?? 'Unknown error'}`,
      );
      return;
    }
    store.upsertPairedUser({
      telegramUserId: userId,
      chatId,
      activeSessionId: res.data.session.sessionId,
      updatedAt: Date.now(),
    });
    await replyFormatted(chatId, {
      text: [
        '<b>✨ Fresh M31A Session Started</b>',
        '',
        `<b>💬 Session:</b> <code>${escapeHtml(res.data.session.sessionId)}</code>`,
        `<b>📁 Workspace:</b> <code>${escapeHtml(paired.selectedWorkspaceId)}</code>`,
        '',
        '<i>Send any message now to start coding in this session.</i>',
      ].join('\n'),
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '📊 Status', callback_data: 'ui:status' },
            { text: '💬 All Sessions', callback_data: 'ui:sessions' },
          ],
        ],
      },
    });
  }

  async function showSessions({ userId, chatId, paired }) {
    const res = await dispatchToGateway(
      paired.gatewayId,
      'GET',
      `/v1/sessions?telegramUserId=${userId}`,
    );
    if (!res.ok) {
      await replyPlain(chatId, `Unable to fetch sessions: ${res.error}`);
      return;
    }
    await replyFormatted(
      chatId,
      formatSessionsMessage(res.data?.sessions ?? [], paired.activeSessionId),
    );
  }

  async function resumeSession({
    userId,
    chatId,
    updateId,
    paired,
    sessionId,
  }) {
    if (!sessionId) {
      await replyPlain(
        chatId,
        'Usage: /resume <session-id>\nRun /sessions to see session IDs.',
      );
      return;
    }
    const res = await dispatchToGateway(
      paired.gatewayId,
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/resume`,
      {
        body: {
          telegramUserId: userId,
          chatId,
          updateId,
          ...(paired.selectedWorkspaceId
            ? { workspaceId: paired.selectedWorkspaceId }
            : {}),
        },
      },
    );
    if (!res.ok || !res.data?.session) {
      await replyPlain(
        chatId,
        `Failed to resume session: ${res.error ?? 'Not found'}`,
      );
      return;
    }
    store.upsertPairedUser({
      telegramUserId: userId,
      chatId,
      activeSessionId: res.data.session.sessionId,
      selectedWorkspaceId: res.data.session.workspaceId,
      updatedAt: Date.now(),
    });
    await replyFormatted(chatId, {
      text: [
        '<b>▶️ Session Resumed</b>',
        '',
        `<b>💬 Session:</b> <code>${escapeHtml(res.data.session.sessionId)}</code>`,
        `<b>📁 Workspace:</b> <code>${escapeHtml(res.data.session.workspaceId)}</code>`,
        '',
        '<i>Your next messages will continue this conversation.</i>',
      ].join('\n'),
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '📊 Status', callback_data: 'ui:status' },
            { text: '📁 Workspaces', callback_data: 'ui:workspaces' },
          ],
        ],
      },
    });
  }

  async function showStatus({ userId, chatId, paired, taskId }) {
    if (taskId) {
      const taskRes = await dispatchToGateway(
        paired.gatewayId,
        'GET',
        `/v1/tasks/${encodeURIComponent(taskId)}?telegramUserId=${userId}`,
      );
      if (!taskRes.ok || !taskRes.data?.task) {
        await replyPlain(
          chatId,
          `Unable to fetch task ${taskId}: ${taskRes.error}`,
        );
        return;
      }
      await replyFormatted(
        chatId,
        formatSingleTaskStatusMessage(taskRes.data.task),
      );
      return;
    }

    const statusRes = await dispatchToGateway(
      paired.gatewayId,
      'GET',
      `/v1/tasks?telegramUserId=${userId}&limit=5`,
    );
    if (!statusRes.ok || !statusRes.data) {
      await replyPlain(chatId, `Gateway unavailable: ${statusRes.error}`);
      return;
    }
    await replyFormatted(
      chatId,
      formatStatusMessage({
        gatewayId: paired.gatewayId,
        gateway: statusRes.data.gateway,
        paired,
        tasks: statusRes.data.tasks ?? [],
      }),
    );
  }

  async function showSummary({ userId, chatId, paired, target = 'latest' }) {
    const res = await dispatchToGateway(
      paired.gatewayId,
      'GET',
      `/v1/tasks/${encodeURIComponent(target)}/summary?telegramUserId=${userId}`,
    );
    if (!res.ok) {
      await replyPlain(chatId, `Unable to retrieve summary: ${res.error}`);
      return;
    }
    await replyFormatted(chatId, formatSummaryMessage(res.data));
  }

  async function showResult({ userId, chatId, paired, target = 'latest' }) {
    const res = await dispatchToGateway(
      paired.gatewayId,
      'GET',
      `/v1/tasks/${encodeURIComponent(target)}/result?telegramUserId=${userId}`,
    );
    if (!res.ok) {
      await replyPlain(chatId, `Unable to retrieve result: ${res.error}`);
      return;
    }
    await replyFormatted(chatId, formatResultMessage(res.data));
  }

  async function cancelTask({
    userId,
    chatId,
    updateId,
    paired,
    target = 'active',
  }) {
    const res = await dispatchToGateway(
      paired.gatewayId,
      'POST',
      `/v1/tasks/${encodeURIComponent(target)}/cancel`,
      {
        idempotencyKey: updateId !== undefined ? `tg_${updateId}` : undefined,
        body: { telegramUserId: userId, chatId, updateId },
      },
    );
    if (!res.ok) {
      await replyPlain(chatId, `Cancel failed: ${res.error}`);
      return;
    }
    await replyFormatted(chatId, {
      text: `<b>🛑 ${escapeHtml(res.data?.message ?? 'Cancellation requested.')}</b>`,
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '📊 Status', callback_data: 'ui:status' },
            { text: '💬 Sessions', callback_data: 'ui:sessions' },
          ],
        ],
      },
    });
  }

  async function submitTaskFlow({ userId, chatId, updateId, paired, prompt }) {
    if (!paired.selectedWorkspaceId) {
      await replyPlain(
        chatId,
        'No workspace selected. Run /workspaces to list authorized workspaces, then /use <workspace-id>.',
        {
          inline_keyboard: [
            [{ text: '📁 Workspaces', callback_data: 'ui:workspaces' }],
          ],
        },
      );
      return;
    }

    const res = await dispatchToGateway(paired.gatewayId, 'POST', '/v1/tasks', {
      idempotencyKey: updateId !== undefined ? `tg_${updateId}` : undefined,
      body: {
        telegramUserId: userId,
        chatId,
        updateId,
        workspaceId: paired.selectedWorkspaceId,
        ...(paired.activeSessionId
          ? { sessionId: paired.activeSessionId }
          : {}),
        prompt,
      },
    });

    if (!res.ok) {
      await replyPlain(chatId, `Failed to submit task: ${res.error}`);
      return;
    }

    const task = res.data?.task;
    const session = res.data?.session;
    const now = Date.now();

    if (session?.sessionId) {
      store.upsertPairedUser({
        telegramUserId: userId,
        chatId,
        activeSessionId: session.sessionId,
        updatedAt: now,
      });
    }

    if (task?.taskId) {
      store.upsertTaskRef({
        taskId: task.taskId,
        telegramUserId: userId,
        chatId,
        gatewayId: paired.gatewayId,
        workspaceId: task.workspaceId,
        sessionId: task.sessionId,
        status: task.status,
        promptPreview: prompt.slice(0, 140),
        createdAt: now,
        updatedAt: now,
      });
    }

    await replyFormatted(chatId, formatTaskAcceptedMessage({ task, paired }));
  }

  async function disconnectUser({ userId, chatId, updateId, paired }) {
    const res = await dispatchToGateway(
      paired.gatewayId,
      'POST',
      '/v1/disconnect',
      {
        body: { telegramUserId: userId, chatId, updateId },
      },
    );
    store.deletePairedUser(userId);
    if (!res.ok) {
      await replyPlain(
        chatId,
        `Cleared local Telegram pairing, but gateway revocation returned: ${res.error}. You can also run \`m31a remote pair --revoke\` locally.`,
      );
      return;
    }
    await replyFormatted(chatId, {
      text: [
        '<b>🔌 Disconnected</b>',
        '',
        'Your Telegram pairing has been revoked on both this relay and your workstation.',
      ].join('\n'),
      parseMode: 'HTML',
      replyMarkup: {
        inline_keyboard: [
          [{ text: '🔗 Reconnect Guide', callback_data: 'ui:pair_help' }],
        ],
      },
    });
  }

  async function handleMessage(message, update) {
    if (!message || !message.chat || !message.from || message.from.is_bot) {
      return;
    }

    const chatId = message.chat.id;
    const userId = message.from.id;
    const updateId = update?.update_id;

    if (message.chat.type !== 'private') {
      await replyPlain(
        chatId,
        'M31A Remote Assistant operates only in private direct chats for security.',
      );
      return;
    }

    if (store.isDuplicateUpdate(updateId)) {
      return;
    }
    store.markUpdateProcessed(updateId, userId, 'message');

    const parsed = parseTelegramCommand(message.text);
    if (parsed.type === 'empty') {
      await replyPlain(
        chatId,
        'Send a text prompt or /help for available commands.',
        {
          inline_keyboard: [
            [{ text: '📖 View Commands', callback_data: 'ui:help' }],
          ],
        },
      );
      return;
    }

    const paired = store.getPairedUser(userId);
    const senderLabel = message.from.username
      ? `@${message.from.username}`
      : message.from.first_name || undefined;

    if (parsed.type === 'command') {
      switch (parsed.command) {
        case '/start': {
          if (parsed.argsText) {
            await performPair({
              userId,
              chatId,
              updateId,
              senderLabel,
              argsText: parsed.argsText,
            });
            return;
          }
          await replyFormatted(
            chatId,
            formatWelcomeMessage({
              isPaired: Boolean(paired),
              selectedWorkspaceId: paired?.selectedWorkspaceId,
              gatewayId: paired?.gatewayId,
              activeSessionId: paired?.activeSessionId,
              firstName: message.from.first_name,
            }),
          );
          return;
        }
        case '/help': {
          await replyFormatted(
            chatId,
            formatHelpMessage({ isPaired: Boolean(paired) }),
          );
          return;
        }
        case '/pair': {
          await performPair({
            userId,
            chatId,
            updateId,
            senderLabel,
            argsText: parsed.argsText,
          });
          return;
        }
        default:
          break;
      }
    }

    if (!paired || paired.chatId !== chatId || !paired.gatewayId) {
      await replyFormatted(chatId, formatNotPairedMessage());
      return;
    }

    if (parsed.type === 'text') {
      await submitTaskFlow({
        userId,
        chatId,
        updateId,
        paired,
        prompt: parsed.text,
      });
      return;
    }

    switch (parsed.command) {
      case '/disconnect':
        return disconnectUser({ userId, chatId, updateId, paired });
      case '/workspaces':
        return showWorkspaces({ userId, chatId, paired });
      case '/use':
        return selectWorkspace({
          userId,
          chatId,
          paired,
          target: parsed.args[0],
        });
      case '/new':
        return createNewSession({
          userId,
          chatId,
          updateId,
          paired,
          title: parsed.argsText,
        });
      case '/sessions':
        return showSessions({ userId, chatId, paired });
      case '/resume':
        return resumeSession({
          userId,
          chatId,
          updateId,
          paired,
          sessionId: parsed.args[0],
        });
      case '/task':
        if (!parsed.argsText) {
          await replyPlain(chatId, 'Usage: /task <prompt>');
          return;
        }
        return submitTaskFlow({
          userId,
          chatId,
          updateId,
          paired,
          prompt: parsed.argsText,
        });
      case '/status':
        return showStatus({ userId, chatId, paired, taskId: parsed.args[0] });
      case '/summary':
        return showSummary({
          userId,
          chatId,
          paired,
          target: parsed.args[0] || 'latest',
        });
      case '/result':
        return showResult({
          userId,
          chatId,
          paired,
          target: parsed.args[0] || 'latest',
        });
      case '/cancel':
        return cancelTask({
          userId,
          chatId,
          updateId,
          paired,
          target: parsed.args[0] || 'active',
        });
      default:
        await replyFormatted(chatId, {
          text: `❓ Unknown command <code>${escapeHtml(parsed.command)}</code>.\nTap below or send /help to view supported commands.`,
          parseMode: 'HTML',
          replyMarkup: {
            inline_keyboard: [
              [{ text: '📖 View Commands', callback_data: 'ui:help' }],
            ],
          },
        });
    }
  }

  async function handleUiCallback({
    query,
    userId,
    chat,
    updateId,
    paired,
    uiAction,
  }) {
    if (uiAction.action === 'help') {
      await answerCallback(query.id, 'Showing commands');
      await replyFormatted(
        chat.id,
        formatHelpMessage({ isPaired: Boolean(paired) }),
      );
      return;
    }
    if (uiAction.action === 'pair_help') {
      await answerCallback(query.id, 'Showing pairing steps');
      await replyFormatted(chat.id, formatPairGuideMessage());
      return;
    }

    if (!paired || paired.chatId !== chat.id || !paired.gatewayId) {
      await answerCallback(query.id, 'Pair your workstation first.', true);
      await replyFormatted(chat.id, formatNotPairedMessage());
      return;
    }

    switch (uiAction.action) {
      case 'workspaces':
        await answerCallback(query.id, 'Loading workspaces...');
        return showWorkspaces({ userId, chatId: chat.id, paired });
      case 'status':
        await answerCallback(query.id, 'Checking gateway status...');
        return showStatus({ userId, chatId: chat.id, paired });
      case 'sessions':
        await answerCallback(query.id, 'Loading sessions...');
        return showSessions({ userId, chatId: chat.id, paired });
      case 'new':
        await answerCallback(query.id, 'Creating new session...');
        return createNewSession({
          userId,
          chatId: chat.id,
          updateId,
          paired,
        });
      case 'ws':
        await answerCallback(query.id, `Selecting ${uiAction.target}...`);
        return selectWorkspace({
          userId,
          chatId: chat.id,
          paired,
          target: uiAction.target,
        });
      case 'res':
        await answerCallback(query.id, 'Resuming session...');
        return resumeSession({
          userId,
          chatId: chat.id,
          updateId,
          paired,
          sessionId: uiAction.target,
        });
      case 'st':
        await answerCallback(query.id, 'Fetching task status...');
        return showStatus({
          userId,
          chatId: chat.id,
          paired,
          taskId: uiAction.target,
        });
      case 'can':
        await answerCallback(query.id, 'Cancelling task...');
        return cancelTask({
          userId,
          chatId: chat.id,
          updateId,
          paired,
          target: uiAction.target,
        });
      case 'sum':
        await answerCallback(query.id, 'Loading summary...');
        return showSummary({
          userId,
          chatId: chat.id,
          paired,
          target: uiAction.target,
        });
      case 'out':
        await answerCallback(query.id, 'Loading full output...');
        return showResult({
          userId,
          chatId: chat.id,
          paired,
          target: uiAction.target,
        });
      default:
        await answerCallback(query.id, 'Unsupported action.', true);
    }
  }

  async function handleCallbackQuery(query, update) {
    if (!query || !query.from || query.from.is_bot) {
      return;
    }

    const userId = query.from.id;
    const chat = query.message?.chat;
    const messageId = query.message?.message_id;
    const updateId = update?.update_id;

    if (!chat || chat.type !== 'private') {
      await answerCallback(
        query.id,
        'Actions are only valid in private chats.',
        true,
      );
      return;
    }

    if (store.isDuplicateUpdate(updateId)) {
      await answerCallback(query.id, 'Already processed.');
      return;
    }
    store.markUpdateProcessed(updateId, userId, 'callback_query');

    const paired = store.getPairedUser(userId);
    const uiAction = parseUiCallbackData(query.data);
    if (uiAction) {
      await handleUiCallback({
        query,
        userId,
        chat,
        updateId,
        paired,
        uiAction,
      });
      return;
    }

    if (!paired || paired.chatId !== chat.id || !paired.gatewayId) {
      await answerCallback(
        query.id,
        'Unauthorized account. Pair via /pair <gatewayId>.<code> first.',
        true,
      );
      return;
    }

    const parsed = parseApprovalCallbackData(query.data);
    if (!parsed) {
      await answerCallback(query.id, 'Invalid action payload.', true);
      return;
    }

    const res = await dispatchToGateway(
      paired.gatewayId,
      'POST',
      `/v1/approvals/${encodeURIComponent(parsed.approvalId)}`,
      {
        idempotencyKey: updateId !== undefined ? `tg_${updateId}` : undefined,
        body: {
          telegramUserId: userId,
          chatId: chat.id,
          updateId,
          decision: parsed.decision,
        },
      },
    );

    if (!res.ok) {
      await answerCallback(query.id, res.error || 'Approval failed.', true);
      if (messageId) {
        try {
          await telegramApi.editMessageText({
            chat_id: chat.id,
            message_id: messageId,
            text: `<b>🔐 Permission Request</b> (<code>${escapeHtml(parsed.approvalId)}</code>)\n\n❌ Failed: ${escapeHtml(res.error)}`,
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [] },
          });
        } catch {
          // Ignore edit failure
        }
      }
      return;
    }

    const decisionLabel =
      parsed.decision === 'allow_once' ? '✅ Allowed once' : '🛑 Rejected';
    await answerCallback(query.id, `Decision recorded: ${decisionLabel}`);

    if (messageId) {
      const priorText =
        typeof query.message?.text === 'string' && query.message.text.trim()
          ? query.message.text.trim()
          : `M31A Permission Request (${parsed.approvalId})`;
      try {
        await telegramApi.editMessageText({
          chat_id: chat.id,
          message_id: messageId,
          text: `${escapeHtml(priorText)}\n\n<b>Decision:</b> ${escapeHtml(decisionLabel)}`,
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [] },
        });
      } catch {
        // Gateway notifier also updates this message cleanly
      }
    }
  }

  async function processUpdate(update) {
    if (!update || typeof update !== 'object') {
      return;
    }
    if (update.message) {
      await handleMessage(update.message, update);
    } else if (update.callback_query) {
      await handleCallbackQuery(update.callback_query, update);
    }
  }

  return {
    handleMessage,
    handleCallbackQuery,
    processUpdate,
  };
}
