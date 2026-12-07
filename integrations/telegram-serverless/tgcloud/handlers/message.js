import { api, db } from 'sdk';
import { eq } from 'sdk/db';
import {
  formatHelpText,
  formatWelcomeText,
  formatWorkspaceList,
  parseTelegramCommand,
  splitTelegramMessage,
  truncateTelegramMessage,
} from '../lib/commands.js';
import { callGateway } from '../lib/gateway.js';
import { pairedUsers, processedUpdates, taskRefs } from '../schema.js';

async function reply(chatId, text) {
  const chunks = splitTelegramMessage(text);
  for (const chunk of chunks) {
    await api.sendMessage({
      chat_id: chatId,
      text: chunk,
    });
  }
}

async function isDuplicateUpdate(updateId) {
  if (typeof updateId !== 'number') {
    return false;
  }
  const existing = await db
    .select()
    .from(processedUpdates)
    .where(eq(processedUpdates.updateId, updateId))
    .get();
  return Boolean(existing);
}

async function markUpdateProcessed(updateId, telegramUserId, kind) {
  if (typeof updateId !== 'number') {
    return;
  }
  try {
    await db
      .insert(processedUpdates)
      .values({
        updateId,
        telegramUserId,
        kind,
        createdAt: Date.now(),
      })
      .run();
  } catch {
    // Ignore unique-key race if Telegram delivered two updates concurrently.
  }
}

async function getPairedRecord(telegramUserId) {
  return db
    .select()
    .from(pairedUsers)
    .where(eq(pairedUsers.telegramUserId, telegramUserId))
    .get();
}

async function callUserGateway(paired, method, path, options = {}) {
  return callGateway(method, path, {
    ...options,
    ...(paired?.gatewayUrl ? { gatewayUrl: paired.gatewayUrl } : {}),
    ...(paired?.gatewaySecret ? { gatewaySecret: paired.gatewaySecret } : {}),
  });
}

async function submitTaskFlow({ userId, chatId, updateId, paired, prompt }) {
  if (!paired.selectedWorkspaceId) {
    await reply(
      chatId,
      'No workspace selected. Run /workspaces to list authorized workspaces, then /use <workspace-id>.',
    );
    return;
  }

  const res = await callUserGateway(paired, 'POST', '/v1/tasks', {
    idempotencyKey: updateId !== undefined ? `tg_${updateId}` : undefined,
    body: {
      telegramUserId: userId,
      chatId,
      updateId,
      workspaceId: paired.selectedWorkspaceId,
      ...(paired.activeSessionId ? { sessionId: paired.activeSessionId } : {}),
      prompt,
    },
  });

  if (!res.ok) {
    await reply(chatId, `Failed to submit task: ${res.error}`);
    return;
  }

  const task = res.data?.task;
  const session = res.data?.session;
  const now = Date.now();

  if (session?.sessionId) {
    await db
      .update(pairedUsers)
      .set({
        activeSessionId: session.sessionId,
        updatedAt: now,
      })
      .where(eq(pairedUsers.telegramUserId, userId))
      .run();
  }

  if (task?.taskId) {
    try {
      await db
        .insert(taskRefs)
        .values({
          taskId: task.taskId,
          telegramUserId: userId,
          chatId,
          workspaceId: task.workspaceId,
          sessionId: task.sessionId,
          status: task.status,
          promptPreview: prompt.slice(0, 140),
          createdAt: now,
          updatedAt: now,
        })
        .run();
    } catch {
      // Ignore if idempotent replay returned the same taskId.
    }
  }

  await reply(
    chatId,
    [
      'Task accepted.',
      '',
      `Workspace: ${task?.workspaceId ?? paired.selectedWorkspaceId}`,
      `Task ID: ${task?.taskId ?? '(unknown)'}`,
      `Session: ${task?.sessionId ?? paired.activeSessionId ?? '(new)'}`,
      '',
      'M31A is starting the task.',
      'Use /status to inspect progress.',
      'Use /cancel to stop execution.',
    ].join('\n'),
  );
}

export default async function handleMessage(message, ctx) {
  if (!message || !message.chat || !message.from) {
    return;
  }

  const chatId = message.chat.id;
  const userId = message.from.id;
  const updateId = ctx?.update?.update_id;

  // Reject bots and non-private chats (groups/channels are excluded in this release).
  if (message.from.is_bot) {
    return;
  }
  if (message.chat.type !== 'private') {
    await reply(
      chatId,
      'M31A Remote Assistant only operates in private chats with an authorized developer.',
    );
    return;
  }

  if (await isDuplicateUpdate(updateId)) {
    return;
  }

  const parsed = parseTelegramCommand(message.text);
  if (parsed.type === 'empty') {
    await markUpdateProcessed(updateId, userId, 'empty');
    await reply(
      chatId,
      'Send a text prompt or command. Use /help to view supported commands.',
    );
    return;
  }

  const paired = await getPairedRecord(userId);

  if (parsed.type === 'text') {
    await markUpdateProcessed(updateId, userId, 'task_text');
    if (!paired) {
      await reply(
        chatId,
        'Your Telegram account is not paired. Run `m31a remote pair` on your workstation and send `/pair <code>`.',
      );
      return;
    }
    await submitTaskFlow({
      userId,
      chatId,
      updateId,
      paired,
      prompt: parsed.text,
    });
    return;
  }

  const { command, argsText, args } = parsed;
  await markUpdateProcessed(updateId, userId, command);

  switch (command) {
    case '/start': {
      await reply(
        chatId,
        formatWelcomeText(Boolean(paired), paired?.selectedWorkspaceId),
      );
      return;
    }

    case '/help': {
      await reply(chatId, formatHelpText());
      return;
    }

    case '/pair': {
      let gatewayUrlOverride;
      let gatewaySecretOverride;
      let code;
      if (args.length === 3 && args[0].startsWith('https://')) {
        gatewayUrlOverride = args[0];
        gatewaySecretOverride = args[1];
        code = args[2];
      } else {
        code = args[0];
      }
      if (!code) {
        await reply(
          chatId,
          'Usage: /pair <code> (or /pair <https://gateway-url> <secret> <code>)\nRun `m31a remote pair` on your workstation to generate a one-time pairing code.',
        );
        return;
      }
      const label = [message.from.first_name, message.from.last_name]
        .filter(Boolean)
        .join(' ')
        .slice(0, 120);

      const res = await callGateway('POST', '/v1/pair', {
        ...(gatewayUrlOverride ? { gatewayUrl: gatewayUrlOverride } : {}),
        ...(gatewaySecretOverride
          ? { gatewaySecret: gatewaySecretOverride }
          : {}),
        idempotencyKey: updateId !== undefined ? `pair_${updateId}` : undefined,
        body: {
          telegramUserId: userId,
          chatId,
          updateId,
          code,
          ...(label ? { label } : {}),
        },
      });

      if (!res.ok) {
        await reply(chatId, `Pairing failed: ${res.error}`);
        return;
      }

      const now = Date.now();
      await db
        .insert(pairedUsers)
        .values({
          telegramUserId: userId,
          chatId,
          gatewayUrl: gatewayUrlOverride ?? paired?.gatewayUrl ?? null,
          gatewaySecret: gatewaySecretOverride ?? paired?.gatewaySecret ?? null,
          selectedWorkspaceId: paired?.selectedWorkspaceId ?? null,
          activeSessionId: paired?.activeSessionId ?? null,
          pairedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: pairedUsers.telegramUserId,
          set: {
            chatId,
            ...(gatewayUrlOverride ? { gatewayUrl: gatewayUrlOverride } : {}),
            ...(gatewaySecretOverride
              ? { gatewaySecret: gatewaySecretOverride }
              : {}),
            updatedAt: now,
          },
        })
        .run();

      await reply(
        chatId,
        [
          'Telegram account paired with M31A Remote Gateway.',
          '',
          `Authorized workspaces: ${res.data?.workspacesCount ?? 0}`,
          'Run /workspaces to view and select a workspace.',
        ].join('\n'),
      );
      return;
    }

    default:
      break;
  }

  // All remaining commands require a paired user.
  if (!paired) {
    await reply(
      chatId,
      'Unauthorized: your Telegram account is not paired.\nRun `m31a remote pair` locally and send `/pair <code>`.',
    );
    return;
  }

  switch (command) {
    case '/workspaces': {
      const res = await callUserGateway(
        paired,
        'GET',
        `/v1/workspaces?telegramUserId=${encodeURIComponent(String(userId))}`,
      );
      if (!res.ok) {
        await reply(chatId, `Failed to list workspaces: ${res.error}`);
        return;
      }
      await reply(
        chatId,
        formatWorkspaceList(res.data?.workspaces, paired.selectedWorkspaceId),
      );
      return;
    }

    case '/use': {
      const targetId = args[0];
      if (!targetId) {
        await reply(chatId, 'Usage: /use <workspace-id>');
        return;
      }
      if (
        targetId.includes('/') ||
        targetId.includes('\\') ||
        targetId.includes('..')
      ) {
        await reply(
          chatId,
          'Invalid workspace identifier. Run /workspaces to see authorized workspace IDs.',
        );
        return;
      }

      const res = await callUserGateway(
        paired,
        'GET',
        `/v1/workspaces?telegramUserId=${encodeURIComponent(String(userId))}`,
      );
      if (!res.ok) {
        await reply(chatId, `Failed to validate workspace: ${res.error}`);
        return;
      }
      const workspaces = Array.isArray(res.data?.workspaces)
        ? res.data.workspaces
        : [];
      const matched = workspaces.find(
        (ws) => ws.id.toLowerCase() === targetId.toLowerCase(),
      );
      if (!matched) {
        await reply(
          chatId,
          `Workspace "${targetId}" is not authorized. Run /workspaces to see available workspaces.`,
        );
        return;
      }

      const workspaceChanged =
        paired.selectedWorkspaceId?.toLowerCase() !== matched.id.toLowerCase();
      await db
        .update(pairedUsers)
        .set({
          selectedWorkspaceId: matched.id,
          ...(workspaceChanged ? { activeSessionId: null } : {}),
          updatedAt: Date.now(),
        })
        .where(eq(pairedUsers.telegramUserId, userId))
        .run();

      await reply(
        chatId,
        [
          `Selected workspace: ${matched.id} (${matched.name})`,
          `Path: ${matched.displayPath}`,
          '',
          workspaceChanged
            ? 'Send a prompt with /task <prompt>, or run /sessions to resume a previous conversation.'
            : 'Ready for tasks in this workspace.',
        ].join('\n'),
      );
      return;
    }

    case '/task': {
      if (!argsText) {
        await reply(chatId, 'Usage: /task <prompt>');
        return;
      }
      await submitTaskFlow({
        userId,
        chatId,
        updateId,
        paired,
        prompt: argsText,
      });
      return;
    }

    case '/new': {
      if (!paired.selectedWorkspaceId) {
        await reply(
          chatId,
          'Select a workspace first with /workspaces and /use <workspace-id>.',
        );
        return;
      }
      const res = await callUserGateway(paired, 'POST', '/v1/sessions', {
        idempotencyKey:
          updateId !== undefined ? `new_session_${updateId}` : undefined,
        body: {
          telegramUserId: userId,
          chatId,
          updateId,
          workspaceId: paired.selectedWorkspaceId,
        },
      });
      if (!res.ok) {
        await reply(chatId, `Failed to create session: ${res.error}`);
        return;
      }
      const session = res.data?.session;
      await db
        .update(pairedUsers)
        .set({
          activeSessionId: session.sessionId,
          updatedAt: Date.now(),
        })
        .where(eq(pairedUsers.telegramUserId, userId))
        .run();

      await reply(
        chatId,
        [
          'Created fresh M31A session.',
          '',
          `Workspace: ${session.workspaceId}`,
          `Session: ${session.sessionId}`,
          '',
          'Send /task <prompt> or a text message to start working.',
        ].join('\n'),
      );
      return;
    }

    case '/sessions': {
      const wsParam = paired.selectedWorkspaceId
        ? `&workspaceId=${encodeURIComponent(paired.selectedWorkspaceId)}`
        : '';
      const res = await callUserGateway(
        paired,
        'GET',
        `/v1/sessions?telegramUserId=${encodeURIComponent(String(userId))}${wsParam}`,
      );
      if (!res.ok) {
        await reply(chatId, `Failed to list sessions: ${res.error}`);
        return;
      }
      const sessions = Array.isArray(res.data?.sessions)
        ? res.data.sessions
        : [];
      if (sessions.length === 0) {
        await reply(
          chatId,
          'No saved remote sessions found. Run /new or submit a task with /task <prompt>.',
        );
        return;
      }
      const lines = ['Remote M31A sessions:', ''];
      sessions.slice(0, 12).forEach((s, idx) => {
        const activeMark =
          paired.activeSessionId === s.sessionId ? ' (active)' : '';
        const title = s.title ? ` — ${s.title}` : '';
        lines.push(`${idx + 1}. ${s.sessionId}${activeMark}`);
        lines.push(`   Workspace: ${s.workspaceId}${title}`);
      });
      lines.push('', 'Resume a session using:', '/resume <session-id>');
      await reply(chatId, lines.join('\n'));
      return;
    }

    case '/resume': {
      const targetSessionId = args[0];
      if (!targetSessionId) {
        await reply(chatId, 'Usage: /resume <session-id>');
        return;
      }
      const res = await callUserGateway(
        paired,
        'POST',
        `/v1/sessions/${encodeURIComponent(targetSessionId)}/resume`,
        {
          body: {
            telegramUserId: userId,
            chatId,
            ...(paired.selectedWorkspaceId
              ? { workspaceId: paired.selectedWorkspaceId }
              : {}),
          },
        },
      );
      if (!res.ok) {
        await reply(chatId, `Failed to resume session: ${res.error}`);
        return;
      }
      const session = res.data?.session;
      await db
        .update(pairedUsers)
        .set({
          activeSessionId: session.sessionId,
          selectedWorkspaceId: session.workspaceId,
          updatedAt: Date.now(),
        })
        .where(eq(pairedUsers.telegramUserId, userId))
        .run();

      await reply(
        chatId,
        [
          'Session restored.',
          '',
          `Workspace: ${session.workspaceId}`,
          `Session: ${session.sessionId}`,
          '',
          'Subsequent prompts will continue in this M31A conversation.',
        ].join('\n'),
      );
      return;
    }

    case '/status': {
      const targetTaskId = args[0];
      if (targetTaskId) {
        const res = await callUserGateway(
          paired,
          'GET',
          `/v1/tasks/${encodeURIComponent(targetTaskId)}?telegramUserId=${encodeURIComponent(String(userId))}`,
        );
        if (!res.ok) {
          await reply(chatId, `Status lookup failed: ${res.error}`);
          return;
        }
        const task = res.data?.task;
        await reply(
          chatId,
          [
            `Task Status`,
            '',
            `Task ID: ${task.taskId}`,
            `Workspace: ${task.workspaceId}`,
            `Session: ${task.sessionId}`,
            `Status: ${task.status}`,
            ...(task.lastActivity ? [`Activity: ${task.lastActivity}`] : []),
            ...(task.error ? [`Error: ${task.error}`] : []),
          ].join('\n'),
        );
        return;
      }

      const res = await callUserGateway(
        paired,
        'GET',
        `/v1/tasks?telegramUserId=${encodeURIComponent(String(userId))}&limit=3`,
      );
      if (!res.ok) {
        await reply(chatId, `Gateway status unavailable: ${res.error}`);
        return;
      }
      const gw = res.data?.gateway;
      const tasks = Array.isArray(res.data?.tasks) ? res.data.tasks : [];
      const lines = [
        'M31A Gateway Status',
        '',
        `ACP Runtime: ${gw?.acpConnected ? 'connected' : 'standby'}`,
        `Active tasks: ${gw?.activeTasks ?? 0} (queued: ${gw?.queuedTasks ?? 0})`,
        `Selected workspace: ${paired.selectedWorkspaceId ?? '(none)'}`,
        `Active session: ${paired.activeSessionId ?? '(none)'}`,
      ];
      if (tasks.length > 0) {
        lines.push('', 'Recent tasks:');
        for (const t of tasks) {
          lines.push(
            `- ${t.taskId} [${t.status}] (${t.workspaceId})${t.lastActivity ? `: ${t.lastActivity}` : ''}`,
          );
        }
      }
      await reply(chatId, lines.join('\n'));
      return;
    }

    case '/summary': {
      const targetId = args[0] || 'latest';
      const res = await callUserGateway(
        paired,
        'GET',
        `/v1/tasks/${encodeURIComponent(targetId)}/summary?telegramUserId=${encodeURIComponent(String(userId))}`,
      );
      if (!res.ok) {
        await reply(chatId, `Failed to retrieve summary: ${res.error}`);
        return;
      }
      await reply(
        chatId,
        truncateTelegramMessage(
          [
            `Task Summary (${res.data?.taskId})`,
            `Workspace: ${res.data?.workspaceId}`,
            `Status: ${res.data?.status}`,
            '',
            res.data?.summary || 'No summary available.',
          ].join('\n'),
        ),
      );
      return;
    }

    case '/result': {
      const targetId = args[0] || 'latest';
      const res = await callUserGateway(
        paired,
        'GET',
        `/v1/tasks/${encodeURIComponent(targetId)}/result?telegramUserId=${encodeURIComponent(String(userId))}`,
      );
      if (!res.ok) {
        await reply(chatId, `Failed to retrieve result: ${res.error}`);
        return;
      }
      const header = [
        `Task Result (${res.data?.taskId})`,
        `Workspace: ${res.data?.workspaceId}`,
        `Session: ${res.data?.sessionId}`,
        `Status: ${res.data?.status}`,
        '',
      ].join('\n');
      const body =
        res.data?.finalResponse ||
        res.data?.summary ||
        (res.data?.error
          ? `Error: ${res.data.error}`
          : 'No output recorded yet.');
      await reply(chatId, `${header}${body}`);
      return;
    }

    case '/cancel': {
      const targetId = args[0] || 'active';
      const res = await callUserGateway(
        paired,
        'POST',
        `/v1/tasks/${encodeURIComponent(targetId)}/cancel`,
        {
          body: {
            telegramUserId: userId,
            chatId,
            updateId,
          },
        },
      );
      if (!res.ok) {
        await reply(chatId, `Cancel failed: ${res.error}`);
        return;
      }
      await reply(chatId, res.data?.message || 'Task cancellation requested.');
      return;
    }

    case '/disconnect': {
      const res = await callUserGateway(paired, 'POST', '/v1/disconnect', {
        body: {
          telegramUserId: userId,
          chatId,
          updateId,
        },
      });
      await db
        .delete(pairedUsers)
        .where(eq(pairedUsers.telegramUserId, userId))
        .run();
      await db
        .delete(taskRefs)
        .where(eq(taskRefs.telegramUserId, userId))
        .run();

      if (!res.ok) {
        await reply(
          chatId,
          `Cleared local Telegram pairing, but gateway revocation returned: ${res.error}. You can also run \`m31a remote pair --revoke\` locally.`,
        );
        return;
      }
      await reply(
        chatId,
        'Disconnected. Your Telegram pairing has been revoked on both Telegram and the M31A Remote Gateway.',
      );
      return;
    }

    default: {
      await reply(
        chatId,
        `Unknown command "${command}". Send /help to list supported commands.`,
      );
      return;
    }
  }
}
