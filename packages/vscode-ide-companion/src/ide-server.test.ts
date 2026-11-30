import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { IdeServer, type DiffToolHandler } from './ide-server.js';

describe('IdeServer', () => {
  const servers: IdeServer[] = [];
  const clients: Client[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.allSettled(clients.map((c) => c.close()));
    clients.length = 0;
    await Promise.allSettled(servers.map((s) => s.stop()));
    servers.length = 0;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createDiffHandler() {
    const opened: Array<{ filePath: string; newContent: string }> = [];
    const closed: Array<{
      filePath: string;
      suppressNotification?: boolean;
    }> = [];

    const handler: DiffToolHandler = {
      async openDiff(filePath, newContent) {
        opened.push({ filePath, newContent });
      },
      async closeDiff(filePath, suppressNotification) {
        closed.push({ filePath, suppressNotification });
        return 'edited-content';
      },
    };

    return { handler, opened, closed };
  }

  it('rejects requests with disallowed Host header or invalid bearer token', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-server-test-'));
    tempDirs.push(tmpDir);
    const { handler } = createDiffHandler();

    const server = new IdeServer({
      workspacePath: '/repo',
      ideInfo: { name: 'vscode', displayName: 'VS Code' },
      diffHandler: handler,
      connectionDir: tmpDir,
      idePid: 1111,
    });
    servers.push(server);

    const port = await server.start();
    const token = server.getAuthToken();

    const badAuthRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(badAuthRes.status).toBe(401);

    const wrongTokenRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer wrong-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(wrongTokenRes.status).toBe(401);

    const wrongRouteRes = await fetch(`http://127.0.0.1:${port}/other`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    expect(wrongRouteRes.status).toBe(404);
  });

  it('serves openDiff/closeDiff MCP tools and broadcasts context and diff notifications', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-server-test-'));
    tempDirs.push(tmpDir);
    const { handler, opened, closed } = createDiffHandler();

    const server = new IdeServer({
      workspacePath: '/repo',
      ideInfo: { name: 'vscode', displayName: 'VS Code' },
      diffHandler: handler,
      connectionDir: tmpDir,
      idePid: 2222,
    });
    servers.push(server);

    const port = await server.start();
    const discoveryFile = server.getConnectionFilePath();
    expect(discoveryFile).toBeDefined();
    expect(fs.existsSync(discoveryFile!)).toBe(true);

    const client = new Client({
      name: 'test-ide-client',
      version: '0.2.0',
    });
    clients.push(client);

    const receivedNotifications: Array<{ method: string; params: unknown }> =
      [];

    const ContextSchema = z.object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('ide/contextUpdate'),
      params: z.unknown(),
    });
    const AcceptedSchema = z.object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('ide/diffAccepted'),
      params: z.unknown(),
    });
    const RejectedSchema = z.object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('ide/diffRejected'),
      params: z.unknown(),
    });

    client.setNotificationHandler(ContextSchema, (n) => {
      receivedNotifications.push({ method: n.method, params: n.params });
    });
    client.setNotificationHandler(AcceptedSchema, (n) => {
      receivedNotifications.push({ method: n.method, params: n.params });
    });
    client.setNotificationHandler(RejectedSchema, (n) => {
      receivedNotifications.push({ method: n.method, params: n.params });
    });

    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${port}/mcp`),
      {
        requestInit: {
          headers: {
            Authorization: `Bearer ${server.getAuthToken()}`,
          },
        },
      },
    );

    await client.connect(transport);

    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      'closeDiff',
      'openDiff',
    ]);

    await client.callTool({
      name: 'openDiff',
      arguments: { filePath: '/repo/app.ts', newContent: 'const x = 2;' },
    });
    expect(opened).toEqual([
      { filePath: '/repo/app.ts', newContent: 'const x = 2;' },
    ]);

    const closeRes = await client.callTool({
      name: 'closeDiff',
      arguments: { filePath: '/repo/app.ts', suppressNotification: true },
    });
    expect(closed).toEqual([
      { filePath: '/repo/app.ts', suppressNotification: true },
    ]);
    expect(closeRes.content).toEqual([
      { type: 'text', text: JSON.stringify({ content: 'edited-content' }) },
    ]);

    await server.broadcastContextUpdate({
      workspaceState: {
        isTrusted: true,
        openFiles: [{ path: '/repo/app.ts', timestamp: 123, isActive: true }],
      },
    });
    await server.notifyDiffAccepted('/repo/app.ts', 'final');
    await server.notifyDiffRejected('/repo/other.ts');

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(receivedNotifications.map((n) => n.method)).toEqual([
      'ide/contextUpdate',
      'ide/diffAccepted',
      'ide/diffRejected',
    ]);

    await server.stop();
    expect(fs.existsSync(discoveryFile!)).toBe(false);
  });

  it('registers and invokes getDiagnostics and openFile when workspaceToolsHandler is provided', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-server-ws-'));
    tempDirs.push(tmpDir);
    const { handler } = createDiffHandler();
    const openedFiles: Array<{ filePath: string; line?: number }> = [];

    const server = new IdeServer({
      workspacePath: '/repo',
      ideInfo: { name: 'vscode', displayName: 'VS Code' },
      diffHandler: handler,
      workspaceToolsHandler: {
        async getDiagnostics(filePath) {
          return [
            {
              filePath: filePath ?? '/repo/index.ts',
              line: 10,
              character: 2,
              severity: 'error',
              message: 'Cannot find name foo',
              source: 'ts',
            },
          ];
        },
        async openFile(filePath, line) {
          openedFiles.push({ filePath, line });
        },
      },
      connectionDir: tmpDir,
      idePid: 3333,
    });
    servers.push(server);

    const port = await server.start();
    const client = new Client({ name: 'test-ws-client', version: '0.2.0' });
    clients.push(client);

    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${port}/mcp`),
        {
          requestInit: {
            headers: { Authorization: `Bearer ${server.getAuthToken()}` },
          },
        },
      ),
    );

    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      'closeDiff',
      'getDiagnostics',
      'openDiff',
      'openFile',
    ]);

    const diagRes = await client.callTool({
      name: 'getDiagnostics',
      arguments: { filePath: '/repo/index.ts' },
    });
    expect(diagRes.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({
          diagnostics: [
            {
              filePath: '/repo/index.ts',
              line: 10,
              character: 2,
              severity: 'error',
              message: 'Cannot find name foo',
              source: 'ts',
            },
          ],
        }),
      },
    ]);

    await client.callTool({
      name: 'openFile',
      arguments: { filePath: '/repo/index.ts', line: 42 },
    });
    expect(openedFiles).toEqual([{ filePath: '/repo/index.ts', line: 42 }]);
  });
});
