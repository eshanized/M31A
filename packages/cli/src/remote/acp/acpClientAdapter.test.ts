import { PassThrough, Readable, Writable } from 'node:stream';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as acp from '@agentclientprotocol/sdk';
import {
  AcpClientAdapter,
  resolveDefaultAcpSubprocessSpec,
} from './acpClientAdapter.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

function createBidirectionalAcpStreams(): {
  clientStream: acp.Stream;
  agentStream: acp.Stream;
} {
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
  return { clientStream, agentStream };
}

describe('AcpClientAdapter', () => {
  const disposers: Array<() => Promise<void>> = [];
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(TEST_ROOT, 'm31a-acp-adapter-'));
  });

  afterEach(async () => {
    delete process.env['IS_BINARY'];
    vi.restoreAllMocks();
    for (const dispose of disposers.splice(0)) {
      await dispose();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('initializes, authenticates, creates/loads sessions, streams updates, handles permissions, and cancels', async () => {
    const { clientStream, agentStream } = createBidirectionalAcpStreams();
    let capturedClientCapabilities: acp.ClientCapabilities | undefined;
    let promptCount = 0;
    const cancelSpy = vi.fn();

    new acp.AgentSideConnection(
      (conn) => ({
        async initialize(req) {
          capturedClientCapabilities = req.clientCapabilities;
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
          return { sessionId: 'sess-001' };
        },
        async loadSession(req) {
          await conn.sessionUpdate({
            sessionId: req.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'replayed history chunk' },
            },
          });
          return {};
        },
        async prompt(req) {
          promptCount += 1;
          if (promptCount === 1) {
            await conn.sessionUpdate({
              sessionId: req.sessionId,
              update: {
                sessionUpdate: 'agent_thought_chunk',
                content: { type: 'text', text: 'internal thought' },
              },
            });
            const perm = await conn.requestPermission({
              sessionId: req.sessionId,
              options: [
                { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
                { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
              ],
              toolCall: {
                toolCallId: 'tc-1',
                title: 'Edit README.md',
                kind: 'edit',
                status: 'pending',
              },
            });
            if (
              perm.outcome.outcome === 'selected' &&
              perm.outcome.optionId === 'proceed_once'
            ) {
              await conn.sessionUpdate({
                sessionId: req.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'Done editing!' },
                },
              });
            }
            return { stopReason: 'end_turn' };
          }
          await new Promise<void>((resolve) => {
            cancelSpy.mockImplementationOnce(() => resolve());
          });
          return { stopReason: 'cancelled' };
        },
        async cancel(req) {
          cancelSpy(req.sessionId);
        },
      }),
      agentStream,
    );

    const updates: acp.SessionNotification[] = [];
    const permissionSpy = vi.fn(
      async (): Promise<acp.RequestPermissionResponse> => ({
        outcome: { outcome: 'selected', optionId: 'proceed_once' },
      }),
    );

    const adapter = new AcpClientAdapter({
      dataDir: tempDir,
      transportFactory: async () => ({
        stream: clientStream,
        dispose: async () => {
          clientStream.writable.abort().catch(() => undefined);
        },
      }),
      callbacks: {
        onSessionUpdate: (n) => updates.push(n),
        onRequestPermission: permissionSpy,
      },
    });
    disposers.push(() => adapter.dispose());

    // Cancel before started is a no-op
    await adapter.cancel('sess-001');
    expect(adapter.initializeResult).toBeNull();

    // Concurrent ensureStarted shares the same init promise
    await Promise.all([adapter.ensureStarted(), adapter.ensureStarted()]);
    expect(adapter.initializeResult?.protocolVersion).toBe(
      acp.PROTOCOL_VERSION,
    );

    const created = await adapter.newSession('/tmp/workspace');
    expect(created.sessionId).toBe('sess-001');
    expect(capturedClientCapabilities?.fs?.readTextFile).toBeFalsy();
    expect(capturedClientCapabilities?.fs?.writeTextFile).toBeFalsy();
    expect(capturedClientCapabilities?.terminal).toBeFalsy();
    expect(adapter.isSessionLoaded('sess-001')).toBe(true);

    // ensureSessionLoaded fast-path when already loaded, and slow-path when not loaded
    await adapter.ensureSessionLoaded('sess-001', '/tmp/workspace');
    await adapter.ensureSessionLoaded('sess-preexisting', '/tmp/workspace');

    const promptRes = await adapter.prompt('sess-001', 'Update README');
    expect(promptRes.stopReason).toBe('end_turn');
    expect(permissionSpy).toHaveBeenCalledTimes(1);
    expect(
      updates.some(
        (u) =>
          u.update.sessionUpdate === 'agent_message_chunk' &&
          u.update.content.type === 'text' &&
          u.update.content.text === 'Done editing!',
      ),
    ).toBe(true);

    const updatesBeforeLoad = updates.length;
    await adapter.loadSession('sess-001', '/tmp/workspace');
    expect(updates.length).toBe(updatesBeforeLoad);

    const pendingCancelPrompt = adapter.prompt('sess-001', 'Long task');
    await new Promise((r) => setTimeout(r, 20));
    await adapter.cancel('sess-001');
    const cancelledRes = await pendingCancelPrompt;
    expect(cancelledRes.stopReason).toBe('cancelled');
    expect(cancelSpy).toHaveBeenCalled();

    await adapter.dispose();
    await expect(adapter.ensureStarted()).rejects.toThrow(/disposed/);
  });

  it('handles auth failures, subprocess spawn/crash, and resolveDefaultAcpSubprocessSpec', async () => {
    process.env['IS_BINARY'] = 'true';
    expect(resolveDefaultAcpSubprocessSpec().args).toContain('--acp');
    delete process.env['IS_BINARY'];
    expect(resolveDefaultAcpSubprocessSpec().args).toContain('--acp');
    const origArgv1 = process.argv[1];
    try {
      process.argv[1] = '';
      expect(resolveDefaultAcpSubprocessSpec().args).toEqual(['--acp']);
    } finally {
      process.argv[1] = origArgv1;
    }

    const { clientStream, agentStream } = createBidirectionalAcpStreams();
    new acp.AgentSideConnection(
      () => ({
        async initialize() {
          return {
            protocolVersion: acp.PROTOCOL_VERSION,
            authMethods: [],
          };
        },
        async authenticate() {
          throw new Error('Bad auth');
        },
        async newSession() {
          return { sessionId: 'x' };
        },
        async prompt() {
          return { stopReason: 'end_turn' };
        },
        async cancel() {},
      }),
      agentStream,
    );

    const failAdapter = new AcpClientAdapter({
      dataDir: tempDir,
      transportFactory: async () => ({
        stream: clientStream,
        dispose: async () => {
          clientStream.writable.abort().catch(() => undefined);
        },
      }),
      callbacks: {
        onSessionUpdate: () => {},
        onRequestPermission: async () => ({
          outcome: { outcome: 'cancelled' },
        }),
      },
    });
    await expect(failAdapter.ensureStarted()).rejects.toThrow();

    // Real subprocess crash and stderr logging
    const script = [
      'import * as acp from "@agentclientprotocol/sdk";',
      'import { Readable, Writable } from "node:stream";',
      'process.stderr.write("boot stderr\\n");',
      'const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));',
      'new acp.AgentSideConnection(() => ({',
      '  async initialize() { return { protocolVersion: acp.PROTOCOL_VERSION, authMethods: [{ id: "nvidia-nim", name: "NIM" }] }; },',
      '  async authenticate() { return {}; },',
      '  async newSession() { return { sessionId: "subproc-sess" }; },',
      '  async prompt() { setTimeout(() => process.exit(2), 30); return { stopReason: "end_turn" }; },',
      '  async cancel() {},',
      '}), stream);',
    ].join(' ');

    const crashes: string[] = [];
    const logs: string[] = [];
    const adapter = new AcpClientAdapter({
      dataDir: tempDir,
      subprocessSpec: {
        command: process.execPath,
        args: ['--input-type=module', '-e', script],
        cwd: process.cwd(),
      },
      callbacks: {
        onSessionUpdate: () => {},
        onRequestPermission: async () => ({
          outcome: { outcome: 'cancelled' },
        }),
        onProcessCrash: (reason) => crashes.push(reason),
        onLog: (msg) => logs.push(msg),
      },
    });
    disposers.push(() => adapter.dispose());

    const created = await adapter.newSession(process.cwd());
    expect(created.sessionId).toBe('subproc-sess');
    expect(adapter.pid).toBeGreaterThan(0);

    await adapter.prompt('subproc-sess', 'hi');
    await new Promise((r) => setTimeout(r, 150));
    expect(crashes.length).toBe(1);
    expect(crashes[0]).toContain('exited unexpectedly');
    expect(logs.length).toBeGreaterThan(0);
  });

  it('kills subprocess on dispose even when ignoring SIGTERM', async () => {
    const script = [
      'import * as acp from "@agentclientprotocol/sdk";',
      'import { Readable, Writable } from "node:stream";',
      'process.on("SIGTERM", () => {});',
      'const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));',
      'new acp.AgentSideConnection(() => ({',
      '  async initialize() { return { protocolVersion: acp.PROTOCOL_VERSION, authMethods: [{ id: "nvidia-nim", name: "NIM" }] }; },',
      '  async authenticate() { return {}; },',
      '  async newSession() { return { sessionId: "stubborn-sess" }; },',
      '  async prompt() { return { stopReason: "end_turn" }; },',
      '  async cancel() {},',
      '}), stream);',
    ].join(' ');

    const adapter = new AcpClientAdapter({
      dataDir: tempDir,
      subprocessSpec: {
        command: process.execPath,
        args: ['--input-type=module', '-e', script],
        cwd: process.cwd(),
      },
      callbacks: {
        onSessionUpdate: () => {},
        onRequestPermission: async () => ({
          outcome: { outcome: 'cancelled' },
        }),
      },
    });
    await adapter.newSession(process.cwd());
    await adapter.dispose();
    expect(adapter.isConnected).toBe(false);
  }, 10_000);

  it('covers omitted authMethods fallback, transport dispose rejection, requireConnection error, and clean SIGTERM subprocess exit', async () => {
    const { clientStream, agentStream } = createBidirectionalAcpStreams();
    new acp.AgentSideConnection(
      () => ({
        async initialize() {
          return { protocolVersion: acp.PROTOCOL_VERSION };
        },
        async authenticate() {
          return {};
        },
        async newSession() {
          return { sessionId: 's-no-auth' };
        },
        async prompt() {
          return { stopReason: 'end_turn' };
        },
        async cancel() {},
      }),
      agentStream,
    );

    const noAuthAdapter = new AcpClientAdapter({
      dataDir: tempDir,
      transportFactory: async () => ({
        stream: clientStream,
        dispose: async () => {
          throw new Error('dispose failure ignored');
        },
      }),
      callbacks: {
        onSessionUpdate: () => {},
        onRequestPermission: async () => ({
          outcome: { outcome: 'cancelled' },
        }),
      },
    });
    const priv = noAuthAdapter as unknown as {
      requireConnection(): unknown;
    };
    expect(() => priv.requireConnection()).toThrow(/not active/);

    await noAuthAdapter.ensureStarted();
    expect(noAuthAdapter.initializeResult?.authMethods).toBeUndefined();
    await noAuthAdapter.dispose();
    expect(noAuthAdapter.isConnected).toBe(false);

    // Subprocess that emits >20 stderr lines and exits promptly on SIGTERM
    const script = [
      'import * as acp from "@agentclientprotocol/sdk";',
      'import { Readable, Writable } from "node:stream";',
      'for (let i = 0; i < 25; i++) process.stderr.write("line " + i + "\\n");',
      'const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));',
      'new acp.AgentSideConnection(() => ({',
      '  async initialize() { return { protocolVersion: acp.PROTOCOL_VERSION, authMethods: [{ id: "nvidia-nim", name: "NIM" }] }; },',
      '  async authenticate() { return {}; },',
      '  async newSession() { return { sessionId: "graceful-sess" }; },',
      '  async prompt() { return { stopReason: "end_turn" }; },',
      '  async cancel() {},',
      '}), stream);',
    ].join(' ');

    const sigtermAdapter = new AcpClientAdapter({
      dataDir: tempDir,
      subprocessSpec: {
        command: process.execPath,
        args: ['--input-type=module', '-e', script],
        cwd: process.cwd(),
      },
      callbacks: {
        onSessionUpdate: () => {},
        onRequestPermission: async () => ({
          outcome: { outcome: 'cancelled' },
        }),
      },
    });
    await sigtermAdapter.newSession(process.cwd());
    await sigtermAdapter.dispose();
    expect(sigtermAdapter.isConnected).toBe(false);
  });
});
