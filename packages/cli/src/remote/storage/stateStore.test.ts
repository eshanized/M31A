import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RemoteStateStore } from './stateStore.js';
import { createPairingChallenge } from '../security/auth.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('RemoteStateStore', () => {
  let dataDir: string;
  let store: RemoteStateStore;

  beforeEach(() => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-store-'));
    store = new RemoteStateStore(dataDir);
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('handles corrupt JSON files gracefully and covers all store operations', () => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(store.configPath, '{not-json');
    expect(store.getConfig().version).toBe(1);

    writeFileSync(store.authPath, JSON.stringify({ invalid: true }));
    expect(store.getAuthState().pairedUsers).toEqual([]);

    // Pairing challenge lifecycle including consume when absent and clear
    store.consumePendingPairing();
    const challenge = createPairingChallenge(10_000, 100);
    store.setPendingPairing(challenge.record);
    expect(store.getAuthState().pendingPairing?.codeHash).toBe(
      challenge.record.codeHash,
    );
    store.consumePendingPairing(200);
    expect(store.getAuthState().pendingPairing?.consumedAt).toBe(200);
    store.clearPendingPairing();
    expect(store.getAuthState().pendingPairing).toBeUndefined();

    // Paired users: upsert, revoke missing, revoke existing, revokeAll
    store.upsertPairedUser({ telegramUserId: 1, chatId: 1, pairedAt: 10 });
    store.upsertPairedUser({ telegramUserId: 2, chatId: 2, pairedAt: 20 });
    expect(store.revokePairedUser(999)).toBe(false);
    expect(store.revokePairedUser(1)).toBe(true);
    expect(store.revokeAllPairedUsers()).toBe(1);
    expect(store.listPairedUsers()).toEqual([]);

    // Workspaces remove missing
    expect(store.removeWorkspace('missing').removed).toBe(false);

    // Sessions filter & upsert
    store.upsertSession({
      sessionId: 's1',
      telegramUserId: 10,
      chatId: 10,
      workspaceId: 'ws-a',
      workspacePath: '/tmp/a',
      createdAt: 100,
      lastActivityAt: 100,
      currentTaskId: 't-active',
    });
    store.upsertSession({
      sessionId: 's2',
      telegramUserId: 20,
      chatId: 20,
      workspaceId: 'ws-b',
      workspacePath: '/tmp/b',
      createdAt: 200,
      lastActivityAt: 200,
    });
    expect(store.listSessions({ telegramUserId: 10 })).toHaveLength(1);
    expect(store.listSessions({ workspaceId: 'ws-b' })).toHaveLength(1);

    // Tasks filter, limit, update, and markInFlightTasksInterrupted
    store.upsertTask({
      taskId: 't-done',
      telegramUserId: 10,
      chatId: 10,
      workspaceId: 'ws-a',
      sessionId: 's1',
      prompt: 'done',
      status: 'succeeded',
      createdAt: 100,
      lastActivityAt: 100,
      toolEvents: [],
    });
    store.upsertTask({
      taskId: 't-active',
      telegramUserId: 10,
      chatId: 10,
      workspaceId: 'ws-a',
      sessionId: 's1',
      prompt: 'running',
      status: 'running',
      createdAt: 200,
      lastActivityAt: 200,
      toolEvents: [],
    });
    store.upsertTask({
      taskId: 't-other',
      telegramUserId: 20,
      chatId: 20,
      workspaceId: 'ws-b',
      sessionId: 's2',
      prompt: 'other',
      status: 'queued',
      createdAt: 300,
      lastActivityAt: 300,
      toolEvents: [],
    });

    expect(store.listTasks({ sessionId: 's1' })).toHaveLength(2);
    expect(store.listTasks({ telegramUserId: 10 })).toHaveLength(2);
    expect(store.listTasks({ workspaceId: 'ws-a', limit: 1 })).toHaveLength(1);

    const interrupted = store.markInFlightTasksInterrupted(999);
    expect(interrupted.map((t) => t.taskId).sort()).toEqual([
      't-active',
      't-other',
    ]);
    expect(store.getSession('s1')?.currentTaskId).toBeUndefined();
    expect(store.markInFlightTasksInterrupted(1000)).toEqual([]);

    // Idempotency store expiration, atomic claim, conflict, failure release, and crash cleanup
    store.saveIdempotencyRecord({
      key: 'k-expired',
      method: 'POST',
      path: '/v1/tasks',
      statusCode: 202,
      body: { ok: true },
      now: 100,
      ttlMs: 50,
    });
    expect(store.getIdempotencyRecord('k-expired', 200)).toBeUndefined();
    store.saveIdempotencyRecord({
      key: 'k-valid',
      method: 'POST',
      path: '/v1/tasks',
      statusCode: 202,
      body: { ok: true },
      now: 100,
      ttlMs: 500,
    });
    expect(store.getIdempotencyRecord('k-valid', 200)?.statusCode).toBe(202);

    const claim1 = store.claimIdempotencyRecord({
      key: 'k-atomic',
      method: 'POST',
      path: '/v1/tasks',
      telegramUserId: 10,
      requestHash: 'hash-a',
      gatewayClaimId: 'gw-1',
      now: 1000,
    });
    expect(claim1.outcome).toBe('claimed');
    if (claim1.outcome !== 'claimed') {
      throw new Error('expected claimed');
    }

    // Concurrent claim while active in-process returns in_progress
    expect(
      store.claimIdempotencyRecord({
        key: 'k-atomic',
        method: 'POST',
        path: '/v1/tasks',
        telegramUserId: 10,
        requestHash: 'hash-a',
        gatewayClaimId: 'gw-1',
        now: 1001,
      }).outcome,
    ).toBe('in_progress');

    // Different user or different payload returns conflict
    expect(
      store.claimIdempotencyRecord({
        key: 'k-atomic',
        method: 'POST',
        path: '/v1/tasks',
        telegramUserId: 20,
        requestHash: 'hash-a',
        gatewayClaimId: 'gw-1',
        now: 1001,
      }).outcome,
    ).toBe('conflict');
    expect(
      store.claimIdempotencyRecord({
        key: 'k-atomic',
        method: 'POST',
        path: '/v1/tasks',
        telegramUserId: 10,
        requestHash: 'hash-b',
        gatewayClaimId: 'gw-1',
        now: 1001,
      }).outcome,
    ).toBe('conflict');

    // Release on failure lets retry claim cleanly
    expect(
      store.releaseIdempotencyClaim('k-atomic', claim1.claimToken, 1002),
    ).toBe(true);
    const claim2 = store.claimIdempotencyRecord({
      key: 'k-atomic',
      method: 'POST',
      path: '/v1/tasks',
      telegramUserId: 10,
      requestHash: 'hash-a',
      gatewayClaimId: 'gw-1',
      now: 1003,
    });
    expect(claim2.outcome).toBe('claimed');
    if (claim2.outcome !== 'claimed') {
      throw new Error('expected claimed');
    }

    store.completeIdempotencyRecord({
      key: 'k-atomic',
      claimToken: claim2.claimToken,
      method: 'POST',
      path: '/v1/tasks',
      telegramUserId: 10,
      requestHash: 'hash-a',
      gatewayClaimId: 'gw-1',
      statusCode: 202,
      body: { ok: true, taskId: 't_1' },
      now: 1004,
    });
    const completed = store.claimIdempotencyRecord({
      key: 'k-atomic',
      method: 'POST',
      path: '/v1/tasks',
      telegramUserId: 10,
      requestHash: 'hash-a',
      gatewayClaimId: 'gw-1',
      now: 1005,
    });
    expect(completed.outcome).toBe('completed');

    // Abandoned in_progress record from a crashed prior gateway is cleared on restart
    const store2 = new RemoteStateStore(dataDir);
    store2.claimIdempotencyRecord({
      key: 'k-abandoned',
      method: 'POST',
      path: '/v1/tasks',
      telegramUserId: 10,
      requestHash: 'hash-z',
      gatewayClaimId: 'dead-gw',
      now: 1010,
    });
    expect(store.clearAbandonedIdempotencyClaims('gw-2', 1020)).toBe(1);
  });
});
