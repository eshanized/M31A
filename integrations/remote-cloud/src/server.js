import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { TELEGRAM_BOT_COMMANDS } from './commands.js';
import { createCloudHandlers } from './handlers.js';
import { RemoteCloudStore } from './store.js';
import { redactBotToken, TelegramBotApiClient } from './telegramApi.js';

const MAX_HTTP_BODY_BYTES = 256 * 1024;
const TUNNEL_REQUEST_TIMEOUT_MS = 35_000;

function writeJson(res, status, body) {
  if (res.writableEnded) {
    return;
  }
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > MAX_HTTP_BODY_BYTES) {
      const err = new Error('Payload too large.');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) {
    return {};
  }
  return JSON.parse(text);
}

function constantTimeStringEqual(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function createRemoteCloudServer(options) {
  const store = options.store ?? new RemoteCloudStore(options.dataDir);
  const telegramApi =
    options.telegramApi ??
    new TelegramBotApiClient({
      botToken: options.botToken ?? '',
      fetchImpl: options.fetchImpl,
    });
  const logger = options.logger ?? (() => {});
  const host = options.host ?? '0.0.0.0';
  const port = options.port ?? 8787;
  const webhookSecret = options.webhookSecret;
  let botUsername = options.botUsername;

  const activeTunnels = new Map();
  const pendingTunnelRequests = new Map();

  async function dispatchToGateway(gatewayId, method, path, opts = {}) {
    const tunnel = activeTunnels.get(gatewayId);
    if (!tunnel || tunnel.ws.readyState !== WebSocket.OPEN) {
      return {
        ok: false,
        status: 503,
        error: `Local M31A gateway (${gatewayId}) is offline. Run "m31a remote connect" on your workstation.`,
      };
    }

    const requestId = `req_${randomBytes(8).toString('hex')}`;
    const headers = opts.idempotencyKey
      ? { 'x-idempotency-key': String(opts.idempotencyKey) }
      : undefined;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingTunnelRequests.delete(requestId);
        resolve({
          ok: false,
          status: 504,
          error: 'Timed out waiting for local M31A gateway response.',
        });
      }, options.requestTimeoutMs ?? TUNNEL_REQUEST_TIMEOUT_MS);
      timer.unref?.();

      pendingTunnelRequests.set(requestId, { gatewayId, resolve, timer });
      try {
        tunnel.ws.send(
          JSON.stringify({
            type: 'tunnel_request',
            requestId,
            method,
            path,
            ...(headers ? { headers } : {}),
            ...(opts.body !== undefined ? { body: opts.body } : {}),
          }),
        );
      } catch (err) {
        clearTimeout(timer);
        pendingTunnelRequests.delete(requestId);
        resolve({
          ok: false,
          status: 502,
          error: `Failed sending request over tunnel: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    });
  }

  const handlers = createCloudHandlers({
    store,
    telegramApi,
    dispatchToGateway,
    logger,
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  wss.on('connection', (ws) => {
    let authedGatewayId = null;
    const authTimer = setTimeout(() => {
      if (!authedGatewayId) {
        ws.send(
          JSON.stringify({
            type: 'auth_error',
            message: 'Authentication timeout.',
          }),
        );
        ws.close(4001, 'Auth timeout');
      }
    }, 5000);
    authTimer.unref?.();

    ws.on('message', (data) => {
      const rawText = typeof data === 'string' ? data : data.toString('utf8');
      let frame;
      try {
        frame = JSON.parse(rawText);
      } catch {
        return;
      }
      if (!frame || typeof frame !== 'object') {
        return;
      }

      if (!authedGatewayId) {
        if (frame.type !== 'auth') {
          ws.send(
            JSON.stringify({
              type: 'auth_error',
              message: 'Expected auth frame.',
            }),
          );
          ws.close(4002, 'Unauthenticated');
          return;
        }
        const result = store.authenticateTunnel(
          frame.gatewayId,
          frame.tunnelSecret,
        );
        if (!result.ok) {
          ws.send(
            JSON.stringify({ type: 'auth_error', message: result.reason }),
          );
          ws.close(4003, 'Unauthorized');
          return;
        }

        clearTimeout(authTimer);
        authedGatewayId = frame.gatewayId;
        const previous = activeTunnels.get(authedGatewayId);
        if (previous && previous.ws !== ws) {
          previous.ws.close(4000, 'Replaced by newer connection');
        }
        activeTunnels.set(authedGatewayId, { ws, connectedAt: Date.now() });
        ws.send(
          JSON.stringify({
            type: 'auth_ok',
            ...(botUsername ? { botUsername } : {}),
          }),
        );
        return;
      }

      if (frame.type === 'pong') {
        return;
      }

      if (
        frame.type === 'tunnel_response' &&
        typeof frame.requestId === 'string'
      ) {
        const pending = pendingTunnelRequests.get(frame.requestId);
        if (pending && pending.gatewayId === authedGatewayId) {
          clearTimeout(pending.timer);
          pendingTunnelRequests.delete(frame.requestId);
          const status = typeof frame.status === 'number' ? frame.status : 500;
          const ok = status >= 200 && status < 300;
          pending.resolve(
            ok
              ? { ok: true, status, data: frame.body }
              : {
                  ok: false,
                  status,
                  data: frame.body,
                  error:
                    frame.body?.error ||
                    frame.body?.message ||
                    `Gateway returned status ${status}`,
                },
          );
        }
        return;
      }

      if (
        frame.type === 'telegram_api' &&
        typeof frame.requestId === 'string'
      ) {
        void handleRelayedTelegramApi(authedGatewayId, ws, frame);
      }
    });

    ws.once('close', () => {
      clearTimeout(authTimer);
      if (authedGatewayId) {
        const current = activeTunnels.get(authedGatewayId);
        if (current && current.ws === ws) {
          activeTunnels.delete(authedGatewayId);
        }
        for (const [reqId, pending] of pendingTunnelRequests.entries()) {
          if (pending.gatewayId === authedGatewayId) {
            clearTimeout(pending.timer);
            pendingTunnelRequests.delete(reqId);
            pending.resolve({
              ok: false,
              status: 503,
              error: 'Local M31A gateway disconnected mid-request.',
            });
          }
        }
      }
    });
  });

  async function handleRelayedTelegramApi(gatewayId, ws, frame) {
    const allowedMethod =
      frame.method === 'sendMessage' || frame.method === 'editMessageText';
    const chatId = frame.payload?.chat_id;
    if (!allowedMethod || typeof chatId !== 'number') {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'telegram_api_result',
            requestId: frame.requestId,
            response: {
              ok: false,
              error_code: 400,
              description: 'Invalid Telegram API method or chat_id.',
            },
          }),
        );
      }
      return;
    }

    if (!store.isChatAuthorizedForGateway(gatewayId, chatId)) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'telegram_api_result',
            requestId: frame.requestId,
            response: {
              ok: false,
              error_code: 403,
              description: 'Chat is not paired with this gateway.',
            },
          }),
        );
      }
      return;
    }

    const response = await telegramApi.callMethod(frame.method, frame.payload);
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'telegram_api_result',
          requestId: frame.requestId,
          response,
        }),
      );
    }
  }

  const httpServer = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (method === 'GET' && url.pathname === '/health') {
      writeJson(res, 200, {
        ok: true,
        ...(botUsername ? { botUsername } : {}),
        activeTunnels: activeTunnels.size,
        pairedUsers: store.listPairedCount(),
      });
      return;
    }

    if (method === 'POST' && url.pathname === '/telegram/webhook') {
      if (!webhookSecret) {
        writeJson(res, 503, {
          error: 'Webhook authentication secret is not configured.',
        });
        return;
      }
      const incomingSecret = String(
        req.headers['x-telegram-bot-api-secret-token'] ?? '',
      );
      if (!constantTimeStringEqual(incomingSecret, webhookSecret)) {
        writeJson(res, 403, { error: 'Invalid webhook secret token.' });
        return;
      }
      try {
        const update = await readJsonBody(req);
        await handlers.processUpdate(update);
        writeJson(res, 200, { ok: true });
      } catch (err) {
        const status = err?.statusCode ?? 400;
        writeJson(res, status, {
          error: err instanceof Error ? err.message : 'Bad request',
        });
      }
      return;
    }

    writeJson(res, 404, { error: 'Not found.' });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/ws/tunnel') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  const pingInterval = setInterval(() => {
    for (const tunnel of activeTunnels.values()) {
      if (tunnel.ws.readyState === WebSocket.OPEN) {
        tunnel.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }
  }, 25_000);
  pingInterval.unref?.();

  let polling = false;
  let pollTimer = null;

  async function start() {
    if (options.botToken) {
      if (!botUsername) {
        const me = await telegramApi.getMe();
        if (me?.ok && me.result?.username) {
          botUsername = me.result.username;
        }
      }
      await telegramApi.setMyCommands(TELEGRAM_BOT_COMMANDS).catch(() => {});
    }

    const bound = await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, () => {
        httpServer.off('error', reject);
        resolve(httpServer.address());
      });
    });

    const boundPort = typeof bound === 'object' && bound ? bound.port : port;
    const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    return {
      host,
      port: boundPort,
      endpoint: `http://${displayHost}:${boundPort}`,
      botUsername,
    };
  }

  function startPolling() {
    if (polling) {
      return;
    }
    polling = true;
    let offset = 0;

    const tick = async () => {
      if (!polling) {
        return;
      }
      let nextDelay = 200;
      try {
        const resp = await telegramApi.getUpdates({
          offset,
          timeout: 25,
          allowed_updates: ['message', 'callback_query'],
        });
        if (resp?.ok && Array.isArray(resp.result)) {
          for (const upd of resp.result) {
            if (typeof upd.update_id === 'number') {
              offset = Math.max(offset, upd.update_id + 1);
            }
            try {
              await handlers.processUpdate(upd);
            } catch (err) {
              logger(
                redactBotToken(
                  `update handler error: ${err instanceof Error ? err.message : String(err)}`,
                  options.botToken,
                ),
              );
            }
          }
        } else if (!resp?.ok) {
          logger(
            redactBotToken(
              `getUpdates error: ${resp?.description ?? 'unknown'}`,
              options.botToken,
            ),
          );
          nextDelay = 3000;
        }
      } catch (err) {
        logger(
          redactBotToken(
            `polling exception: ${err instanceof Error ? err.message : String(err)}`,
            options.botToken,
          ),
        );
        nextDelay = 3000;
      }
      if (polling) {
        pollTimer = setTimeout(() => {
          void tick();
        }, nextDelay);
        pollTimer.unref?.();
      }
    };

    void tick();
  }

  async function stop() {
    polling = false;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    clearInterval(pingInterval);
    for (const tunnel of activeTunnels.values()) {
      tunnel.ws.close(1001, 'Server shutting down');
    }
    activeTunnels.clear();
    await new Promise((resolve) => wss.close(() => resolve()));
    httpServer.closeAllConnections?.();
    await new Promise((resolve) => httpServer.close(() => resolve()));
  }

  return {
    store,
    handlers,
    telegramApi,
    dispatchToGateway,
    start,
    startPolling,
    stop,
  };
}
