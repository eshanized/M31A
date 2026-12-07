import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';
import { z } from 'zod';
import { AuthType } from '@m31a/core';
import { CLI_VERSION } from '../../generated/git-commit.js';
import { isSeaEnvironment } from '../../utils/processUtils.js';
import { redactRemoteSecrets } from '../security/secrets.js';
import { resolveRemoteDataDir } from '../gateway/lock.js';

const AcpInitializeResponseSchema = z.object({
  protocolVersion: z.number(),
  authMethods: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
      }),
    )
    .optional(),
});

const AcpNewSessionResponseSchema = z.object({
  sessionId: z.string().min(1),
});

const AcpPromptResponseSchema = z.object({
  stopReason: z.enum([
    'end_turn',
    'max_tokens',
    'max_turn_requests',
    'refusal',
    'cancelled',
  ]),
});

export interface AcpSubprocessSpec {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface AcpClientCallbacks {
  onSessionUpdate: (notification: acp.SessionNotification) => void;
  onRequestPermission: (
    params: acp.RequestPermissionRequest,
  ) => Promise<acp.RequestPermissionResponse>;
  onProcessCrash?: (reason: string) => void;
  onLog?: (message: string) => void;
}

export interface AcpConnectionTransport {
  stream: acp.Stream;
  pid?: number;
  dispose: () => Promise<void>;
}

export type AcpTransportFactory = () => Promise<AcpConnectionTransport>;

export interface AcpClientAdapterOptions {
  dataDir?: string;
  subprocessSpec?: AcpSubprocessSpec;
  transportFactory?: AcpTransportFactory;
  authMethodId?: string;
  callbacks: AcpClientCallbacks;
}

export function resolveDefaultAcpSubprocessSpec(): AcpSubprocessSpec {
  const entryScript = process.argv[1];
  const useSea = isSeaEnvironment();
  const cliArgs = ['--acp'];
  const args = useSea
    ? [process.execPath, ...cliArgs]
    : [
        ...(entryScript && entryScript !== process.execPath
          ? [entryScript]
          : []),
        ...cliArgs,
      ];
  return {
    command: process.execPath,
    args,
    env: {
      ...process.env,
      M31A_NO_RELAUNCH: 'true',
    },
  };
}

/**
 * Dedicated client-side adapter wrapping `@agentclientprotocol/sdk`
 * `ClientSideConnection` and `ndJsonStream` over stdio to a single managed
 * M31A ACP subprocess.
 */
export class AcpClientAdapter {
  private connection: acp.ClientSideConnection | null = null;
  private transport: AcpConnectionTransport | null = null;
  private initPromise: Promise<void> | null = null;
  private readonly loadedSessions = new Set<string>();
  private readonly replayingSessions = new Set<string>();
  private initializedInfo: acp.InitializeResponse | null = null;
  private disposed = false;
  private intentionalShutdown = false;
  private stderrLogStream: WriteStream | null = null;

  constructor(private readonly options: AcpClientAdapterOptions) {}

  get isConnected(): boolean {
    return (
      this.connection !== null &&
      !this.connection.signal.aborted &&
      !this.disposed
    );
  }

  get pid(): number | undefined {
    return this.transport?.pid;
  }

  get initializeResult(): acp.InitializeResponse | null {
    return this.initializedInfo;
  }

  isSessionLoaded(sessionId: string): boolean {
    return this.loadedSessions.has(sessionId);
  }

  private log(message: string): void {
    this.options.callbacks.onLog?.(redactRemoteSecrets(message));
  }

  async ensureStarted(): Promise<void> {
    if (this.disposed) {
      throw new Error('ACP client adapter has been disposed.');
    }
    if (this.isConnected && this.initializedInfo) {
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = this.startInternal().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private createSubprocessTransport(): Promise<AcpConnectionTransport> {
    const spec =
      this.options.subprocessSpec ?? resolveDefaultAcpSubprocessSpec();
    const dataDir = resolveRemoteDataDir(this.options.dataDir);
    const stderrLogPath = join(dataDir, 'logs', 'acp-stderr.log');
    mkdirSync(dirname(stderrLogPath), { recursive: true, mode: 0o700 });
    this.stderrLogStream = createWriteStream(stderrLogPath, {
      flags: 'a',
      mode: 0o600,
    });

    const child: ChildProcess = spawn(spec.command, spec.args, {
      cwd: spec.cwd ?? process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      env: spec.env ?? {
        ...process.env,
        M31A_NO_RELAUNCH: 'true',
      },
    });

    if (!child.stdin || !child.stdout) {
      this.stderrLogStream?.end();
      this.stderrLogStream = null;
      throw new Error('Failed to open stdio pipes for M31A ACP subprocess.');
    }

    const stderrChunks: string[] = [];
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = redactRemoteSecrets(chunk.toString());
      this.stderrLogStream?.write(text);
      if (stderrChunks.length < 20) {
        stderrChunks.push(text);
      }
    });

    child.once('error', (err) => {
      this.log(`ACP subprocess error: ${err.message}`);
    });

    child.once('exit', (code, signal) => {
      const wasIntentional = this.intentionalShutdown || this.disposed;
      this.loadedSessions.clear();
      this.initializedInfo = null;
      this.connection = null;
      if (!wasIntentional) {
        const detail = stderrChunks.join('').trim().slice(-400);
        const reason = `M31A ACP subprocess exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})${detail ? `: ${detail}` : ''}`;
        this.log(reason);
        this.options.callbacks.onProcessCrash?.(reason);
      }
    });

    // Writable takes bytes sent TO agent stdin; Readable receives bytes FROM agent stdout.
    const toAgent = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const fromAgent = Readable.toWeb(
      child.stdout,
    ) as ReadableStream<Uint8Array>;
    const stream = acp.ndJsonStream(toAgent, fromAgent);

    return Promise.resolve({
      stream,
      pid: child.pid,
      dispose: async () => {
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGTERM');
          await new Promise<void>((resolve) => {
            const killTimer = setTimeout(() => {
              if (child.exitCode === null) {
                child.kill('SIGKILL');
              }
              resolve();
            }, 3000);
            killTimer.unref?.();
            child.once('exit', () => {
              clearTimeout(killTimer);
              resolve();
            });
          });
        }
        this.stderrLogStream?.end();
        this.stderrLogStream = null;
      },
    });
  }

  private async startInternal(): Promise<void> {
    this.intentionalShutdown = false;
    this.loadedSessions.clear();

    const transport = this.options.transportFactory
      ? await this.options.transportFactory()
      : await this.createSubprocessTransport();
    this.transport = transport;

    const clientHandler: acp.Client = {
      sessionUpdate: async (notification) => {
        if (this.replayingSessions.has(notification.sessionId)) {
          return;
        }
        this.options.callbacks.onSessionUpdate(notification);
      },
      requestPermission: async (params) =>
        this.options.callbacks.onRequestPermission(params),
    };

    const connection = new acp.ClientSideConnection(
      () => clientHandler,
      transport.stream,
    );
    this.connection = connection;

    connection.signal.addEventListener(
      'abort',
      () => {
        if (!this.intentionalShutdown && !this.disposed) {
          this.loadedSessions.clear();
          this.initializedInfo = null;
          this.connection = null;
        }
      },
      { once: true },
    );

    // Do NOT advertise fs or terminal capabilities that Telegram cannot serve.
    const rawInit: unknown = await connection.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: {
        name: 'm31a-remote-gateway',
        title: 'M31A Remote Gateway',
        version: CLI_VERSION,
      },
    });
    const initResponse = AcpInitializeResponseSchema.parse(rawInit);
    this.initializedInfo = {
      protocolVersion: initResponse.protocolVersion,
      ...(initResponse.authMethods
        ? { authMethods: initResponse.authMethods }
        : {}),
    };

    const authMethod =
      this.options.authMethodId ??
      initResponse.authMethods?.[0]?.id ??
      AuthType.USE_NVIDIA_NIM;

    try {
      await connection.authenticate({
        methodId: authMethod,
      });
    } catch (error: unknown) {
      await this.resetConnection();
      throw error;
    }
  }

  private async resetConnection(): Promise<void> {
    this.intentionalShutdown = true;
    this.loadedSessions.clear();
    this.initializedInfo = null;
    this.connection = null;
    const transport = this.transport;
    this.transport = null;
    if (transport) {
      await transport.dispose().catch(() => undefined);
    }
    this.intentionalShutdown = false;
  }

  async newSession(workspacePath: string): Promise<acp.NewSessionResponse> {
    await this.ensureStarted();
    const conn = this.requireConnection();
    const rawResult: unknown = await conn.newSession({
      cwd: workspacePath,
      mcpServers: [],
    });
    const result = AcpNewSessionResponseSchema.parse(rawResult);
    this.loadedSessions.add(result.sessionId);
    return result;
  }

  async loadSession(
    sessionId: string,
    workspacePath: string,
  ): Promise<acp.LoadSessionResponse> {
    await this.ensureStarted();
    const conn = this.requireConnection();
    this.replayingSessions.add(sessionId);
    try {
      await conn.loadSession({
        sessionId,
        cwd: workspacePath,
        mcpServers: [],
      });
      this.loadedSessions.add(sessionId);
      return {};
    } finally {
      this.replayingSessions.delete(sessionId);
    }
  }

  async ensureSessionLoaded(
    sessionId: string,
    workspacePath: string,
  ): Promise<void> {
    await this.ensureStarted();
    if (this.loadedSessions.has(sessionId)) {
      return;
    }
    await this.loadSession(sessionId, workspacePath);
  }

  async prompt(
    sessionId: string,
    promptText: string,
  ): Promise<acp.PromptResponse> {
    await this.ensureStarted();
    const conn = this.requireConnection();
    const rawResult: unknown = await conn.prompt({
      sessionId,
      prompt: [{ type: 'text', text: promptText }],
    });
    return AcpPromptResponseSchema.parse(rawResult);
  }

  async cancel(sessionId: string): Promise<void> {
    if (!this.connection || this.connection.signal.aborted) {
      return;
    }
    await this.connection.cancel({ sessionId });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.resetConnection();
  }

  private requireConnection(): acp.ClientSideConnection {
    if (!this.connection || this.connection.signal.aborted) {
      throw new Error('M31A ACP connection is not active.');
    }
    return this.connection;
  }
}
