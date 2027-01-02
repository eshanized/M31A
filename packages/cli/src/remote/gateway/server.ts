import { createHash } from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { z } from 'zod';
import {
  AcpClientAdapter,
  type AcpTransportFactory,
} from '../acp/acpClientAdapter.js';
import { ApprovalManager } from '../approvals/approvalManager.js';
import {
  TelegramNotifier,
  type FetchLike,
} from '../notifications/telegramNotifier.js';
import {
  generateGatewayId,
  generateTunnelSecret,
  isAuthorizedGatewayRequest,
  SlidingWindowRateLimiter,
  verifyPairingCode,
} from '../security/auth.js';
import {
  GATEWAY_AUTH_SECRET_ACCOUNT,
  KeychainRemoteSecretStore,
  redactRemoteSecrets,
  RELAY_TUNNEL_SECRET_ACCOUNT,
  TELEGRAM_BOT_TOKEN_ACCOUNT,
  type RemoteSecretStore,
} from '../security/secrets.js';
import {
  resolveAuthorizedWorkspace,
  toPublicWorkspaceInfo,
} from '../security/workspaces.js';
import { RelayTunnelClient } from '../relay/tunnelClient.js';
import { RemoteStateStore } from '../storage/stateStore.js';
import { RemoteTaskManager } from '../tasks/taskManager.js';
import {
  ApprovalDecisionRequestSchema,
  CancelTaskRequestSchema,
  CreateSessionRequestSchema,
  DEFAULT_REMOTE_HOST,
  DEFAULT_REMOTE_PORT,
  DisconnectRequestSchema,
  MAX_REMOTE_HTTP_BODY_BYTES,
  PairRequestSchema,
  REMOTE_API_VERSION,
  ResumeSessionRequestSchema,
  SubmitTaskRequestSchema,
  type NotificationTransportKind,
  type RemoteGatewayStatusInfo,
} from '../types/index.js';
import {
  createRemoteLockInfo,
  releaseRemoteLock,
  remoteLockPath,
  resolveRemoteDataDir,
  tryAcquireRemoteLock,
  updateRemoteLock,
  type RemoteLockInfo,
} from './lock.js';

export interface RemoteGatewayServerOptions {
  dataDir?: string;
  lockPath?: string;
  host?: string;
  port?: number;
  gatewaySecret?: string;
  tunnelSecret?: string;
  cloudUrl?: string;
  connectToCloud?: boolean;
  secretStore?: RemoteSecretStore;
  acpTransportFactory?: AcpTransportFactory;
  fetchImpl?: FetchLike;
  logger?: (message: string) => void;
  rateLimitMaxRequests?: number;
  rateLimitWindowMs?: number;
}

export interface RemoteGatewayRuntime {
  gatewayId?: string;
  host: string;
  port: number;
  endpoint: string;
  cloudUrl?: string;
  botUsername?: string;
  lockPath: string;
  lockInfo: RemoteLockInfo;
}

class HttpRequestError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

function parsePositiveIntParam(value: string | null): number | undefined {
  if (!value || !/^\d+$/.test(value)) {
    return undefined;
  }
  const num = Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

export class RemoteGatewayServer {
  readonly store: RemoteStateStore;
  readonly secretStore: RemoteSecretStore;
  readonly acpClient: AcpClientAdapter;
  readonly approvalManager: ApprovalManager;
  readonly taskManager: RemoteTaskManager;
  readonly notifier: TelegramNotifier;

  private readonly host: string;
  private readonly port: number;
  private readonly lockPath: string;
  private readonly rateLimiter: SlidingWindowRateLimiter;
  private httpServer?: http.Server;
  private runtime?: RemoteGatewayRuntime;
  private startPromise?: Promise<RemoteGatewayRuntime>;
  private ownedLockClaimId?: string;
  private gatewaySecret?: string;
  private tunnelClient?: RelayTunnelClient;
  private tunnelBotUsername?: string;
  private hasConfiguredBotToken = false;
  private startedAt = 0;

  constructor(private readonly options: RemoteGatewayServerOptions = {}) {
    const dataDir = resolveRemoteDataDir(options.dataDir);
    this.store = new RemoteStateStore(dataDir);
    const config = this.store.getConfig();

    this.host = options.host ?? config.host ?? DEFAULT_REMOTE_HOST;
    this.port = options.port ?? config.port ?? DEFAULT_REMOTE_PORT;
    this.lockPath = options.lockPath ?? remoteLockPath(dataDir);
    this.gatewaySecret = options.gatewaySecret;
    this.secretStore = options.secretStore ?? new KeychainRemoteSecretStore();
    this.rateLimiter = new SlidingWindowRateLimiter(
      options.rateLimitMaxRequests ?? 120,
      options.rateLimitWindowMs ?? 60_000,
    );

    this.notifier = new TelegramNotifier({
      getBotToken: () => this.secretStore.getSecret(TELEGRAM_BOT_TOKEN_ACCOUNT),
      callRelayApi: (method, payload) =>
        this.tunnelClient
          ? this.tunnelClient.callTelegramApi(method, payload)
          : Promise.resolve(undefined),
      isRelayAvailable: () => Boolean(this.tunnelClient?.isConnected),
      enabled: config.notificationsEnabled,
      notificationIntervalMs: config.notificationIntervalMs,
      fetchImpl: options.fetchImpl,
      onError: (msg) => this.log(`notification warning: ${msg}`),
    });

    this.approvalManager = new ApprovalManager({
      approvalTimeoutMs: config.approvalTimeoutMs,
      notifier: this.notifier,
    });

    this.acpClient = new AcpClientAdapter({
      dataDir,
      transportFactory: options.acpTransportFactory,
      callbacks: {
        onSessionUpdate: (notification) => {
          this.taskManager.handleSessionUpdate(notification);
        },
        onRequestPermission: (params) =>
          this.taskManager.handlePermissionRequest(params),
        onProcessCrash: (reason) => {
          this.log(`ACP subprocess crashed: ${reason}`);
          void this.taskManager.handleAcpCrash(reason);
        },
        onLog: (msg) => this.log(msg),
      },
    });

    this.taskManager = new RemoteTaskManager({
      store: this.store,
      acpClient: this.acpClient,
      approvalManager: this.approvalManager,
      notifier: this.notifier,
      maxConcurrentTasks: config.maxConcurrentTasks,
      onLog: (msg) => this.log(msg),
    });
  }

  private log(message: string): void {
    const safe = redactRemoteSecrets(message, [this.gatewaySecret]);
    this.options.logger?.(`[m31a-remote] ${safe}`);
  }

  get info(): RemoteGatewayRuntime | undefined {
    return this.runtime;
  }

  private ensureGatewayId(): string {
    const cfg = this.store.getConfig();
    if (cfg.gatewayId) {
      return cfg.gatewayId;
    }
    const gatewayId = generateGatewayId();
    this.store.updateConfig((cur) => ({ ...cur, gatewayId }));
    return gatewayId;
  }

  private getNotificationCapabilitySync(): {
    ready: boolean;
    transport: NotificationTransportKind;
  } {
    const cfg = this.store.getConfig();
    if (!cfg.notificationsEnabled) {
      return { ready: false, transport: 'disabled' };
    }
    if (this.hasConfiguredBotToken) {
      return { ready: true, transport: 'bot_api' };
    }
    if (this.tunnelClient?.isConnected) {
      return { ready: true, transport: 'relay' };
    }
    return { ready: false, transport: 'none' };
  }

  getStatus(): RemoteGatewayStatusInfo {
    const cfg = this.store.getConfig();
    const pairedUsers = this.store.listPairedUsers();
    const sessions = this.store.listSessions();
    const notif = this.getNotificationCapabilitySync();
    const botUsername =
      this.tunnelClient?.getBotUsername() ??
      this.tunnelBotUsername ??
      this.runtime?.botUsername;
    return {
      running: Boolean(this.runtime),
      ...(cfg.gatewayId ? { gatewayId: cfg.gatewayId } : {}),
      host: this.runtime?.host ?? this.host,
      port: this.runtime?.port ?? this.port,
      endpoint: this.runtime?.endpoint,
      ...(this.runtime?.cloudUrl || cfg.cloudUrl
        ? { cloudUrl: this.runtime?.cloudUrl ?? cfg.cloudUrl }
        : {}),
      ...(this.tunnelClient
        ? { tunnelConnected: this.tunnelClient.isConnected }
        : {}),
      ...(botUsername ? { botUsername } : {}),
      outboundNotificationsReady: notif.ready,
      notificationTransport: notif.transport,
      pid: this.runtime?.lockInfo.pid,
      uptimeMs: this.runtime ? Date.now() - this.startedAt : undefined,
      acpConnected: this.acpClient.isConnected,
      acpPid: this.acpClient.pid,
      activeTasks: this.taskManager.getRunningCount(),
      queuedTasks: this.taskManager.getQueuedCount(),
      pairedUsersCount: pairedUsers.length,
      workspacesCount: cfg.workspaces.length,
      sessionsCount: sessions.length,
    };
  }

  async start(): Promise<RemoteGatewayRuntime> {
    if (this.runtime) {
      return this.runtime;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = undefined;
    });
    return this.startPromise;
  }

  private async startInternal(): Promise<RemoteGatewayRuntime> {
    if (!this.gatewaySecret) {
      const stored = await this.secretStore.getSecret(
        GATEWAY_AUTH_SECRET_ACCOUNT,
      );
      if (!stored) {
        throw new Error(
          'Gateway authentication secret is not configured. Run "m31a remote config --rotate-secret" or "m31a remote setup".',
        );
      }
      this.gatewaySecret = stored;
    }

    // Acquire the exclusive gateway lock BEFORE any shared-state recovery or
    // config mutation so a competing process never mutates an active gateway's state.
    const initialLockInfo = createRemoteLockInfo({
      host: this.host,
      port: this.port,
    });
    const claim = tryAcquireRemoteLock(this.lockPath, initialLockInfo);
    if (!claim.acquired) {
      throw new Error(
        `M31A remote gateway is already running at ${claim.holder.host}:${claim.holder.port} (pid ${claim.holder.pid})`,
      );
    }
    this.ownedLockClaimId = claim.info.claimId;

    let finalLockInfo = claim.info;
    try {
      // Recover leftover active tasks from a prior crashed gateway only after lock ownership.
      const interrupted = this.taskManager.initialize();
      if (interrupted.length > 0) {
        this.log(
          `marked ${interrupted.length} incomplete task(s) from prior run as interrupted`,
        );
      }
      this.store.clearAbandonedIdempotencyClaims(claim.info.claimId);

      const server = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      server.requestTimeout = 30_000;
      server.headersTimeout = 10_000;
      this.httpServer = server;

      const boundAddress = await new Promise<AddressInfo>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.port, this.host, () => {
          server.off('error', reject);
          const addr = server.address();
          if (!addr || typeof addr === 'string') {
            reject(new Error('Remote gateway failed to bind a TCP address.'));
            return;
          }
          resolve(addr);
        });
      });

      if (boundAddress.port !== claim.info.port) {
        const updated = updateRemoteLock(this.lockPath, claim.info.claimId, {
          port: boundAddress.port,
        });
        if (!updated) {
          throw new Error(
            'Lost remote gateway lock ownership while binding HTTP listener.',
          );
        }
        finalLockInfo = updated;
      }

      this.startedAt = Date.now();
      const endpoint = `http://${this.host}:${boundAddress.port}`;
      const cloudUrl = this.options.cloudUrl ?? this.store.getConfig().cloudUrl;
      const shouldConnectCloud = Boolean(
        (this.options.connectToCloud || this.options.cloudUrl) && cloudUrl,
      );

      let gatewayId = this.store.getConfig().gatewayId;
      let botUsername: string | undefined;

      if (shouldConnectCloud && cloudUrl) {
        gatewayId = this.ensureGatewayId();
        let tunnelSecret =
          this.options.tunnelSecret ??
          (await this.secretStore.getSecret(RELAY_TUNNEL_SECRET_ACCOUNT));
        if (!tunnelSecret) {
          tunnelSecret = generateTunnelSecret();
          await this.secretStore.setSecret(
            RELAY_TUNNEL_SECRET_ACCOUNT,
            tunnelSecret,
          );
        }

        const client = new RelayTunnelClient({
          cloudUrl,
          gatewayId,
          tunnelSecret,
          localEndpoint: endpoint,
          localGatewaySecret: this.gatewaySecret,
          onLog: (msg) => this.log(msg),
          onStateChange: (s) => {
            this.tunnelBotUsername = s.botUsername;
          },
        });
        this.tunnelClient = client;

        const res = await client.connect();
        botUsername = res.botUsername;
        this.tunnelBotUsername = botUsername;
      }

      const storedToken = await this.secretStore
        .getSecret(TELEGRAM_BOT_TOKEN_ACCOUNT)
        .catch(() => null);
      this.hasConfiguredBotToken = Boolean(storedToken);
      const capability = await this.notifier.getOutboundCapability();
      if (!capability.ready) {
        if (capability.transport === 'disabled') {
          this.log(
            'warning: outbound Telegram notifications are disabled (notificationsEnabled=false); interactive ACP approval prompts will fail closed.',
          );
        } else {
          this.log(
            'warning: no outbound Telegram transport configured (missing telegram-bot-token and no active cloud relay). Inbound commands will work, but task updates and interactive ACP approvals cannot be delivered and approvals will fail closed.',
          );
        }
      }

      this.runtime = {
        ...(gatewayId ? { gatewayId } : {}),
        host: this.host,
        port: boundAddress.port,
        endpoint,
        ...(shouldConnectCloud && cloudUrl ? { cloudUrl } : {}),
        ...(botUsername ? { botUsername } : {}),
        lockPath: this.lockPath,
        lockInfo: finalLockInfo,
      };
      this.log(`listening on ${this.runtime.endpoint}`);
      return this.runtime;
    } catch (error: unknown) {
      if (this.tunnelClient) {
        await this.tunnelClient.close().catch(() => undefined);
        this.tunnelClient = undefined;
      }
      await this.closeHttpServer().catch(() => undefined);
      if (this.ownedLockClaimId === claim.info.claimId) {
        releaseRemoteLock(this.lockPath, claim.info.claimId);
        this.ownedLockClaimId = undefined;
      }
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.startPromise) {
      await this.startPromise.catch(() => undefined);
    }
    if (this.tunnelClient) {
      await this.tunnelClient.close().catch(() => undefined);
      this.tunnelClient = undefined;
    }
    await this.taskManager.shutdown();
    await this.acpClient.dispose();
    await this.closeHttpServer();
    const claimId = this.runtime?.lockInfo.claimId ?? this.ownedLockClaimId;
    if (claimId) {
      releaseRemoteLock(this.lockPath, claimId);
      this.ownedLockClaimId = undefined;
    }
    if (this.runtime) {
      this.runtime = undefined;
      this.log('stopped');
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

  private writeJson(res: ServerResponse, status: number, body: unknown): void {
    if (res.writableEnded) {
      return;
    }
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify(body));
  }

  private async readJsonBody<T>(
    req: IncomingMessage,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      total += buf.length;
      if (total > MAX_REMOTE_HTTP_BODY_BYTES) {
        throw new HttpRequestError(413, 'Request payload too large.');
      }
      chunks.push(buf);
    }
    const rawText = Buffer.concat(chunks).toString('utf8');
    let parsedJson: unknown;
    try {
      parsedJson = rawText.trim() ? JSON.parse(rawText) : {};
    } catch {
      throw new HttpRequestError(400, 'Malformed JSON request body.');
    }
    const result = schema.safeParse(parsedJson);
    if (!result.success) {
      throw new HttpRequestError(
        400,
        `Invalid request payload: ${result.error.issues.map((i) => i.message).join('; ')}`,
      );
    }
    return result.data;
  }

  private resolveIdempotencyKey(
    req: IncomingMessage,
    method: string,
    pathname: string,
    telegramUserId?: number,
    bodyUpdateId?: number,
  ): string | undefined {
    const headerVal = req.headers['x-idempotency-key'];
    const headerKey = Array.isArray(headerVal) ? headerVal[0] : headerVal;
    const rawKey =
      headerKey?.trim() ||
      (bodyUpdateId !== undefined ? `tg_update_${bodyUpdateId}` : undefined);
    if (!rawKey) {
      return undefined;
    }
    return `${method}:${pathname}:u:${telegramUserId ?? 'anon'}:${rawKey}`;
  }

  private hashIdempotencyPayload(payload: unknown): string {
    return createHash('sha256')
      .update(JSON.stringify(payload), 'utf8')
      .digest('hex');
  }

  private async runIdempotentOperation(
    req: IncomingMessage,
    res: ServerResponse,
    params: {
      method: string;
      pathname: string;
      telegramUserId?: number;
      updateId?: number;
      requestPayload: unknown;
      shouldPersist?: (statusCode: number) => boolean;
      execute: (idemKey?: string) => Promise<{
        statusCode: number;
        body: unknown;
      }>;
    },
  ): Promise<void> {
    const idemKey = this.resolveIdempotencyKey(
      req,
      params.method,
      params.pathname,
      params.telegramUserId,
      params.updateId,
    );
    if (!idemKey) {
      const result = await params.execute(undefined);
      this.writeJson(res, result.statusCode, result.body);
      return;
    }

    const requestHash = this.hashIdempotencyPayload(params.requestPayload);
    const claim = this.store.claimIdempotencyRecord({
      key: idemKey,
      method: params.method,
      path: params.pathname,
      telegramUserId: params.telegramUserId,
      requestHash,
      gatewayClaimId: this.ownedLockClaimId,
    });

    if (claim.outcome === 'completed') {
      this.writeJson(res, claim.record.statusCode, claim.record.body);
      return;
    }
    if (claim.outcome === 'in_progress') {
      res.setHeader('retry-after', '1');
      this.writeJson(res, 409, {
        ok: false,
        inProgress: true,
        status: 'in_progress',
        error:
          'Request with this idempotency key is already in progress. Retry shortly to retrieve the result.',
      });
      return;
    }
    if (claim.outcome === 'conflict') {
      this.writeJson(res, 409, {
        ok: false,
        error: claim.reason,
      });
      return;
    }

    try {
      const result = await params.execute(idemKey);
      const shouldPersist = params.shouldPersist
        ? params.shouldPersist(result.statusCode)
        : result.statusCode >= 200 && result.statusCode < 300;
      if (shouldPersist) {
        this.store.completeIdempotencyRecord({
          key: idemKey,
          claimToken: claim.claimToken,
          method: params.method,
          path: params.pathname,
          telegramUserId: params.telegramUserId,
          requestHash,
          gatewayClaimId: this.ownedLockClaimId,
          statusCode: result.statusCode,
          body: result.body,
        });
      } else {
        this.store.releaseIdempotencyClaim(idemKey, claim.claimToken);
      }
      this.writeJson(res, result.statusCode, result.body);
    } catch (error: unknown) {
      this.store.releaseIdempotencyClaim(idemKey, claim.claimToken);
      throw error;
    }
  }

  private requirePairedUser(telegramUserId: number): void {
    if (!this.store.isPairedUser(telegramUserId)) {
      throw new HttpRequestError(
        403,
        'Telegram user is not paired. Run "m31a remote pair" locally and use /pair <code>.',
      );
    }
  }

  private requireAuthorizedWorkspace(workspaceId: string) {
    const workspace = resolveAuthorizedWorkspace(
      this.store.getConfig().workspaces,
      workspaceId,
    );
    if (!workspace) {
      throw new HttpRequestError(
        403,
        `Workspace "${workspaceId}" is not configured or authorized.`,
      );
    }
    return workspace;
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const method = req.method ?? 'GET';
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    const clientIp = req.socket.remoteAddress ?? 'unknown';

    if (!this.rateLimiter.allow(clientIp)) {
      this.writeJson(res, 429, {
        error: 'Rate limit exceeded. Try again soon.',
      });
      return;
    }

    try {
      // Unauthenticated health probe (non-sensitive operational metadata only).
      if (method === 'GET' && pathname === `/${REMOTE_API_VERSION}/health`) {
        const notif = this.getNotificationCapabilitySync();
        this.writeJson(res, 200, {
          ok: true,
          status: 'ok',
          apiVersion: REMOTE_API_VERSION,
          uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
          acpConnected: this.acpClient.isConnected,
          activeTasks: this.taskManager.getRunningCount(),
          queuedTasks: this.taskManager.getQueuedCount(),
          outboundNotificationsReady: notif.ready,
          notificationTransport: notif.transport,
        });
        return;
      }

      if (
        !this.gatewaySecret ||
        !isAuthorizedGatewayRequest(req, this.gatewaySecret)
      ) {
        this.writeJson(res, 401, { error: 'Unauthorized.' });
        return;
      }

      // POST /v1/pair
      if (method === 'POST' && pathname === `/${REMOTE_API_VERSION}/pair`) {
        const body = await this.readJsonBody(req, PairRequestSchema);
        await this.runIdempotentOperation(req, res, {
          method,
          pathname,
          telegramUserId: body.telegramUserId,
          updateId: body.updateId,
          requestPayload: {
            telegramUserId: body.telegramUserId,
            chatId: body.chatId,
            code: body.code,
          },
          execute: async () => {
            const authState = this.store.getAuthState();
            const verification = verifyPairingCode(
              body.code,
              authState.pendingPairing,
            );
            if (!verification.ok) {
              return { statusCode: 403, body: { error: verification.reason } };
            }

            const now = Date.now();
            this.store.consumePendingPairing(now);
            const paired = this.store.upsertPairedUser({
              telegramUserId: body.telegramUserId,
              chatId: body.chatId,
              pairedAt: now,
              ...(body.label ? { label: body.label } : {}),
            });
            return {
              statusCode: 200,
              body: {
                ok: true,
                pairedUser: paired,
                workspacesCount: this.store.getConfig().workspaces.length,
              },
            };
          },
        });
        return;
      }

      // POST /v1/disconnect
      if (
        method === 'POST' &&
        pathname === `/${REMOTE_API_VERSION}/disconnect`
      ) {
        const body = await this.readJsonBody(req, DisconnectRequestSchema);
        this.requirePairedUser(body.telegramUserId);
        const revoked = this.store.revokePairedUser(body.telegramUserId);
        this.writeJson(res, 200, { ok: true, revoked });
        return;
      }

      // GET /v1/workspaces?telegramUserId=...
      if (
        method === 'GET' &&
        pathname === `/${REMOTE_API_VERSION}/workspaces`
      ) {
        const telegramUserId = parsePositiveIntParam(
          parsedUrl.searchParams.get('telegramUserId'),
        );
        if (!telegramUserId) {
          throw new HttpRequestError(
            400,
            'telegramUserId query parameter is required.',
          );
        }
        this.requirePairedUser(telegramUserId);
        const workspaces = this.store
          .getConfig()
          .workspaces.map((ws) => toPublicWorkspaceInfo(ws));
        this.writeJson(res, 200, { ok: true, workspaces });
        return;
      }

      // GET /v1/sessions?telegramUserId=...&workspaceId=...
      if (method === 'GET' && pathname === `/${REMOTE_API_VERSION}/sessions`) {
        const telegramUserId = parsePositiveIntParam(
          parsedUrl.searchParams.get('telegramUserId'),
        );
        if (!telegramUserId) {
          throw new HttpRequestError(
            400,
            'telegramUserId query parameter is required.',
          );
        }
        this.requirePairedUser(telegramUserId);
        const workspaceId =
          parsedUrl.searchParams.get('workspaceId') ?? undefined;
        const sessions = this.store.listSessions({
          telegramUserId,
          workspaceId,
        });
        this.writeJson(res, 200, { ok: true, sessions });
        return;
      }

      // POST /v1/sessions
      if (method === 'POST' && pathname === `/${REMOTE_API_VERSION}/sessions`) {
        const body = await this.readJsonBody(req, CreateSessionRequestSchema);
        this.requirePairedUser(body.telegramUserId);
        const workspace = this.requireAuthorizedWorkspace(body.workspaceId);

        await this.runIdempotentOperation(req, res, {
          method,
          pathname,
          telegramUserId: body.telegramUserId,
          updateId: body.updateId,
          requestPayload: {
            telegramUserId: body.telegramUserId,
            chatId: body.chatId,
            workspaceId: workspace.id,
          },
          execute: async () => {
            const session = await this.taskManager.createSession({
              telegramUserId: body.telegramUserId,
              chatId: body.chatId,
              workspace,
              title: body.title,
            });
            return { statusCode: 201, body: { ok: true, session } };
          },
        });
        return;
      }

      // POST /v1/sessions/:sessionId/resume
      const resumeMatch = new RegExp(
        `^/${REMOTE_API_VERSION}/sessions/([^/]+)/resume$`,
      ).exec(pathname);
      if (method === 'POST' && resumeMatch) {
        const sessionId = decodeURIComponent(resumeMatch[1]);
        const body = await this.readJsonBody(req, ResumeSessionRequestSchema);
        this.requirePairedUser(body.telegramUserId);

        const existingSession = this.store.getSession(sessionId);
        const targetWorkspaceId =
          body.workspaceId ?? existingSession?.workspaceId;
        if (!targetWorkspaceId) {
          throw new HttpRequestError(
            400,
            'workspaceId is required to resume an unknown session.',
          );
        }
        const workspace = resolveAuthorizedWorkspace(
          this.store.getConfig().workspaces,
          targetWorkspaceId,
        );
        if (!workspace) {
          throw new HttpRequestError(
            403,
            `Workspace "${targetWorkspaceId}" is not configured or authorized.`,
          );
        }

        const session = await this.taskManager.resumeSession({
          sessionId,
          telegramUserId: body.telegramUserId,
          chatId: body.chatId,
          workspace,
        });
        this.writeJson(res, 200, { ok: true, session });
        return;
      }

      // GET /v1/sessions/:sessionId?telegramUserId=...
      const sessionStatusMatch = new RegExp(
        `^/${REMOTE_API_VERSION}/sessions/([^/]+)$`,
      ).exec(pathname);
      if (method === 'GET' && sessionStatusMatch) {
        const sessionId = decodeURIComponent(sessionStatusMatch[1]);
        const telegramUserId = parsePositiveIntParam(
          parsedUrl.searchParams.get('telegramUserId'),
        );
        if (!telegramUserId) {
          throw new HttpRequestError(
            400,
            'telegramUserId query parameter is required.',
          );
        }
        this.requirePairedUser(telegramUserId);
        const session = this.store.getSession(sessionId);
        if (!session) {
          throw new HttpRequestError(404, `Session not found: ${sessionId}`);
        }
        if (session.telegramUserId !== telegramUserId) {
          throw new HttpRequestError(403, 'Unauthorized access to session.');
        }
        this.requireAuthorizedWorkspace(session.workspaceId);
        const tasks = this.store.listTasks({
          telegramUserId,
          sessionId,
          limit: 10,
        });
        this.writeJson(res, 200, { ok: true, session, tasks });
        return;
      }

      // POST /v1/tasks
      if (method === 'POST' && pathname === `/${REMOTE_API_VERSION}/tasks`) {
        const body = await this.readJsonBody(req, SubmitTaskRequestSchema);
        this.requirePairedUser(body.telegramUserId);
        const workspace = this.requireAuthorizedWorkspace(body.workspaceId);

        await this.runIdempotentOperation(req, res, {
          method,
          pathname,
          telegramUserId: body.telegramUserId,
          updateId: body.updateId,
          requestPayload: {
            telegramUserId: body.telegramUserId,
            chatId: body.chatId,
            workspaceId: workspace.id,
            sessionId: body.sessionId ?? null,
            prompt: body.prompt,
          },
          execute: async (idemKey) => {
            const submitted = await this.taskManager.submitTask({
              telegramUserId: body.telegramUserId,
              chatId: body.chatId,
              workspace,
              sessionId: body.sessionId,
              prompt: body.prompt,
              idempotencyKey: idemKey,
            });
            return {
              statusCode: 202,
              body: {
                ok: true,
                task: {
                  taskId: submitted.task.taskId,
                  status: submitted.task.status,
                  workspaceId: submitted.task.workspaceId,
                  sessionId: submitted.task.sessionId,
                  createdAt: submitted.task.createdAt,
                },
                session: submitted.session,
              },
            };
          },
        });
        return;
      }

      // GET /v1/tasks?telegramUserId=...
      if (method === 'GET' && pathname === `/${REMOTE_API_VERSION}/tasks`) {
        const telegramUserId = parsePositiveIntParam(
          parsedUrl.searchParams.get('telegramUserId'),
        );
        if (!telegramUserId) {
          throw new HttpRequestError(
            400,
            'telegramUserId query parameter is required.',
          );
        }
        this.requirePairedUser(telegramUserId);
        const limit = parsePositiveIntParam(
          parsedUrl.searchParams.get('limit'),
        );
        const tasks = this.store.listTasks({
          telegramUserId,
          limit: limit ?? 10,
        });
        this.writeJson(res, 200, {
          ok: true,
          gateway: {
            acpConnected: this.acpClient.isConnected,
            activeTasks: this.taskManager.getRunningCount(),
            queuedTasks: this.taskManager.getQueuedCount(),
          },
          tasks,
        });
        return;
      }

      // POST /v1/tasks/:taskId/cancel
      const cancelMatch = new RegExp(
        `^/${REMOTE_API_VERSION}/tasks/([^/]+)/cancel$`,
      ).exec(pathname);
      if (method === 'POST' && cancelMatch) {
        const taskId = decodeURIComponent(cancelMatch[1]);
        const body = await this.readJsonBody(req, CancelTaskRequestSchema);
        this.requirePairedUser(body.telegramUserId);
        if (taskId !== 'active') {
          const existingTask = this.store.getTask(taskId);
          if (
            existingTask &&
            existingTask.telegramUserId === body.telegramUserId
          ) {
            this.requireAuthorizedWorkspace(existingTask.workspaceId);
          }
        }
        const result = await this.taskManager.cancelTask({
          taskId,
          telegramUserId: body.telegramUserId,
        });
        this.writeJson(res, result.statusCode, {
          ok: result.ok,
          message: result.message,
          ...(result.task ? { task: result.task } : {}),
        });
        return;
      }

      // GET /v1/tasks/:taskId/summary?telegramUserId=...
      const summaryMatch = new RegExp(
        `^/${REMOTE_API_VERSION}/tasks/([^/]+)/summary$`,
      ).exec(pathname);
      if (method === 'GET' && summaryMatch) {
        const taskId = decodeURIComponent(summaryMatch[1]);
        const telegramUserId = parsePositiveIntParam(
          parsedUrl.searchParams.get('telegramUserId'),
        );
        if (!telegramUserId) {
          throw new HttpRequestError(
            400,
            'telegramUserId query parameter is required.',
          );
        }
        this.requirePairedUser(telegramUserId);
        const task =
          taskId === 'latest'
            ? this.store.listTasks({ telegramUserId, limit: 1 })[0]
            : this.store.getTask(taskId);
        if (!task) {
          throw new HttpRequestError(404, 'No task found.');
        }
        if (task.telegramUserId !== telegramUserId) {
          throw new HttpRequestError(403, 'Unauthorized access to task.');
        }
        this.requireAuthorizedWorkspace(task.workspaceId);
        this.writeJson(res, 200, {
          ok: true,
          taskId: task.taskId,
          sessionId: task.sessionId,
          workspaceId: task.workspaceId,
          status: task.status,
          summary:
            task.summary ?? task.lastActivity ?? 'No summary available yet.',
        });
        return;
      }

      // GET /v1/tasks/:taskId/result?telegramUserId=...
      const resultMatch = new RegExp(
        `^/${REMOTE_API_VERSION}/tasks/([^/]+)/result$`,
      ).exec(pathname);
      if (method === 'GET' && resultMatch) {
        const taskId = decodeURIComponent(resultMatch[1]);
        const telegramUserId = parsePositiveIntParam(
          parsedUrl.searchParams.get('telegramUserId'),
        );
        if (!telegramUserId) {
          throw new HttpRequestError(
            400,
            'telegramUserId query parameter is required.',
          );
        }
        this.requirePairedUser(telegramUserId);
        const task =
          taskId === 'latest'
            ? this.store.listTasks({ telegramUserId, limit: 1 })[0]
            : this.store.getTask(taskId);
        if (!task) {
          throw new HttpRequestError(404, 'No task found.');
        }
        if (task.telegramUserId !== telegramUserId) {
          throw new HttpRequestError(403, 'Unauthorized access to task.');
        }
        this.requireAuthorizedWorkspace(task.workspaceId);
        this.writeJson(res, 200, {
          ok: true,
          taskId: task.taskId,
          sessionId: task.sessionId,
          workspaceId: task.workspaceId,
          status: task.status,
          finalResponse: task.finalResponse ?? null,
          summary: task.summary ?? null,
          error: task.error ?? null,
          completedAt: task.completedAt ?? null,
        });
        return;
      }

      // GET /v1/tasks/:taskId?telegramUserId=...
      const taskStatusMatch = new RegExp(
        `^/${REMOTE_API_VERSION}/tasks/([^/]+)$`,
      ).exec(pathname);
      if (method === 'GET' && taskStatusMatch) {
        const taskId = decodeURIComponent(taskStatusMatch[1]);
        const telegramUserId = parsePositiveIntParam(
          parsedUrl.searchParams.get('telegramUserId'),
        );
        if (!telegramUserId) {
          throw new HttpRequestError(
            400,
            'telegramUserId query parameter is required.',
          );
        }
        this.requirePairedUser(telegramUserId);
        const task =
          taskId === 'latest'
            ? this.store.listTasks({ telegramUserId, limit: 1 })[0]
            : this.store.getTask(taskId);
        if (!task) {
          throw new HttpRequestError(404, `Task not found: ${taskId}`);
        }
        if (task.telegramUserId !== telegramUserId) {
          throw new HttpRequestError(403, 'Unauthorized access to task.');
        }
        this.requireAuthorizedWorkspace(task.workspaceId);
        this.writeJson(res, 200, { ok: true, task });
        return;
      }

      // POST /v1/approvals/:approvalId
      const approvalMatch = new RegExp(
        `^/${REMOTE_API_VERSION}/approvals/([^/]+)$`,
      ).exec(pathname);
      if (method === 'POST' && approvalMatch) {
        const approvalId = decodeURIComponent(approvalMatch[1]);
        const body = await this.readJsonBody(
          req,
          ApprovalDecisionRequestSchema,
        );
        this.requirePairedUser(body.telegramUserId);
        await this.runIdempotentOperation(req, res, {
          method,
          pathname,
          telegramUserId: body.telegramUserId,
          updateId: body.updateId,
          requestPayload: {
            telegramUserId: body.telegramUserId,
            chatId: body.chatId,
            approvalId,
            decision: body.decision,
          },
          shouldPersist: (statusCode) =>
            statusCode === 200 || statusCode === 409,
          execute: async () => {
            const resolved = await this.approvalManager.resolveDecision({
              approvalId,
              telegramUserId: body.telegramUserId,
              chatId: body.chatId,
              decision: body.decision,
            });
            return {
              statusCode: resolved.statusCode,
              body: {
                ok: resolved.ok,
                status: resolved.status,
                message: resolved.message,
                ...(resolved.approval ? { approval: resolved.approval } : {}),
              },
            };
          },
        });
        return;
      }

      this.writeJson(res, 404, { error: 'Not found.' });
    } catch (error: unknown) {
      if (error instanceof HttpRequestError) {
        this.writeJson(res, error.statusCode, { error: error.message });
        return;
      }
      const message = redactRemoteSecrets(
        error instanceof Error ? error.message : String(error),
        [this.gatewaySecret],
      );
      this.log(`request error on ${method} ${pathname}: ${message}`);
      this.writeJson(res, 500, { error: 'Internal server error.' });
    }
  }
}
