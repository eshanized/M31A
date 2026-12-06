/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import {
  CancellationTokenSource,
  ConfigurationRequest,
  ErrorCodes,
  ExitNotification,
  InitializedNotification,
  InitializeRequest,
  LogMessageNotification,
  PositionEncodingKind,
  PublishDiagnosticsNotification,
  RegistrationRequest,
  ResponseError,
  ShowMessageNotification,
  ShutdownRequest,
  UnregistrationRequest,
  WorkDoneProgressCreateRequest,
  WorkspaceFoldersRequest,
  ApplyWorkspaceEditRequest,
  type ClientCapabilities,
  type InitializeParams,
  type InitializeResult,
  type MessageType,
  type ProtocolConnection,
  type ProtocolNotificationType,
  type ProtocolRequestType,
  type RequestParam,
  type ServerCapabilities,
} from 'vscode-languageserver-protocol/node';
import type { EnvironmentSanitizationConfig } from '../services/environmentSanitization.js';
import type { FileSystemService } from '../services/fileSystemService.js';
import { debugLogger } from '../utils/debugLogger.js';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import { LspDiagnosticsManager } from './diagnosticsManager.js';
import {
  LspDocumentManager,
  resolveSyncCapabilities,
} from './documentManager.js';
import { LspError } from './errors.js';
import { JsonRpcTransport } from './jsonRpcTransport.js';
import { resolveServerExecutable } from './serverDiscovery.js';
import { buildSanitizedLspEnv, LspServerProcess } from './serverProcess.js';
import { buildServerInstanceKey } from './serverRegistry.js';
import type {
  LspConfig,
  LspPositionEncoding,
  LspServerConfig,
  LspServerLifecycleState,
  LspServerStatusSnapshot,
} from './types.js';
import { getLspWorkspaceFolders } from './workspaceManager.js';

export interface LspServerManagerOptions {
  config: LspConfig;
  workspaceContext: WorkspaceContext;
  isTrustedWorkspace: () => boolean;
  sanitizationConfig?: EnvironmentSanitizationConfig;
  fileSystemService?: FileSystemService;
  clientVersion?: string;
}

interface DynamicRegistration {
  id: string;
  method: string;
  registerOptions?: unknown;
}

interface InFlightRequestTracker {
  cancel: (reason?: string) => void;
}

function negotiatePositionEncoding(
  capabilities: ServerCapabilities,
): LspPositionEncoding {
  const kind = capabilities.positionEncoding;
  if (kind === PositionEncodingKind.UTF8) {
    return 'utf-8';
  }
  if (kind === PositionEncodingKind.UTF32) {
    return 'utf-32';
  }
  return 'utf-16';
}

function buildClientCapabilities(): ClientCapabilities {
  return {
    general: {
      positionEncodings: [
        PositionEncodingKind.UTF16,
        PositionEncodingKind.UTF8,
        PositionEncodingKind.UTF32,
      ],
    },
    workspace: {
      applyEdit: false,
      configuration: true,
      workspaceFolders: true,
      symbol: {
        dynamicRegistration: true,
      },
      diagnostics: {
        refreshSupport: false,
      },
    },
    textDocument: {
      synchronization: {
        dynamicRegistration: true,
        willSave: false,
        willSaveWaitUntil: false,
        didSave: true,
      },
      hover: {
        dynamicRegistration: true,
        contentFormat: ['markdown', 'plaintext'],
      },
      definition: {
        dynamicRegistration: true,
        linkSupport: true,
      },
      typeDefinition: {
        dynamicRegistration: true,
        linkSupport: true,
      },
      implementation: {
        dynamicRegistration: true,
        linkSupport: true,
      },
      references: {
        dynamicRegistration: true,
      },
      documentSymbol: {
        dynamicRegistration: true,
        hierarchicalDocumentSymbolSupport: true,
      },
      callHierarchy: {
        dynamicRegistration: true,
      },
      completion: {
        dynamicRegistration: true,
        completionItem: {
          snippetSupport: false,
          documentationFormat: ['markdown', 'plaintext'],
          deprecatedSupport: true,
        },
      },
      codeAction: {
        dynamicRegistration: true,
        codeActionLiteralSupport: {
          codeActionKind: {
            valueSet: [
              '',
              'quickfix',
              'refactor',
              'refactor.extract',
              'refactor.inline',
              'refactor.rewrite',
              'source',
              'source.organizeImports',
              'source.fixAll',
            ],
          },
        },
        disabledSupport: true,
      },
      rename: {
        dynamicRegistration: true,
        prepareSupport: true,
      },
      publishDiagnostics: {
        relatedInformation: true,
        versionSupport: true,
      },
      diagnostic: {
        dynamicRegistration: true,
        relatedDocumentSupport: false,
      },
    },
    window: {
      workDoneProgress: true,
      showMessage: {
        messageActionItem: {
          additionalPropertiesSupport: false,
        },
      },
    },
  };
}

function extractConfigSection(
  settings: Readonly<Record<string, unknown>> | undefined,
  section: string | undefined,
): unknown {
  if (!settings) {
    return null;
  }
  if (!section) {
    return settings;
  }
  const parts = section.split('.').filter(Boolean);
  let current: unknown = settings;
  for (const part of parts) {
    if (
      typeof current !== 'object' ||
      current === null ||
      Array.isArray(current) ||
      !(part in current)
    ) {
      return null;
    }
    const descriptor = Object.getOwnPropertyDescriptor(current, part);
    current = descriptor?.value;
  }
  return current ?? null;
}

/**
 * Represents a single running (or initializing/unhealthy) language server bound
 * to a specific `(serverId, workspaceRoot)` pair.
 */
export class ManagedLspServer {
  readonly key: string;
  readonly serverId: string;
  readonly workspaceRoot: string;
  readonly serverConfig: LspServerConfig;
  readonly diagnostics: LspDiagnosticsManager;

  state: LspServerLifecycleState = 'stopped';
  capabilities: ServerCapabilities = {};
  serverInfo?: { name: string; version?: string };
  positionEncoding: LspPositionEncoding = 'utf-16';
  documents!: LspDocumentManager;

  restartCount = 0;
  lastUsedAtMs = Date.now();
  lastError?: string;
  private healthySinceMs = 0;

  private process?: LspServerProcess;
  private transport?: JsonRpcTransport;
  private readonly dynamicRegistrations = new Map<
    string,
    DynamicRegistration
  >();
  private readonly activeRequests = new Set<InFlightRequestTracker>();
  private readonly waitQueue: Array<() => void> = [];
  private disposed = false;

  constructor(
    serverConfig: LspServerConfig,
    workspaceRoot: string,
    private readonly managerOptions: LspServerManagerOptions,
  ) {
    this.serverConfig = serverConfig;
    this.serverId = serverConfig.id;
    this.workspaceRoot = workspaceRoot;
    this.key = buildServerInstanceKey(serverConfig.id, workspaceRoot);
    this.diagnostics = new LspDiagnosticsManager();
  }

  get pid(): number | undefined {
    return this.process?.pid;
  }

  get activeRequestCount(): number {
    return this.activeRequests.size;
  }

  isReady(): boolean {
    return (
      !this.disposed &&
      this.state === 'ready' &&
      this.process !== undefined &&
      !this.process.hasExited() &&
      this.transport !== undefined &&
      !this.transport.isClosed()
    );
  }

  hasDynamicCapability(method: string): boolean {
    for (const reg of this.dynamicRegistrations.values()) {
      if (reg.method === method) {
        return true;
      }
    }
    return false;
  }

  getSnapshot(): LspServerStatusSnapshot {
    return {
      key: this.key,
      serverId: this.serverId,
      workspaceRoot: this.workspaceRoot,
      state: this.state,
      positionEncoding: this.positionEncoding,
      pid: this.pid,
      restartCount: this.restartCount,
      openDocuments: this.documents ? this.documents.getOpenDocumentCount() : 0,
      lastError: this.lastError,
    };
  }

  async start(signal?: AbortSignal): Promise<void> {
    if (this.disposed) {
      throw new LspError(
        `Language server "${this.serverId}" has been disposed.`,
        'DISPOSED',
        { serverId: this.serverId },
      );
    }
    if (signal?.aborted) {
      throw new LspError(
        `Startup of language server "${this.serverId}" was cancelled.`,
        'CANCELLED',
        { serverId: this.serverId },
      );
    }

    this.state = 'starting';
    this.lastError = undefined;
    this.dynamicRegistrations.clear();
    this.diagnostics.clear();

    const resolvedExec = resolveServerExecutable(this.serverConfig, {
      workspaceRoot: this.workspaceRoot,
      isTrustedWorkspace: this.managerOptions.isTrustedWorkspace(),
    });

    const spawnCwd = this.serverConfig.cwd
      ? this.serverConfig.cwd
      : this.workspaceRoot;

    const env = buildSanitizedLspEnv(
      process.env,
      this.serverConfig.env,
      this.managerOptions.sanitizationConfig,
    );

    const proc = new LspServerProcess({
      serverId: this.serverId,
      executablePath: resolvedExec.executablePath,
      args: this.serverConfig.args,
      cwd: spawnCwd,
      env,
      onError: (err) => {
        this.handleUnexpectedFailure(
          `Process error for "${this.serverId}": ${err.message}`,
        );
      },
      onExit: (code, sig) => {
        const stderr = proc.getStderrOutput();
        const detail = stderr ? ` Stderr: ${stderr}` : '';
        this.handleUnexpectedFailure(
          `Language server "${this.serverId}" exited unexpectedly (code=${String(code)}, signal=${String(sig)}).${detail}`,
        );
      },
    });
    this.process = proc;

    if (!proc.child.stdout || !proc.child.stdin) {
      await proc.terminate();
      this.state = 'unhealthy';
      throw new LspError(
        `Language server "${this.serverId}" failed to open stdio pipes.`,
        'EXECUTION_FAILED',
        { serverId: this.serverId },
      );
    }

    const transport = new JsonRpcTransport({
      readable: proc.child.stdout,
      writable: proc.child.stdin,
      serverId: this.serverId,
      onError: (err) => {
        debugLogger.warn(
          `[LSP:${this.serverId}] Transport error: ${err.message}`,
        );
      },
      onClose: () => {
        if (this.state === 'ready' || this.state === 'starting') {
          this.handleUnexpectedFailure(
            `JSON-RPC transport closed unexpectedly for "${this.serverId}".`,
          );
        }
      },
    });
    this.transport = transport;
    this.registerHandlers(transport.connection);
    transport.listen();

    try {
      const initResult = await this.performInitialize(
        transport.connection,
        signal,
      );
      this.capabilities = initResult.capabilities ?? {};
      this.serverInfo = initResult.serverInfo;
      this.positionEncoding = negotiatePositionEncoding(this.capabilities);

      const syncCaps = resolveSyncCapabilities(
        this.capabilities.textDocumentSync,
      );
      this.documents = new LspDocumentManager(
        transport.connection,
        this.serverConfig,
        syncCaps,
        this.positionEncoding,
        this.managerOptions.fileSystemService,
        (uri, version) => this.diagnostics.markDocumentUpdated(uri, version),
      );

      await transport.connection.sendNotification(
        InitializedNotification.type,
        {},
      );

      if (this.serverConfig.settings) {
        try {
          await transport.connection.sendNotification(
            'workspace/didChangeConfiguration',
            { settings: this.serverConfig.settings },
          );
        } catch {
          // Non-fatal if server ignores didChangeConfiguration
        }
      }

      if (this.state !== 'starting' || this.disposed) {
        throw new LspError(
          `Language server "${this.serverId}" stopped during initialization.`,
          'SERVER_CRASHED',
          { serverId: this.serverId },
        );
      }

      this.state = 'ready';
      this.healthySinceMs = Date.now();
      this.lastUsedAtMs = Date.now();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      await this.cleanupProcessAndTransport();
      this.state = 'unhealthy';
      if (error instanceof LspError) {
        throw error;
      }
      throw new LspError(
        `Failed to initialize language server "${this.serverId}": ${this.lastError}`,
        'EXECUTION_FAILED',
        { serverId: this.serverId, cause: error },
      );
    }
  }

  private async performInitialize(
    connection: ProtocolConnection,
    signal?: AbortSignal,
  ): Promise<InitializeResult> {
    const workspaceFolders = getLspWorkspaceFolders(
      this.managerOptions.workspaceContext,
      this.workspaceRoot,
    );
    const rootFolder = workspaceFolders[0];
    const params: InitializeParams = {
      processId: process.pid,
      clientInfo: {
        name: 'M31A',
        ...(this.managerOptions.clientVersion
          ? { version: this.managerOptions.clientVersion }
          : {}),
      },
      rootUri: rootFolder?.uri ?? null,
      rootPath: this.workspaceRoot,
      workspaceFolders,
      capabilities: buildClientCapabilities(),
      ...(this.serverConfig.initializationOptions !== undefined
        ? { initializationOptions: this.serverConfig.initializationOptions }
        : {}),
    };

    const startupTimeoutMs = this.managerOptions.config.startupTimeoutMs;
    const cts = new CancellationTokenSource();

    return new Promise<InitializeResult>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        cts.dispose();
        fn();
      };

      const onAbort = () => {
        cts.cancel();
        finish(() =>
          reject(
            new LspError(
              `Startup of language server "${this.serverId}" was cancelled.`,
              'CANCELLED',
              { serverId: this.serverId },
            ),
          ),
        );
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        cts.cancel();
        const stderr = this.process?.getStderrOutput();
        const stderrNote = stderr ? ` Stderr: ${stderr}` : '';
        finish(() =>
          reject(
            new LspError(
              `Language server "${this.serverId}" failed to initialize within ${startupTimeoutMs}ms.${stderrNote}`,
              'STARTUP_TIMEOUT',
              { serverId: this.serverId },
            ),
          ),
        );
      }, startupTimeoutMs);
      timer.unref?.();

      connection.sendRequest(InitializeRequest.type, params, cts.token).then(
        (result) => finish(() => resolve(result)),
        (err) => {
          const stderr = this.process?.getStderrOutput();
          const msg = err instanceof Error ? err.message : String(err);
          const stderrNote = stderr ? ` Stderr: ${stderr}` : '';
          finish(() =>
            reject(
              new LspError(
                `Language server "${this.serverId}" initialization failed: ${msg}${stderrNote}`,
                this.process?.hasExited() ? 'SERVER_CRASHED' : 'PROTOCOL_ERROR',
                { serverId: this.serverId, cause: err },
              ),
            ),
          );
        },
      );
    });
  }

  private registerHandlers(connection: ProtocolConnection): void {
    connection.onRequest(ConfigurationRequest.type, (params) =>
      params.items.map((item) =>
        extractConfigSection(this.serverConfig.settings, item.section),
      ),
    );

    connection.onRequest(WorkspaceFoldersRequest.type, () =>
      getLspWorkspaceFolders(
        this.managerOptions.workspaceContext,
        this.workspaceRoot,
      ),
    );

    connection.onRequest(RegistrationRequest.type, (params) => {
      for (const reg of params.registrations) {
        this.dynamicRegistrations.set(reg.id, {
          id: reg.id,
          method: reg.method,
          registerOptions: reg.registerOptions,
        });
      }
    });

    connection.onRequest(UnregistrationRequest.type, (params) => {
      for (const unreg of params.unregisterations) {
        this.dynamicRegistrations.delete(unreg.id);
      }
    });

    connection.onRequest(WorkDoneProgressCreateRequest.type, () => undefined);

    connection.onRequest(ApplyWorkspaceEditRequest.type, () => {
      throw new ResponseError(
        ErrorCodes.MethodNotFound,
        'M31A does not permit language servers to apply workspace edits directly.',
      );
    });

    connection.onNotification(PublishDiagnosticsNotification.type, (params) => {
      this.diagnostics.handlePublishDiagnostics(params);
    });

    connection.onNotification(LogMessageNotification.type, (params) => {
      this.logServerMessage('logMessage', params.type, params.message);
    });

    connection.onNotification(ShowMessageNotification.type, (params) => {
      this.logServerMessage('showMessage', params.type, params.message);
    });

    connection.onNotification('$/progress', (params: unknown) => {
      debugLogger.debug(`[LSP:${this.serverId}] progress:`, params);
    });
  }

  private logServerMessage(
    channel: string,
    type: MessageType,
    message: string,
  ): void {
    const truncated =
      message.length > 1000 ? `${message.slice(0, 1000)}...` : message;
    if (type <= 2) {
      debugLogger.warn(`[LSP:${this.serverId}] ${channel}: ${truncated}`);
    } else {
      debugLogger.debug(`[LSP:${this.serverId}] ${channel}: ${truncated}`);
    }
  }

  private handleUnexpectedFailure(message: string): void {
    if (this.state === 'shutting_down' || this.state === 'stopped') {
      return;
    }
    this.state = 'unhealthy';
    this.lastError = message;
    this.documents?.clearState();
    this.diagnostics.clear();
    for (const tracker of [...this.activeRequests]) {
      tracker.cancel(message);
    }
    this.activeRequests.clear();
  }

  private async acquireRequestSlot(signal?: AbortSignal): Promise<void> {
    const maxConcurrent =
      this.managerOptions.config.maxConcurrentRequestsPerServer;
    if (this.activeRequests.size < maxConcurrent) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(
          new LspError(
            `LSP request to "${this.serverId}" was cancelled while queued.`,
            'CANCELLED',
            { serverId: this.serverId },
          ),
        );
        return;
      }

      const wake = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = this.waitQueue.indexOf(wake);
        if (idx >= 0) {
          this.waitQueue.splice(idx, 1);
        }
        reject(
          new LspError(
            `LSP request to "${this.serverId}" was cancelled while queued.`,
            'CANCELLED',
            { serverId: this.serverId },
          ),
        );
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      this.waitQueue.push(wake);
    });
  }

  private releaseRequestSlot(): void {
    const next = this.waitQueue.shift();
    if (next) {
      next();
    }
  }

  async sendRequest<P, R, PR, E, RO>(
    type: ProtocolRequestType<P, R, PR, E, RO>,
    params: NoInfer<RequestParam<P>>,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<R> {
    if (!this.isReady() || !this.transport) {
      throw new LspError(
        this.lastError ??
          `Language server "${this.serverId}" is not ready (state=${this.state}).`,
        'SERVER_CRASHED',
        { serverId: this.serverId },
      );
    }

    await this.acquireRequestSlot(options?.signal);
    if (!this.isReady() || !this.transport) {
      this.releaseRequestSlot();
      throw new LspError(
        this.lastError ??
          `Language server "${this.serverId}" became unavailable.`,
        'SERVER_CRASHED',
        { serverId: this.serverId },
      );
    }

    this.lastUsedAtMs = Date.now();
    // Reset restart counter if server has been healthy for > 30s
    if (this.restartCount > 0 && Date.now() - this.healthySinceMs > 30_000) {
      this.restartCount = 0;
    }

    const timeoutMs =
      options?.timeoutMs ?? this.managerOptions.config.requestTimeoutMs;
    const cts = new CancellationTokenSource();
    const connection = this.transport.connection;

    return new Promise<R>((resolve, reject) => {
      let settled = false;
      const tracker: InFlightRequestTracker = {
        cancel: (reason?: string) => {
          // Do not invoke cts.cancel() when the underlying connection is already closed,
          // as vscode-jsonrpc attempts to send $/cancelRequest and throws ConnectionError.
          if (this.isReady() && !this.transport?.isClosed()) {
            try {
              cts.cancel();
            } catch {
              // Ignore cancellation write failure
            }
          }
          finish(() =>
            reject(
              new LspError(
                reason ??
                  `Language server "${this.serverId}" connection closed during request.`,
                'SERVER_CRASHED',
                { serverId: this.serverId },
              ),
            ),
          );
        },
      };

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onAbort);
        this.activeRequests.delete(tracker);
        this.releaseRequestSlot();
        cts.dispose();
        fn();
      };

      const onAbort = () => {
        cts.cancel();
        finish(() =>
          reject(
            new LspError(
              `LSP request "${type.method}" to "${this.serverId}" was cancelled.`,
              'CANCELLED',
              { serverId: this.serverId },
            ),
          ),
        );
      };

      if (options?.signal?.aborted) {
        onAbort();
        return;
      }

      this.activeRequests.add(tracker);
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        cts.cancel();
        finish(() =>
          reject(
            new LspError(
              `LSP request "${type.method}" to "${this.serverId}" timed out after ${timeoutMs}ms.`,
              'REQUEST_TIMEOUT',
              { serverId: this.serverId },
            ),
          ),
        );
      }, timeoutMs);
      timer.unref?.();

      connection.sendRequest(type, params, cts.token).then(
        (result) => finish(() => resolve(result)),
        (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          const code =
            this.state === 'unhealthy' || this.process?.hasExited()
              ? 'SERVER_CRASHED'
              : 'PROTOCOL_ERROR';
          finish(() =>
            reject(
              new LspError(
                `LSP request "${type.method}" failed on "${this.serverId}": ${msg}`,
                code,
                { serverId: this.serverId, cause: err },
              ),
            ),
          );
        },
      );
    });
  }

  async sendNotification<P, RO>(
    type: ProtocolNotificationType<P, RO>,
    params: NoInfer<RequestParam<P>>,
  ): Promise<void> {
    if (!this.isReady() || !this.transport) {
      throw new LspError(
        `Language server "${this.serverId}" is not ready.`,
        'SERVER_CRASHED',
        { serverId: this.serverId },
      );
    }
    this.lastUsedAtMs = Date.now();
    await this.transport.connection.sendNotification(type, params);
  }

  private async cleanupProcessAndTransport(): Promise<void> {
    if (this.transport) {
      this.transport.dispose();
      this.transport = undefined;
    }
    if (this.process) {
      await this.process.terminate();
      this.process = undefined;
    }
  }

  async shutdown(): Promise<void> {
    if (this.state === 'stopped' || this.state === 'shutting_down') {
      return;
    }
    this.state = 'shutting_down';
    this.disposed = true;

    for (const tracker of [...this.activeRequests]) {
      tracker.cancel(`Language server "${this.serverId}" is shutting down.`);
    }
    this.activeRequests.clear();
    while (this.waitQueue.length > 0) {
      const wake = this.waitQueue.shift();
      wake?.();
    }

    if (this.documents) {
      await this.documents.closeAll();
    }

    const conn = this.transport?.connection;
    if (conn && this.process && !this.process.hasExited()) {
      try {
        await Promise.race([
          conn.sendRequest(ShutdownRequest.type),
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 2_000);
            t.unref?.();
          }),
        ]);
        await conn.sendNotification(ExitNotification.type);
      } catch {
        // Proceed to forced transport/process cleanup
      }
    }

    this.diagnostics.clear();
    this.dynamicRegistrations.clear();
    await this.cleanupProcessAndTransport();
    this.state = 'stopped';
  }
}

/**
 * Manages lazy, single-flight, workspace-scoped language server instances with
 * bounded concurrency, crash recovery, and graceful disposal.
 */
export class LspServerManager {
  private readonly servers = new Map<string, ManagedLspServer>();
  private readonly inFlightStarts = new Map<
    string,
    Promise<ManagedLspServer>
  >();
  private readonly restartCounts = new Map<string, number>();
  private disposed = false;

  constructor(private readonly options: LspServerManagerOptions) {}

  getServerStatuses(): LspServerStatusSnapshot[] {
    return Array.from(this.servers.values(), (s) => s.getSnapshot());
  }

  async getOrStartServer(
    serverConfig: LspServerConfig,
    workspaceRoot: string,
    signal?: AbortSignal,
  ): Promise<ManagedLspServer> {
    if (this.disposed) {
      throw new LspError('LspServerManager has been disposed.', 'DISPOSED');
    }

    const key = buildServerInstanceKey(serverConfig.id, workspaceRoot);
    const existing = this.servers.get(key);
    if (existing?.isReady()) {
      existing.lastUsedAtMs = Date.now();
      return existing;
    }

    const inflight = this.inFlightStarts.get(key);
    if (inflight) {
      return inflight;
    }

    const startPromise = this.startSingleFlight(
      key,
      serverConfig,
      workspaceRoot,
      existing,
      signal,
    );
    this.inFlightStarts.set(key, startPromise);

    try {
      return await startPromise;
    } finally {
      if (this.inFlightStarts.get(key) === startPromise) {
        this.inFlightStarts.delete(key);
      }
    }
  }

  private async startSingleFlight(
    key: string,
    serverConfig: LspServerConfig,
    workspaceRoot: string,
    previous: ManagedLspServer | undefined,
    signal?: AbortSignal,
  ): Promise<ManagedLspServer> {
    if (previous) {
      const prevRestarts = this.restartCounts.get(key) ?? 0;
      const nextRestartCount = prevRestarts + 1;
      if (nextRestartCount > this.options.config.maxRestartAttempts) {
        throw new LspError(
          `Language server "${serverConfig.id}" crashed repeatedly and exceeded the restart limit (${this.options.config.maxRestartAttempts}). Last error: ${previous.lastError ?? 'unknown'}`,
          'RESTART_LIMIT',
          { serverId: serverConfig.id },
        );
      }
      this.restartCounts.set(key, nextRestartCount);
      await previous.shutdown();
      this.servers.delete(key);
    }

    await this.enforceServerCapacity();

    if (this.disposed) {
      throw new LspError('LspServerManager has been disposed.', 'DISPOSED');
    }

    const server = new ManagedLspServer(
      serverConfig,
      workspaceRoot,
      this.options,
    );
    server.restartCount = this.restartCounts.get(key) ?? 0;
    this.servers.set(key, server);

    try {
      await server.start(signal);
      return server;
    } catch (error) {
      if (!server.isReady()) {
        await server.shutdown();
        if (this.servers.get(key) === server) {
          this.servers.delete(key);
        }
      }
      throw error;
    }
  }

  private async enforceServerCapacity(): Promise<void> {
    const maxServers = this.options.config.maxConcurrentServers;
    const active = Array.from(this.servers.values()).filter(
      (s) => s.state === 'ready' || s.state === 'starting',
    );
    if (active.length < maxServers) {
      return;
    }

    const idleCandidates = active
      .filter((s) => s.state === 'ready' && s.activeRequestCount === 0)
      .sort((a, b) => a.lastUsedAtMs - b.lastUsedAtMs);

    if (idleCandidates.length === 0) {
      throw new LspError(
        `Maximum concurrent language servers (${maxServers}) reached and all servers have active requests.`,
        'EXECUTION_FAILED',
      );
    }

    const victim = idleCandidates[0];
    this.servers.delete(victim.key);
    await victim.shutdown();
  }

  /**
   * Shuts down any servers whose workspace root is no longer inside `WorkspaceContext`.
   */
  async pruneOutsideWorkspace(): Promise<void> {
    const toRemove: ManagedLspServer[] = [];
    for (const server of this.servers.values()) {
      if (!this.options.workspaceContext.isPathReadable(server.workspaceRoot)) {
        toRemove.push(server);
      }
    }
    for (const server of toRemove) {
      this.servers.delete(server.key);
    }
    await Promise.allSettled(toRemove.map((s) => s.shutdown()));
  }

  async notifyFileChanged(filePath: string): Promise<void> {
    const readyServers = Array.from(this.servers.values()).filter((s) =>
      s.isReady(),
    );
    await Promise.allSettled(
      readyServers.map((s) => s.documents.syncIfOpen(filePath)),
    );
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    const inflight = Array.from(this.inFlightStarts.values());
    if (inflight.length > 0) {
      await Promise.allSettled(inflight);
    }

    const allServers = Array.from(this.servers.values());
    this.servers.clear();
    this.restartCounts.clear();
    await Promise.allSettled(allServers.map((s) => s.shutdown()));
  }
}
