import * as crypto from 'node:crypto';
import * as http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  getCompanionConnectionDir,
  removeCompanionConnectionFile,
  writeCompanionConnectionFile,
  type IdeContextPayload,
  type IdeInfo,
} from './utils/connection.js';

export interface DiffToolHandler {
  openDiff(filePath: string, newContent: string): Promise<void>;
  closeDiff(
    filePath: string,
    suppressNotification?: boolean,
  ): Promise<string | undefined>;
}

export interface DiagnosticEntry {
  filePath: string;
  line: number;
  character: number;
  severity: string;
  message: string;
  source?: string;
}

export interface WorkspaceToolsHandler {
  getDiagnostics(filePath?: string): Promise<DiagnosticEntry[]>;
  openFile(filePath: string, line?: number): Promise<void>;
}

export interface IdeServerOptions {
  workspacePath: string;
  ideInfo: IdeInfo;
  diffHandler: DiffToolHandler;
  workspaceToolsHandler?: WorkspaceToolsHandler;
  connectionDir?: string;
  idePid?: number;
  log?: (message: string) => void;
}

interface McpSession {
  mcp: McpServer;
  transport: StreamableHTTPServerTransport;
}

const OpenDiffInputShape = {
  filePath: z.string(),
  newContent: z.string(),
};

const CloseDiffInputShape = {
  filePath: z.string(),
  suppressNotification: z.boolean().optional(),
};

const GetDiagnosticsInputShape = {
  filePath: z.string().optional(),
};

const OpenFileInputShape = {
  filePath: z.string(),
  line: z.number().int().min(1).optional(),
};

function readRequestBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const maxBytes = 10 * 1024 * 1024;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

function timingSafeTokenMatch(expected: string, candidate: string): boolean {
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  const candidateDigest = crypto
    .createHash('sha256')
    .update(candidate)
    .digest();
  return crypto.timingSafeEqual(expectedDigest, candidateDigest);
}

export class IdeServer {
  private readonly authToken: string;
  private readonly sessions = new Map<string, McpSession>();
  private readonly log: (message: string) => void;
  private server: http.Server | undefined;
  private port = 0;
  private connectionFilePath: string | undefined;
  private workspacePath: string;
  private latestContext: IdeContextPayload | undefined;

  constructor(private readonly options: IdeServerOptions) {
    this.authToken = crypto.randomBytes(32).toString('hex');
    this.workspacePath = options.workspacePath;
    this.log = options.log ?? (() => {});
  }

  getPort(): number {
    return this.port;
  }

  getAuthToken(): string {
    return this.authToken;
  }

  getWorkspacePath(): string {
    return this.workspacePath;
  }

  getConnectionFilePath(): string | undefined {
    return this.connectionFilePath;
  }

  async start(): Promise<number> {
    if (this.server) {
      return this.port;
    }

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });

    const address = server.address();
    if (
      typeof address !== 'object' ||
      address === null ||
      typeof address.port !== 'number'
    ) {
      throw new Error('Failed to bind IDE companion server port.');
    }
    this.port = address.port;
    this.writeDiscoveryFile();
    this.log(`Listening on 127.0.0.1:${this.port}`);
    return this.port;
  }

  updateWorkspacePath(workspacePath: string): void {
    this.workspacePath = workspacePath;
    if (this.port > 0) {
      this.writeDiscoveryFile();
    }
  }

  async broadcastContextUpdate(context: IdeContextPayload): Promise<void> {
    this.latestContext = context;
    await this.broadcastNotification('ide/contextUpdate', { ...context });
  }

  async notifyDiffAccepted(filePath: string, content: string): Promise<void> {
    await this.broadcastNotification('ide/diffAccepted', {
      filePath,
      content,
    });
  }

  async notifyDiffRejected(filePath: string): Promise<void> {
    await this.broadcastNotification('ide/diffRejected', { filePath });
  }

  async stop(): Promise<void> {
    removeCompanionConnectionFile(this.connectionFilePath);
    this.connectionFilePath = undefined;

    const activeSessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(
      activeSessions.map(async ({ mcp, transport }) => {
        await transport.close();
        await mcp.close();
      }),
    );

    if (this.server) {
      const srv = this.server;
      this.server = undefined;
      srv.closeAllConnections();
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
    this.port = 0;
  }

  private writeDiscoveryFile(): void {
    const dir = this.options.connectionDir ?? getCompanionConnectionDir();
    const pid =
      this.options.idePid ??
      (process.ppid && process.ppid > 1 ? process.ppid : process.pid);
    const nextFilePath = writeCompanionConnectionFile(dir, pid, {
      port: this.port,
      authToken: this.authToken,
      workspacePath: this.workspacePath,
      ideInfo: this.options.ideInfo,
    });
    if (this.connectionFilePath && this.connectionFilePath !== nextFilePath) {
      removeCompanionConnectionFile(this.connectionFilePath);
    }
    this.connectionFilePath = nextFilePath;
  }

  private async broadcastNotification(
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const entries = [...this.sessions.entries()];
    await Promise.allSettled(
      entries.map(async ([sessionId, session]) => {
        try {
          await session.mcp.server.notification({
            method,
            params,
          });
        } catch (error) {
          this.log(
            `Failed to send ${method} to session ${sessionId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }),
    );
  }

  private createMcpServer(): McpServer {
    const mcp = new McpServer(
      {
        name: 'm31a-companion-mcp-server',
        version: '0.2.1',
      },
      {
        capabilities: { logging: {} },
      },
    );

    mcp.registerTool(
      'openDiff',
      {
        description: 'Open a diff view in the IDE for proposed file changes.',
        inputSchema: OpenDiffInputShape,
      },
      async ({ filePath, newContent }) => {
        try {
          await this.options.diffHandler.openDiff(filePath, newContent);
          return { content: [] };
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text:
                  error instanceof Error
                    ? error.message
                    : 'Failed to open diff in IDE.',
              },
            ],
          };
        }
      },
    );

    mcp.registerTool(
      'closeDiff',
      {
        description: 'Close an active diff view in the IDE.',
        inputSchema: CloseDiffInputShape,
      },
      async ({ filePath, suppressNotification }) => {
        try {
          const content = await this.options.diffHandler.closeDiff(
            filePath,
            suppressNotification,
          );
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ content: content ?? null }),
              },
            ],
          };
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text:
                  error instanceof Error
                    ? error.message
                    : 'Failed to close diff in IDE.',
              },
            ],
          };
        }
      },
    );

    if (this.options.workspaceToolsHandler) {
      const wsHandler = this.options.workspaceToolsHandler;
      mcp.registerTool(
        'getDiagnostics',
        {
          description:
            'List LSP diagnostics (errors and warnings) from the IDE.',
          inputSchema: GetDiagnosticsInputShape,
        },
        async ({ filePath }) => {
          try {
            const diagnostics = await wsHandler.getDiagnostics(filePath);
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ diagnostics }),
                },
              ],
            };
          } catch (error) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text:
                    error instanceof Error
                      ? error.message
                      : 'Failed to read IDE diagnostics.',
                },
              ],
            };
          }
        },
      );

      mcp.registerTool(
        'openFile',
        {
          description: 'Open a file in the IDE editor at an optional line.',
          inputSchema: OpenFileInputShape,
        },
        async ({ filePath, line }) => {
          try {
            await wsHandler.openFile(filePath, line);
            return {
              content: [
                { type: 'text', text: JSON.stringify({ opened: filePath }) },
              ],
            };
          } catch (error) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text:
                    error instanceof Error
                      ? error.message
                      : 'Failed to open file in IDE.',
                },
              ],
            };
          }
        },
      );
    }

    return mcp;
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const host = req.headers.host ?? '';
    if (![`localhost:${this.port}`, `127.0.0.1:${this.port}`].includes(host)) {
      res
        .writeHead(403, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'Invalid Host header' }));
      return;
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      res.writeHead(401).end('Unauthorized');
      return;
    }
    const spaceIndex = authHeader.indexOf(' ');
    const scheme = spaceIndex > 0 ? authHeader.slice(0, spaceIndex) : '';
    const token = spaceIndex > 0 ? authHeader.slice(spaceIndex + 1) : '';
    if (
      scheme !== 'Bearer' ||
      !token ||
      !timingSafeTokenMatch(this.authToken, token)
    ) {
      res.writeHead(401).end('Unauthorized');
      return;
    }

    const requestUrl = new URL(req.url ?? '/', `http://${host}`);
    if (requestUrl.pathname !== '/mcp') {
      res.writeHead(404).end('Not Found');
      return;
    }

    try {
      const sessionIdHeader = req.headers['mcp-session-id'];
      const sessionId =
        typeof sessionIdHeader === 'string' ? sessionIdHeader : undefined;

      if (req.method === 'POST') {
        const body = await readRequestBody(req);
        let session = sessionId ? this.sessions.get(sessionId) : undefined;

        if (!session) {
          if (!isInitializeRequest(body)) {
            res.writeHead(400).end('Bad Request');
            return;
          }

          const mcp = this.createMcpServer();
          let assignedSessionId: string | undefined;
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => crypto.randomUUID(),
            onsessioninitialized: (id) => {
              assignedSessionId = id;
              this.sessions.set(id, { mcp, transport });
            },
          });

          transport.onclose = () => {
            if (assignedSessionId) {
              this.sessions.delete(assignedSessionId);
            }
          };

          await mcp.connect(transport);
          session = { mcp, transport };
        }

        await session.transport.handleRequest(req, res, body);
        return;
      }

      if (req.method === 'GET' || req.method === 'DELETE') {
        const session = sessionId ? this.sessions.get(sessionId) : undefined;
        if (!session) {
          res.writeHead(400).end('Invalid or missing session ID');
          return;
        }
        await session.transport.handleRequest(req, res);
        if (req.method === 'GET' && this.latestContext) {
          void session.mcp.server
            .notification({
              method: 'ide/contextUpdate',
              params: { ...this.latestContext },
            })
            .catch(() => {});
        }
        return;
      }

      res.writeHead(405).end('Method Not Allowed');
    } catch (error) {
      this.log(
        `MCP HTTP error: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      if (!res.headersSent) {
        res.writeHead(500).end('Internal Server Error');
      }
    }
  }
}
