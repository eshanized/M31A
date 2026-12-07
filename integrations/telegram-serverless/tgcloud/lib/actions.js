import { api, db } from 'sdk';
import { and, eq } from 'sdk/db';
import {
  formatWorkspaceList,
  splitTelegramMessage,
  truncateTelegramMessage,
} from './commands.js';
import { callGateway } from './gateway.js';
import {
  TERMINAL_TASK_REF_RETENTION_MS,
  TERMINAL_TASK_STATUS_SET,
} from './updates.js';
import { pairedUsers, taskRefs } from '../schema.js';

export async function reply(chatId, text) {
  const chunks = splitTelegramMessage(text);
  for (const chunk of chunks) {
    await api.sendMessage({
      chat_id: chatId,
      text: chunk,
    });
  }
}

export async function getPairedRecord(telegramUserId) {
  return db
    .select()
    .from(pairedUsers)
    .where(eq(pairedUsers.telegramUserId, telegramUserId))
    .get();
}

export async function callUserGateway(paired, method, path, options = {}) {
  return callGateway(method, path, {
    ...options,
    ...(paired?.gatewayUrl ? { gatewayUrl: paired.gatewayUrl } : {}),
    ...(paired?.gatewaySecret ? { gatewaySecret: paired.gatewaySecret } : {}),
  });
}

function taskExpiresAt(status, now) {
  return TERMINAL_TASK_STATUS_SET.has(status)
    ? now + TERMINAL_TASK_REF_RETENTION_MS
    : 0;
}

export async function syncTaskRefStatus(task, userId, now = Date.now()) {
  if (!task?.taskId || typeof userId !== 'number' || !task.status) {
    return;
  }
  try {
    await db
      .update(taskRefs)
      .set({
        status: task.status,
        updatedAt: now,
        expiresAt: taskExpiresAt(task.status, now),
      })
      .where(
        and(
          eq(taskRefs.taskId, task.taskId),
          eq(taskRefs.telegramUserId, userId),
        ),
      )
      .run();
  } catch {
    // Task reference sync is best-effort; gateway state remains authoritative.
  }
}

export async function verifyTaskRefOwnership(taskId, userId, chatId) {
  if (!taskId || taskId === 'latest' || taskId === 'active') {
    return { allowed: true };
  }
  const ref = await db
    .select()
    .from(taskRefs)
    .where(eq(taskRefs.taskId, taskId))
    .get();
  if (ref && (ref.telegramUserId !== userId || ref.chatId !== chatId)) {
    return { allowed: false, ref };
  }
  return { allowed: true, ref: ref ?? null };
}

export async function submitTaskFlow({
  userId,
  chatId,
  updateId,
  paired,
  prompt,
}) {
  if (!paired.selectedWorkspaceId) {
    await reply(
      chatId,
      'No workspace selected. Run /workspaces to list authorized workspaces, then /use <workspace-id>.',
    );
    return { ok: false, reason: 'no_workspace' };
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
    return { ok: false, reason: res.error };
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
          expiresAt: taskExpiresAt(task.status, now),
        })
        .onConflictDoUpdate({
          target: taskRefs.taskId,
          set: {
            status: task.status,
            updatedAt: now,
            expiresAt: taskExpiresAt(task.status, now),
          },
        })
        .run();
    } catch {
      // Ignore if local reference write encounters transient contention.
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
  return { ok: true, task, session };
}

export async function runWorkspacesAction({ userId, chatId, paired }) {
  const res = await callUserGateway(
    paired,
    'GET',
    `/v1/workspaces?telegramUserId=${encodeURIComponent(String(userId))}`,
  );
  if (!res.ok) {
    await reply(chatId, `Failed to list workspaces: ${res.error}`);
    return { ok: false, error: res.error };
  }
  await reply(
    chatId,
    formatWorkspaceList(res.data?.workspaces, paired.selectedWorkspaceId),
  );
  return { ok: true };
}

export async function runSelectWorkspaceAction({
  userId,
  chatId,
  paired,
  targetId,
}) {
  if (!targetId) {
    await reply(chatId, 'Usage: /use <workspace-id>');
    return { ok: false, error: 'Missing workspace identifier.' };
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
    return { ok: false, error: 'Invalid workspace identifier.' };
  }

  const res = await callUserGateway(
    paired,
    'GET',
    `/v1/workspaces?telegramUserId=${encodeURIComponent(String(userId))}`,
  );
  if (!res.ok) {
    await reply(chatId, `Failed to validate workspace: ${res.error}`);
    return { ok: false, error: res.error };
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
    return { ok: false, error: `Workspace "${targetId}" is not authorized.` };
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
  return { ok: true, workspace: matched };
}

export async function runNewSessionAction({
  userId,
  chatId,
  updateId,
  paired,
}) {
  if (!paired.selectedWorkspaceId) {
    await reply(
      chatId,
      'Select a workspace first with /workspaces and /use <workspace-id>.',
    );
    return { ok: false, error: 'No workspace selected.' };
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
    return { ok: false, error: res.error };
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
  return { ok: true, session };
}

export async function runSessionsListAction({ userId, chatId, paired }) {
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
    return { ok: false, error: res.error };
  }
  const sessions = Array.isArray(res.data?.sessions) ? res.data.sessions : [];
  if (sessions.length === 0) {
    await reply(
      chatId,
      'No saved remote sessions found. Run /new or submit a task with /task <prompt>.',
    );
    return { ok: true, sessions: [] };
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
  return { ok: true, sessions };
}

export async function runResumeSessionAction({
  userId,
  chatId,
  updateId,
  paired,
  sessionId,
}) {
  if (!sessionId) {
    await reply(chatId, 'Usage: /resume <session-id>');
    return { ok: false, error: 'Missing session ID.' };
  }
  const res = await callUserGateway(
    paired,
    'POST',
    `/v1/sessions/${encodeURIComponent(sessionId)}/resume`,
    {
      idempotencyKey: updateId !== undefined ? `resume_${updateId}` : undefined,
      body: {
        telegramUserId: userId,
        chatId,
        ...(updateId !== undefined ? { updateId } : {}),
        ...(paired.selectedWorkspaceId
          ? { workspaceId: paired.selectedWorkspaceId }
          : {}),
      },
    },
  );
  if (!res.ok) {
    await reply(chatId, `Failed to resume session: ${res.error}`);
    return { ok: false, error: res.error };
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
  return { ok: true, session };
}

export async function runStatusAction({
  userId,
  chatId,
  paired,
  targetTaskId,
}) {
  if (targetTaskId) {
    const check = await verifyTaskRefOwnership(targetTaskId, userId, chatId);
    if (!check.allowed) {
      return { ok: false, status: 403, error: 'Unauthorized access to task.' };
    }
    const res = await callUserGateway(
      paired,
      'GET',
      `/v1/tasks/${encodeURIComponent(targetTaskId)}?telegramUserId=${encodeURIComponent(String(userId))}`,
    );
    if (!res.ok) {
      await reply(chatId, `Status lookup failed: ${res.error}`);
      return { ok: false, status: res.status, error: res.error };
    }
    const task = res.data?.task;
    await syncTaskRefStatus(task, userId);
    await reply(
      chatId,
      [
        'Task Status',
        '',
        `Task ID: ${task.taskId}`,
        `Workspace: ${task.workspaceId}`,
        `Session: ${task.sessionId}`,
        `Status: ${task.status}`,
        ...(task.lastActivity ? [`Activity: ${task.lastActivity}`] : []),
        ...(task.error ? [`Error: ${task.error}`] : []),
      ].join('\n'),
    );
    return { ok: true, task };
  }

  const res = await callUserGateway(
    paired,
    'GET',
    `/v1/tasks?telegramUserId=${encodeURIComponent(String(userId))}&limit=3`,
  );
  if (!res.ok) {
    await reply(chatId, `Gateway status unavailable: ${res.error}`);
    return { ok: false, status: res.status, error: res.error };
  }
  const gw = res.data?.gateway;
  const tasks = Array.isArray(res.data?.tasks) ? res.data.tasks : [];
  for (const t of tasks) {
    await syncTaskRefStatus(t, userId);
  }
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
  return { ok: true };
}

export async function runSummaryAction({
  userId,
  chatId,
  paired,
  targetId = 'latest',
}) {
  const check = await verifyTaskRefOwnership(targetId, userId, chatId);
  if (!check.allowed) {
    return { ok: false, status: 403, error: 'Unauthorized access to task.' };
  }
  const res = await callUserGateway(
    paired,
    'GET',
    `/v1/tasks/${encodeURIComponent(targetId)}/summary?telegramUserId=${encodeURIComponent(String(userId))}`,
  );
  if (!res.ok) {
    await reply(chatId, `Failed to retrieve summary: ${res.error}`);
    return { ok: false, status: res.status, error: res.error };
  }
  await syncTaskRefStatus(res.data, userId);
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
  return { ok: true, data: res.data };
}

export async function runResultAction({
  userId,
  chatId,
  paired,
  targetId = 'latest',
}) {
  const check = await verifyTaskRefOwnership(targetId, userId, chatId);
  if (!check.allowed) {
    return { ok: false, status: 403, error: 'Unauthorized access to task.' };
  }
  const res = await callUserGateway(
    paired,
    'GET',
    `/v1/tasks/${encodeURIComponent(targetId)}/result?telegramUserId=${encodeURIComponent(String(userId))}`,
  );
  if (!res.ok) {
    await reply(chatId, `Failed to retrieve result: ${res.error}`);
    return { ok: false, status: res.status, error: res.error };
  }
  await syncTaskRefStatus(res.data, userId);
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
    (res.data?.error ? `Error: ${res.data.error}` : 'No output recorded yet.');
  await reply(chatId, `${header}${body}`);
  return { ok: true, data: res.data };
}

export async function runCancelAction({
  userId,
  chatId,
  updateId,
  paired,
  targetId = 'active',
}) {
  const check = await verifyTaskRefOwnership(targetId, userId, chatId);
  if (!check.allowed) {
    return { ok: false, status: 403, error: 'Unauthorized access to task.' };
  }
  const res = await callUserGateway(
    paired,
    'POST',
    `/v1/tasks/${encodeURIComponent(targetId)}/cancel`,
    {
      idempotencyKey: updateId !== undefined ? `cancel_${updateId}` : undefined,
      body: {
        telegramUserId: userId,
        chatId,
        updateId,
      },
    },
  );
  if (!res.ok) {
    if (res.status === 409) {
      if (res.data?.task) {
        await syncTaskRefStatus(res.data.task, userId);
      }
      const alreadyMsg = res.error || `Task ${targetId} is already finished.`;
      await reply(chatId, alreadyMsg);
      return { ok: true, alreadyTerminal: true, message: alreadyMsg };
    }
    await reply(chatId, `Cancel failed: ${res.error}`);
    return { ok: false, status: res.status, error: res.error };
  }
  if (res.data?.task) {
    await syncTaskRefStatus(res.data.task, userId);
  }
  const message = res.data?.message || 'Task cancellation requested.';
  await reply(chatId, message);
  return { ok: true, message };
}
