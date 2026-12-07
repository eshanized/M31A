import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCloudPairInput } from '../src/commands.js';
import { createRemoteCloudServer } from '../src/server.js';
import { RemoteCloudStore } from '../src/store.js';
import { redactBotToken, TelegramBotApiClient } from '../src/telegramApi.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('M31A Remote Cloud Service', () => {
  let tempDir;
  let servers = [];

  beforeEach(() => {
    tempDir = mkdtempSync(join(TEST_ROOT, 'm31a-remote-cloud-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const s of servers.splice(0)) {
      await s.stop();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('covers RemoteCloudStore TOFU auth, corruption recovery, pruning, and TelegramBotApiClient', async () => {
    writeFileSync(join(tempDir, 'cloud-state.json'), '{bad-json');
    const store = new RemoteCloudStore(tempDir);
    expect(store.listPairedCount()).toBe(0);

    // Invalid gatewayId & secret
    expect(store.authenticateTunnel('bad_id', 'x'.repeat(20)).ok).toBe(false);
    expect(store.authenticateTunnel('gw_12345678', 'short').ok).toBe(false);

    // First-use registration & replay mismatch
    expect(
      store.authenticateTunnel('gw_12345678', 'secret_token_abcdef_12345'),
    ).toMatchObject({ ok: true, registered: true });
    expect(
      store.authenticateTunnel('gw_12345678', 'secret_token_abcdef_12345'),
    ).toMatchObject({ ok: true, registered: false });
    expect(
      store.authenticateTunnel('gw_12345678', 'wrong_secret_abcdef_12345').ok,
    ).toBe(false);

    // Pruning bounds
    const smallStore = new RemoteCloudStore(tempDir, {
      maxProcessedUpdates: 5,
      maxTaskRefs: 5,
    });
    for (let i = 0; i < 8; i += 1) {
      smallStore.markUpdateProcessed(i + 1, 100, 'message');
      smallStore.upsertTaskRef({
        taskId: `t_${i}`,
        telegramUserId: 100,
        chatId: 100,
        gatewayId: 'gw_12345678',
        workspaceId: 'w1',
        sessionId: 's1',
        status: 'succeeded',
        promptPreview: 'hi',
        createdAt: 1,
        updatedAt: 1,
      });
    }
    expect(smallStore.isDuplicateUpdate(1)).toBe(false);
    expect(smallStore.isDuplicateUpdate(8)).toBe(true);

    expect(parseCloudPairInput('')).toBeNull();
    expect(parseCloudPairInput('bad-format')).toBeNull();
    expect(parseCloudPairInput('pair_gw_abcd1234_0123456789abcdef')).toEqual({
      gatewayId: 'gw_abcd1234',
      code: '0123456789abcdef',
    });
    expect(parseCloudPairInput('gw_abcd1234.0123456789abcdef')).toEqual({
      gatewayId: 'gw_abcd1234',
      code: '0123456789abcdef',
    });
    expect(parseCloudPairInput('gw_abcd1234 0123456789abcdef')).toEqual({
      gatewayId: 'gw_abcd1234',
      code: '0123456789abcdef',
    });

    const missingTokClient = new TelegramBotApiClient({});
    expect((await missingTokClient.getMe()).ok).toBe(false);

    const token = '123456:ABCDEFGHIJKLMNOPQRSTUVWX';
    expect(redactBotToken(`url /bot${token}/getMe`, token)).not.toContain(
      'ABCDEFGHIJKLMNOPQRSTUVWX',
    );
    const errClient = new TelegramBotApiClient({
      botToken: token,
      fetchImpl: async () => {
        throw new Error(`network fail /bot${token}/sendMessage`);
      },
    });
    const netErr = await errClient.sendMessage({ chat_id: 1, text: 'hi' });
    expect(netErr.ok).toBe(false);
    expect(netErr.description).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWX');

    const badJsonClient = new TelegramBotApiClient({
      botToken: token,
      fetchImpl: async () => ({
        status: 500,
        json: async () => 'not-object',
      }),
    });
    expect((await badJsonClient.getMe()).ok).toBe(false);
  });

  it('handles multi-tenant WebSocket tunnel relay, webhook security, outbound notification filtering, and bot commands', async () => {
    const sentMessages = [];
    const editedMessages = [];
    const callbackAnswers = [];
    let pollStep = 0;

    const cloud = createRemoteCloudServer({
      dataDir: tempDir,
      host: '127.0.0.1',
      port: 0,
      botToken: '123456:ABCDEFGHIJKLMNOPQRSTUVWX',
      webhookSecret: 'hook-secret-123',
      fetchImpl: async (url, init) => {
        const parsedBody = init?.body ? JSON.parse(init.body) : {};
        if (url.endsWith('/getMe')) {
          return {
            status: 200,
            json: async () => ({
              ok: true,
              result: { id: 123456, username: 'M31ARemoteTestBot' },
            }),
          };
        }
        if (url.endsWith('/getUpdates')) {
          pollStep += 1;
          if (pollStep === 1) {
            return {
              status: 200,
              json: async () => ({
                ok: true,
                result: [
                  {
                    update_id: 9999,
                    message: {
                      chat: { id: 1, type: 'group' },
                      from: { id: 1, is_bot: false },
                      text: 'hi',
                    },
                  },
                ],
              }),
            };
          }
          return {
            status: 200,
            json: async () => ({ ok: true, result: [] }),
          };
        }
        if (url.endsWith('/sendMessage')) {
          sentMessages.push(parsedBody);
          return {
            status: 200,
            json: async () => ({
              ok: true,
              result: { message_id: sentMessages.length },
            }),
          };
        }
        if (url.endsWith('/editMessageText')) {
          editedMessages.push(parsedBody);
          return {
            status: 200,
            json: async () => ({
              ok: true,
              result: { message_id: parsedBody.message_id },
            }),
          };
        }
        if (url.endsWith('/answerCallbackQuery')) {
          callbackAnswers.push(parsedBody);
          return { status: 200, json: async () => ({ ok: true }) };
        }
        if (url.endsWith('/setMyCommands')) {
          return { status: 200, json: async () => ({ ok: true }) };
        }
        return { status: 404, json: async () => ({ ok: false }) };
      },
    });
    servers.push(cloud);

    const runtime = await cloud.start();
    expect(runtime.botUsername).toBe('M31ARemoteTestBot');

    // Health check & webhook secret verification
    const health = await fetch(`${runtime.endpoint}/health`);
    expect(health.status).toBe(200);
    expect((await fetch(`${runtime.endpoint}/unknown`)).status).toBe(404);
    expect(
      (
        await fetch(`${runtime.endpoint}/telegram/webhook`, {
          method: 'POST',
          headers: { 'x-telegram-bot-api-secret-token': 'wrong' },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${runtime.endpoint}/telegram/webhook`, {
          method: 'POST',
          headers: { 'x-telegram-bot-api-secret-token': 'hook-secret-123' },
          body: '{bad',
        })
      ).status,
    ).toBe(400);

    // Connect a mock user gateway tunnel via WebSocket
    const gatewayId = 'gw_user0001';
    const ws = new WebSocket(
      `${runtime.endpoint.replace('http://', 'ws://')}/ws/tunnel`,
    );
    await new Promise((resolve, reject) => {
      ws.once('error', reject);
      ws.once('open', () => {
        ws.send(
          JSON.stringify({
            type: 'auth',
            gatewayId,
            tunnelSecret: 'tunnel_secret_token_value_123',
          }),
        );
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'auth_ok') {
          expect(msg.botUsername).toBe('M31ARemoteTestBot');
          resolve();
        }
        if (msg.type === 'tunnel_request') {
          let status = 200;
          let body = { ok: true };
          if (msg.path === '/v1/pair') {
            body = { ok: true, workspacesCount: 1 };
          } else if (msg.path.startsWith('/v1/workspaces')) {
            body = {
              ok: true,
              workspaces: [{ id: 'm31a', name: 'M31A', displayPath: '~/M31A' }],
            };
          } else if (msg.path === '/v1/tasks' && msg.method === 'POST') {
            status = 202;
            body = {
              ok: true,
              task: {
                taskId: 't_1',
                status: 'queued',
                workspaceId: 'm31a',
                sessionId: 's_1',
              },
              session: { sessionId: 's_1' },
            };
          } else if (msg.path === '/v1/sessions' && msg.method === 'POST') {
            body = {
              ok: true,
              session: { sessionId: 's_2', workspaceId: 'm31a' },
            };
          } else if (msg.path.startsWith('/v1/sessions?')) {
            body = {
              ok: true,
              sessions: [{ sessionId: 's_1', workspaceId: 'm31a' }],
            };
          } else if (msg.path.includes('/resume')) {
            body = {
              ok: true,
              session: { sessionId: 's_1', workspaceId: 'm31a' },
            };
          } else if (msg.path.startsWith('/v1/tasks?')) {
            body = {
              ok: true,
              gateway: { acpConnected: true, activeTasks: 0, queuedTasks: 0 },
              tasks: [
                {
                  taskId: 't_1',
                  workspaceId: 'm31a',
                  status: 'succeeded',
                  lastActivity: 'Completed (end_turn)',
                },
              ],
            };
          } else if (msg.path.endsWith('/summary?telegramUserId=1001')) {
            body = {
              ok: true,
              taskId: 't_1',
              status: 'succeeded',
              summary: 'All done.',
            };
          } else if (msg.path.endsWith('/result?telegramUserId=1001')) {
            body = {
              ok: true,
              taskId: 't_1',
              status: 'succeeded',
              finalResponse: 'Full diff applied.',
            };
          } else if (msg.path.includes('/cancel')) {
            body = { ok: true, message: 'Cancelled.' };
          } else if (msg.path.includes('/approvals/')) {
            body = { ok: true, status: 'approved' };
          }
          ws.send(
            JSON.stringify({
              type: 'tunnel_response',
              requestId: msg.requestId,
              status,
              body,
            }),
          );
        }
      });
    });

    const postWebhook = async (update) => {
      const r = await fetch(`${runtime.endpoint}/telegram/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'hook-secret-123',
        },
        body: JSON.stringify(update),
      });
      expect(r.status).toBe(200);
    };

    const msgUpdate = (updateId, text) => ({
      update_id: updateId,
      message: {
        message_id: updateId,
        chat: { id: 1001, type: 'private' },
        from: { id: 1001, is_bot: false, username: 'dev' },
        text,
      },
    });

    // Unpaired start & prompt -> warm welcome + pair prompt with buttons
    await postWebhook(msgUpdate(1, '/start'));
    expect(sentMessages.at(-1).text).toContain('Welcome');
    expect(sentMessages.at(-1).text).toContain('m31a remote connect');
    expect(sentMessages.at(-1).parse_mode).toBe('HTML');
    expect(
      sentMessages.at(-1).reply_markup.inline_keyboard.length,
    ).toBeGreaterThan(0);
    await postWebhook(msgUpdate(2, '/workspaces'));
    expect(sentMessages.at(-1).text).toContain('Not Paired');

    // Pair via deep-link /start payload -> auto-selects single workspace
    await postWebhook(msgUpdate(3, '/start pair_gw_user0001_0123456789abcdef'));
    expect(sentMessages.at(-1).text).toContain('m31a');
    expect(sentMessages.at(-1).text).toContain('auto-selected');

    // Outbound relayed notification fails with 403 for unauthorized chatId 9999, succeeds for 1001
    const relayCheck = async (reqId, chatId) =>
      new Promise((resolve) => {
        const handler = (raw) => {
          const frame = JSON.parse(raw.toString());
          if (
            frame.type === 'telegram_api_result' &&
            frame.requestId === reqId
          ) {
            ws.off('message', handler);
            resolve(frame.response);
          }
        };
        ws.on('message', handler);
        ws.send(
          JSON.stringify({
            type: 'telegram_api',
            requestId: reqId,
            method: 'sendMessage',
            payload: { chat_id: chatId, text: 'Relayed progress' },
          }),
        );
      });

    expect((await relayCheck('r_bad', 9999)).error_code).toBe(403);
    expect((await relayCheck('r_ok', 1001)).ok).toBe(true);
    expect(sentMessages.at(-1).text).toBe('Relayed progress');

    // Exercise command lifecycle over cloud relay
    await postWebhook(msgUpdate(4, '/workspaces'));
    await postWebhook(msgUpdate(5, '/use m31a'));
    await postWebhook(msgUpdate(6, 'Fix login bug'));
    await postWebhook(msgUpdate(7, '/new'));
    await postWebhook(msgUpdate(8, '/sessions'));
    await postWebhook(msgUpdate(9, '/resume s_1'));
    await postWebhook(msgUpdate(10, '/status'));
    expect(sentMessages.at(-1).text).toContain('M31A Remote Gateway Status');
    await postWebhook(msgUpdate(11, '/summary'));
    await postWebhook(msgUpdate(12, '/result'));
    expect(sentMessages.at(-1).text).toContain('Full diff applied.');
    await postWebhook(msgUpdate(13, '/cancel'));
    await postWebhook({
      update_id: 14,
      callback_query: {
        id: 'cb1',
        from: { id: 1001, is_bot: false },
        data: 'ap:a:apr_123456',
        message: {
          message_id: 50,
          text: 'Permission?',
          chat: { id: 1001, type: 'private' },
        },
      },
    });
    expect(callbackAnswers.at(-1).text).toContain('Allowed once');
    expect(editedMessages.at(-1).text).toContain('Allowed once');

    // Disconnect revokes
    await postWebhook(msgUpdate(15, '/disconnect'));
    expect(sentMessages.at(-1).text).toContain('Disconnected');

    // Polling tick fires cleanly
    cloud.startPolling();
    await new Promise((r) => setTimeout(r, 40));

    // Additional handler & protocol coverage: /help, invalid pair, /use errors, /status <id>, /task usage, offline error
    await postWebhook(msgUpdate(16, '/help'));
    await postWebhook(msgUpdate(17, '/pair'));
    await postWebhook(msgUpdate(18, '/pair gw_user0001.0123456789abcdef'));
    await postWebhook(msgUpdate(19, '/start'));
    await postWebhook(msgUpdate(20, '/use'));
    await postWebhook(msgUpdate(21, '/use missing-ws'));
    await postWebhook(msgUpdate(22, '/task'));
    await postWebhook(msgUpdate(23, '/task explicit prompt'));
    await postWebhook(msgUpdate(24, '/status t_1'));
    await postWebhook(msgUpdate(25, '/unknowncmd'));
    await postWebhook(msgUpdate(26, '   '));
    // Duplicate update_id ignored
    await postWebhook(msgUpdate(26, '   '));

    // Exercise inline UI action buttons
    const uiActions = [
      'ui:workspaces',
      'ui:ws:m31a',
      'ui:status',
      'ui:sessions',
      'ui:new',
      'ui:res:s_1',
      'ui:st:t_1',
      'ui:sum:latest',
      'ui:out:latest',
      'ui:can:t_1',
      'ui:help',
      'ui:pair_help',
    ];
    let nextUpdId = 100;
    for (const uiData of uiActions) {
      await postWebhook({
        update_id: nextUpdId,
        callback_query: {
          id: `cb_ui_${nextUpdId}`,
          from: { id: 1001, is_bot: false },
          data: uiData,
          message: {
            message_id: 90,
            text: 'Dashboard',
            chat: { id: 1001, type: 'private' },
          },
        },
      });
      nextUpdId += 1;
    }
    expect(callbackAnswers.length).toBeGreaterThanOrEqual(uiActions.length);

    // Close tunnel -> gateway offline 503 response
    ws.close();
    await new Promise((r) => setTimeout(r, 30));
    await postWebhook(msgUpdate(27, '/workspaces'));
    expect(sentMessages.at(-1).text).toContain('offline');
  });
});
