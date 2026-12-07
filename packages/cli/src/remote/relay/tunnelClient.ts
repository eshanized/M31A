import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { z } from 'zod';
import { redactRemoteSecrets } from '../security/secrets.js';
import type {
  TelegramApiResponse,
  TelegramEditMessageParams,
  TelegramSendMessageParams,
} from '../notifications/telegramNotifier.js';

const TunnelRequestFrameSchema = z.object({
  type: z.literal('tunnel_request'),
  requestId: z.string().min(1),
  method: z.enum(['GET', 'POST']),
  path: z.string().startsWith('/'),
  headers: z.record(z.string()).optional(),
  body: z.unknown().optional(),
});

const AuthOkFrameSchema = z.object({
  type: z.literal('auth_ok'),
  botUsername: z.string().optional(),
});

const AuthErrorFrameSchema = z.object({
  type: z.literal('auth_error'),
  message: z.string().optional(),
});

const TelegramApiResultFrameSchema = z.object({
  type: z.literal('telegram_api_result'),
  requestId: z.string().min(1),
  response: z.object({
    ok: z.boolean(),
    result: z
      .object({
        message_id: z.number().optional(),
      })
      .optional(),
    error_code: z.number().optional(),
    description: z.string().optional(),
    parameters: z
      .object({
        retry_after: z.number().optional(),
      })
      .optional(),
  }),
});

const PingFrameSchema = z.object({
  type: z.literal('ping'),
});

const InboundRelayFrameSchema = z.discriminatedUnion('type', [
  TunnelRequestFrameSchema,
  AuthOkFrameSchema,
  AuthErrorFrameSchema,
  TelegramApiResultFrameSchema,
  PingFrameSchema,
]);

export function toRelayWebSocketUrl(cloudUrl: string): string {
  const parsed = new URL(cloudUrl);
  if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:';
  } else if (parsed.protocol === 'http:') {
    parsed.protocol = 'ws:';
  } else if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
    throw new Error(`Unsupported cloud URL protocol: ${parsed.protocol}`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = cleanPath.endsWith('/ws/tunnel')
    ? cleanPath
    : `${cleanPath}/ws/tunnel`;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

export interface RelayTunnelClientOptions {
  cloudUrl: string;
  gatewayId: string;
  tunnelSecret: string;
  localEndpoint: string;
  localGatewaySecret: string;
  fetchImpl?: typeof fetch;
  onLog?: (message: string) => void;
  onStateChange?: (state: { connected: boolean; botUsername?: string }) => void;
  reconnectDelayMs?: number;
}

export class RelayTunnelClient {
  private ws: WebSocket | null = null;
  private closed = false;
  private connected = false;
  private botUsername?: string;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempts = 0;
  private readonly pendingTelegramRequests = new Map<
    string,
    {
      resolve: (res: TelegramApiResponse) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(private readonly options: RelayTunnelClientOptions) {}

  get isConnected(): boolean {
    return this.connected;
  }

  getBotUsername(): string | undefined {
    return this.botUsername;
  }

  private log(msg: string): void {
    const safe = redactRemoteSecrets(msg, [
      this.options.tunnelSecret,
      this.options.localGatewaySecret,
    ]);
    this.options.onLog?.(safe);
  }

  async connect(): Promise<{ botUsername?: string }> {
    this.closed = false;
    return this.openSocket();
  }

  private openSocket(): Promise<{ botUsername?: string }> {
    const wsUrl = toRelayWebSocketUrl(this.options.cloudUrl);

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      const failConnect = (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      const connectTimer = setTimeout(() => {
        ws.terminate();
        failConnect(
          new Error(`Timed out connecting to M31A remote cloud at ${wsUrl}`),
        );
      }, 10_000);
      connectTimer.unref?.();

      ws.once('open', () => {
        ws.send(
          JSON.stringify({
            type: 'auth',
            gatewayId: this.options.gatewayId,
            tunnelSecret: this.options.tunnelSecret,
          }),
        );
      });

      ws.on('message', (data) => {
        const rawText = typeof data === 'string' ? data : data.toString('utf8');
        let jsonVal: unknown;
        try {
          jsonVal = JSON.parse(rawText);
        } catch {
          return;
        }
        const parsed = InboundRelayFrameSchema.safeParse(jsonVal);
        if (!parsed.success) {
          return;
        }

        const frame = parsed.data;
        switch (frame.type) {
          case 'auth_ok': {
            clearTimeout(connectTimer);
            this.connected = true;
            this.reconnectAttempts = 0;
            this.botUsername = frame.botUsername;
            this.options.onStateChange?.({
              connected: true,
              botUsername: frame.botUsername,
            });
            if (!settled) {
              settled = true;
              resolve({ botUsername: frame.botUsername });
            }
            break;
          }
          case 'auth_error': {
            clearTimeout(connectTimer);
            const msg = frame.message ?? 'Relay authentication rejected.';
            this.connected = false;
            this.closed = true;
            ws.close();
            failConnect(new Error(msg));
            break;
          }
          case 'ping': {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'pong' }));
            }
            break;
          }
          case 'tunnel_request': {
            void this.forwardToLocalGateway(ws, frame);
            break;
          }
          case 'telegram_api_result': {
            const pending = this.pendingTelegramRequests.get(frame.requestId);
            if (pending) {
              clearTimeout(pending.timer);
              this.pendingTelegramRequests.delete(frame.requestId);
              pending.resolve(frame.response);
            }
            break;
          }
          default:
            break;
        }
      });

      ws.once('error', (err) => {
        clearTimeout(connectTimer);
        this.log(`relay socket error: ${err.message}`);
        failConnect(err);
      });

      ws.once('close', () => {
        clearTimeout(connectTimer);
        const wasConnected = this.connected;
        this.connected = false;
        if (this.ws === ws) {
          this.ws = null;
        }
        if (wasConnected) {
          this.options.onStateChange?.({
            connected: false,
            botUsername: this.botUsername,
          });
        }
        for (const [reqId, pending] of this.pendingTelegramRequests.entries()) {
          clearTimeout(pending.timer);
          pending.reject(new Error('Relay connection closed.'));
          this.pendingTelegramRequests.delete(reqId);
        }
        if (!settled) {
          failConnect(
            new Error('Relay WebSocket closed before auth completed.'),
          );
        }
        if (!this.closed) {
          this.scheduleReconnect();
        }
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) {
      return;
    }
    const baseMs = this.options.reconnectDelayMs ?? 1000;
    const delay = Math.min(baseMs * 2 ** this.reconnectAttempts, 15_000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.closed) {
        return;
      }
      void this.openSocket().catch((err: unknown) => {
        this.log(
          `relay reconnect attempt failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async forwardToLocalGateway(
    ws: WebSocket,
    frame: z.infer<typeof TunnelRequestFrameSchema>,
  ): Promise<void> {
    const fetchFn = this.options.fetchImpl ?? fetch;
    const targetUrl = `${this.options.localEndpoint.replace(/\/+$/, '')}${frame.path}`;
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.options.localGatewaySecret}`,
      ...(frame.headers?.['x-idempotency-key']
        ? { 'x-idempotency-key': frame.headers['x-idempotency-key'] }
        : {}),
      ...(frame.body !== undefined
        ? { 'content-type': 'application/json' }
        : {}),
    };

    try {
      const response = await fetchFn(targetUrl, {
        method: frame.method,
        headers,
        body: frame.body !== undefined ? JSON.stringify(frame.body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      const text = await response.text();
      let parsedBody: unknown;
      try {
        parsedBody = text ? JSON.parse(text) : {};
      } catch {
        parsedBody = { raw: text };
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'tunnel_response',
            requestId: frame.requestId,
            status: response.status,
            body: parsedBody,
          }),
        );
      }
    } catch (error: unknown) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'tunnel_response',
            requestId: frame.requestId,
            status: 502,
            body: {
              error: `Local gateway request failed: ${error instanceof Error ? error.message : String(error)}`,
            },
          }),
        );
      }
    }
  }

  async callTelegramApi(
    method: 'sendMessage' | 'editMessageText',
    payload: TelegramSendMessageParams | TelegramEditMessageParams,
  ): Promise<TelegramApiResponse> {
    const ws = this.ws;
    if (!this.connected || !ws || ws.readyState !== WebSocket.OPEN) {
      return { ok: false, description: 'Cloud relay tunnel is not connected.' };
    }
    const requestId = `tg_${randomBytes(8).toString('hex')}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingTelegramRequests.delete(requestId);
        resolve({ ok: false, description: 'Relay Telegram API timed out.' });
      }, 15_000);
      timer.unref?.();

      this.pendingTelegramRequests.set(requestId, { resolve, reject, timer });
      try {
        ws.send(
          JSON.stringify({
            type: 'telegram_api',
            requestId,
            method,
            payload,
          }),
        );
      } catch (err: unknown) {
        clearTimeout(timer);
        this.pendingTelegramRequests.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    for (const [reqId, pending] of this.pendingTelegramRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Relay client closed.'));
      this.pendingTelegramRequests.delete(reqId);
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      await new Promise<void>((resolve) => {
        if (
          ws.readyState === WebSocket.CLOSED ||
          ws.readyState === WebSocket.CLOSING
        ) {
          resolve();
          return;
        }
        const done = () => resolve();
        ws.once('close', done);
        ws.close();
        setTimeout(() => {
          ws.off('close', done);
          ws.terminate();
          resolve();
        }, 1000).unref?.();
      });
    }
  }
}
