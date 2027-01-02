/**
 * Pragmatic local hub: one HTTP/WebSocket endpoint on loopback, a session
 * registry, and event fan-out to every client attached to a session.
 *
 * This intentionally does not run an agent loop ("spokes"). It is the
 * coordination layer that clients and schedules can attach to.
 */
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DEFAULT_HUB_HOST,
  DEFAULT_HUB_PORT,
  discoverHub,
  createHubLockInfo,
  hubLockPath,
  releaseHubLock,
  resolveHubDataDir,
  tryAcquireHubLock,
} from './lock.js';
import type { HubDiscovery, HubLockInfo } from './lock.js';
import { SessionRegistry } from './sessions.js';
import type { HubEvent, HubSession, SessionSummary } from './sessions.js';
import type { ConnectorRegistry } from '../connectors/registry.js';
import { WebhookConnector } from '../connectors/webhook.js';
import type { ScheduleRunner } from '../schedules/runner.js';

export interface HubServerOptions {
  dataDir?: string;
  lockPath?: string;
  /** 0 selects an ephemeral loopback port (useful in tests). */
  port?: number;
  host?: string;
  /** Optional bearer token enforced on HTTP (except /health) and WebSocket upgrades. */
  authToken?: string;
  connectors?: ConnectorRegistry | (() => ConnectorRegistry);
  scheduleRunner?: ScheduleRunner;
  logger?: (message: string) => void;
  clock?: () => number;
}

export interface HubRuntimeInfo {
  host: string;
  port: number;
  endpoint: string;
  httpEndpoint: string;
  lockPath: string;
  lockInfo: HubLockInfo;
}

interface ClientInfo {
  id: string;
  capabilities: string[];
  sessions: Set<string>;
}

interface HubRequest {
  type: string;
  requestId?: string;
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') {
    return undefined;
  }
  return value.trim();
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function asRequest(value: unknown): HubRequest | undefined {
  if (!isRecord(value) || !isString(value['type'])) {
    return undefined;
  }
  const requestId = optionalString(value['requestId']);
  return { ...value, type: value['type'], ...(requestId ? { requestId } : {}) };
}

const MAX_HTTP_BODY_BYTES = 1024 * 1024;
const LOOPBACK_ORIGIN_RE =
  /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

function timingSafeTokenEquals(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a).digest();
  const hashB = createHash('sha256').update(b).digest();
  return timingSafeEqual(hashA, hashB);
}

function extractBearerToken(
  headerValue: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match?.[1]?.trim();
}

export class HubServer {
  readonly sessions: SessionRegistry;
  private readonly clients = new Map<WebSocket, ClientInfo>();
  private httpServer?: http.Server;
  private wss?: WebSocketServer;
  private runtime?: HubRuntimeInfo;
  private readonly lockPath: string;
  private readonly host: string;
  private readonly port: number;
  private readonly authToken: string;

  constructor(private readonly options: HubServerOptions = {}) {
    this.host = options.host ?? DEFAULT_HUB_HOST;
    this.port = options.port ?? DEFAULT_HUB_PORT;
    this.authToken =
      options.authToken && options.authToken.length > 0
        ? options.authToken
        : randomBytes(32).toString('hex');
    this.lockPath =
      options.lockPath ?? hubLockPath(resolveHubDataDir(options.dataDir));
    this.sessions = new SessionRegistry({ clock: options.clock });
  }

  private log(message: string): void {
    this.options.logger?.(`[m31a-hub] ${message}`);
  }

  get info(): HubRuntimeInfo | undefined {
    return this.runtime;
  }

  get clientCount(): number {
    return this.clients.size;
  }

  async start(): Promise<HubRuntimeInfo> {
    if (this.runtime) {
      return this.runtime;
    }
    const server = http.createServer((req, res) => {
      this.handleHttp(req, res);
    });
    this.httpServer = server;

    const address = await new Promise<AddressInfo>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        server.off('error', reject);
        const bound = server.address();
        if (!bound || typeof bound === 'string') {
          reject(new Error('hub server failed to bind a TCP address'));
          return;
        }
        resolve(bound);
      });
    });

    const lockInfo = createHubLockInfo({
      host: this.host,
      port: address.port,
      token: this.authToken,
    });
    const claim = tryAcquireHubLock(this.lockPath, lockInfo);
    if (!claim.acquired) {
      await this.closeHttpServer();
      throw new Error(
        `hub already running at ${claim.holder.host}:${claim.holder.port} (pid ${claim.holder.pid})`,
      );
    }

    this.wss = new WebSocketServer({
      server,
      verifyClient: ({ origin, req }, done) => {
        if (origin && !LOOPBACK_ORIGIN_RE.test(origin)) {
          done(false, 403, 'Forbidden Origin');
          return;
        }
        if (this.authToken && !this.isAuthorizedWsUpgrade(req)) {
          done(false, 401, 'Unauthorized');
          return;
        }
        done(true);
      },
    });
    this.wss.on('connection', (socket) => this.handleConnection(socket));
    this.options.scheduleRunner?.start();

    this.runtime = {
      host: this.host,
      port: address.port,
      endpoint: `ws://${this.host}:${address.port}`,
      httpEndpoint: `http://${this.host}:${address.port}`,
      lockPath: this.lockPath,
      lockInfo: claim.info,
    };
    this.log(`listening on ${this.runtime.endpoint}`);
    return this.runtime;
  }

  async stop(): Promise<void> {
    this.options.scheduleRunner?.stop();
    if (this.wss) {
      for (const socket of this.clients.keys()) {
        socket.terminate();
      }
      this.clients.clear();
      const wss = this.wss;
      this.wss = undefined;
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    }
    if (this.httpServer) {
      await this.closeHttpServer();
    }
    if (this.runtime) {
      releaseHubLock(this.lockPath, this.runtime.lockInfo.claimId);
      this.log('stopped');
      this.runtime = undefined;
    }
  }

  private async closeHttpServer(): Promise<void> {
    const server = this.httpServer;
    if (!server) {
      return;
    }
    this.httpServer = undefined;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  /** Record an event on a session and fan it out to attached clients. */
  publish(
    sessionId: string,
    input: { type: string; payload?: unknown; source?: string },
  ): HubEvent | undefined {
    const event = this.sessions.recordEvent(sessionId, input);
    if (event) {
      this.broadcast(sessionId, { type: 'session.event', event });
    }
    return event;
  }

  publishGlobal(input: { type: string; payload?: unknown }): void {
    this.sendAll({ type: 'hub.event', event: input });
  }

  private isAuthorizedRequest(req: IncomingMessage): boolean {
    if (!this.authToken) return false;
    const bearer = extractBearerToken(req.headers['authorization']);
    return Boolean(bearer && timingSafeTokenEquals(bearer, this.authToken));
  }

  private isAuthorizedWsUpgrade(req: IncomingMessage): boolean {
    if (!this.authToken) return false;
    if (this.isAuthorizedRequest(req)) return true;
    try {
      const parsed = new URL(req.url ?? '/', `http://${this.host}`);
      const tokenParam = parsed.searchParams.get('token');
      return Boolean(
        tokenParam && timingSafeTokenEquals(tokenParam, this.authToken),
      );
    } catch {
      return false;
    }
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const reqPath = (req.url ?? '/').split('?')[0];
    res.setHeader('content-type', 'application/json; charset=utf-8');
    if (req.method === 'GET' && reqPath === '/health') {
      this.writeJson(res, 200, {
        status: 'ok',
        pid: process.pid,
        endpoint: this.runtime?.endpoint,
        sessionCount: this.sessions.list().length,
        clientCount: this.clients.size,
      });
      return;
    }
    if (req.method === 'GET' && reqPath === '/sessions') {
      if (!this.isAuthorizedRequest(req)) {
        this.writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      this.writeJson(res, 200, { sessions: this.sessions.summaries() });
      return;
    }
    const webhookMatch = /^\/connectors\/([^/]+)\/webhook$/.exec(reqPath);
    if (req.method === 'POST' && webhookMatch && this.options.connectors) {
      const connectorRegistry =
        typeof this.options.connectors === 'function'
          ? this.options.connectors()
          : this.options.connectors;
      let connectorName: string;
      try {
        connectorName = decodeURIComponent(webhookMatch[1]);
      } catch {
        this.writeJson(res, 400, { error: 'invalid connector name' });
        return;
      }
      const connector = connectorRegistry.get(connectorName);
      if (!(connector instanceof WebhookConnector)) {
        this.writeJson(res, 404, { error: 'connector not found' });
        return;
      }
      if (this.authToken && !this.isAuthorizedRequest(req)) {
        // Allow requests carrying a valid connector secret signature even without hub bearer token.
        if (!connector.hasSecret()) {
          this.writeJson(res, 401, { error: 'unauthorized' });
          return;
        }
      }
      void this.handleWebhookPost(req, res, connector);
      return;
    }
    this.writeJson(res, 404, { error: 'not found' });
  }

  private async handleWebhookPost(
    req: IncomingMessage,
    res: ServerResponse,
    connector: WebhookConnector,
  ): Promise<void> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      total += buf.length;
      if (total > MAX_HTTP_BODY_BYTES) {
        this.writeJson(res, 413, { error: 'payload too large' });
        return;
      }
      chunks.push(buf);
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
    }
    if (connector.hasSecret() && !connector.verifyRequest(rawBody, headers)) {
      this.writeJson(res, 401, { error: 'invalid webhook signature' });
      return;
    }
    let payload: unknown;
    try {
      payload = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      payload = rawBody;
    }
    const message = await connector.receive(payload);
    if (!message) {
      this.writeJson(res, 400, { error: 'invalid webhook payload' });
      return;
    }
    this.publishGlobal({ type: 'connector.message', payload: message });
    this.writeJson(res, 202, { accepted: true, messageId: message.id });
  }

  private writeJson(res: ServerResponse, status: number, body: unknown): void {
    res.statusCode = status;
    res.end(JSON.stringify(body));
  }

  private handleConnection(socket: WebSocket): void {
    const client: ClientInfo = {
      id: `client-${Math.random().toString(36).slice(2, 10)}`,
      capabilities: [],
      sessions: new Set<string>(),
    };
    this.clients.set(socket, client);
    socket.on('message', (raw) => {
      this.handleMessage(socket, client, raw.toString());
    });
    const drop = () => this.clients.delete(socket);
    socket.on('close', drop);
    socket.on('error', drop);
  }

  private send(socket: WebSocket, message: unknown): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  private reply(
    socket: WebSocket,
    requestId: string | undefined,
    extra: Record<string, unknown>,
  ): void {
    this.send(socket, { ...extra, ...(requestId ? { requestId } : {}) });
  }

  private fail(
    socket: WebSocket,
    requestId: string | undefined,
    message: string,
  ): void {
    this.reply(socket, requestId, { type: 'error', message });
  }

  private handleMessage(
    socket: WebSocket,
    client: ClientInfo,
    raw: string,
  ): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.fail(socket, undefined, 'invalid JSON');
      return;
    }
    const request = asRequest(parsed);
    if (!request) {
      this.fail(socket, undefined, 'expected an object with a string "type"');
      return;
    }
    const { type, requestId } = request;

    switch (type) {
      case 'ping':
        this.reply(socket, requestId, { type: 'pong', at: Date.now() });
        return;

      case 'client.register': {
        const requested = optionalString(request['clientId']);
        if (requested) {
          client.id = requested;
        }
        const capabilities = request['capabilities'];
        client.capabilities = Array.isArray(capabilities)
          ? capabilities.filter(
              (value): value is string => typeof value === 'string',
            )
          : [];
        this.reply(socket, requestId, {
          type: 'client.registered',
          clientId: client.id,
          capabilities: client.capabilities,
        });
        return;
      }

      case 'session.create': {
        let session: HubSession;
        try {
          session = this.sessions.create({
            id: optionalString(request['sessionId']),
            prompt: optionalString(request['prompt']),
            workspaceRoot: optionalString(request['workspaceRoot']),
          });
        } catch (error) {
          this.fail(
            socket,
            requestId,
            error instanceof Error ? error.message : String(error),
          );
          return;
        }
        client.sessions.add(session.id);
        this.sessions.attach(session.id, client.id);
        this.reply(socket, requestId, {
          type: 'session.created',
          session: this.summary(session.id),
        });
        this.broadcast(
          session.id,
          { type: 'session.created', session: this.summary(session.id) },
          socket,
        );
        return;
      }

      case 'session.attach': {
        const sessionId = optionalString(request['sessionId']);
        const session = sessionId ? this.sessions.get(sessionId) : undefined;
        if (!session || !sessionId) {
          this.fail(socket, requestId, `unknown session "${sessionId ?? ''}"`);
          return;
        }
        client.sessions.add(sessionId);
        this.sessions.attach(sessionId, client.id);
        this.reply(socket, requestId, {
          type: 'session.attached',
          sessionId,
          events: session.events.slice(-20),
        });
        this.broadcast(
          sessionId,
          { type: 'session.attached', clientId: client.id },
          socket,
        );
        return;
      }

      case 'session.detach': {
        const sessionId = optionalString(request['sessionId']);
        if (sessionId) {
          client.sessions.delete(sessionId);
          this.sessions.detach(sessionId, client.id);
          this.broadcast(
            sessionId,
            { type: 'session.detached', clientId: client.id },
            socket,
          );
        }
        this.reply(socket, requestId, { type: 'session.detached', sessionId });
        return;
      }

      case 'session.list':
        this.reply(socket, requestId, {
          type: 'session.list',
          sessions: this.sessions.summaries(),
        });
        return;

      case 'event.publish': {
        const sessionId = optionalString(request['sessionId']);
        const event = request['event'];
        if (!sessionId || !isRecord(event) || !isString(event['type'])) {
          this.fail(socket, requestId, 'sessionId and event.type are required');
          return;
        }
        const recorded = this.publish(sessionId, {
          type: event['type'],
          payload: event['payload'],
          source: client.id,
        });
        if (!recorded) {
          this.fail(socket, requestId, `unknown session "${sessionId}"`);
          return;
        }
        this.reply(socket, requestId, {
          type: 'event.published',
          event: recorded,
        });
        return;
      }

      default:
        this.fail(socket, requestId, `unknown message type "${type}"`);
    }
  }

  private summary(sessionId: string): SessionSummary | undefined {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return undefined;
    }
    return {
      id: session.id,
      ...(session.prompt ? { prompt: session.prompt } : {}),
      ...(session.workspaceRoot
        ? { workspaceRoot: session.workspaceRoot }
        : {}),
      createdAt: session.createdAt,
      attachedClients: [...session.attached],
      eventCount: session.events.length,
    };
  }

  private broadcast(
    sessionId: string,
    message: unknown,
    except?: WebSocket,
  ): number {
    let delivered = 0;
    for (const [socket, client] of this.clients) {
      if (socket === except || !client.sessions.has(sessionId)) {
        continue;
      }
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
        delivered++;
      }
    }
    return delivered;
  }

  private sendAll(message: unknown): void {
    for (const socket of this.clients.keys()) {
      this.send(socket, message);
    }
  }
}

export interface EnsureHubResult {
  started: boolean;
  discovery: HubDiscovery;
  server?: HubServer;
}

/** Return a handle to an already running hub, or start one locally. */
export async function ensureHubServer(
  options: HubServerOptions = {},
): Promise<EnsureHubResult> {
  const existing = discoverHub({
    dataDir: options.dataDir,
    lockPath: options.lockPath,
  });
  if (existing) {
    return { started: false, discovery: existing };
  }
  const server = new HubServer(options);
  const runtime = await server.start();
  return {
    started: true,
    discovery: {
      host: runtime.host,
      port: runtime.port,
      endpoint: runtime.endpoint,
      httpEndpoint: runtime.httpEndpoint,
      info: runtime.lockInfo,
    },
    server,
  };
}
