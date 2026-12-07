import { randomBytes } from 'node:crypto';
import type * as acp from '@agentclientprotocol/sdk';
import type { AcpClientAdapter } from '../acp/acpClientAdapter.js';
import type { ApprovalManager } from '../approvals/approvalManager.js';
import {
  sanitizeTelegramText,
  type TelegramNotifier,
} from '../notifications/telegramNotifier.js';
import { redactRemoteSecrets } from '../security/secrets.js';
import type { RemoteStateStore } from '../storage/stateStore.js';
import {
  canTransitionTaskStatus,
  TERMINAL_TASK_STATUSES,
  type RemoteSessionRecord,
  type RemoteTaskRecord,
  type RemoteWorkspace,
  type TaskStatus,
} from '../types/index.js';

export interface SubmitTaskInput {
  telegramUserId: number;
  chatId: number;
  workspace: RemoteWorkspace;
  sessionId?: string;
  prompt: string;
  idempotencyKey?: string;
}

export interface SubmitTaskResult {
  task: RemoteTaskRecord;
  session: RemoteSessionRecord;
}

interface ActiveExecutionContext {
  taskId: string;
  sessionId: string;
  responseChunks: string[];
  cancelled: boolean;
  progressBatcher: ReturnType<TelegramNotifier['createProgressBatcher']> | null;
}

function generateTaskId(): string {
  return `task_${randomBytes(6).toString('hex')}`;
}

export function buildTaskSummary(task: RemoteTaskRecord): string {
  const parts: string[] = [];
  parts.push(`Status: ${task.status}`);
  if (task.toolEvents.length > 0) {
    parts.push(`Tools executed: ${task.toolEvents.length}`);
  }
  if (task.finalResponse) {
    const clean = sanitizeTelegramText(task.finalResponse, 900);
    const firstParagraph = clean.split(/\n{2,}/)[0] ?? clean;
    parts.push('', firstParagraph.slice(0, 700));
  } else if (task.error) {
    parts.push('', `Error: ${sanitizeTelegramText(task.error, 400)}`);
  }
  return parts.join('\n').trim();
}

/**
 * Durable task lifecycle manager coordinating queued/running ACP prompt
 * executions, per-session serialization, bounded global concurrency,
 * permission transitions, cancellation, and crash interruption recovery.
 */
export class RemoteTaskManager {
  private readonly queue: string[] = [];
  private readonly runningTaskIds = new Set<string>();
  private readonly activeBySession = new Map<string, ActiveExecutionContext>();
  private readonly activeByTask = new Map<string, ActiveExecutionContext>();
  private readonly cancellationRequested = new Set<string>();
  private readonly pendingSubmissions = new Map<
    string,
    Promise<SubmitTaskResult>
  >();
  private disposed = false;

  constructor(
    private readonly options: {
      store: RemoteStateStore;
      acpClient: AcpClientAdapter;
      approvalManager: ApprovalManager;
      notifier?: TelegramNotifier;
      maxConcurrentTasks: number;
      onLog?: (message: string) => void;
    },
  ) {}

  initialize(): RemoteTaskRecord[] {
    return this.options.store.markInFlightTasksInterrupted();
  }

  getRunningCount(): number {
    return this.runningTaskIds.size;
  }

  getQueuedCount(): number {
    return this.queue.length;
  }

  private transitionTask(
    taskId: string,
    nextStatus: TaskStatus,
    patch: Partial<RemoteTaskRecord> = {},
  ): RemoteTaskRecord {
    const current = this.options.store.getTask(taskId);
    if (!current) {
      throw new Error(`Task not found: ${taskId}`);
    }
    if (current.status !== nextStatus) {
      if (!canTransitionTaskStatus(current.status, nextStatus)) {
        throw new Error(
          `Invalid task transition from "${current.status}" to "${nextStatus}" for ${taskId}`,
        );
      }
    }
    const now = Date.now();
    const updated: RemoteTaskRecord = {
      ...current,
      ...patch,
      status: nextStatus,
      lastActivityAt: patch.lastActivityAt ?? now,
    };
    return this.options.store.upsertTask(updated);
  }

  async createSession(params: {
    telegramUserId: number;
    chatId: number;
    workspace: RemoteWorkspace;
    title?: string;
  }): Promise<RemoteSessionRecord> {
    const created = await this.options.acpClient.newSession(
      params.workspace.path,
    );
    const now = Date.now();
    const session: RemoteSessionRecord = {
      sessionId: created.sessionId,
      telegramUserId: params.telegramUserId,
      chatId: params.chatId,
      workspaceId: params.workspace.id,
      workspacePath: params.workspace.path,
      createdAt: now,
      lastActivityAt: now,
      ...(params.title ? { title: params.title } : {}),
    };
    return this.options.store.upsertSession(session);
  }

  async resumeSession(params: {
    sessionId: string;
    telegramUserId: number;
    chatId: number;
    workspace: RemoteWorkspace;
  }): Promise<RemoteSessionRecord> {
    const existing = this.options.store.getSession(params.sessionId);
    if (existing && existing.telegramUserId !== params.telegramUserId) {
      throw new Error('Unauthorized access to session.');
    }
    if (
      existing &&
      existing.workspaceId.toLowerCase() !== params.workspace.id.toLowerCase()
    ) {
      throw new Error(
        `Session ${params.sessionId} belongs to workspace "${existing.workspaceId}", not "${params.workspace.id}".`,
      );
    }

    await this.options.acpClient.ensureSessionLoaded(
      params.sessionId,
      params.workspace.path,
    );
    const now = Date.now();
    const record: RemoteSessionRecord = existing
      ? {
          ...existing,
          chatId: params.chatId,
          workspacePath: params.workspace.path,
          lastActivityAt: now,
        }
      : {
          sessionId: params.sessionId,
          telegramUserId: params.telegramUserId,
          chatId: params.chatId,
          workspaceId: params.workspace.id,
          workspacePath: params.workspace.path,
          createdAt: now,
          lastActivityAt: now,
        };
    return this.options.store.upsertSession(record);
  }

  async submitTask(input: SubmitTaskInput): Promise<SubmitTaskResult> {
    if (this.disposed) {
      throw new Error('Remote task manager is shutting down.');
    }

    if (input.idempotencyKey) {
      const existing = this.options.store.findTaskByIdempotencyKey(
        input.idempotencyKey,
        input.telegramUserId,
      );
      if (existing) {
        const existingSession = this.options.store.getSession(
          existing.sessionId,
        );
        if (existingSession) {
          return { task: existing, session: existingSession };
        }
      }
      const scopeKey = `${input.telegramUserId}:${input.idempotencyKey}`;
      const inflight = this.pendingSubmissions.get(scopeKey);
      if (inflight) {
        return inflight;
      }
      const submissionPromise = this.submitTaskInternal(input).finally(() => {
        this.pendingSubmissions.delete(scopeKey);
      });
      this.pendingSubmissions.set(scopeKey, submissionPromise);
      return submissionPromise;
    }

    return this.submitTaskInternal(input);
  }

  private async submitTaskInternal(
    input: SubmitTaskInput,
  ): Promise<SubmitTaskResult> {
    if (this.disposed) {
      throw new Error('Remote task manager is shutting down.');
    }

    let session: RemoteSessionRecord;
    if (input.sessionId) {
      const existing = this.options.store.getSession(input.sessionId);
      if (existing && existing.telegramUserId !== input.telegramUserId) {
        throw new Error('Unauthorized access to session.');
      }
      if (
        existing &&
        existing.workspaceId.toLowerCase() !== input.workspace.id.toLowerCase()
      ) {
        throw new Error(
          `Session ${input.sessionId} belongs to workspace "${existing.workspaceId}", not "${input.workspace.id}".`,
        );
      }
      // Verify the session can be loaded (or is already loaded) before queueing
      await this.options.acpClient.ensureSessionLoaded(
        input.sessionId,
        input.workspace.path,
      );
      const now = Date.now();
      session = existing
        ? { ...existing, chatId: input.chatId, lastActivityAt: now }
        : {
            sessionId: input.sessionId,
            telegramUserId: input.telegramUserId,
            chatId: input.chatId,
            workspaceId: input.workspace.id,
            workspacePath: input.workspace.path,
            createdAt: now,
            lastActivityAt: now,
          };
      session = this.options.store.upsertSession(session);
    } else {
      session = await this.createSession({
        telegramUserId: input.telegramUserId,
        chatId: input.chatId,
        workspace: input.workspace,
        title: sanitizeTelegramText(input.prompt, 80),
      });
    }

    const now = Date.now();
    const taskId = generateTaskId();
    const acceptedTask = this.options.store.upsertTask({
      taskId,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      telegramUserId: input.telegramUserId,
      chatId: input.chatId,
      workspaceId: input.workspace.id,
      sessionId: session.sessionId,
      prompt: input.prompt,
      status: 'accepted',
      createdAt: now,
      lastActivityAt: now,
      lastActivity: 'Task accepted',
      toolEvents: [],
    });

    const queuedTask = this.transitionTask(acceptedTask.taskId, 'queued', {
      lastActivity: 'Queued for execution',
    });

    this.queue.push(queuedTask.taskId);
    void this.drainQueue();

    return {
      task: this.options.store.getTask(queuedTask.taskId) ?? queuedTask,
      session,
    };
  }

  private async drainQueue(): Promise<void> {
    if (this.disposed) {
      return;
    }

    for (let i = 0; i < this.queue.length; ) {
      if (this.runningTaskIds.size >= this.options.maxConcurrentTasks) {
        break;
      }
      const taskId = this.queue[i];
      const task = this.options.store.getTask(taskId);
      if (!task || TERMINAL_TASK_STATUSES.has(task.status)) {
        this.queue.splice(i, 1);
        continue;
      }
      // Enforce single active prompt per ACP session so concurrent prompts
      // never abort an active turn inside M31A's Session.prompt().
      if (this.activeBySession.has(task.sessionId)) {
        i += 1;
        continue;
      }

      this.queue.splice(i, 1);
      this.runningTaskIds.add(task.taskId);
      void this.executeTask(task.taskId).finally(() => {
        this.runningTaskIds.delete(task.taskId);
        void this.drainQueue();
      });
    }
  }

  private async executeTask(taskId: string): Promise<void> {
    const initial = this.options.store.getTask(taskId);
    if (!initial || TERMINAL_TASK_STATUSES.has(initial.status)) {
      return;
    }

    if (this.cancellationRequested.has(taskId)) {
      this.cancellationRequested.delete(taskId);
      this.transitionTask(taskId, 'cancelled', {
        completedAt: Date.now(),
        lastActivity: 'Cancelled before execution started',
      });
      return;
    }

    const session = this.options.store.getSession(initial.sessionId);
    const workspacePath = session?.workspacePath;
    if (!workspacePath) {
      this.transitionTask(taskId, 'failed', {
        completedAt: Date.now(),
        error: 'Session workspace path is missing.',
        lastActivity: 'Failed: missing workspace path',
      });
      return;
    }

    const batcher = this.options.notifier
      ? this.options.notifier.createProgressBatcher({
          getTaskSnapshot: () => this.options.store.getTask(taskId),
          onMessageId: (messageId) => {
            const snap = this.options.store.getTask(taskId);
            if (snap) {
              this.options.store.upsertTask({
                ...snap,
                notificationChatId: snap.chatId,
                notificationMessageId: messageId,
              });
            }
          },
        })
      : null;

    const execCtx: ActiveExecutionContext = {
      taskId,
      sessionId: initial.sessionId,
      responseChunks: [],
      cancelled: false,
      progressBatcher: batcher,
    };
    this.activeBySession.set(initial.sessionId, execCtx);
    this.activeByTask.set(taskId, execCtx);

    const startedAt = Date.now();
    let runningTask = this.transitionTask(taskId, 'running', {
      startedAt,
      lastActivityAt: startedAt,
      lastActivity: 'Starting M31A session',
    });

    if (session) {
      this.options.store.upsertSession({
        ...session,
        currentTaskId: taskId,
        lastActivityAt: startedAt,
      });
    }

    if (this.options.notifier) {
      try {
        const msgId = await this.options.notifier.sendTaskStarted(runningTask);
        if (msgId !== undefined) {
          runningTask = this.options.store.upsertTask({
            ...runningTask,
            notificationChatId: runningTask.chatId,
            notificationMessageId: msgId,
          });
        }
      } catch (err: unknown) {
        this.options.onLog?.(
          `Notification delivery failed for task ${taskId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    try {
      await this.options.acpClient.ensureSessionLoaded(
        initial.sessionId,
        workspacePath,
      );

      if (execCtx.cancelled || this.cancellationRequested.has(taskId)) {
        await this.finalizeCancelled(taskId, execCtx);
        return;
      }

      const promptResult = await this.options.acpClient.prompt(
        initial.sessionId,
        initial.prompt,
      );

      // Task may have already transitioned to interrupted during crash handler.
      const current = this.options.store.getTask(taskId);
      if (!current || TERMINAL_TASK_STATUSES.has(current.status)) {
        return;
      }

      if (promptResult.stopReason === 'cancelled' || execCtx.cancelled) {
        await this.finalizeCancelled(taskId, execCtx);
        return;
      }

      const finalResponse = redactRemoteSecrets(
        execCtx.responseChunks.join('').trim(),
      );
      const completedAt = Date.now();
      const succeededBase: RemoteTaskRecord = {
        ...current,
        status: 'succeeded',
        completedAt,
        lastActivityAt: completedAt,
        lastActivity: `Completed (${promptResult.stopReason})`,
        stopReason: promptResult.stopReason,
        finalResponse,
      };
      const summary = buildTaskSummary(succeededBase);
      const finalized = this.transitionTask(taskId, 'succeeded', {
        completedAt,
        lastActivityAt: completedAt,
        lastActivity: `Completed (${promptResult.stopReason})`,
        stopReason: promptResult.stopReason,
        finalResponse,
        summary,
      });

      this.clearSessionCurrentTask(initial.sessionId, taskId);
      await this.flushAndNotifyTerminal(finalized, execCtx);
    } catch (error: unknown) {
      const current = this.options.store.getTask(taskId);
      if (!current || TERMINAL_TASK_STATUSES.has(current.status)) {
        return;
      }
      if (execCtx.cancelled || this.cancellationRequested.has(taskId)) {
        await this.finalizeCancelled(taskId, execCtx);
        return;
      }

      const errMsg = redactRemoteSecrets(
        error instanceof Error ? error.message : String(error),
      );
      const completedAt = Date.now();
      const failedBase: RemoteTaskRecord = {
        ...current,
        status: 'failed',
        completedAt,
        lastActivityAt: completedAt,
        lastActivity: 'Execution failed',
        error: errMsg.slice(0, 1800),
      };
      const summary = buildTaskSummary(failedBase);
      const finalized = this.transitionTask(taskId, 'failed', {
        completedAt,
        lastActivityAt: completedAt,
        lastActivity: 'Execution failed',
        error: failedBase.error,
        summary,
      });

      this.clearSessionCurrentTask(initial.sessionId, taskId);
      await this.flushAndNotifyTerminal(finalized, execCtx);
    } finally {
      this.cancellationRequested.delete(taskId);
      execCtx.progressBatcher?.stop();
      this.activeBySession.delete(initial.sessionId);
      this.activeByTask.delete(taskId);
    }
  }

  private clearSessionCurrentTask(
    sessionId: string,
    completedTaskId: string,
  ): void {
    const session = this.options.store.getSession(sessionId);
    if (!session) {
      return;
    }
    const { currentTaskId: _dropped, ...rest } = session;
    this.options.store.upsertSession({
      ...rest,
      lastCompletedTaskId: completedTaskId,
      lastActivityAt: Date.now(),
    });
  }

  private async finalizeCancelled(
    taskId: string,
    execCtx: ActiveExecutionContext,
  ): Promise<void> {
    const current = this.options.store.getTask(taskId);
    if (!current || TERMINAL_TASK_STATUSES.has(current.status)) {
      return;
    }
    const completedAt = Date.now();
    const partial = redactRemoteSecrets(execCtx.responseChunks.join('').trim());
    const finalized = this.transitionTask(taskId, 'cancelled', {
      completedAt,
      lastActivityAt: completedAt,
      lastActivity: 'Cancelled by user',
      stopReason: 'cancelled',
      ...(partial ? { finalResponse: partial } : {}),
      summary: 'Task was cancelled by user.',
    });
    this.clearSessionCurrentTask(current.sessionId, taskId);
    await this.flushAndNotifyTerminal(finalized, execCtx);
  }

  private async flushAndNotifyTerminal(
    task: RemoteTaskRecord,
    execCtx: ActiveExecutionContext,
  ): Promise<void> {
    try {
      execCtx.progressBatcher?.stop();
      if (this.options.notifier) {
        await this.options.notifier.sendTaskTerminalNotification(task);
      }
    } catch (err: unknown) {
      this.options.onLog?.(
        `Terminal notification failed for task ${task.taskId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  handleSessionUpdate(notification: acp.SessionNotification): void {
    const execCtx = this.activeBySession.get(notification.sessionId);
    if (!execCtx) {
      return;
    }
    const update = notification.update;

    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        if (update.content.type === 'text') {
          if (
            update._meta &&
            typeof update._meta === 'object' &&
            update._meta['reset'] === true
          ) {
            execCtx.responseChunks.length = 0;
          }
          execCtx.responseChunks.push(update.content.text);
          execCtx.progressBatcher?.recordResponseChunk();
        }
        break;
      }
      case 'agent_thought_chunk':
        // Never forward internal model thoughts to Telegram.
        break;
      case 'tool_call':
      case 'tool_call_update': {
        const title = update.title ?? update.toolCallId;
        const status = update.status ?? 'in_progress';
        const activity = redactRemoteSecrets(`[${status}] ${title}`).slice(
          0,
          240,
        );
        const task = this.options.store.getTask(execCtx.taskId);
        if (task) {
          const toolEvents = [...task.toolEvents, activity].slice(-30);
          this.options.store.upsertTask({
            ...task,
            lastActivityAt: Date.now(),
            lastActivity: activity,
            toolEvents,
          });
        }
        execCtx.progressBatcher?.recordActivity(activity);
        break;
      }
      default:
        break;
    }
  }

  async handlePermissionRequest(
    params: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    const execCtx = this.activeBySession.get(params.sessionId);
    if (!execCtx) {
      return { outcome: { outcome: 'cancelled' } };
    }
    const task = this.options.store.getTask(execCtx.taskId);
    if (!task || execCtx.cancelled || TERMINAL_TASK_STATUSES.has(task.status)) {
      return { outcome: { outcome: 'cancelled' } };
    }

    this.transitionTask(task.taskId, 'waiting_approval', {
      lastActivity: `Waiting for approval: ${redactRemoteSecrets(params.toolCall.title || 'operation').slice(0, 140)}`,
    });

    try {
      return await this.options.approvalManager.requestPermission({
        taskId: task.taskId,
        sessionId: task.sessionId,
        workspaceId: task.workspaceId,
        telegramUserId: task.telegramUserId,
        chatId: task.chatId,
        request: params,
      });
    } finally {
      const refreshed = this.options.store.getTask(task.taskId);
      if (refreshed && refreshed.status === 'waiting_approval') {
        this.transitionTask(task.taskId, 'running', {
          lastActivity: 'Approval resolved; resuming execution',
        });
      }
    }
  }

  async cancelTask(params: {
    taskId: string;
    telegramUserId: number;
  }): Promise<{
    ok: boolean;
    statusCode: number;
    message: string;
    task?: RemoteTaskRecord;
  }> {
    const target =
      params.taskId === 'active'
        ? this.findLatestActiveTask(params.telegramUserId)
        : this.options.store.getTask(params.taskId);

    if (!target) {
      return {
        ok: false,
        statusCode: 404,
        message:
          params.taskId === 'active'
            ? 'No active task to cancel.'
            : `Task not found: ${params.taskId}`,
      };
    }

    if (target.telegramUserId !== params.telegramUserId) {
      return {
        ok: false,
        statusCode: 403,
        message: 'Unauthorized access to task.',
      };
    }

    if (TERMINAL_TASK_STATUSES.has(target.status)) {
      return {
        ok: false,
        statusCode: 409,
        message: `Task ${target.taskId} is already ${target.status}.`,
        task: target,
      };
    }

    this.cancellationRequested.add(target.taskId);

    if (target.status === 'accepted' || target.status === 'queued') {
      const idx = this.queue.indexOf(target.taskId);
      if (idx >= 0) {
        this.queue.splice(idx, 1);
      }
      const cancelled = this.transitionTask(target.taskId, 'cancelled', {
        completedAt: Date.now(),
        lastActivity: 'Cancelled by user while queued',
        summary: 'Task was cancelled before execution started.',
      });
      this.clearSessionCurrentTask(cancelled.sessionId, cancelled.taskId);
      return {
        ok: true,
        statusCode: 200,
        message: `Cancelled queued task ${cancelled.taskId}.`,
        task: cancelled,
      };
    }

    const execCtx = this.activeByTask.get(target.taskId);
    if (execCtx) {
      execCtx.cancelled = true;
    }

    await this.options.approvalManager.cancelByTask(target.taskId);
    await this.options.acpClient
      .cancel(target.sessionId)
      .catch(() => undefined);

    const updated = this.options.store.getTask(target.taskId) ?? target;
    return {
      ok: true,
      statusCode: 200,
      message: `Cancellation requested for task ${target.taskId}.`,
      task: updated,
    };
  }

  private findLatestActiveTask(
    telegramUserId: number,
  ): RemoteTaskRecord | undefined {
    const tasks = this.options.store.listTasks({ telegramUserId });
    return tasks.find((t) => !TERMINAL_TASK_STATUSES.has(t.status));
  }

  async handleAcpCrash(reason: string): Promise<void> {
    await this.options.approvalManager.cancelAll();
    const safeReason = redactRemoteSecrets(reason);
    const activeContexts = Array.from(this.activeByTask.values());
    for (const execCtx of activeContexts) {
      execCtx.progressBatcher?.stop();
      const current = this.options.store.getTask(execCtx.taskId);
      if (current && !TERMINAL_TASK_STATUSES.has(current.status)) {
        const interrupted = this.transitionTask(current.taskId, 'interrupted', {
          completedAt: Date.now(),
          lastActivity: 'Interrupted: ACP process exited',
          error: safeReason.slice(0, 1500),
        });
        this.clearSessionCurrentTask(current.sessionId, current.taskId);
        if (this.options.notifier) {
          await this.options.notifier
            .sendTaskTerminalNotification(interrupted)
            .catch(() => undefined);
        }
      }
    }
    this.activeBySession.clear();
    this.activeByTask.clear();

    const remainingInterrupted =
      this.options.store.markInFlightTasksInterrupted();
    for (const task of remainingInterrupted) {
      if (this.options.notifier) {
        await this.options.notifier
          .sendTaskTerminalNotification(task)
          .catch(() => undefined);
      }
    }
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    this.queue.length = 0;
    await this.options.approvalManager.cancelAll();
    for (const execCtx of this.activeByTask.values()) {
      execCtx.cancelled = true;
      execCtx.progressBatcher?.stop();
      await this.options.acpClient
        .cancel(execCtx.sessionId)
        .catch(() => undefined);
    }
    this.options.store.markInFlightTasksInterrupted();
    this.activeBySession.clear();
    this.activeByTask.clear();
  }
}
