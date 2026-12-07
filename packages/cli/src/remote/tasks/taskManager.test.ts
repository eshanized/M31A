import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as acp from '@agentclientprotocol/sdk';
import type { AcpClientAdapter } from '../acp/acpClientAdapter.js';
import { ApprovalManager } from '../approvals/approvalManager.js';
import type { TelegramNotifier } from '../notifications/telegramNotifier.js';
import { RemoteStateStore } from '../storage/stateStore.js';
import { buildTaskSummary, RemoteTaskManager } from './taskManager.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('RemoteTaskManager', () => {
  let dataDir: string;
  let store: RemoteStateStore;
  let approvalManager: ApprovalManager;

  beforeEach(() => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-tm-'));
    store = new RemoteStateStore(dataDir);
    approvalManager = new ApprovalManager({ approvalTimeoutMs: 5000 });
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('builds summaries and enforces per-session serialization, queuing, errors, and crash recovery', async () => {
    expect(
      buildTaskSummary({
        taskId: 't1',
        telegramUserId: 1,
        chatId: 1,
        workspaceId: 'w1',
        sessionId: 's1',
        prompt: 'p',
        status: 'failed',
        createdAt: 1,
        lastActivityAt: 1,
        toolEvents: ['[completed] read'],
        error: 'failed reason',
      }),
    ).toContain('failed reason');

    let releaseFirstPrompt!: () => void;
    let promptCalls = 0;
    const acpClient = {
      newSession: vi.fn().mockResolvedValue({ sessionId: 's-new' }),
      ensureSessionLoaded: vi.fn().mockResolvedValue(undefined),
      prompt: vi.fn(async (_sid: string, text: string) => {
        promptCalls += 1;
        if (text === 'first') {
          await new Promise<void>((r) => {
            releaseFirstPrompt = r;
          });
          return { stopReason: 'end_turn' as const };
        }
        if (text === 'boom') {
          throw new Error('ACP prompt exploded');
        }
        if (text === 'hang-crash') {
          await new Promise<void>(() => {});
        }
        return { stopReason: 'end_turn' as const };
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpClientAdapter;

    const notifier = {
      sendTaskStarted: vi.fn().mockRejectedValue(new Error('notify err')),
      sendTaskTerminalNotification: vi
        .fn()
        .mockRejectedValue(new Error('terminal notify err')),
      createProgressBatcher: vi.fn().mockReturnValue({
        recordActivity: vi.fn(),
        recordResponseChunk: vi.fn(),
        flush: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn(),
      }),
    } as unknown as TelegramNotifier;

    const logs: string[] = [];
    const tm = new RemoteTaskManager({
      store,
      acpClient,
      approvalManager,
      notifier,
      maxConcurrentTasks: 1,
      onLog: (m) => logs.push(m),
    });

    // Submit two tasks to the same session; second stays queued until first finishes
    const r1 = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: { id: 'm31a', name: 'M31A', path: dataDir, addedAt: 1 },
      prompt: 'first',
    });
    const r2 = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: { id: 'm31a', name: 'M31A', path: dataDir, addedAt: 1 },
      sessionId: r1.session.sessionId,
      prompt: 'second',
    });
    const r3 = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: { id: 'm31a', name: 'M31A', path: dataDir, addedAt: 1 },
      sessionId: r1.session.sessionId,
      prompt: 'queued-cancel',
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(tm.getRunningCount()).toBe(1);
    expect(tm.getQueuedCount()).toBe(2);

    // Cancel queued task r3
    const cancelQueued = await tm.cancelTask({
      taskId: r3.task.taskId,
      telegramUserId: 10,
    });
    expect(cancelQueued.ok).toBe(true);
    expect(cancelQueued.task?.status).toBe('cancelled');

    // Emit _meta.reset and tool_call_update on active session
    tm.handleSessionUpdate({
      sessionId: r1.session.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'stale' },
      },
    });
    tm.handleSessionUpdate({
      sessionId: r1.session.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'fresh' },
        _meta: { reset: true },
      },
    });
    tm.handleSessionUpdate({
      sessionId: r1.session.sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-1',
        status: 'completed',
        title: 'Tool done',
      },
    });
    // Non-active session update is ignored
    tm.handleSessionUpdate({
      sessionId: 'unknown',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'ignored' },
      },
    });

    releaseFirstPrompt();
    await new Promise((r) => setTimeout(r, 40));
    expect(store.getTask(r1.task.taskId)?.finalResponse).toBe('fresh');
    expect(store.getTask(r2.task.taskId)?.status).toBe('succeeded');
    expect(promptCalls).toBe(2);

    // Unauthorized/missing session resume checks
    await expect(
      tm.resumeSession({
        sessionId: r1.session.sessionId,
        telegramUserId: 99,
        chatId: 99,
        workspace: { id: 'm31a', name: 'M31A', path: dataDir, addedAt: 1 },
      }),
    ).rejects.toThrow(/Unauthorized/);

    await expect(
      tm.resumeSession({
        sessionId: r1.session.sessionId,
        telegramUserId: 10,
        chatId: 10,
        workspace: { id: 'other', name: 'Other', path: dataDir, addedAt: 1 },
      }),
    ).rejects.toThrow(/belongs to workspace/);

    // Failed prompt execution
    const rBoom = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: { id: 'm31a', name: 'M31A', path: dataDir, addedAt: 1 },
      sessionId: r1.session.sessionId,
      prompt: 'boom',
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(store.getTask(rBoom.task.taskId)?.status).toBe('failed');

    // Crash interruption while task is active
    const rCrash = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: { id: 'm31a', name: 'M31A', path: dataDir, addedAt: 1 },
      sessionId: r1.session.sessionId,
      prompt: 'hang-crash',
    });
    await new Promise((r) => setTimeout(r, 20));
    await tm.handleAcpCrash('process died');
    expect(store.getTask(rCrash.task.taskId)?.status).toBe('interrupted');

    // Permission request for unknown session cancels
    const permNoSess = await tm.handlePermissionRequest({
      sessionId: 'unknown',
      options: [],
      toolCall: { toolCallId: 'x', title: 'x', status: 'pending' },
    } as acp.RequestPermissionRequest);
    expect(permNoSess).toEqual({ outcome: { outcome: 'cancelled' } });

    await tm.shutdown();
    await expect(
      tm.submitTask({
        telegramUserId: 10,
        chatId: 10,
        workspace: { id: 'm31a', name: 'M31A', path: dataDir, addedAt: 1 },
        prompt: 'after shutdown',
      }),
    ).rejects.toThrow(/shutting down/);
    expect(logs.length).toBeGreaterThan(0);
  });

  it('covers remaining summary, validation, permission, cancel, crash, and defensive taskManager paths', async () => {
    // Summary without error/finalResponse
    expect(
      buildTaskSummary({
        taskId: 't-empty',
        telegramUserId: 1,
        chatId: 1,
        workspaceId: 'w1',
        sessionId: 's1',
        prompt: 'p',
        status: 'cancelled',
        createdAt: 1,
        lastActivityAt: 1,
        toolEvents: [],
      }),
    ).toBe('Status: cancelled');

    let gatePrompt!: () => void;
    let promptMode: 'normal' | 'cancel_stop' | 'throw_after_cancel' | 'hang' =
      'normal';

    let batcherOnMsgId: ((id: number) => void) | undefined;
    let unblockEnsure: (() => void) | undefined;
    const acpClient = {
      newSession: vi.fn().mockResolvedValue({ sessionId: 's-fresh' }),
      ensureSessionLoaded: vi.fn(async () => {
        if (unblockEnsure) {
          await new Promise<void>((r) => {
            const done = unblockEnsure!;
            unblockEnsure = () => {
              done();
              r();
            };
          });
        }
      }),
      prompt: vi.fn(async () => {
        if (promptMode === 'cancel_stop') {
          return { stopReason: 'cancelled' as const };
        }
        if (promptMode === 'throw_after_cancel') {
          await new Promise<void>((r) => {
            gatePrompt = r;
          });
          throw new Error('aborted after cancel');
        }
        if (promptMode === 'hang') {
          await new Promise<void>((r) => {
            gatePrompt = r;
          });
          return { stopReason: 'end_turn' as const };
        }
        return { stopReason: 'end_turn' as const };
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
    } as unknown as AcpClientAdapter;

    const notifier = {
      sendTaskStarted: vi.fn().mockResolvedValue(888),
      sendTaskTerminalNotification: vi.fn().mockResolvedValue(999),
      createProgressBatcher: vi.fn(
        (opts: { onMessageId?: (id: number) => void }) => {
          batcherOnMsgId = opts.onMessageId;
          return {
            recordActivity: vi.fn(),
            recordResponseChunk: vi.fn(),
            flush: vi.fn().mockResolvedValue(undefined),
            stop: vi.fn(),
          };
        },
      ),
    } as unknown as TelegramNotifier;

    const tm = new RemoteTaskManager({
      store,
      acpClient,
      approvalManager,
      notifier,
      maxConcurrentTasks: 2,
    });
    const priv = tm as unknown as {
      transitionTask(
        taskId: string,
        next: string,
        patch?: Record<string, unknown>,
      ): unknown;
      drainQueue(): Promise<void>;
      executeTask(taskId: string): Promise<void>;
      finalizeCancelled(taskId: string, execCtx: unknown): Promise<void>;
      clearSessionCurrentTask(sessionId: string, completedId: string): void;
      cancellationRequested: Set<string>;
      queue: string[];
    };

    const ws = { id: 'm31a', name: 'M31A', path: dataDir, addedAt: 1 };

    // 1. resumeSession creates record when not previously stored, then updates when stored
    const resumedNew = await tm.resumeSession({
      sessionId: 's-brand-new',
      telegramUserId: 10,
      chatId: 10,
      workspace: ws,
    });
    expect(resumedNew.sessionId).toBe('s-brand-new');
    const resumedExisting = await tm.resumeSession({
      sessionId: 's-brand-new',
      telegramUserId: 10,
      chatId: 12,
      workspace: ws,
    });
    expect(resumedExisting.chatId).toBe(12);

    // 2. submitTask with unknown sessionId validates and persists new session
    const rUnstored = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: ws,
      sessionId: 's-external',
      prompt: 'from external session',
    });
    expect(rUnstored.session.sessionId).toBe('s-external');
    await new Promise((r) => setTimeout(r, 30));
    expect(store.getTask(rUnstored.task.taskId)?.status).toBe('succeeded');

    // invoke onMessageId callback captured from createProgressBatcher
    batcherOnMsgId?.(777);
    expect(store.getTask(rUnstored.task.taskId)?.notificationMessageId).toBe(
      777,
    );

    // 3. submitTask rejects unauthorized user and workspace mismatch
    await expect(
      tm.submitTask({
        telegramUserId: 99,
        chatId: 99,
        workspace: ws,
        sessionId: 's-external',
        prompt: 'nope',
      }),
    ).rejects.toThrow(/Unauthorized access to session/);
    await expect(
      tm.submitTask({
        telegramUserId: 10,
        chatId: 10,
        workspace: { id: 'other-ws', name: 'Other', path: dataDir, addedAt: 1 },
        sessionId: 's-external',
        prompt: 'nope',
      }),
    ).rejects.toThrow(/belongs to workspace/);

    // 4. cancelTask 404 active, 404 explicit, 403 wrong user, 409 terminal
    expect(
      (await tm.cancelTask({ taskId: 'active', telegramUserId: 10 }))
        .statusCode,
    ).toBe(404);
    expect(
      (await tm.cancelTask({ taskId: 'missing-id', telegramUserId: 10 }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await tm.cancelTask({
          taskId: rUnstored.task.taskId,
          telegramUserId: 99,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await tm.cancelTask({
          taskId: rUnstored.task.taskId,
          telegramUserId: 10,
        })
      ).statusCode,
    ).toBe(409);

    // 5. transitionTask error guards & defensive internal guards
    expect(() => priv.transitionTask('no-such-task', 'running')).toThrow(
      /Task not found/,
    );
    expect(() => priv.transitionTask(rUnstored.task.taskId, 'running')).toThrow(
      /Invalid task transition/,
    );
    priv.clearSessionCurrentTask('missing-session', 't');
    await priv.finalizeCancelled('missing-task', {
      taskId: 'missing-task',
      sessionId: 's',
      responseChunks: [],
      cancelled: true,
      progressBatcher: null,
    });
    await priv.executeTask('missing-task');

    // cancellationRequested before executeTask runs
    store.upsertTask({
      taskId: 't-pre-cancel',
      telegramUserId: 10,
      chatId: 10,
      workspaceId: 'm31a',
      sessionId: 's-external',
      prompt: 'pre',
      status: 'queued',
      createdAt: 1,
      lastActivityAt: 1,
      toolEvents: [],
    });
    priv.cancellationRequested.add('t-pre-cancel');
    await priv.executeTask('t-pre-cancel');
    expect(store.getTask('t-pre-cancel')?.status).toBe('cancelled');

    // missing workspacePath in executeTask
    store.upsertTask({
      taskId: 't-no-ws',
      telegramUserId: 10,
      chatId: 10,
      workspaceId: 'm31a',
      sessionId: 'sess-without-record',
      prompt: 'no ws',
      status: 'queued',
      createdAt: 1,
      lastActivityAt: 1,
      toolEvents: [],
    });
    await priv.executeTask('t-no-ws');
    expect(store.getTask('t-no-ws')?.status).toBe('failed');

    // drainQueue ignores missing/terminal task ids
    priv.queue.push('missing-queued-id', rUnstored.task.taskId);
    await priv.drainQueue();

    // 6. promptResult.stopReason === 'cancelled'
    promptMode = 'cancel_stop';
    const rCancelStop = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: ws,
      sessionId: 's-external',
      prompt: 'stop cancelled',
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(store.getTask(rCancelStop.task.taskId)?.status).toBe('cancelled');

    // 7. Cancel while hanging prompt -> cancelTask('active') + partial response chunks + throw after cancel
    promptMode = 'throw_after_cancel';
    const rActive = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: ws,
      sessionId: 's-external',
      prompt: 'long task',
    });
    await new Promise((r) => setTimeout(r, 20));
    tm.handleSessionUpdate({
      sessionId: 's-external',
      update: {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'secret thought' },
      },
    });
    tm.handleSessionUpdate({
      sessionId: 's-external',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'partial progress' },
      },
    });
    tm.handleSessionUpdate({
      sessionId: 's-external',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-2',
      } as unknown as acp.SessionUpdate,
    });
    tm.handleSessionUpdate({
      sessionId: 's-external',
      update: {
        sessionUpdate: 'plan',
        entries: [],
      } as unknown as acp.SessionUpdate,
    });

    // Permission request flow while active: transitions running -> waiting_approval -> running
    const permPromise = tm.handlePermissionRequest({
      sessionId: 's-external',
      options: [{ optionId: 'allow_1', name: 'Allow', kind: 'allow_once' }],
      toolCall: { toolCallId: 'tc-2', title: '', status: 'pending' },
    } as acp.RequestPermissionRequest);
    await new Promise((r) => setTimeout(r, 15));
    expect(store.getTask(rActive.task.taskId)?.status).toBe('waiting_approval');

    const cancelActive = await tm.cancelTask({
      taskId: 'active',
      telegramUserId: 10,
    });
    expect(cancelActive.ok).toBe(true);
    expect((await permPromise).outcome.outcome).toBe('cancelled');

    // Permission request when already cancelled returns cancelled immediately
    expect(
      await tm.handlePermissionRequest({
        sessionId: 's-external',
        options: [],
        toolCall: { toolCallId: 'tc-3', title: 'x', status: 'pending' },
      } as acp.RequestPermissionRequest),
    ).toEqual({ outcome: { outcome: 'cancelled' } });

    gatePrompt();
    await new Promise((r) => setTimeout(r, 30));
    expect(store.getTask(rActive.task.taskId)?.status).toBe('cancelled');
    expect(store.getTask(rActive.task.taskId)?.finalResponse).toBe(
      'partial progress',
    );

    // 8. Cancel during ensureSessionLoaded (execCtx.cancelled right after ensureSessionLoaded)
    promptMode = 'normal';
    let ensureGateResolve!: () => void;
    (
      acpClient.ensureSessionLoaded as ReturnType<typeof vi.fn>
    ).mockImplementationOnce(async () => undefined);
    (
      acpClient.ensureSessionLoaded as ReturnType<typeof vi.fn>
    ).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          ensureGateResolve = resolve;
        }),
    );
    const rCancelDuringEnsure = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: ws,
      sessionId: 's-external',
      prompt: 'cancel during ensure',
    });
    await new Promise((r) => setTimeout(r, 20));
    await tm.cancelTask({
      taskId: rCancelDuringEnsure.task.taskId,
      telegramUserId: 10,
    });
    ensureGateResolve();
    await new Promise((r) => setTimeout(r, 30));
    expect(store.getTask(rCancelDuringEnsure.task.taskId)?.status).toBe(
      'cancelled',
    );

    // 9. handleAcpCrash also notifies queued/remaining interrupted tasks in store,
    // AND rejecting prompt after terminal crash hits catch terminal early return (435-437)
    unblockEnsure = undefined;
    promptMode = 'throw_after_cancel';
    const rCrashReject = await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: ws,
      sessionId: 's-external',
      prompt: 'crash then reject',
    });
    await new Promise((r) => setTimeout(r, 20));
    store.upsertTask({
      taskId: 't-orphaned-queued',
      telegramUserId: 10,
      chatId: 10,
      workspaceId: 'm31a',
      sessionId: 's-external',
      prompt: 'queued orphan',
      status: 'queued',
      createdAt: 1,
      lastActivityAt: 1,
      toolEvents: [],
    });
    await tm.handleAcpCrash('crash with orphan');
    gatePrompt();
    await new Promise((r) => setTimeout(r, 20));
    expect(store.getTask(rCrashReject.task.taskId)?.status).toBe('interrupted');
    expect(store.getTask('t-orphaned-queued')?.status).toBe('interrupted');

    // 10. Two queued tasks on same session with maxConcurrentTasks > 1 hits activeBySession skip in drainQueue,
    // plus RemoteTaskManager without notifier (null batcher)
    const tmNoNotifier = new RemoteTaskManager({
      store,
      acpClient,
      approvalManager,
      maxConcurrentTasks: 3,
    });
    promptMode = 'hang';
    await tmNoNotifier.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: ws,
      sessionId: 's-external',
      prompt: 'same session first',
    });
    await tmNoNotifier.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: ws,
      sessionId: 's-external',
      prompt: 'same session queued',
    });
    await new Promise((r) => setTimeout(r, 20));
    await tmNoNotifier.shutdown();
    gatePrompt();
    await new Promise((r) => setTimeout(r, 20));

    // 11. shutdown while an active task is running cancels active acpClient tasks
    promptMode = 'hang';
    await tm.submitTask({
      telegramUserId: 10,
      chatId: 10,
      workspace: ws,
      sessionId: 's-external',
      prompt: 'active during shutdown',
    });
    await new Promise((r) => setTimeout(r, 20));
    await tm.shutdown();
    gatePrompt?.();
    await priv.drainQueue();
  });
});
