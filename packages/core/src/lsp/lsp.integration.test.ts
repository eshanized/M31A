/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from '../utils/paths.js';
import { WorkspaceContext } from '../utils/workspaceContext.js';
import { LspError } from './errors.js';
import { LspService } from './service.js';
import type { LspConfigInput } from './types.js';
import { pathToFileUri } from './uriUtils.js';

const FIXTURE_SERVER_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '__fixtures__',
  'mockLspServer.mjs',
);

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('LSP real subprocess integration', () => {
  let tempRoot: string;
  let workspaceA: string;
  let workspaceB: string;
  let outsideDir: string;
  let activeServices: LspService[];

  beforeEach(async () => {
    activeServices = [];
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-lsp-int-'));
    tempRoot = await fs.realpath(tempRoot);
    workspaceA = path.join(tempRoot, 'ws-a');
    workspaceB = path.join(tempRoot, 'ws-b');
    outsideDir = path.join(tempRoot, 'outside');

    await fs.mkdir(path.join(workspaceA, 'src'), { recursive: true });
    await fs.mkdir(path.join(workspaceB, 'src'), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    await fs.writeFile(
      path.join(workspaceA, 'package.json'),
      '{"name":"ws-a"}\n',
    );
    await fs.writeFile(
      path.join(workspaceB, 'package.json'),
      '{"name":"ws-b"}\n',
    );
    await fs.writeFile(
      path.join(workspaceA, 'src', 'app.ts'),
      'export function mockFn(id: string): string {\n  return id.trim();\n}\n',
    );
    await fs.writeFile(
      path.join(workspaceB, 'src', 'other.ts'),
      'export function otherFn(): number {\n  return 42;\n}\n',
    );
    await fs.writeFile(
      path.join(outsideDir, 'secret.ts'),
      'export const secret = "top-secret";\n',
    );
  });

  afterEach(async () => {
    await Promise.allSettled(activeServices.map((s) => s.dispose()));
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  function createService(
    ws: WorkspaceContext,
    lspConfig?: LspConfigInput,
    isTrusted: boolean = true,
  ): LspService {
    const svc = new LspService({
      workspaceContext: ws,
      lspConfig: lspConfig ?? {
        usePresets: false,
        servers: {
          mockTs: {
            command: process.execPath,
            args: [
              FIXTURE_SERVER_PATH,
              `--outside-uri=${pathToFileUri(path.join(outsideDir, 'secret.ts'))}`,
            ],
            extensions: ['.ts'],
            rootMarkers: ['package.json'],
            settings: { mockSetting: 'enabled-value' },
          },
        },
      },
      isTrustedWorkspace: () => isTrusted,
    });
    activeServices.push(svc);
    return svc;
  }

  it('handles startup, init handshake, capabilities, didOpen, didChange, navigation, symbols, call hierarchy, actions, rename preview, and clean shutdown', async () => {
    const pidFile = path.join(tempRoot, 'server.pid');
    const ws = new WorkspaceContext(workspaceA);
    const svc = createService(ws, {
      usePresets: false,
      servers: {
        mockTs: {
          command: process.execPath,
          args: [
            FIXTURE_SERVER_PATH,
            '--sync-kind=incremental',
            '--send-apply-edit',
            `--pid-file=${pidFile}`,
            `--outside-uri=${pathToFileUri(path.join(outsideDir, 'secret.ts'))}`,
          ],
          extensions: ['.ts'],
          rootMarkers: ['package.json'],
          settings: { mockSetting: 'verified' },
        },
      },
    });

    const appFile = path.join(workspaceA, 'src', 'app.ts');

    // Definition sanitizes outside URIs
    const def = await svc.definition({
      filePath: appFile,
      line: 1,
      character: 17,
    });
    expect(def.locations).toHaveLength(1);
    expect(def.locations[0].relativePath).toBe('src/app.ts');
    expect(def.redactedExternalCount).toBe(1);

    // References with and without declaration
    const refsWithDecl = await svc.references({
      filePath: appFile,
      line: 1,
      character: 17,
      includeDeclaration: true,
    });
    expect(refsWithDecl.locations).toHaveLength(2);
    const refsWithoutDecl = await svc.references({
      filePath: appFile,
      line: 1,
      character: 17,
      includeDeclaration: false,
    });
    expect(refsWithoutDecl.locations).toHaveLength(1);

    // Hover reflects workspace/configuration, workspaceFolders, and rejected workspace/applyEdit
    const hover = await svc.hover({
      filePath: appFile,
      line: 1,
      character: 17,
    });
    expect(hover.contents).toContain('function mockFn(): string');
    expect(hover.contents).toContain('verified');
    expect(hover.contents).toContain('applyEditRejected=true');

    // Modify file on disk -> document sync detects change and pushes updated content
    await fs.writeFile(
      appFile,
      'export function mockFn(id: string): string {\n  // ERROR_MARKER updated\n  return id.trim();\n}\n',
    );
    const hoverAfterEdit = await svc.hover({
      filePath: appFile,
      line: 2,
      character: 5,
    });
    expect(hoverAfterEdit.contents).toContain('ERROR_MARKER updated');

    // Diagnostics published after didChange
    const diag = await svc.diagnostics({ filePath: appFile });
    expect(diag.diagnostics.length).toBeGreaterThanOrEqual(1);
    expect(diag.diagnostics[0].code).toBe('MOCK001');

    // Document symbols & workspace symbols
    const docSymbols = await svc.documentSymbols({ filePath: appFile });
    expect(docSymbols.symbols[0].name).toBe('MockService');
    expect(docSymbols.symbols[0].children?.[0].name).toBe('run');

    const wsSymbols = await svc.workspaceSymbols({ query: 'Handler' });
    expect(wsSymbols.symbols.map((s) => s.name)).toContain('Matched_Handler');
    expect(wsSymbols.redactedExternalCount).toBe(1);

    // Implementation & type definition
    const impl = await svc.implementation({
      filePath: appFile,
      line: 1,
      character: 17,
    });
    expect(impl.locations).toHaveLength(1);
    const typeDef = await svc.typeDefinition({
      filePath: appFile,
      line: 1,
      character: 17,
    });
    expect(typeDef.locations).toHaveLength(1);

    // Call hierarchy
    const prep = await svc.prepareCallHierarchy({
      filePath: appFile,
      line: 1,
      character: 17,
    });
    expect(prep.items[0].name).toBe('targetFn');
    const incoming = await svc.incomingCalls({
      filePath: appFile,
      line: 1,
      character: 17,
    });
    expect(incoming.calls[0].from.name).toBe('callerFn');
    const outgoing = await svc.outgoingCalls({
      filePath: appFile,
      line: 1,
      character: 17,
    });
    expect(outgoing.calls[0].to.name).toBe('calleeFn');

    // Completion truncates overly large documentation
    const comp = await svc.completion({
      filePath: appFile,
      line: 3,
      character: 12,
    });
    expect(comp.items).toHaveLength(2);
    expect(comp.items[0].documentation).toContain('truncated');

    // Code actions return preview only without executing command
    const actions = await svc.codeActions({
      filePath: appFile,
      line: 2,
      character: 5,
    });
    expect(actions.actions[0].title).toBe('Fix mock issue');
    expect(actions.actions[0].hasCommand).toBe(true);

    // Rename preview does not mutate file and filters outside edits
    const beforeRenameDisk = await fs.readFile(appFile, 'utf8');
    const rename = await svc.renamePreview({
      filePath: appFile,
      line: 1,
      character: 17,
      newName: 'renamedFn',
    });
    expect(rename.canRename).toBe(true);
    expect(rename.previewOnly).toBe(true);
    expect(rename.editPreview.changes).toHaveLength(1);
    expect(rename.editPreview.redactedExternalCount).toBe(1);
    expect(await fs.readFile(appFile, 'utf8')).toBe(beforeRenameDisk);

    // Verify child pid is alive then cleanly terminates on dispose (no process leak)
    const pid = Number(await fs.readFile(pidFile, 'utf8'));
    expect(pid).toBeGreaterThan(0);
    expect(isPidAlive(pid)).toBe(true);

    await svc.dispose();
    await new Promise((r) => setTimeout(r, 100));
    expect(isPidAlive(pid)).toBe(false);
  });

  it('enforces single-flight initialization under simultaneous cold-start requests', async () => {
    const ws = new WorkspaceContext(workspaceA);
    const svc = createService(ws, {
      usePresets: false,
      servers: {
        mockTs: {
          command: process.execPath,
          args: [FIXTURE_SERVER_PATH, '--delay-init-ms=150'],
          extensions: ['.ts'],
          rootMarkers: ['package.json'],
        },
      },
    });
    const appFile = path.join(workspaceA, 'src', 'app.ts');
    const results = await Promise.all([
      svc.hover({ filePath: appFile, line: 1, character: 10 }),
      svc.definition({ filePath: appFile, line: 1, character: 10 }),
      svc.documentSymbols({ filePath: appFile }),
      svc.references({ filePath: appFile, line: 1, character: 10 }),
    ]);
    expect(results).toHaveLength(4);
    const statuses = svc.getServerStatuses();
    expect(statuses).toHaveLength(1);
    expect(statuses[0].pid).toBeGreaterThan(0);
  });

  it('supports dynamic capability registration, simultaneous requests, and multiple workspace roots', async () => {
    const ws = new WorkspaceContext(workspaceA, [workspaceB]);
    const svc = createService(ws, {
      usePresets: false,
      servers: {
        mockTs: {
          command: process.execPath,
          args: [FIXTURE_SERVER_PATH, '--dynamic-hover', '--encoding=utf-8'],
          extensions: ['.ts'],
          rootMarkers: ['package.json'],
        },
      },
    });

    const appFile = path.join(workspaceA, 'src', 'app.ts');
    const otherFile = path.join(workspaceB, 'src', 'other.ts');

    // First trigger startup + initialized handshake, wait briefly for async client/registerCapability
    const defFirst = await svc.definition({
      filePath: appFile,
      line: 1,
      character: 10,
    });
    expect(defFirst.locations).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 100));

    // Fire 4 concurrent requests on workspaceA -> must spawn only 1 server instance for wsA
    const results = await Promise.all([
      svc.hover({ filePath: appFile, line: 1, character: 10 }),
      svc.definition({ filePath: appFile, line: 1, character: 10 }),
      svc.documentSymbols({ filePath: appFile }),
      svc.references({ filePath: appFile, line: 1, character: 10 }),
    ]);
    expect(results[0].operation).toBe('hover');
    expect(svc.getServerStatuses()).toHaveLength(1);

    // Query workspaceB -> gets an isolated server instance for workspaceB
    await svc.definition({
      filePath: otherFile,
      line: 1,
      character: 10,
    });
    await new Promise((r) => setTimeout(r, 100));
    const otherHover = await svc.hover({
      filePath: otherFile,
      line: 1,
      character: 10,
    });
    expect(otherHover.contents).toContain('otherFn');
    expect(svc.getServerStatuses()).toHaveLength(2);
  });

  it('supports pull diagnostics and output truncation', async () => {
    const ws = new WorkspaceContext(workspaceA);
    const svc = createService(ws, {
      usePresets: false,
      servers: {
        mockTs: {
          command: process.execPath,
          args: [FIXTURE_SERVER_PATH, '--pull-diagnostics', '--noisy-stderr'],
          extensions: ['.ts'],
          rootMarkers: ['package.json'],
        },
      },
    });

    const appFile = path.join(workspaceA, 'src', 'app.ts');
    await fs.writeFile(
      appFile,
      '// PULL_WARN\nexport function LONG_HOVER() {}\n',
    );

    const fileDiag = await svc.diagnostics({ filePath: appFile });
    expect(fileDiag.sourceMethod).toBe('pull');
    expect(fileDiag.diagnostics[0].code).toBe('PULL001');

    const wsDiag = await svc.diagnostics({});
    expect(wsDiag.sourceMethod).toBe('pull');
    expect(wsDiag.diagnostics[0].code).toBe('PULL_WS');

    const hover = await svc.hover({
      filePath: appFile,
      line: 2,
      character: 17,
    });
    expect(hover.contents).toContain('truncated');
  });

  it('reports unsupported capabilities clearly', async () => {
    const ws = new WorkspaceContext(workspaceA);
    const svc = createService(ws, {
      usePresets: false,
      servers: {
        minimal: {
          command: process.execPath,
          args: [FIXTURE_SERVER_PATH, '--unsupported-caps'],
          extensions: ['.ts'],
        },
      },
    });

    await expect(
      svc.definition({
        filePath: path.join(workspaceA, 'src', 'app.ts'),
        line: 1,
        character: 5,
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' });
  });

  it('enforces request cancellation, startup timeout, request timeout, and malformed JSON-RPC recovery', async () => {
    const ws = new WorkspaceContext(workspaceA);

    // 1. Startup timeout
    const slowStartSvc = createService(ws, {
      usePresets: false,
      startupTimeoutMs: 1_000,
      servers: {
        slowInit: {
          command: process.execPath,
          args: [FIXTURE_SERVER_PATH, '--delay-init-ms=3000'],
          extensions: ['.ts'],
        },
      },
    });
    await expect(
      slowStartSvc.hover({
        filePath: path.join(workspaceA, 'src', 'app.ts'),
        line: 1,
        character: 5,
      }),
    ).rejects.toMatchObject({ code: 'STARTUP_TIMEOUT' });

    // 2. Request timeout and cancellation
    const slowReqSvc = createService(ws, {
      usePresets: false,
      requestTimeoutMs: 1_000,
      servers: {
        slowReq: {
          command: process.execPath,
          args: [FIXTURE_SERVER_PATH, '--delay-request-ms=3000'],
          extensions: ['.ts'],
        },
      },
    });

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 150);
    await expect(
      slowReqSvc.hover({
        filePath: path.join(workspaceA, 'src', 'app.ts'),
        line: 1,
        character: 5,
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });

    await expect(
      slowReqSvc.definition({
        filePath: path.join(workspaceA, 'src', 'app.ts'),
        line: 1,
        character: 5,
      }),
    ).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });

    // 3a. Stray malformed JSON-RPC frame before valid frames does not corrupt connection
    const malformedRecoverSvc = createService(ws, {
      usePresets: false,
      startupTimeoutMs: 2_000,
      servers: {
        malformedRecover: {
          command: process.execPath,
          args: [FIXTURE_SERVER_PATH, '--invalid-json'],
          extensions: ['.ts'],
        },
      },
    });
    const recoveredHover = await malformedRecoverSvc.hover({
      filePath: path.join(workspaceA, 'src', 'app.ts'),
      line: 1,
      character: 5,
    });
    expect(recoveredHover.contents).toContain('mockFn');

    // 3b. Malformed JSON-RPC instead of a response fails cleanly without crashing client
    const malformedFailSvc = createService(ws, {
      usePresets: false,
      requestTimeoutMs: 1_000,
      servers: {
        malformedFail: {
          command: process.execPath,
          args: [FIXTURE_SERVER_PATH, '--invalid-json-on-hover'],
          extensions: ['.ts'],
        },
      },
    });
    await expect(
      malformedFailSvc.hover({
        filePath: path.join(workspaceA, 'src', 'app.ts'),
        line: 1,
        character: 5,
      }),
    ).rejects.toBeInstanceOf(LspError);
  });

  it('detects unexpected server termination, supports controlled restart, and enforces restart limit', async () => {
    const ws = new WorkspaceContext(workspaceA);
    const svc = createService(ws, {
      usePresets: false,
      maxRestartAttempts: 1,
      servers: {
        crashy: {
          command: process.execPath,
          args: [FIXTURE_SERVER_PATH, '--crash-on-request'],
          extensions: ['.ts'],
        },
      },
    });

    const appFile = path.join(workspaceA, 'src', 'app.ts');

    // Attempt 1: starts, then crashes on request
    await expect(
      svc.hover({ filePath: appFile, line: 1, character: 5 }),
    ).rejects.toMatchObject({ code: 'SERVER_CRASHED' });

    // Attempt 2: controlled restart (restartCount = 1 <= 1), crashes again
    await expect(
      svc.hover({ filePath: appFile, line: 1, character: 5 }),
    ).rejects.toMatchObject({ code: 'SERVER_CRASHED' });

    // Attempt 3: exceeds maxRestartAttempts=1 -> RESTART_LIMIT
    await expect(
      svc.hover({ filePath: appFile, line: 1, character: 5 }),
    ).rejects.toMatchObject({ code: 'RESTART_LIMIT' });
  });

  it('rejects workspace escapes, symlink escapes, invalid server configs, and untrusted workspaces', async () => {
    const ws = new WorkspaceContext(workspaceA);
    const svc = createService(ws);

    // Direct outside path rejection
    await expect(
      svc.definition({
        filePath: path.join(outsideDir, 'secret.ts'),
        line: 1,
        character: 1,
      }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_BOUNDARY' });

    // Symlink escape rejection
    const symlinkPath = path.join(workspaceA, 'src', 'escape.ts');
    await fs.symlink(path.join(outsideDir, 'secret.ts'), symlinkPath);
    await expect(
      svc.hover({ filePath: symlinkPath, line: 1, character: 1 }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_BOUNDARY' });

    // Invalid server configuration (shell metacharacters)
    const badCfgSvc = createService(ws, {
      usePresets: false,
      servers: {
        bad: {
          command: 'node; rm -rf /',
          extensions: ['.ts'],
        },
      },
    });
    await expect(
      badCfgSvc.hover({
        filePath: path.join(workspaceA, 'src', 'app.ts'),
        line: 1,
        character: 1,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

    // Untrusted workspace rejection for workspace-sourced servers
    const untrustedSvc = createService(
      ws,
      {
        usePresets: false,
        servers: {
          wsServer: {
            command: process.execPath,
            args: [FIXTURE_SERVER_PATH],
            extensions: ['.ts'],
            source: 'workspace',
          },
        },
      },
      false,
    );
    await expect(
      untrustedSvc.hover({
        filePath: path.join(workspaceA, 'src', 'app.ts'),
        line: 1,
        character: 1,
      }),
    ).rejects.toMatchObject({ code: 'UNTRUSTED_WORKSPACE' });
  });
});
