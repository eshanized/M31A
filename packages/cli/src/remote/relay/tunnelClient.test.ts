import { PassThrough, Readable, Writable } from 'node:stream';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as acp from '@agentclientprotocol/sdk';
import {
  MemoryRemoteSecretStore,
  RemoteGatewayServer,
  createPairingChallenge,
} from '../index.js';
import { RelayTunnelClient, toRelayWebSocketUrl } from './tunnelClient.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('RelayTunnelClient & End-to-End Hosted Cloud Relay', () => {
  let dataDir: string;
  let workspaceDir: string;
  let cloudDir: string;
  const cleanupCallbacks: Array<() => Promise<void>> = [];

  beforeEach(() => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-relay-gw-'));
    workspaceDir = mkdtempSync(join(TEST_ROOT, 'm31a-relay-ws-'));
    cloudDir = mkdtempSync(join(TEST_ROOT, 'm31a-relay-cloud-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanupCallbacks.splice(0)) {
      await fn();
    }
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(workspaceDir, { recursive: true, force: true });
    rmSync(cloudDir, { recursive: true, force: true });
  });

  it('converts cloud URLs cleanly and reports offline telegram API errors', async () => {
    expect(toRelayWebSocketUrl('https://remote.m31a.dev')).toBe(
      'wss://remote.m31a.dev/ws/tunnel',
    );
    expect(toRelayWebSocketUrl('http://127.0.0.1:8787/')).toBe(
      'ws://127.0.0.1:8787/ws/tunnel',
    );
    expect(toRelayWebSocketUrl('wss://remote.m31a.dev/ws/tunnel')).toBe(
      'wss://remote.m31a.dev/ws/tunnel',
    );
    expect(() => toRelayWebSocketUrl('ftp://invalid')).toThrow(/Unsupported/);

    const offlineClient = new RelayTunnelClient({
      cloudUrl: 'http://127.0.0.1:8787',
      gatewayId: 'gw_offline1234',
      tunnelSecret: 'tunnel_secret_offline_12345',
      localEndpoint: 'http://127.0.0.1:38470',
      localGatewaySecret: 'local_secret_123456',
    });
    const res = await offlineClient.callTelegramApi('sendMessage', {
      chat_id: 1,
      text: 'hi',
    });
    expect(res.ok).toBe(false);
    await offlineClient.close();
  });

  it('runs full live end-to-end flow: Telegram webhook -> Remote Cloud WebSocket -> Local Gateway -> ACP approval -> Relayed Telegram notification', async () => {
    const cloudModulePath = new URL(
      '../../../../../integrations/remote-cloud/src/server.js',
      import.meta.url,
    ).href;
    const { createRemoteCloudServer } = (await import(cloudModulePath)) as {
      createRemoteCloudServer: (opts: {
        dataDir: string;
        host: string;
        port: number;
        botToken: string;
        webhookSecret: string;
        fetchImpl: typeof fetch;
      }) => {
        start(): Promise<{ endpoint: string; botUsername?: string }>;
        stop(): Promise<void>;
      };
    };

    const telegramSent: Array<{
      chat_id: number;
      text: string;
      reply_markup?: unknown;
    }> = [];
    const telegramEdited: Array<{
      chat_id: number;
      message_id: number;
      text: string;
    }> = [];

    const cloud = createRemoteCloudServer({
      dataDir: cloudDir,
      host: '127.0.0.1',
      port: 0,
      botToken: '123456:ABCDEFGHIJKLMNOPQRSTUVWX',
      webhookSecret: 'e2e-hook-secret',
      fetchImpl: (async (url: string, init?: RequestInit) => {
        const body = init?.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : {};
        if (url.endsWith('/getMe')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              result: { username: 'M31ALiveBot' },
            }),
          };
        }
        if (url.endsWith('/sendMessage')) {
          telegramSent.push(
            body as { chat_id: number; text: string; reply_markup?: unknown },
          );
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              result: { message_id: telegramSent.length },
            }),
          };
        }
        if (url.endsWith('/editMessageText')) {
          telegramEdited.push(
            body as { chat_id: number; message_id: number; text: string },
          );
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              result: { message_id: Number(body['message_id'] ?? 1) },
            }),
          };
        }
        if (url.endsWith('/answerCallbackQuery')) {
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: false, status: 404, json: async () => ({ ok: false }) };
      }) as unknown as typeof fetch,
    });
    const cloudInfo = await cloud.start();
    cleanupCallbacks.push(() => cloud.stop());

    // Local gateway using NO local bot token (notifications relay strictly through Remote Cloud)
    const secretStore = new MemoryRemoteSecretStore();
    const gateway = new RemoteGatewayServer({
      dataDir,
      port: 0,
      gatewaySecret: 'local-gw-secret-value-1234',
      cloudUrl: cloudInfo.endpoint,
      connectToCloud: true,
      secretStore,
      acpTransportFactory: async () => {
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

        new acp.AgentSideConnection(
          (conn) => ({
            async initialize() {
              return {
                protocolVersion: acp.PROTOCOL_VERSION,
                authMethods: [{ id: 'nvidia-nim', name: 'NIM' }],
                agentCapabilities: { loadSession: true },
              };
            },
            async authenticate() {
              return {};
            },
            async newSession() {
              return { sessionId: 'acp-e2e-sess-1' };
            },
            async loadSession() {
              return {};
            },
            async prompt(req) {
              const perm = await conn.requestPermission({
                sessionId: req.sessionId,
                options: [
                  {
                    optionId: 'proceed_once',
                    name: 'Allow',
                    kind: 'allow_once',
                  },
                  { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
                ],
                toolCall: {
                  toolCallId: 'tc-e2e',
                  title: 'Write test output',
                  kind: 'edit',
                  status: 'pending',
                },
              });
              const text =
                perm.outcome.outcome === 'selected' &&
                perm.outcome.optionId === 'proceed_once'
                  ? 'E2E relay execution completed cleanly!'
                  : 'Rejected.';
              await conn.sessionUpdate({
                sessionId: req.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text },
                },
              });
              return { stopReason: 'end_turn' };
            },
            async cancel() {},
          }),
          agentStream,
        );

        return {
          stream: clientStream,
          dispose: async () => {
            clientStream.writable.abort().catch(() => undefined);
          },
        };
      },
    });

    gateway.store.upsertWorkspace({
      id: 'm31a',
      name: 'M31A',
      path: workspaceDir,
      addedAt: Date.now(),
    });
    const pairing = createPairingChallenge(60_000);
    gateway.store.setPendingPairing(pairing.record);

    const gwRuntime = await gateway.start();
    cleanupCallbacks.push(() => gateway.stop());

    expect(gwRuntime.botUsername).toBe('M31ALiveBot');
    expect(gwRuntime.gatewayId).toMatch(/^gw_/);
    expect(gateway.getStatus().tunnelConnected).toBe(true);

    const sendWebhook = async (payload: unknown) => {
      const resp = await fetch(`${cloudInfo.endpoint}/telegram/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'e2e-hook-secret',
        },
        body: JSON.stringify(payload),
      });
      expect(resp.status).toBe(200);
    };

    // 1. User opens deep link `/start pair_<gwId>_<code>` in Telegram
    await sendWebhook({
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: 7001, type: 'private' },
        from: { id: 7001, is_bot: false, username: 'alice' },
        text: `/start pair_${gwRuntime.gatewayId}_${pairing.code}`,
      },
    });
    expect(telegramSent.at(-1)?.text).toContain('auto-selected');
    expect(telegramSent.at(-1)?.text).toContain('m31a');

    // 2. User sends plain text prompt in Telegram
    await sendWebhook({
      update_id: 2,
      message: {
        message_id: 2,
        chat: { id: 7001, type: 'private' },
        from: { id: 7001, is_bot: false, username: 'alice' },
        text: 'Apply fix cleanly',
      },
    });

    // 3. Wait for permission request message to arrive via cloud relay
    let approvalCallbackData = '';
    for (let i = 0; i < 60; i += 1) {
      for (const m of telegramSent) {
        if (
          typeof m.reply_markup === 'object' &&
          m.reply_markup !== null &&
          'inline_keyboard' in m.reply_markup
        ) {
          const kb = (
            m.reply_markup as {
              inline_keyboard: Array<Array<{ callback_data: string }>>;
            }
          ).inline_keyboard;
          const match = kb
            .flat()
            .find((b) => b.callback_data.startsWith('ap:a:'));
          if (match) {
            approvalCallbackData = match.callback_data;
            break;
          }
        }
      }
      if (approvalCallbackData) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(approvalCallbackData).toMatch(/^ap:a:/);

    // 4. User taps Allow Once in Telegram
    await sendWebhook({
      update_id: 3,
      callback_query: {
        id: 'cb-e2e-1',
        from: { id: 7001, is_bot: false },
        data: approvalCallbackData,
        message: {
          message_id: 99,
          text: 'M31A Permission Request',
          chat: { id: 7001, type: 'private' },
        },
      },
    });

    // 5. Wait for completion notification routed back through Cloud Relay
    for (let i = 0; i < 60; i += 1) {
      if (
        telegramSent.some((m) =>
          m.text.includes('E2E relay execution completed cleanly!'),
        )
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(
      telegramSent.some((m) =>
        m.text.includes('E2E relay execution completed cleanly!'),
      ),
    ).toBe(true);
    expect(telegramEdited.length).toBeGreaterThanOrEqual(1);
  });
});
