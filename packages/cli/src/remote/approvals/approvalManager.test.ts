import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalManager, selectApprovalOptionIds } from './approvalManager.js';
import { TelegramNotifier } from '../notifications/telegramNotifier.js';
import type { RemoteTaskRecord } from '../types/index.js';

function makeTask(overrides: Partial<RemoteTaskRecord> = {}): RemoteTaskRecord {
  return {
    taskId: 'task_1',
    telegramUserId: 10,
    chatId: 10,
    workspaceId: 'm31a',
    sessionId: 'sess_1',
    prompt: 'Do work',
    status: 'running',
    createdAt: 1000,
    lastActivityAt: 1000,
    toolEvents: [],
    ...overrides,
  };
}

describe('ApprovalManager & TelegramNotifier', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('covers approval expiry, cancellation by session/task/all, explicit option selection, and error paths', async () => {
    const mockNotifier = {
      sendPermissionRequest: vi.fn().mockResolvedValue(42),
      updatePermissionResolved: vi.fn().mockResolvedValue(undefined),
    } as unknown as TelegramNotifier;

    const manager = new ApprovalManager({
      approvalTimeoutMs: 60,
      notifier: mockNotifier,
    });

    const p1 = manager.requestPermission({
      taskId: 'task_1',
      sessionId: 'sess_1',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 'sess_1',
        options: [
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'proceed_always', name: 'Always', kind: 'allow_always' },
          { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
        ],
        toolCall: {
          toolCallId: 'tc_1',
          title: 'Run npm test ' + 'x'.repeat(250),
          kind: 'execute',
          status: 'pending',
          content: [
            {
              type: 'diff',
              path: 'src/index.ts',
              oldText: 'a\n'.repeat(20),
              newText: 'b\n'.repeat(20),
            },
            {
              type: 'content',
              content: { type: 'text', text: 'Details '.repeat(100) },
            },
          ],
        },
      },
    });
    const pending1 = manager.listPending({
      telegramUserId: 10,
      taskId: 'task_1',
    });
    expect(pending1).toHaveLength(1);
    expect(manager.listPending({ telegramUserId: 999 })).toEqual([]);
    expect(manager.listPending({ taskId: 'other' })).toEqual([]);
    const id1 = pending1[0].approvalId;
    expect(manager.getApproval(id1)?.status).toBe('pending');

    expect(await p1).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(manager.getApproval(id1)?.status).toBe('expired');

    expect(
      (
        await manager.resolveDecision({
          approvalId: 'missing',
          telegramUserId: 10,
          chatId: 10,
          decision: 'allow_once',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await manager.resolveDecision({
          approvalId: id1,
          telegramUserId: 99,
          chatId: 99,
          decision: 'allow_once',
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await manager.resolveDecision({
          approvalId: id1,
          telegramUserId: 10,
          chatId: 10,
          decision: 'allow_once',
        })
      ).statusCode,
    ).toBe(409);

    const longManager = new ApprovalManager({
      approvalTimeoutMs: 10_000,
      notifier: mockNotifier,
    });
    const p2 = longManager.requestPermission({
      taskId: 'task_2',
      sessionId: 'sess_2',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 'sess_2',
        options: [
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
        ],
        toolCall: {
          toolCallId: 'tc_2',
          title: '',
          status: 'pending',
        },
      },
    });
    const id2 = longManager.listPending()[0].approvalId;
    const rejectRes = await longManager.resolveDecision({
      approvalId: id2,
      telegramUserId: 10,
      chatId: 10,
      decision: 'reject',
    });
    expect(rejectRes.ok).toBe(true);
    expect(await p2).toEqual({
      outcome: { outcome: 'selected', optionId: 'cancel' },
    });

    const p3 = longManager.requestPermission({
      taskId: 'task_3',
      sessionId: 'sess_3',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 'sess_3',
        options: [
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
        ],
        toolCall: { toolCallId: 'tc_3', title: 'T3', status: 'pending' },
      },
    });
    expect(await longManager.cancelBySession('sess_3')).toBe(1);
    expect(await p3).toEqual({ outcome: { outcome: 'cancelled' } });

    const p4 = longManager.requestPermission({
      taskId: 'task_4',
      sessionId: 'sess_4',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 'sess_4',
        options: [
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
        ],
        toolCall: { toolCallId: 'tc_4', title: 'T4', status: 'pending' },
      },
    });
    await longManager.cancelAll();
    expect(await p4).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(await longManager.cancelByTask('none')).toBe(0);

    const p5 = longManager.requestPermission({
      taskId: 'task_5',
      sessionId: 'sess_5',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 'sess_5',
        options: [
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
        ],
        toolCall: { toolCallId: 'tc_5', title: 'T5', status: 'pending' },
      },
    });
    const id5 = longManager.listPending()[0].approvalId;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 999_999);
    const expiredCheck = await longManager.resolveDecision({
      approvalId: id5,
      telegramUserId: 10,
      chatId: 10,
      decision: 'allow_once',
    });
    nowSpy.mockRestore();
    expect(expiredCheck.statusCode).toBe(409);
    expect(await p5).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('covers TelegramNotifier disabled, missing token, API edge cases, 429 backoff, terminal variants, and progress batcher', async () => {
    const errors: string[] = [];

    const disabled = new TelegramNotifier({
      getBotToken: async () => '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
      enabled: false,
    });
    expect(await disabled.sendMessage(1, 'hi')).toBeUndefined();

    const noToken = new TelegramNotifier({
      getBotToken: async () => null,
    });
    expect(await noToken.sendMessage(1, 'hi')).toBeUndefined();

    let mode: '429_forever' | 'not_modified' | 'bad_json' | 'err_400' | 'ok' =
      '429_forever';
    const sentPayloads: string[] = [];
    const notifier = new TelegramNotifier({
      getBotToken: async () => '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
      notificationIntervalMs: 20,
      onError: (m) => errors.push(m),
      fetchImpl: vi.fn(async (_url, init) => {
        sentPayloads.push(String(init?.body ?? ''));
        if (mode === '429_forever') {
          return {
            ok: false,
            status: 429,
            json: async () => ({
              ok: false,
              error_code: 429,
              parameters: { retry_after: 0.01 },
            }),
          };
        }
        if (mode === 'not_modified') {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              ok: false,
              error_code: 400,
              description: 'Bad Request: message is not modified',
            }),
          };
        }
        if (mode === 'bad_json') {
          return {
            ok: false,
            status: 500,
            json: async () => 'not-an-object',
          };
        }
        if (mode === 'err_400') {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              ok: false,
              error_code: 400,
              description: 'Bad Request: chat not found',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            result: { message_id: sentPayloads.length },
          }),
        };
      }),
    });

    expect(await notifier.sendMessage(55, 'a'.repeat(4200))).toBeUndefined();
    expect(errors.at(-1)).toContain('429');

    mode = 'not_modified';
    await notifier.editMessageText(55, 1, 'same');

    mode = 'bad_json';
    await notifier.sendMessage(55, 'bad');
    expect(errors.at(-1)).toContain('Invalid Telegram API response');

    mode = 'err_400';
    await notifier.sendMessage(55, 'fail');
    expect(errors.at(-1)).toContain('chat not found');

    mode = 'ok';
    await notifier.sendTaskStarted(makeTask({ lastActivity: 'Booting' }));
    await notifier.sendTaskStarted(makeTask({ lastActivity: undefined }));
    await notifier.sendTaskTerminalNotification(
      makeTask({
        status: 'succeeded',
        summary: 'Summary',
        finalResponse: 'Full',
      }),
    );
    await notifier.sendTaskTerminalNotification(
      makeTask({ status: 'cancelled' }),
    );
    await notifier.sendTaskTerminalNotification(
      makeTask({ status: 'interrupted', error: 'Crashed' }),
    );
    await notifier.sendTaskTerminalNotification(
      makeTask({ status: 'failed', error: 'Boom' }),
    );

    await notifier.updatePermissionResolved(
      {
        approvalId: 'apr_1',
        taskId: 't1',
        sessionId: 's1',
        workspaceId: 'm31a',
        telegramUserId: 10,
        chatId: 55,
        operation: 'Edit',
        description: 'Desc',
        allowOptionId: 'proceed_once',
        rejectOptionId: 'cancel',
        createdAt: 1,
        expiresAt: 2,
        status: 'approved',
      },
      'Allowed',
    );
    await notifier.updatePermissionResolved(
      {
        approvalId: 'apr_1',
        taskId: 't1',
        sessionId: 's1',
        workspaceId: 'm31a',
        telegramUserId: 10,
        chatId: 55,
        operation: 'Edit',
        target: 'a.ts',
        description: 'Desc',
        allowOptionId: 'proceed_once',
        rejectOptionId: 'cancel',
        createdAt: 1,
        expiresAt: 2,
        status: 'approved',
        notificationMessageId: 10,
      },
      'Allowed',
    );

    let currentTask: RemoteTaskRecord | undefined = makeTask();
    const messageIds: number[] = [];
    const batcher = notifier.createProgressBatcher({
      getTaskSnapshot: () => currentTask,
      onMessageId: (id) => messageIds.push(id),
    });
    await batcher.flush(false);
    batcher.recordActivity('   ');
    for (let i = 0; i < 12; i += 1) {
      batcher.recordActivity(`Step ${i}`);
    }
    batcher.recordActivity('Step 11');
    batcher.recordResponseChunk();
    await new Promise((r) => setTimeout(r, 40));
    expect(messageIds.length).toBeGreaterThanOrEqual(1);
    batcher.recordActivity('Step final');
    await batcher.flush(true);
    await batcher.flush(true);
    currentTask = undefined;
    await batcher.flush(true);
    batcher.stop();
    batcher.recordActivity('after stop');
    batcher.recordResponseChunk();
    await batcher.flush(false);
  });

  it('covers approval history cap, premature expiry check, defensive missing guards, and notifier rate-limit prewait & throttling', async () => {
    vi.useFakeTimers();
    const mgr = new ApprovalManager({ approvalTimeoutMs: 5000 });
    for (let i = 0; i < 502; i += 1) {
      const reqPromise = mgr.requestPermission({
        taskId: `t_${i}`,
        sessionId: 's_1',
        workspaceId: 'm31a',
        telegramUserId: 10,
        chatId: 10,
        request: {
          sessionId: 's_1',
          options: [{ optionId: 'allow_1', name: 'Allow', kind: 'allow_once' }],
          toolCall: { toolCallId: `tc_${i}`, title: 'Edit', status: 'pending' },
        },
      });
      const [item] = mgr.listPending({ taskId: `t_${i}` });
      await mgr.resolveDecision({
        approvalId: item.approvalId,
        telegramUserId: 10,
        chatId: 10,
        decision: 'allow_once',
      });
      await reqPromise;
    }

    const lateReq = mgr.requestPermission({
      taskId: 't_late',
      sessionId: 's_1',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 's_1',
        options: [{ optionId: 'allow_1', name: 'Allow', kind: 'allow_once' }],
        toolCall: { toolCallId: 'tc_late', title: 'Edit', status: 'pending' },
      },
    });
    const [lateItem] = mgr.listPending({ taskId: 't_late' });
    const realNow = Date.now;
    Date.now = () => lateItem.expiresAt + 10;
    try {
      const lateRes = await mgr.resolveDecision({
        approvalId: lateItem.approvalId,
        telegramUserId: 10,
        chatId: 10,
        decision: 'allow_once',
      });
      expect(lateRes.statusCode).toBe(409);
      expect(lateRes.status).toBe('expired');
      expect(await lateReq).toEqual({ outcome: { outcome: 'cancelled' } });
    } finally {
      Date.now = realNow;
    }

    const privMgr = mgr as unknown as {
      expireApproval(id: string): Promise<void>;
      cancelApproval(id: string): Promise<void>;
    };
    await privMgr.expireApproval('non_existent');
    await privMgr.cancelApproval('non_existent');

    // Token getter rejection -> returns undefined gracefully
    const badTokenNotifier = new TelegramNotifier({
      enabled: true,
      getBotToken: async () => {
        throw new Error('keychain down');
      },
    });
    expect(await badTokenNotifier.sendMessage(55, 'hello')).toBeUndefined();

    // Concurrent rate-limited prewait + non-forced interval throttle
    let callCount = 0;
    const rlNotifier = new TelegramNotifier({
      enabled: true,
      getBotToken: async () => '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
      notificationIntervalMs: 2500,
      fetchImpl: vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) {
          return {
            ok: false,
            status: 429,
            json: async () => ({
              ok: false,
              error_code: 429,
              parameters: { retry_after: 1 },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            result: { message_id: callCount },
          }),
        };
      }),
    });

    const pFirst = rlNotifier.sendMessage(55, 'first');
    await vi.advanceTimersByTimeAsync(10);
    const pSecond = rlNotifier.sendMessage(55, 'second');
    await vi.advanceTimersByTimeAsync(1500);
    expect(await pFirst).toBe(2);
    expect(await pSecond).toBe(3);

    let snap: RemoteTaskRecord | undefined = makeTask({
      lastActivity: 'Phase 1',
    });
    const batcher = rlNotifier.createProgressBatcher({
      getTaskSnapshot: () => snap,
    });
    batcher.recordActivity('Phase 1');
    await batcher.flush(true);
    batcher.recordActivity('Phase 2');
    await batcher.flush(false);
    snap = { ...snap, lastActivity: 'Phase 2' };
    batcher.recordActivity('Phase 2');
    await vi.advanceTimersByTimeAsync(3000);
    batcher.stop();

    // Relay API fallback when getBotToken returns null
    const relayCall = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({
        ok: false,
        error_code: 429,
        parameters: { retry_after: 1 },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: { message_id: 77 },
      });
    const relayNotifier = new TelegramNotifier({
      enabled: true,
      getBotToken: async () => null,
      callRelayApi: relayCall,
    });
    expect(await relayNotifier.sendMessage(55, 'empty relay')).toBeUndefined();
    const relayPromise = relayNotifier.sendMessage(55, 'ok via relay');
    await vi.advanceTimersByTimeAsync(1500);
    expect(await relayPromise).toBe(77);
  });

  it('fails closed when allow_once is unavailable or notification delivery fails, never substituting allow_always', async () => {
    // 1. selectApprovalOptionIds option mapping cases
    expect(
      selectApprovalOptionIds([
        { optionId: 'custom_once', name: 'Once', kind: 'allow_once' },
      ]),
    ).toEqual({ allowOnceOptionId: 'custom_once' });

    expect(
      selectApprovalOptionIds([
        { optionId: 'proceed_always', name: 'Always', kind: 'allow_always' },
        { optionId: 'proceed_once', name: 'Once', kind: 'allow_once' },
        { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
      ]),
    ).toEqual({
      allowOnceOptionId: 'proceed_once',
      allowAlwaysOptionId: 'proceed_always',
      rejectOptionId: 'cancel',
    });

    // Never substitutes allow_always for allow_once
    expect(
      selectApprovalOptionIds([
        { optionId: 'proceed_always', name: 'Always', kind: 'allow_always' },
        { optionId: 'reject_always', name: 'Never', kind: 'reject_always' },
      ]),
    ).toEqual({
      allowAlwaysOptionId: 'proceed_always',
    });

    // Empty / unrecognized options produce no allowOnceOptionId
    expect(selectApprovalOptionIds([])).toEqual({});

    // 2. ApprovalManager fails closed immediately when ACP supplies only allow_always
    const sendPermSpy = vi.fn().mockResolvedValue(99);
    const updatePermSpy = vi.fn().mockResolvedValue(undefined);
    const mgr = new ApprovalManager({
      approvalTimeoutMs: 5000,
      notifier: {
        sendPermissionRequest: sendPermSpy,
        updatePermissionResolved: updatePermSpy,
      } as unknown as TelegramNotifier,
    });

    const onlyAlwaysOutcome = await mgr.requestPermission({
      taskId: 't_only_always',
      sessionId: 's_1',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 's_1',
        options: [
          { optionId: 'proceed_always', name: 'Always', kind: 'allow_always' },
        ],
        toolCall: { toolCallId: 'tc_aa', title: 'Edit', status: 'pending' },
      },
    });
    expect(onlyAlwaysOutcome).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(mgr.listPending()).toHaveLength(0);
    expect(sendPermSpy).not.toHaveBeenCalled();

    // 3. Fails closed when ACP supplies no recognized permission options
    const noOptionsOutcome = await mgr.requestPermission({
      taskId: 't_no_opts',
      sessionId: 's_1',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 's_1',
        options: [],
        toolCall: { toolCallId: 'tc_none', title: 'Edit', status: 'pending' },
      },
    });
    expect(noOptionsOutcome).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(sendPermSpy).not.toHaveBeenCalled();

    // 4. Rejecting a request with only allow_once (no reject_once) resolves cancelled
    const allowOnlyPromise = mgr.requestPermission({
      taskId: 't_allow_only',
      sessionId: 's_1',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 's_1',
        options: [
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
        ],
        toolCall: { toolCallId: 'tc_ao', title: 'Edit', status: 'pending' },
      },
    });
    const [aoPending] = mgr.listPending({ taskId: 't_allow_only' });
    const rejectRes = await mgr.resolveDecision({
      approvalId: aoPending.approvalId,
      telegramUserId: 10,
      chatId: 10,
      decision: 'reject',
    });
    expect(rejectRes.ok).toBe(true);
    expect(await allowOnlyPromise).toEqual({
      outcome: { outcome: 'cancelled' },
    });

    // 5. Fails closed immediately when notification delivery fails (returns undefined or throws)
    const failingMgr = new ApprovalManager({
      approvalTimeoutMs: 60_000,
      notifier: {
        sendPermissionRequest: vi.fn().mockResolvedValue(undefined),
        updatePermissionResolved: vi.fn().mockResolvedValue(undefined),
      } as unknown as TelegramNotifier,
    });
    const undeliveredOutcome = await failingMgr.requestPermission({
      taskId: 't_undelivered',
      sessionId: 's_1',
      workspaceId: 'm31a',
      telegramUserId: 10,
      chatId: 10,
      request: {
        sessionId: 's_1',
        options: [
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
        ],
        toolCall: { toolCallId: 'tc_uf', title: 'Edit', status: 'pending' },
      },
    });
    expect(undeliveredOutcome).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(failingMgr.listPending()).toHaveLength(0);
  });
});
