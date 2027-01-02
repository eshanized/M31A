import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { WebSocketServer, type WebSocket } from 'ws';
import type {
  NetworkLog,
  ConsoleLogPayload,
  InspectorConsoleLog,
} from './types.js';
import { INDEX_HTML, CLIENT_JS } from './_client-assets.js';

export type {
  NetworkLog,
  ConsoleLogPayload,
  InspectorConsoleLog,
} from './types.js';

interface IncomingNetworkPayload extends Partial<NetworkLog> {
  chunk?: {
    index: number;
    data: string;
    timestamp: number;
  };
}

export interface SessionInfo {
  sessionId: string;
  ws: WebSocket;
  lastPing: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringValue(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumberValue(value: unknown): value is number {
  return typeof value === 'number';
}

const CONSOLE_LOG_TYPES = new Set(['log', 'warn', 'error', 'debug', 'info']);

function isConsoleLogPayload(value: unknown): value is ConsoleLogPayload {
  if (!isRecord(value)) return false;
  const logType = value['type'];
  const content = value['content'];
  return (
    isStringValue(logType) &&
    CONSOLE_LOG_TYPES.has(logType) &&
    isStringValue(content)
  );
}

/**
 * DevTools Viewer
 *
 * Receives logs via WebSocket from CLI sessions.
 */
function resolveDevToolsPort(): number {
  const raw = process.env['M31A_DEVTOOLS_PORT'];
  if (!raw) return 25417;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535
    ? parsed
    : 25417;
}

export class DevTools extends EventEmitter {
  private static instance: DevTools | undefined;
  private logs: NetworkLog[] = [];
  private consoleLogs: InspectorConsoleLog[] = [];
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private sessions = new Map<string, SessionInfo>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private basePort = resolveDevToolsPort();
  private port = this.basePort;
  private static readonly MAX_PORT_RETRIES = 10;
  private static readonly MAX_BODY_BYTES = 64 * 1024;

  private getAllowedOrigins(): Set<string> {
    return new Set([
      `http://127.0.0.1:${this.port}`,
      `http://localhost:${this.port}`,
      `http://[::1]:${this.port}`,
    ]);
  }

  private constructor() {
    super();
    // Each SSE client adds 3 listeners; raise the limit to avoid warnings
    this.setMaxListeners(50);
  }

  static getInstance(): DevTools {
    if (!DevTools.instance) {
      DevTools.instance = new DevTools();
    }
    return DevTools.instance;
  }

  addInternalConsoleLog(
    payload: ConsoleLogPayload,
    sessionId?: string,
    timestamp?: number,
  ) {
    const entry: InspectorConsoleLog = {
      ...payload,
      id: randomUUID(),
      sessionId,
      timestamp: timestamp || Date.now(),
    };
    this.consoleLogs.push(entry);
    if (this.consoleLogs.length > 5000) this.consoleLogs.shift();
    this.emit('console-update', entry);
  }

  addInternalNetworkLog(
    payload: IncomingNetworkPayload,
    sessionId?: string,
    timestamp?: number,
  ) {
    if (!payload.id) return;
    const existingIndex = this.logs.findIndex((l) => l.id === payload.id);
    if (existingIndex > -1) {
      const existing = this.logs[existingIndex];

      // Handle chunk accumulation
      if (payload.chunk) {
        const chunks = existing.chunks || [];
        chunks.push(payload.chunk);
        this.logs[existingIndex] = {
          ...existing,
          chunks,
          sessionId: sessionId || existing.sessionId,
        };
      } else {
        this.logs[existingIndex] = {
          ...existing,
          ...payload,
          sessionId: sessionId || existing.sessionId,
          // Drop chunks once we have the full response body — the data
          // is redundant and keeping both can blow past V8's string limit
          // when serializing the snapshot.
          chunks: payload.response?.body ? undefined : existing.chunks,
          response: payload.response
            ? { ...existing.response, ...payload.response }
            : existing.response,
        } as NetworkLog;
      }
      this.emit('update', this.logs[existingIndex]);
    } else if (payload.url) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const entry = {
        ...payload,
        sessionId,
        timestamp: timestamp || Date.now(),
        chunks: payload.chunk ? [payload.chunk] : undefined,
      } as NetworkLog;
      this.logs.push(entry);
      if (this.logs.length > 200) this.logs.shift();
      this.emit('update', entry);
    }
  }

  getUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  getPort(): number {
    return this.port;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (this.wss) {
        this.wss.close();
        this.wss = null;
      }
      if (this.server) {
        this.server.close(() => resolve());
        this.server = null;
      } else {
        resolve();
      }
      // Reset singleton so a fresh start() is possible
      DevTools.instance = undefined;
    });
  }

  start(): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.server) {
        resolve(this.getUrl());
        return;
      }
      this.server = http.createServer((req, res) => {
        // Validate Host header to prevent DNS rebinding against localhost.
        const hostHeader = (req.headers.host ?? '').toLowerCase();
        const allowedHosts = new Set([
          `127.0.0.1:${this.port}`,
          `localhost:${this.port}`,
          `[::1]:${this.port}`,
        ]);
        if (hostHeader && !allowedHosts.has(hostHeader)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Forbidden host' }));
          return;
        }

        // Only allow same-origin requests — reject disallowed Origin headers
        // outright so cross-origin websites cannot exfiltrate logs or trigger
        // the debugger via simple CORS POSTs.
        const origin = req.headers.origin;
        const allowedOrigins = this.getAllowedOrigins();
        if (origin) {
          if (!allowedOrigins.has(origin)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Forbidden origin' }));
            return;
          }
          res.setHeader('Access-Control-Allow-Origin', origin);
        }

        // API routes
        if (req.url === '/api/trigger-debugger' && req.method === 'POST') {
          const contentType = (req.headers['content-type'] ?? '').toLowerCase();
          if (!contentType.includes('application/json')) {
            res.writeHead(415, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                error: 'Content-Type must be application/json',
              }),
            );
            return;
          }
          let body = '';
          let bytes = 0;
          let aborted = false;
          req.on('data', (chunk: Buffer | string) => {
            if (aborted) return;
            const len = Buffer.isBuffer(chunk)
              ? chunk.length
              : Buffer.byteLength(chunk);
            bytes += len;
            if (bytes > DevTools.MAX_BODY_BYTES) {
              aborted = true;
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Payload too large' }));
              req.destroy();
              return;
            }
            body += chunk.toString();
          });
          req.on('end', () => {
            if (aborted) return;
            try {
              const parsed: unknown = JSON.parse(body);
              if (
                typeof parsed !== 'object' ||
                parsed === null ||
                !('sessionId' in parsed) ||
                typeof parsed.sessionId !== 'string'
              ) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid request' }));
                return;
              }
              const sessionId = parsed.sessionId;
              const session = this.sessions.get(sessionId);
              if (session) {
                session.ws.send(JSON.stringify({ type: 'trigger-debugger' }));

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: true }));
              } else {
                res.writeHead(404, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Session not found' }));
              }
            } catch {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Invalid request' }));
            }
          });
        } else if (req.url === '/events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });

          // Send full snapshot on connect
          const snapshot = JSON.stringify({
            networkLogs: this.logs,
            consoleLogs: this.consoleLogs,
            sessions: Array.from(this.sessions.keys()),
          });
          res.write(`event: snapshot\ndata: ${snapshot}\n\n`);

          // Incremental updates
          const safeWrite = (chunk: string) => {
            if (res.writableEnded || res.destroyed) return;
            try {
              res.write(chunk);
            } catch {
              // Ignore broken SSE client pipes
            }
          };
          const onNetwork = (log: NetworkLog) => {
            safeWrite(`event: network\ndata: ${JSON.stringify(log)}\n\n`);
          };
          const onConsole = (log: InspectorConsoleLog) => {
            safeWrite(`event: console\ndata: ${JSON.stringify(log)}\n\n`);
          };
          const onSession = () => {
            const sessions = Array.from(this.sessions.keys());
            safeWrite(`event: session\ndata: ${JSON.stringify(sessions)}\n\n`);
          };
          this.on('update', onNetwork);
          this.on('console-update', onConsole);
          this.on('session-update', onSession);
          req.on('close', () => {
            this.off('update', onNetwork);
            this.off('console-update', onConsole);
            this.off('session-update', onSession);
          });
        } else if (req.url === '/' || req.url === '/index.html') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(INDEX_HTML);
        } else if (req.url === '/assets/main.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript' });
          res.end(CLIENT_JS);
        } else {
          res.writeHead(404);
          res.end('Not Found');
        }
      });
      this.server.on('error', (e: unknown) => {
        if (
          typeof e === 'object' &&
          e !== null &&
          'code' in e &&
          e.code === 'EADDRINUSE'
        ) {
          if (this.port - this.basePort >= DevTools.MAX_PORT_RETRIES) {
            reject(
              new Error(
                `DevTools: all ports ${this.basePort}–${this.port} in use`,
              ),
            );
            return;
          }
          this.port++;
          this.server?.listen(this.port, '127.0.0.1');
        } else {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
      this.server.listen(this.port, '127.0.0.1', () => {
        this.setupWebSocketServer();
        resolve(this.getUrl());
      });
    });
  }

  private setupWebSocketServer() {
    if (!this.server) return;

    this.wss = new WebSocketServer({
      server: this.server,
      path: '/ws',
      maxPayload: 2 * 1024 * 1024,
      verifyClient: ({ origin, req }, done) => {
        const hostHeader = (req.headers.host ?? '').toLowerCase();
        const allowedHosts = new Set([
          `127.0.0.1:${this.port}`,
          `localhost:${this.port}`,
          `[::1]:${this.port}`,
        ]);
        if (hostHeader && !allowedHosts.has(hostHeader)) {
          done(false, 403, 'Forbidden Host');
          return;
        }
        if (origin && !this.getAllowedOrigins().has(origin)) {
          done(false, 403, 'Forbidden Origin');
          return;
        }
        done(true);
      },
    });

    this.wss.on('connection', (ws: WebSocket) => {
      let sessionId: string | null = null;

      ws.on('message', (data: Buffer) => {
        try {
          const parsed: unknown = JSON.parse(data.toString());
          if (!isRecord(parsed)) {
            return;
          }
          const message = parsed;

          // Handle registration first
          if (message['type'] === 'register') {
            const rawSessionId = message['sessionId'];
            if (!isStringValue(rawSessionId)) return;
            const candidate = rawSessionId.trim();
            if (!candidate || candidate.length > 256) return;
            const existing = this.sessions.get(candidate);
            if (existing && existing.ws !== ws) {
              // Prevent hijacking an active session ID.
              return;
            }
            sessionId = candidate;

            this.sessions.set(sessionId, {
              sessionId,
              ws,
              lastPing: Date.now(),
            });

            // Notify session update
            this.emit('session-update');

            // Send registration acknowledgement
            ws.send(
              JSON.stringify({
                type: 'registered',
                sessionId,
                timestamp: Date.now(),
              }),
            );
          } else if (sessionId) {
            this.handleWebSocketMessage(sessionId, message);
          }
        } catch {
          // Invalid WebSocket message
        }
      });

      ws.on('close', () => {
        if (sessionId) {
          this.sessions.delete(sessionId);
          this.emit('session-update');
        }
      });

      ws.on('error', () => {
        // WebSocket error — no action needed
      });
    });

    // Heartbeat mechanism
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      this.sessions.forEach((session, sessionId) => {
        if (now - session.lastPing > 30000) {
          session.ws.close();
          this.sessions.delete(sessionId);
          this.emit('session-update');
        } else {
          // Send ping
          session.ws.send(JSON.stringify({ type: 'ping', timestamp: now }));
        }
      });
    }, 10000);
    this.heartbeatTimer.unref();
  }

  private handleWebSocketMessage(
    sessionId: string,
    message: Record<string, unknown>,
  ) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    switch (message['type']) {
      case 'pong':
        session.lastPing = Date.now();
        break;

      case 'console': {
        const consolePayload = message['payload'];
        const consoleTimestamp = message['timestamp'];
        if (isConsoleLogPayload(consolePayload)) {
          this.addInternalConsoleLog(
            consolePayload,
            sessionId,
            isNumberValue(consoleTimestamp) ? consoleTimestamp : undefined,
          );
        }
        break;
      }

      case 'network': {
        const networkPayload = message['payload'];
        const networkTimestamp = message['timestamp'];
        if (isRecord(networkPayload)) {
          this.addInternalNetworkLog(
            networkPayload as IncomingNetworkPayload,
            sessionId,
            isNumberValue(networkTimestamp) ? networkTimestamp : undefined,
          );
        }
        break;
      }

      default:
        break;
    }
  }
}
