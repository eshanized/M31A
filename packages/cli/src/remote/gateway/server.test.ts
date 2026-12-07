import { Server } from 'node:http';
import { PassThrough, Readable, Writable } from 'node:stream';
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as acp from '@agentclientprotocol/sdk';
import {
  MemoryRemoteSecretStore,
  REMOTE_API_VERSION,
  RemoteGatewayServer,
  RemoteStateStore,
  TELEGRAM_BOT_TOKEN_ACCOUNT,
  buildWorkspaceEntry,
  createPairingChallenge,
  discoverRemoteGateway,
} from '../index.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

interface MockAcpHarness {
  newSessionCount: number;
  loadSessionCount: number;
  prompts: Array<{ sessionId: string; text: string }>;
  cancelledSessions: string[];
  mode: 'normal' | 'permission' | 'hang_until_cancel' | 'crash_on_prompt';
  crashTransport?: () => void;
  transportFactory: () => Promise<{
    stream: acp.Stream;
    dispose: () => Promise<void>;
  }>;
}

function createMockAcpHarness(): MockAcpHarness {
  const harness: MockAcpHarness = {
    newSessionCount: 0,
    loadSessionCount: 0,
    prompts: [],
    cancelledSessions: [],
    mode: 'normal',
    transportFactory: async () => {
      const clientToAgent = new PassThrough();
      const agentToClient = new PassThrough();

      const clientStream = acp.ndJsonStream(
        Writable.toWeb(clientToAgent) as WritableStream<Uint8Array>,
        Readable.toWeb(agentToClient) as ReadableStream<Uint8Array>,
      );
      const agentStream = acp.ndJsonStream(
        Writable.toWeb(agentToClient) as WritableStream<Uint8Array>,
        Readable.toWeb(clientToAgent) as ReadableStream<Uint8Array>,
      );

      let pendingCancelResolve: (() => void) | undefined;
      let sessionCounter = 0;

      new acp.AgentSideConnection(
        (conn) => ({
          async initialize() {
            return {
              protocolVersion: acp.PROTOCOL_VERSION,
              authMethods: [{ id: 'nvidia-nim', name: 'NVIDIA NIM' }],
              agentCapabilities: { loadSession: true },
            };
          },
          async authenticate() {
            return {};
          },
          async newSession() {
            harness.newSessionCount += 1;
            sessionCounter += 1;
            return { sessionId: `acp-sess-${sessionCounter}` };
          },
          async loadSession(req) {
            harness.loadSessionCount += 1;
            // Replay old history to verify adapter suppresses it during loadSession
            await conn.sessionUpdate({
              sessionId: req.sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: '[replayed]' },
              },
            });
            return {};
          },
          async prompt(req) {
            const text = req.prompt
              .map((p: acp.ContentBlock) => (p.type === 'text' ? p.text : ''))
              .join('');
            harness.prompts.push({ sessionId: req.sessionId, text });

            if (harness.mode === 'crash_on_prompt') {
              clientToAgent.destroy();
              agentToClient.destroy();
              throw new Error('ACP pipe closed');
            }

            if (harness.mode === 'hang_until_cancel') {
              await new Promise<void>((resolve) => {
                pendingCancelResolve = resolve;
              });
              return { stopReason: 'cancelled' };
            }

            if (harness.mode === 'permission') {
              await conn.sessionUpdate({
                sessionId: req.sessionId,
                update: {
                  sessionUpdate: 'tool_call',
                  toolCallId: 'tc-edit',
                  status: 'pending',
                  title: 'Edit src/app.ts',
                  kind: 'edit',
                },
              });
              const perm = await conn.requestPermission({
                sessionId: req.sessionId,
                options: [
                  {
                    optionId: 'proceed_once',
                    name: 'Allow once',
                    kind: 'allow_once',
                  },
                  {
                    optionId: 'cancel',
                    name: 'Reject',
                    kind: 'reject_once',
                  },
                ],
                toolCall: {
                  toolCallId: 'tc-edit',
                  status: 'pending',
                  title: 'Edit src/app.ts',
                  kind: 'edit',
                  locations: [{ path: 'src/app.ts' }],
                  content: [
                    {
                      type: 'diff',
                      path: 'src/app.ts',
                      oldText: 'const x = 1;',
                      newText: 'const x = 2;',
                    },
                  ],
                },
              });

              if (
                perm.outcome.outcome === 'selected' &&
                perm.outcome.optionId === 'proceed_once'
              ) {
                await conn.sessionUpdate({
                  sessionId: req.sessionId,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: {
                      type: 'text',
                      text: 'Applied edit after approval.',
                    },
                  },
                });
                return { stopReason: 'end_turn' };
              }
              if (perm.outcome.outcome === 'cancelled') {
                return { stopReason: 'cancelled' };
              }
              await conn.sessionUpdate({
                sessionId: req.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: {
                    type: 'text',
                    text: 'Edit was rejected by user.',
                  },
                },
              });
              return { stopReason: 'end_turn' };
            }

            await conn.sessionUpdate({
              sessionId: req.sessionId,
              update: {
                sessionUpdate: 'agent_thought_chunk',
                content: { type: 'text', text: 'SECRET_INTERNAL_THOUGHT' },
              },
            });
            await conn.sessionUpdate({
              sessionId: req.sessionId,
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'tc-read',
                status: 'completed',
                title: 'Read package.json',
                kind: 'read',
              },
            });
            await conn.sessionUpdate({
              sessionId: req.sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: `Reply to: ${text}` },
              },
            });
            return { stopReason: 'end_turn' };
          },
          async cancel(req) {
            harness.cancelledSessions.push(req.sessionId);
            pendingCancelResolve?.();
          },
        }),
        agentStream,
      );

      harness.crashTransport = () => {
        clientToAgent.destroy();
        agentToClient.destroy();
      };

      return {
        stream: clientStream,
        dispose: async () => {
          clientToAgent.destroy();
          agentToClient.destroy();
        },
      };
    },
  };
  return harness;
}

async function waitFor<T>(
  fn: () => Promise<T | undefined>,
  timeoutMs = 3000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== undefined) {
      return val;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition');
}

describe('RemoteGatewayServer', () => {
  let dataDir: string;
  let workspaceDir: string;
  let server: RemoteGatewayServer | undefined;
  let secretStore: MemoryRemoteSecretStore;
  const gatewaySecret = 'test-gateway-secret-0123456789abcdef';

  beforeEach(async () => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-remote-gw-'));
    workspaceDir = mkdtempSync(join(TEST_ROOT, 'm31a-remote-ws-'));
    mkdirSync(join(workspaceDir, 'src'), { recursive: true });
    secretStore = new MemoryRemoteSecretStore();
    await secretStore.setSecret(
      TELEGRAM_BOT_TOKEN_ACCOUNT,
      '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef',
    );
    const store = new RemoteStateStore(dataDir);
    store.upsertWorkspace(
      buildWorkspaceEntry({ id: 'm31a', name: 'M31A', path: workspaceDir }),
    );
  });

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = undefined;
    }
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('enforces auth, single-use pairing, workspace allowlist, and duplicate lock prevention', async () => {
    const harness = createMockAcpHarness();
    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
      fetchImpl: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 101 } }),
      }),
    });
    const runtime = await server.start();
    expect(discoverRemoteGateway({ dataDir })?.port).toBe(runtime.port);

    // Duplicate server in same dataDir must be rejected
    const duplicate = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
    });
    await expect(duplicate.start()).rejects.toThrow(/already running/);

    // Health endpoint requires no auth
    const healthRes = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/health`,
    );
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    expect(healthJson['status']).toBe('ok');

    // Missing or wrong bearer token fails with 401
    const unauthRes = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/workspaces?telegramUserId=42`,
    );
    expect(unauthRes.status).toBe(401);

    // Unpaired user fails with 403
    const unpairedRes = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/workspaces?telegramUserId=42`,
      { headers: { Authorization: `Bearer ${gatewaySecret}` } },
    );
    expect(unpairedRes.status).toBe(403);

    // Pairing with single-use code
    const challenge = createPairingChallenge(60_000);
    server.store.setPendingPairing(challenge.record);

    const badPair = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/pair`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 42,
          chatId: 42,
          code: 'wrong-code',
        }),
      },
    );
    expect(badPair.status).toBe(403);

    const goodPair = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/pair`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 42,
          chatId: 42,
          code: challenge.code,
        }),
      },
    );
    expect(goodPair.status).toBe(200);

    // Reusing the same pairing code by another user must fail
    const reusePair = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/pair`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 99,
          chatId: 99,
          code: challenge.code,
        }),
      },
    );
    expect(reusePair.status).toBe(403);

    // Arbitrary workspace path / unregistered ID rejected
    const badWsTask = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 42,
          chatId: 42,
          workspaceId: '../../etc',
          prompt: 'hello',
        }),
      },
    );
    expect(badWsTask.status).toBe(400);

    const unknownWsTask = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 42,
          chatId: 42,
          workspaceId: 'unregistered',
          prompt: 'hello',
        }),
      },
    );
    expect(unknownWsTask.status).toBe(403);
  });

  it('executes tasks via ACP, enforces idempotency, serializes per session, and restores sessions across restart', async () => {
    const harness = createMockAcpHarness();
    const sentMessages: Array<{ url: string; body: Record<string, unknown> }> =
      [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      sentMessages.push({
        url,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { message_id: sentMessages.length },
        }),
      };
    });

    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
      fetchImpl: fetchMock,
    });
    const runtime = await server.start();
    const challenge = createPairingChallenge(60_000);
    server.store.setPendingPairing(challenge.record);
    await fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/pair`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${gatewaySecret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        telegramUserId: 1001,
        chatId: 1001,
        code: challenge.code,
      }),
    });

    // Submit task with updateId 555
    const submitRes1 = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 1001,
          chatId: 1001,
          updateId: 555,
          workspaceId: 'm31a',
          prompt: 'Inspect architecture',
        }),
      },
    );
    expect(submitRes1.status).toBe(202);
    const body1 = (await submitRes1.json()) as {
      task: { taskId: string; sessionId: string };
    };

    // Duplicate updateId 555 must return cached response without creating a second task
    const submitResDup = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 1001,
          chatId: 1001,
          updateId: 555,
          workspaceId: 'm31a',
          prompt: 'Inspect architecture',
        }),
      },
    );
    expect(submitResDup.status).toBe(202);
    const bodyDup = (await submitResDup.json()) as {
      task: { taskId: string };
    };
    expect(bodyDup.task.taskId).toBe(body1.task.taskId);

    const completedTask = await waitFor(async () => {
      const r = await fetch(
        `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks/${body1.task.taskId}?telegramUserId=1001`,
        { headers: { Authorization: `Bearer ${gatewaySecret}` } },
      );
      const j = (await r.json()) as {
        task: { status: string; finalResponse?: string };
      };
      return j.task.status === 'succeeded' ? j.task : undefined;
    });

    expect(completedTask.finalResponse).toBe('Reply to: Inspect architecture');
    expect(completedTask.finalResponse).not.toContain(
      'SECRET_INTERNAL_THOUGHT',
    );
    expect(harness.prompts).toHaveLength(1);
    expect(
      sentMessages.some((m) =>
        String(m.body['text'] ?? '').includes('SECRET_INTERNAL_THOUGHT'),
      ),
    ).toBe(false);

    // Restart gateway and submit follow-up in the same session -> must call loadSession, not newSession
    const savedSessionId = body1.task.sessionId;
    await server.stop();
    server = undefined;

    const harness2 = createMockAcpHarness();
    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness2.transportFactory,
      fetchImpl: fetchMock,
    });
    const runtime2 = await server.start();

    const submitFollowUp = await fetch(
      `${runtime2.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 1001,
          chatId: 1001,
          updateId: 556,
          workspaceId: 'm31a',
          sessionId: savedSessionId,
          prompt: 'Follow up question',
        }),
      },
    );
    expect(submitFollowUp.status).toBe(202);

    const followBody = (await submitFollowUp.json()) as {
      task: { taskId: string; sessionId: string };
    };
    expect(followBody.task.sessionId).toBe(savedSessionId);

    await waitFor(async () => {
      const r = await fetch(
        `${runtime2.endpoint}/${REMOTE_API_VERSION}/tasks/${followBody.task.taskId}?telegramUserId=1001`,
        { headers: { Authorization: `Bearer ${gatewaySecret}` } },
      );
      const j = (await r.json()) as { task: { status: string } };
      return j.task.status === 'succeeded' ? j.task : undefined;
    });

    expect(harness2.newSessionCount).toBe(0);
    expect(harness2.loadSessionCount).toBe(1);
  });

  it('handles permission approval/rejection, authorization checks, cancellation, and notification failures', async () => {
    const harness = createMockAcpHarness();
    harness.mode = 'permission';

    const approvalButtons: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        reply_markup?: {
          inline_keyboard?: Array<Array<{ callback_data: string }>>;
        };
      };
      const rows = payload.reply_markup?.inline_keyboard ?? [];
      for (const row of rows) {
        for (const btn of row) {
          if (btn.callback_data.startsWith('ap:')) {
            approvalButtons.push(btn.callback_data);
          }
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 9 } }),
      };
    });

    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
      fetchImpl: fetchMock,
    });
    const runtime = await server.start();

    server.store.upsertPairedUser({
      telegramUserId: 2001,
      chatId: 2001,
      pairedAt: Date.now(),
    });
    server.store.upsertPairedUser({
      telegramUserId: 2002,
      chatId: 2002,
      pairedAt: Date.now(),
    });

    const submitRes = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 2001,
          chatId: 2001,
          workspaceId: 'm31a',
          prompt: 'Edit src/app.ts',
        }),
      },
    );
    const { task } = (await submitRes.json()) as { task: { taskId: string } };

    const waitingTask = await waitFor(async () => {
      const r = await fetch(
        `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks/${task.taskId}?telegramUserId=2001`,
        { headers: { Authorization: `Bearer ${gatewaySecret}` } },
      );
      const j = (await r.json()) as { task: { status: string } };
      return j.task.status === 'waiting_approval' ? j.task : undefined;
    });
    expect(waitingTask.status).toBe('waiting_approval');
    expect(approvalButtons.length).toBe(2);
    for (const cb of approvalButtons) {
      expect(Buffer.byteLength(cb, 'utf8')).toBeLessThanOrEqual(64);
    }

    const approvalId = approvalButtons[0].split(':')[2];

    // Wrong user cannot approve
    const forbiddenApprove = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/approvals/${approvalId}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 2002,
          chatId: 2002,
          decision: 'allow_once',
        }),
      },
    );
    expect(forbiddenApprove.status).toBe(403);

    // Valid user approves
    const okApprove = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/approvals/${approvalId}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 2001,
          chatId: 2001,
          decision: 'allow_once',
        }),
      },
    );
    expect(okApprove.status).toBe(200);

    // Replay approval must return 409 (single-use)
    const replayApprove = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/approvals/${approvalId}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 2001,
          chatId: 2001,
          decision: 'allow_once',
        }),
      },
    );
    expect(replayApprove.status).toBe(409);

    const finished = await waitFor(async () => {
      const r = await fetch(
        `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks/${task.taskId}?telegramUserId=2001`,
        { headers: { Authorization: `Bearer ${gatewaySecret}` } },
      );
      const j = (await r.json()) as {
        task: { status: string; finalResponse?: string };
      };
      return j.task.status === 'succeeded' ? j.task : undefined;
    });
    expect(finished.finalResponse).toContain('Applied edit after approval.');

    // Verify cancellation while running and notification failures don't break execution
    await server.stop();
    const failingFetch = vi.fn().mockRejectedValue(new Error('network down'));
    harness.mode = 'hang_until_cancel';
    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
      fetchImpl: failingFetch,
    });
    const runtime2 = await server.start();

    const submitCancel = await fetch(
      `${runtime2.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 2001,
          chatId: 2001,
          workspaceId: 'm31a',
          prompt: 'Long running task',
        }),
      },
    );
    const { task: cancelTarget } = (await submitCancel.json()) as {
      task: { taskId: string };
    };

    await waitFor(async () => {
      const r = await fetch(
        `${runtime2.endpoint}/${REMOTE_API_VERSION}/tasks/${cancelTarget.taskId}?telegramUserId=2001`,
        { headers: { Authorization: `Bearer ${gatewaySecret}` } },
      );
      const j = (await r.json()) as { task: { status: string } };
      return j.task.status === 'running' ? j.task : undefined;
    });

    const cancelRes = await fetch(
      `${runtime2.endpoint}/${REMOTE_API_VERSION}/tasks/${cancelTarget.taskId}/cancel`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${gatewaySecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          telegramUserId: 2001,
          chatId: 2001,
        }),
      },
    );
    expect(cancelRes.status).toBe(200);

    const cancelled = await waitFor(async () => {
      const r = await fetch(
        `${runtime2.endpoint}/${REMOTE_API_VERSION}/tasks/${cancelTarget.taskId}?telegramUserId=2001`,
        { headers: { Authorization: `Bearer ${gatewaySecret}` } },
      );
      const j = (await r.json()) as { task: { status: string } };
      return j.task.status === 'cancelled' ? j.task : undefined;
    });
    expect(cancelled.status).toBe('cancelled');
  });

  it('marks incomplete tasks from a prior crash as interrupted on startup', async () => {
    const store = new RemoteStateStore(dataDir);
    store.upsertTask({
      taskId: 'task_leftover',
      telegramUserId: 3001,
      chatId: 3001,
      workspaceId: 'm31a',
      sessionId: 'sess-leftover',
      prompt: 'Incomplete work',
      status: 'running',
      createdAt: Date.now() - 10_000,
      lastActivityAt: Date.now() - 5_000,
      toolEvents: [],
    });

    const harness = createMockAcpHarness();
    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
    });
    await server.start();

    const recovered = store.getTask('task_leftover');
    expect(recovered?.status).toBe('interrupted');
    expect(harness.prompts).toHaveLength(0);
  });

  it('covers all remaining HTTP routes, validation errors, idempotency, rate limiting, and status info', async () => {
    // Starting without secret in store throws
    const noSecretServer = new RemoteGatewayServer({
      dataDir,
      port: 0,
      secretStore: new MemoryRemoteSecretStore(),
    });
    await expect(noSecretServer.start()).rejects.toThrow(
      /authentication secret is not configured/,
    );

    const harness = createMockAcpHarness();
    const logs: string[] = [];
    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      secretStore,
      acpTransportFactory: harness.transportFactory,
      rateLimitMaxRequests: 50,
      rateLimitWindowMs: 60_000,
      logger: (m) => logs.push(m),
      fetchImpl: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 1 } }),
      }),
    });
    // Store secret in secretStore so start() loads it
    await secretStore.setSecret('gateway-auth-secret', gatewaySecret);
    const runtime = await server.start();
    // Idempotent start() returns existing runtime
    expect(await server.start()).toBe(runtime);
    expect(server.info).toBe(runtime);
    expect(server.getStatus().running).toBe(true);

    const authHeaders = {
      Authorization: `Bearer ${gatewaySecret}`,
      'content-type': 'application/json',
    };

    // Malformed JSON and large payload (413)
    const badJson = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/pair`,
      {
        method: 'POST',
        headers: authHeaders,
        body: '{bad',
      },
    );
    expect(badJson.status).toBe(400);

    const tooLarge = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/pair`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ big: 'x'.repeat(270_000) }),
      },
    );
    expect(tooLarge.status).toBe(413);

    // Pair with updateId and replay idempotency
    const challenge = createPairingChallenge(60_000);
    server.store.setPendingPairing(challenge.record);
    const p1 = await fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/pair`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        telegramUserId: 4001,
        chatId: 4001,
        updateId: 801,
        code: challenge.code,
        label: 'TestUser',
      }),
    });
    expect(p1.status).toBe(200);
    const p1Dup = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/pair`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          telegramUserId: 4001,
          chatId: 4001,
          updateId: 801,
          code: challenge.code,
        }),
      },
    );
    expect(p1Dup.status).toBe(200);

    // GET /v1/workspaces missing query vs valid
    expect(
      (
        await fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/workspaces`, {
          headers: authHeaders,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/workspaces?telegramUserId=4001`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(200);

    // Sessions: GET missing param, POST create + idempotency + bad workspace, GET/:id, POST/:id/resume
    expect(
      (
        await fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/sessions`, {
          headers: authHeaders,
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/sessions`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            telegramUserId: 4001,
            chatId: 4001,
            workspaceId: 'missing',
          }),
        })
      ).status,
    ).toBe(403);

    const createSess = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          telegramUserId: 4001,
          chatId: 4001,
          updateId: 802,
          workspaceId: 'm31a',
          title: 'My Session',
        }),
      },
    );
    expect(createSess.status).toBe(201);
    const { session } = (await createSess.json()) as {
      session: { sessionId: string };
    };
    const createSessDup = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          telegramUserId: 4001,
          chatId: 4001,
          updateId: 802,
          workspaceId: 'm31a',
        }),
      },
    );
    expect(createSessDup.status).toBe(201);

    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions?telegramUserId=4001&workspaceId=m31a`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(200);

    // Session GET variants (400, 404, 403, 200)
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions/${session.sessionId}`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions/nope?telegramUserId=4001`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(404);
    server.store.upsertPairedUser({
      telegramUserId: 4002,
      chatId: 4002,
      pairedAt: Date.now(),
    });
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions/${session.sessionId}?telegramUserId=4002`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions/${session.sessionId}?telegramUserId=4001`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(200);

    // Resume session variants (400 missing workspaceId on unknown, 403 bad ws, 200 ok)
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions/unknown-sess/resume`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ telegramUserId: 4001, chatId: 4001 }),
          },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions/unknown-sess/resume`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              telegramUserId: 4001,
              chatId: 4001,
              workspaceId: 'nope',
            }),
          },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions/${session.sessionId}/resume`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ telegramUserId: 4001, chatId: 4001 }),
          },
        )
      ).status,
    ).toBe(200);

    // Tasks GET, summary, result, and 400/404/403 checks
    expect(
      (
        await fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`, {
          headers: authHeaders,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks?telegramUserId=4001&limit=5`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(200);

    const submitTask = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          telegramUserId: 4001,
          chatId: 4001,
          workspaceId: 'm31a',
          sessionId: session.sessionId,
          prompt: 'Quick check',
        }),
      },
    );
    const { task: tInfo } = (await submitTask.json()) as {
      task: { taskId: string };
    };
    await waitFor(async () => {
      const r = await fetch(
        `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks/${tInfo.taskId}?telegramUserId=4001`,
        { headers: authHeaders },
      );
      const j = (await r.json()) as { task: { status: string } };
      return j.task.status === 'succeeded' ? j.task : undefined;
    });

    // Summary & Result routes (400, 404, 403, 200 latest & explicit id)
    for (const suffix of ['summary', 'result', '']) {
      const base = `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`;
      const pathPart = suffix
        ? `/${tInfo.taskId}/${suffix}`
        : `/${tInfo.taskId}`;
      expect(
        (await fetch(`${base}${pathPart}`, { headers: authHeaders })).status,
      ).toBe(400);
      expect(
        (
          await fetch(
            `${base}${suffix ? `/missing/${suffix}` : '/missing'}?telegramUserId=4001`,
            { headers: authHeaders },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(`${base}${pathPart}?telegramUserId=4002`, {
            headers: authHeaders,
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}${pathPart}?telegramUserId=4001`, {
            headers: authHeaders,
          })
        ).status,
      ).toBe(200);
    }
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks/latest/summary?telegramUserId=4001`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks/latest/result?telegramUserId=4001`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(200);

    // Cancel active when none running -> 404
    expect(
      (
        await fetch(
          `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks/active/cancel`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ telegramUserId: 4001, chatId: 4001 }),
          },
        )
      ).status,
    ).toBe(404);

    // Approval idempotency with X-Idempotency-Key
    const aprRes1 = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/approvals/unknown_apr`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'X-Idempotency-Key': 'apr-key-1' },
        body: JSON.stringify({
          telegramUserId: 4001,
          chatId: 4001,
          decision: 'reject',
        }),
      },
    );
    expect(aprRes1.status).toBe(404);

    // Unknown route -> 404
    expect(
      (
        await fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/unknown-route`, {
          headers: authHeaders,
        })
      ).status,
    ).toBe(404);

    // Disconnect revokes user
    const discRes = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/disconnect`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ telegramUserId: 4001, chatId: 4001 }),
      },
    );
    expect(discRes.status).toBe(200);
    expect(server.store.isPairedUser(4001)).toBe(false);

    // ACP crash triggers handleAcpCrash callback cleanly
    harness.crashTransport?.();
    await new Promise((r) => setTimeout(r, 40));

    // Trigger 429 rate limit
    const rateLimitedServer = new RemoteGatewayServer({
      dataDir: mkdtempSync(join(TEST_ROOT, 'm31a-rl-')),
      port: 0,
      gatewaySecret,
      secretStore,
      rateLimitMaxRequests: 1,
      rateLimitWindowMs: 60_000,
    });
    const rlRuntime = await rateLimitedServer.start();
    try {
      const r1 = await fetch(
        `${rlRuntime.endpoint}/${REMOTE_API_VERSION}/health`,
      );
      expect(r1.status).toBe(200);
      const r2 = await fetch(
        `${rlRuntime.endpoint}/${REMOTE_API_VERSION}/health`,
      );
      expect(r2.status).toBe(429);
    } finally {
      await rateLimitedServer.stop();
    }

    expect(logs.length).toBeGreaterThan(0);
  });

  it('covers approval idempotency cache hit, 413 oversized payload, 500 error redaction, crash callback, and idempotent stop', async () => {
    const harness = createMockAcpHarness();
    const logs: string[] = [];
    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 1 } }),
      })),
      logger: (m) => logs.push(m),
    });

    // getStatus before start
    expect(server.getStatus().running).toBe(false);
    expect(server.info).toBeUndefined();

    const runtime = await server.start();
    // Calling start() while already running returns existing runtime
    expect(await server.start()).toBe(runtime);

    // Pair user 5001
    const challenge = createPairingChallenge(60_000);
    server.store.setPendingPairing(challenge.record);
    const authHeaders = {
      Authorization: `Bearer ${gatewaySecret}`,
      'content-type': 'application/json',
    };
    await fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/pair`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        telegramUserId: 5001,
        chatId: 5001,
        code: challenge.code,
      }),
    });

    // Oversized body triggers 413
    const hugeResp = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/pair`,
      {
        method: 'POST',
        headers: authHeaders,
        body: 'x'.repeat(260 * 1024),
      },
    );
    expect(hugeResp.status).toBe(413);

    // Create a pending approval via taskManager + resolve with updateId twice (hit cache lines 861-863 & 879-886)
    harness.mode = 'permission';
    const submitRes = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          telegramUserId: 5001,
          chatId: 5001,
          workspaceId: 'm31a',
          prompt: 'trigger permission',
        }),
      },
    );
    expect(submitRes.status).toBe(202);
    let pendingAprId = '';
    for (let i = 0; i < 40; i += 1) {
      const pending = server.approvalManager.listPending({
        telegramUserId: 5001,
      });
      if (pending.length > 0) {
        pendingAprId = pending[0].approvalId;
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(pendingAprId).not.toBe('');

    const aprFirst = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/approvals/${pendingAprId}`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          telegramUserId: 5001,
          chatId: 5001,
          decision: 'allow_once',
          updateId: 8801,
        }),
      },
    );
    expect(aprFirst.status).toBe(200);

    const aprCached = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/approvals/${pendingAprId}`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          telegramUserId: 5001,
          chatId: 5001,
          decision: 'allow_once',
          updateId: 8801,
        }),
      },
    );
    expect(aprCached.status).toBe(200);
    expect((await aprCached.json()) as { status: string }).toMatchObject({
      status: 'approved',
    });

    // Trigger generic 500 catch with non-Error thrown value containing gatewaySecret
    const spy = vi
      .spyOn(server.store, 'listSessions')
      .mockImplementationOnce(() => {
        throw new Error(`unexpected ${gatewaySecret}`);
      });
    const err500 = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/sessions?telegramUserId=5001`,
      { headers: authHeaders },
    );
    expect(err500.status).toBe(500);
    const errBody = (await err500.json()) as { error: string };
    expect(errBody.error).not.toContain(gatewaySecret);
    spy.mockRestore();

    const spyNonErr = vi
      .spyOn(server.taskManager, 'submitTask')
      .mockRejectedValueOnce('raw-non-error-secret');
    const err500Raw = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          telegramUserId: 5001,
          chatId: 5001,
          workspaceId: 'm31a',
          prompt: 'boom',
        }),
      },
    );
    expect(err500Raw.status).toBe(500);
    spyNonErr.mockRestore();

    // Exercise ACP callbacks on server & writeJson writableEnded guard & idempotent stop
    const priv = server as unknown as {
      acpClient: {
        options: {
          callbacks: {
            onProcessCrash?: (reason: string) => void;
            onLog?: (msg: string) => void;
          };
        };
      };
      taskManager: {
        options: {
          onLog?: (msg: string) => void;
        };
      };
      writeJson: (
        res: { writableEnded: boolean },
        status: number,
        body: unknown,
      ) => void;
    };
    priv.acpClient.options.callbacks.onLog?.('acp debug message');
    priv.taskManager.options.onLog?.('task manager debug message');
    priv.acpClient.options.callbacks.onProcessCrash?.('simulated crash');
    priv.writeJson({ writableEnded: true }, 200, { ok: true });
    await new Promise((r) => setTimeout(r, 20));

    await server.stop();
    await server.stop();
    server = undefined;
    expect(logs.some((l) => l.includes('simulated crash'))).toBe(true);

    // Reject if server.address() is non-Tcp (null/string)
    const addrSpy = vi
      .spyOn(Server.prototype, 'address')
      .mockReturnValueOnce(null);
    const badBindServer = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
    });
    await expect(badBindServer.start()).rejects.toThrow(
      /failed to bind a TCP address/,
    );
    addrSpy.mockRestore();
    await badBindServer.stop();

    // Rollback lock and server cleanly when cloud relay connection fails
    const badCloudServer = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      cloudUrl: 'http://127.0.0.1:1',
      connectToCloud: true,
    });
    await expect(badCloudServer.start()).rejects.toThrow();
    expect(discoverRemoteGateway({ dataDir })).toBeUndefined();
    await badCloudServer.stop();
  });

  it('acquires lock before task recovery, preserves active tasks under contention, cleans up lock on startup failures, and prevents concurrent owners', async () => {
    const harness = createMockAcpHarness();
    harness.mode = 'hang_until_cancel';

    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
      fetchImpl: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 1 } }),
      }),
    });
    const runtime1 = await server.start();

    server.store.upsertPairedUser({
      telegramUserId: 7001,
      chatId: 7001,
      pairedAt: Date.now(),
    });

    // Seed tasks in all non-terminal in-flight states owned by Gateway 1
    const storeReader = new RemoteStateStore(dataDir);
    for (const [idx, status] of (
      ['accepted', 'queued', 'running', 'waiting_approval'] as const
    ).entries()) {
      storeReader.upsertTask({
        taskId: `task_active_${status}`,
        telegramUserId: 7001,
        chatId: 7001,
        workspaceId: 'm31a',
        sessionId: `sess_${idx}`,
        prompt: `Work ${status}`,
        status,
        createdAt: Date.now() - idx * 100,
        lastActivityAt: Date.now(),
        toolEvents: [],
      });
    }

    // Competing gateway B fails to acquire lock AND must NOT mark any of Gateway A's tasks interrupted
    const competing = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
    });
    const initSpy = vi.spyOn(competing.taskManager, 'initialize');
    await expect(competing.start()).rejects.toThrow(/already running/);
    expect(initSpy).not.toHaveBeenCalled();

    for (const status of [
      'accepted',
      'queued',
      'running',
      'waiting_approval',
    ] as const) {
      expect(storeReader.getTask(`task_active_${status}`)?.status).toBe(status);
    }
    // Lock still belongs to Gateway 1
    expect(discoverRemoteGateway({ dataDir })?.port).toBe(runtime1.port);

    // Shutdown Gateway 1, then verify a subsequent gateway CAN start and recovers interrupted tasks
    await server.stop();
    server = undefined;
    expect(discoverRemoteGateway({ dataDir })).toBeUndefined();

    // Failed initialization releases lock cleanly
    const failInitGw = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
    });
    vi.spyOn(failInitGw.taskManager, 'initialize').mockImplementationOnce(
      () => {
        throw new Error('simulated recovery failure');
      },
    );
    await expect(failInitGw.start()).rejects.toThrow(
      /simulated recovery failure/,
    );
    expect(discoverRemoteGateway({ dataDir })).toBeUndefined();
    await failInitGw.stop();

    // Failed listener startup (port already in use) releases lock cleanly
    const blocker = new Server();
    await new Promise<void>((resolve) => {
      blocker.listen(0, '127.0.0.1', () => resolve());
    });
    const occupiedPort = (blocker.address() as { port: number }).port;
    try {
      const failListenGw = new RemoteGatewayServer({
        dataDir,
        port: occupiedPort,
        gatewaySecret,
        secretStore,
        acpTransportFactory: harness.transportFactory,
      });
      await expect(failListenGw.start()).rejects.toThrow();
      expect(discoverRemoteGateway({ dataDir })).toBeUndefined();
      await failListenGw.stop();
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }

    // Concurrent startup attempts cannot both become owners
    const gwA = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
    });
    const gwB = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
    });
    const gwC = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: harness.transportFactory,
    });

    const results = await Promise.allSettled([
      gwA.start(),
      gwB.start(),
      gwC.start(),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);

    // Recovered tasks from the crashed/stopped run are marked interrupted by the single winner
    for (const status of [
      'accepted',
      'queued',
      'running',
      'waiting_approval',
    ] as const) {
      expect(storeReader.getTask(`task_active_${status}`)?.status).toBe(
        'interrupted',
      );
    }

    await Promise.all([gwA.stop(), gwB.stop(), gwC.stop()]);
    expect(discoverRemoteGateway({ dataDir })).toBeUndefined();
  });

  it('enforces atomic concurrent task submission idempotency, failure retry, user isolation, and direct taskManager deduplication', async () => {
    const baseHarness = createMockAcpHarness();
    let releaseNewSession: (() => void) | undefined;
    let gateNewSession = true;
    let failNextNewSession = false;

    const gatedTransportFactory = async () => {
      const base = await baseHarness.transportFactory();
      const origStream = base.stream;
      void origStream;
      return base;
    };

    server = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore,
      acpTransportFactory: gatedTransportFactory,
      fetchImpl: vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 1 } }),
      }),
    });

    const origNewSession = server.acpClient.newSession.bind(server.acpClient);
    vi.spyOn(server.acpClient, 'newSession').mockImplementation(
      async (wsPath: string) => {
        if (failNextNewSession) {
          failNextNewSession = false;
          throw new Error('transient ACP startup failure');
        }
        if (gateNewSession) {
          gateNewSession = false;
          await new Promise<void>((resolve) => {
            releaseNewSession = resolve;
          });
        }
        return origNewSession(wsPath);
      },
    );

    const runtime = await server.start();
    server.store.upsertPairedUser({
      telegramUserId: 8001,
      chatId: 8001,
      pairedAt: Date.now(),
    });
    server.store.upsertPairedUser({
      telegramUserId: 8002,
      chatId: 8002,
      pairedAt: Date.now(),
    });

    const headers = {
      Authorization: `Bearer ${gatewaySecret}`,
      'content-type': 'application/json',
      'X-Idempotency-Key': 'concurrent-key-1',
    };

    // Fire two simultaneous POST /v1/tasks requests with the same idempotency key
    const p1 = fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        telegramUserId: 8001,
        chatId: 8001,
        workspaceId: 'm31a',
        prompt: 'Concurrent prompt',
      }),
    });
    const gateRelease = await waitFor(async () => releaseNewSession);
    const p2 = fetch(`${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        telegramUserId: 8001,
        chatId: 8001,
        workspaceId: 'm31a',
        prompt: 'Concurrent prompt',
      }),
    });

    const res2 = await p2;
    expect(res2.status).toBe(409);
    const body2 = (await res2.json()) as {
      ok: boolean;
      inProgress?: boolean;
      status?: string;
    };
    expect(body2.ok).toBe(false);
    expect(body2.inProgress).toBe(true);
    expect(body2.status).toBe('in_progress');

    gateRelease();
    const res1 = await p1;
    expect(res1.status).toBe(202);
    const body1 = (await res1.json()) as {
      task: { taskId: string; sessionId: string };
    };

    // Wait for prompt execution to settle
    await waitFor(async () => {
      const t = server!.store.getTask(body1.task.taskId);
      return t?.status === 'succeeded' ? t : undefined;
    });

    expect(baseHarness.newSessionCount).toBe(1);
    expect(baseHarness.prompts).toHaveLength(1);
    expect(server.store.listTasks({ telegramUserId: 8001 })).toHaveLength(1);

    // Retry after completion returns original 202 response without creating a second task
    const resRetry = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          telegramUserId: 8001,
          chatId: 8001,
          workspaceId: 'm31a',
          prompt: 'Concurrent prompt',
        }),
      },
    );
    expect(resRetry.status).toBe(202);
    const bodyRetry = (await resRetry.json()) as {
      task: { taskId: string; sessionId: string };
    };
    expect(bodyRetry.task.taskId).toBe(body1.task.taskId);
    expect(bodyRetry.task.sessionId).toBe(body1.task.sessionId);
    expect(server.store.listTasks({ telegramUserId: 8001 })).toHaveLength(1);

    // Different user with the SAME X-Idempotency-Key gets an isolated execution and cannot see user 8001's task
    const otherUserRes = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          telegramUserId: 8002,
          chatId: 8002,
          workspaceId: 'm31a',
          prompt: 'Concurrent prompt',
        }),
      },
    );
    expect(otherUserRes.status).toBe(202);
    const otherBody = (await otherUserRes.json()) as {
      task: { taskId: string };
    };
    expect(otherBody.task.taskId).not.toBe(body1.task.taskId);

    // Same user reusing key with different payload gets 409 conflict
    const mismatchRes = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          telegramUserId: 8001,
          chatId: 8001,
          workspaceId: 'm31a',
          prompt: 'Different prompt on same key',
        }),
      },
    );
    expect(mismatchRes.status).toBe(409);

    // Failed submission releases claim so retry succeeds
    failNextNewSession = true;
    const failHeaders = {
      Authorization: `Bearer ${gatewaySecret}`,
      'content-type': 'application/json',
      'X-Idempotency-Key': 'retry-after-fail-key',
    };
    const failedSubmit = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: failHeaders,
        body: JSON.stringify({
          telegramUserId: 8001,
          chatId: 8001,
          workspaceId: 'm31a',
          prompt: 'Retryable prompt',
        }),
      },
    );
    expect(failedSubmit.status).toBe(500);

    const recoveredSubmit = await fetch(
      `${runtime.endpoint}/${REMOTE_API_VERSION}/tasks`,
      {
        method: 'POST',
        headers: failHeaders,
        body: JSON.stringify({
          telegramUserId: 8001,
          chatId: 8001,
          workspaceId: 'm31a',
          prompt: 'Retryable prompt',
        }),
      },
    );
    expect(recoveredSubmit.status).toBe(202);

    // Direct concurrent taskManager.submitTask calls with same idempotencyKey produce 1 task
    const ws = server.store.getConfig().workspaces[0];
    const [tmA, tmB] = await Promise.all([
      server.taskManager.submitTask({
        telegramUserId: 8001,
        chatId: 8001,
        workspace: ws,
        prompt: 'Direct TM concurrent',
        idempotencyKey: 'direct-tm-idem-1',
      }),
      server.taskManager.submitTask({
        telegramUserId: 8001,
        chatId: 8001,
        workspace: ws,
        prompt: 'Direct TM concurrent',
        idempotencyKey: 'direct-tm-idem-1',
      }),
    ]);
    expect(tmA.task.taskId).toBe(tmB.task.taskId);
    expect(tmA.session.sessionId).toBe(tmB.session.sessionId);
  });

  it('reports degraded notification capability on startup and health when no outbound transport is configured', async () => {
    const noTokenStore = new MemoryRemoteSecretStore();
    const logs: string[] = [];
    const degradedGw = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret,
      secretStore: noTokenStore,
      logger: (m) => logs.push(m),
    });
    const rt = await degradedGw.start();
    try {
      expect(degradedGw.getStatus().outboundNotificationsReady).toBe(false);
      expect(degradedGw.getStatus().notificationTransport).toBe('none');
      expect(
        logs.some((l) =>
          l.includes('no outbound Telegram transport configured'),
        ),
      ).toBe(true);

      const healthRes = await fetch(
        `${rt.endpoint}/${REMOTE_API_VERSION}/health`,
      );
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as Record<string, unknown>;
      expect(healthBody['outboundNotificationsReady']).toBe(false);
      expect(healthBody['notificationTransport']).toBe('none');
    } finally {
      await degradedGw.stop();
    }
  });
});
