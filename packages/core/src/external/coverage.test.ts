/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  redactTranscriptSecrets,
  redactUnknownTranscriptRecord,
  redactUnknownTranscriptValue,
} from './secretRedaction.js';
import {
  defaultCommandRunner,
  detectOpenCodeInstallation,
  parseOpenCodeVersionOutput,
  probeOpenCodeServiceUrl,
  resolveOpenCodeExecutable,
} from './opencode/executable.js';
import { OpenCodeApiError, OpenCodeClient } from './opencode/client.js';
import {
  normalizeOpenCodeSessionSummary,
  normalizeOpenCodeTranscript,
  normalizeTimestampToIso,
  OpenCodeTranscriptError,
} from './opencode/parser.js';
import { OpenCodeDiscoveryService } from './opencode/discovery.js';
import { buildContinuationAssessment } from './continuationAssessment.js';
import {
  buildActiveContinuationHistory,
  convertOpenCodeTranscriptToNativeMessages,
  ExternalImportError,
  ExternalImportRegistry,
  importOpenCodeSession,
} from './sessionImporter.js';
import { Storage } from '../config/storage.js';
import { EngineeringWorkspaceManager } from '../engineering/workspace.js';
import { EngineeringRuntimeStore } from '../engineering/runtimeStore.js';
import { CanonicalEngineeringTaskSchema } from '../engineering/types.js';
import { getProjectHash } from '../utils/paths.js';

describe('External continuation comprehensive coverage', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-ext-cov-'));
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('covers secretRedaction edge cases (empty, deep nesting, circular refs, arrays, sensitive keys)', () => {
    expect(redactTranscriptSecrets('')).toBe('');
    expect(redactUnknownTranscriptValue(null)).toBeNull();
    expect(redactUnknownTranscriptValue(42)).toBe(42);
    expect(redactUnknownTranscriptValue(['sk-secret1234567890'])).toEqual([
      '[REDACTED]',
    ]);

    const circularArr: unknown[] = [];
    circularArr.push(circularArr);
    expect(redactUnknownTranscriptValue(circularArr)).toEqual(['[CIRCULAR]']);

    const circularObj: Record<string, unknown> = { password: 'secret' };
    circularObj['self'] = circularObj;
    expect(redactUnknownTranscriptRecord(circularObj)).toEqual({
      password: '[REDACTED]',
      self: '[CIRCULAR]',
    });
    const preSeen = new WeakSet<object>([circularObj]);
    expect(redactUnknownTranscriptRecord(circularObj, preSeen)).toEqual({
      circular: '[CIRCULAR]',
    });

    expect(redactUnknownTranscriptValue({ a: 1 }, new WeakSet(), 9)).toBe(
      '[TRUNCATED_DEPTH]',
    );
    expect(redactUnknownTranscriptRecord({ a: 1 }, new WeakSet(), 9)).toEqual({
      truncated: '[TRUNCATED_DEPTH]',
    });
  });

  it('covers opencode/executable.ts across real runner, permissions, platforms, version parsing, and service probing', async () => {
    // Real command execution + real file permissions
    const res = await defaultCommandRunner(process.execPath, [
      '-e',
      'console.log("hello")',
    ]);
    expect(res.stdout.trim()).toBe('hello');

    const execFile = path.join(tempRoot, 'opencode-fake');
    fs.writeFileSync(execFile, '#!/bin/sh\necho "opencode v2.4.6"\n', 'utf8');
    fs.chmodSync(execFile, 0o755);

    const nonExecFile = path.join(tempRoot, 'not-exec');
    fs.writeFileSync(nonExecFile, 'plain', 'utf8');
    fs.chmodSync(nonExecFile, 0o644);

    // Real defaultIsExecutable checks via resolveOpenCodeExecutable
    expect(resolveOpenCodeExecutable(execFile).source).toBe('custom');
    expect(resolveOpenCodeExecutable(tempRoot).source).toBe('unavailable'); // directory
    if (process.platform !== 'win32') {
      expect(resolveOpenCodeExecutable(nonExecFile).source).toBe('unavailable');
    }

    // Windows defaults when PATHEXT is omitted and Path uses quotes
    const winRes = resolveOpenCodeExecutable(undefined, {
      platform: 'win32',
      env: { Path: '"C:\\Quoted\\Bin"' },
      homeDir: 'C:\\Users\\test',
      pathExists: (p) => p === 'C:\\Quoted\\Bin\\opencode.exe',
      isExecutable: () => true,
    });
    expect(winRes.executablePath).toBe('C:\\Quoted\\Bin\\opencode.exe');

    // Custom executable fails to run --version (Error & non-Error)
    const errDet = await detectOpenCodeInstallation(execFile, {
      pathExists: () => true,
      isExecutable: () => true,
      runCommand: async () => {
        throw new Error('spawn EACCES');
      },
    });
    expect(errDet.available).toBe(false);
    expect(errDet.error).toContain('spawn EACCES');

    const nonErrDet = await detectOpenCodeInstallation(execFile, {
      pathExists: () => true,
      isExecutable: () => true,
      runCommand: vi.fn().mockRejectedValueOnce('string-failure'),
    });
    expect(nonErrDet.available).toBe(false);

    expect(parseOpenCodeVersionOutput('')).toBeUndefined();
    expect(parseOpenCodeVersionOutput('opencode dev-snapshot\nline2')).toBe(
      'opencode dev-snapshot',
    );

    // probeOpenCodeServiceUrl via env, stdout, non-url stdout, and throwing runner
    expect(
      await probeOpenCodeServiceUrl(
        '/bin/oc',
        async () => ({ stdout: '', stderr: '' }),
        {
          OPENCODE_SERVER_URL: 'http://127.0.0.1:4096/',
        },
      ),
    ).toBe('http://127.0.0.1:4096');

    expect(
      await probeOpenCodeServiceUrl('/bin/oc', async () => ({
        stdout: 'Running at http://127.0.0.1:49374/\n',
        stderr: '',
      })),
    ).toBe('http://127.0.0.1:49374');

    expect(
      await probeOpenCodeServiceUrl('/bin/oc', async () => ({
        stdout: 'Stopped',
        stderr: '',
      })),
    ).toBeUndefined();

    expect(
      await probeOpenCodeServiceUrl('/bin/oc', async () => {
        throw new Error('unsupported');
      }),
    ).toBeUndefined();
  });

  it('covers OpenCodeClient HTTP/CLI transports, errors, pagination, and experimental export', async () => {
    // Missing serverUrl in getJson when no executablePath
    const noTransport = new OpenCodeClient({});
    expect(noTransport.getSourceInstance()).toBe('opencode-local');
    await expect(noTransport.getJson('/api/session')).rejects.toThrow(
      OpenCodeApiError,
    );

    // HTTP Basic auth header + 401/403/404/500/invalid JSON + network error
    const authFetch = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>;
        expect(headers['Authorization']).toMatch(/^Basic /);
        return new Response('{"data":{"id":"s1"}}', { status: 200 });
      },
    ) as unknown as typeof fetch;
    const httpClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096/',
      env: { OPENCODE_SERVER_PASSWORD: 'pw', OPENCODE_SERVER_USERNAME: 'u' },
      fetchFn: authFetch,
    });
    expect(await httpClient.getSession('s1')).toEqual({ id: 's1' });

    const errorResponses = [
      new Response('unauth', { status: 401 }),
      new Response('missing', { status: 404 }),
      new Response('boom', { status: 500 }),
      new Response('{bad json', { status: 200 }),
      new Response('["not","session"]', { status: 200 }),
    ];
    for (const resp of errorResponses) {
      const c = new OpenCodeClient({
        serverUrl: 'http://127.0.0.1:4096',
        fetchFn: (async () => resp) as unknown as typeof fetch,
      });
      await expect(c.getSession('s1')).rejects.toThrow(OpenCodeApiError);
    }

    // CLI api transport: `--server` -> `--standalone` fallback, HTTP status lines, _tag errors, stderr branches
    const cliCalls: string[][] = [];
    const cliClient = new OpenCodeClient({
      executablePath: '/usr/bin/opencode',
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: (async () => {
        throw new Error('conn refused');
      }) as unknown as typeof fetch,
      runCommand: async (_cmd, args) => {
        cliCalls.push(args);
        if (!args.includes('--standalone')) {
          throw new Error('service down');
        }
        return {
          stdout: JSON.stringify({ id: 's_standalone' }),
          stderr: '',
        };
      },
    });
    expect(await cliClient.getSession('s_standalone')).toEqual({
      id: 's_standalone',
    });
    expect(cliCalls.some((a) => a.includes('--server'))).toBe(true);
    expect(cliCalls.some((a) => a.includes('--standalone'))).toBe(true);

    // CLI error payloads
    for (const [stdout, stderr, expectedCode] of [
      ['HTTP 404 Not Found', '', 'SESSION_NOT_FOUND'],
      ['HTTP 401 Unauthorized', '', 'AUTH_FAILED'],
      ['HTTP 502 Bad Gateway', '', 'SERVER_UNAVAILABLE'],
      ['not-json', '', 'MALFORMED_RESPONSE'],
      ['', '401 unauthorized', 'AUTH_FAILED'],
      ['', '404 not found', 'SESSION_NOT_FOUND'],
      ['', 'boom stderr', 'MALFORMED_RESPONSE'],
      ['{"_tag":"UnauthorizedError","message":"nope"}', '', 'AUTH_FAILED'],
      ['{"_tag":"NotFoundError","message":"missing"}', '', 'SESSION_NOT_FOUND'],
      ['{"_tag":"OtherError","message":"err"}', '', 'SERVER_UNAVAILABLE'],
    ] as const) {
      const c = new OpenCodeClient({
        executablePath: '/usr/bin/opencode',
        runCommand: async () => ({ stdout, stderr }),
      });
      await expect(c.getJson('/api/session')).rejects.toMatchObject({
        code: expectedCode,
      });
    }

    // Pagination edge cases: array response, nextCursor string, duplicate cursor warning, page 2 failure, maxPages truncation
    const pagedClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: vi.fn(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/api/session?')) {
          if (s.includes('cursor=c_dup')) {
            return new Response(
              JSON.stringify({ data: [{ id: 's2' }], nextCursor: 'c_dup' }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({ data: [{ id: 's1' }], nextCursor: 'c_dup' }),
            { status: 200 },
          );
        }
        if (s.includes('/api/experimental/')) {
          return new Response(
            JSON.stringify({
              data: { info: { id: 's1' }, messages: [{ id: 'm1' }] },
            }),
            { status: 200 },
          );
        }
        if (s.includes('cursor=m_next')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'm1' }, { id: 'm2' }],
              cursor: { next: 'm_more' },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({ data: [{ id: 'm1' }], cursor: { next: 'm_next' } }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });
    const listRes = await pagedClient.listSessions();
    expect(listRes.warnings.length).toBe(1);
    const msgRes = await pagedClient.getSessionMessages('s1', { maxPages: 2 });
    expect(msgRes.truncatedBySafetyLimit).toBe(true);
    expect(msgRes.messages).toHaveLength(2);
    expect(await pagedClient.getExperimentalSessionExport('s1')).toEqual({
      info: { id: 's1' },
      messages: [{ id: 'm1' }],
    });

    // Page 2 network failure throws PAGINATION_FAILED
    let callIdx = 0;
    const page2FailClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: (async () => {
        callIdx++;
        if (callIdx === 1) {
          return new Response(
            JSON.stringify({ data: [{ id: 'm1' }], cursor: { next: 'c2' } }),
            { status: 200 },
          );
        }
        return new Response('err', { status: 500 });
      }) as unknown as typeof fetch,
    });
    // Page 2 failure: already-retrieved prefix preserved, flagged incomplete
    const page2Res = await page2FailClient.getSessionMessages('s1');
    expect(page2Res.paginationFailed).toBe(true);
    expect(page2Res.paginationError).toContain('Pagination failed on page 2');
    expect(page2Res.messages.map((m) => m['id'])).toEqual(['m1']);

    // CLI listSessions fallback with `{ data: [...] }` and total failure
    const cliDataFallback = new OpenCodeClient({
      executablePath: '/usr/bin/opencode',
      runCommand: async (_cmd, args) => {
        if (args[0] === 'api') throw new Error('unknown command "api"');
        return {
          stdout: JSON.stringify({ data: [{ id: 'cli_1' }] }),
          stderr: '',
        };
      },
    });
    expect((await cliDataFallback.listSessions()).sessions).toHaveLength(1);

    const cliTotalFail = new OpenCodeClient({
      executablePath: '/usr/bin/opencode',
      runCommand: async () => {
        throw new Error('broken');
      },
    });
    await expect(cliTotalFail.listSessions()).rejects.toThrow(OpenCodeApiError);
  });

  it('covers OpenCode parser edge cases (timestamps, tool states, parts, message kinds, errors)', () => {
    expect(normalizeTimestampToIso('1796750000')).toBe(
      new Date(1796750000 * 1000).toISOString(),
    );
    expect(normalizeTimestampToIso('2026-12-08T10:00:00.000Z')).toBe(
      '2026-12-08T10:00:00.000Z',
    );
    expect(normalizeTimestampToIso('invalid-date')).toBeUndefined();
    expect(normalizeTimestampToIso(0)).toBeUndefined();

    const summary = normalizeOpenCodeSessionSummary(
      {
        id: 'ses_running_1',
        time: { created: 1796750000000, archived: 1796750001000 },
        outcome: 'running',
        model: { modelID: 'm1', providerId: 'p1', variant: 'fast' },
        extraCustom: 'token=secret123456',
      },
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );
    expect(summary.archived).toBe(true);
    expect(summary.isActive).toBe(true);
    expect(summary.title).toContain('ses_runn');
    expect(summary.metadata?.['extraCustom']).toBe('token=[REDACTED]');

    // Non-object message throws INVALID_TRANSCRIPT
    expect(() =>
      normalizeOpenCodeTranscript(
        { id: 's1', time: { created: 1796750000000 } },
        ['bad-msg'],
        { sourceInstance: 'opencode-local', discoveryScope: 'global' },
      ),
    ).toThrow(OpenCodeTranscriptError);

    const hugeOutput = 'A'.repeat(33 * 1024);
    const transcript = normalizeOpenCodeTranscript(
      { id: 's1', time: { created: 1796750000000 } },
      [
        {
          id: 'u_human',
          role: 'human',
          time: { created: 1796750001000 },
          content: 'Human prompt',
        },
        {
          id: 'a_parts',
          role: 'model',
          time: { created: 1796750005000, completed: 1796750006000 },
          providerID: 'prov',
          modelID: 'mod',
          finish: 'stop',
          parts: [
            'plain string part',
            42, // ignored non-record part
            { type: 'file', path: 'a.ts' },
            { type: 'compaction', text: 'Compacted summary' },
            {
              type: 'patch',
              files: ['b.ts', { file: 'c.ts', additions: 2, deletions: 1 }],
            },
            { type: 'custom-with-text', text: 'Custom text' },
            { type: 'custom-no-text' },
            {
              type: 'tool',
              callID: 't_stream',
              tool: 'bash',
              state: {
                status: 'streaming',
                args: { cmd: 'echo hi' },
                output: hugeOutput,
                error: { message: 'stream err' },
                metadata: { exitCode: 2, truncated: true },
              },
            },
            {
              type: 'tool',
              callId: 't_done',
              tool: 'read',
              state: 'success',
              input: { filePath: 'd.ts' },
              output: 'ok',
            },
            {
              type: 'tool',
              tool: 'write',
              status: 'cancelled',
              input: { file_path: 'e.ts' },
              error: 'cancelled by user',
            },
            {
              type: 'tool',
              tool: 'mystery',
              status: 'other',
            },
          ],
        },
        // Same ID deduplication & invalid timestamp tiebreak
        {
          id: 'u_human',
          role: 'human',
          time: { created: 'not-a-date' },
          content: 'Human prompt updated',
        },
        {
          id: 'sk_1',
          type: 'skill',
          time: { created: 1796750002000 },
          text: 'Skill loaded',
        },
        {
          id: 'sh_1',
          type: 'bash',
          time: { created: 1796750003000 },
          cmd: 'ls',
          stdout: 'file1',
          exit: 0,
        },
        {
          id: 'err_str',
          type: 'assistant',
          time: { created: 1796750004000 },
          error: 'Simple string error',
        },
        {
          id: 'err_obj',
          type: 'assistant',
          time: { created: 1796750004500 },
          error: { data: { message: 'Nested error' } },
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );

    expect(
      transcript.messages.some(
        (m) => m.id === 'u_human' && m.text === 'Human prompt updated',
      ),
    ).toBe(true);
    const modelMsg = transcript.messages.find((m) => m.id === 'a_parts')!;
    expect(modelMsg.fileReferences).toEqual(
      expect.arrayContaining(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']),
    );
    expect(
      modelMsg.toolActivities.find((t) => t.id === 't_stream')?.truncated,
    ).toBe(true);
    expect(modelMsg.toolActivities.find((t) => t.id === 't_done')?.state).toBe(
      'completed',
    );
    expect(modelMsg.toolActivities.some((t) => t.state === 'error')).toBe(true);
    expect(modelMsg.toolActivities.some((t) => t.state === 'unknown')).toBe(
      true,
    );
    expect(
      transcript.messages.find((m) => m.id === 'err_str')?.error?.message,
    ).toBe('Simple string error');
    expect(
      transcript.messages.find((m) => m.id === 'err_obj')?.error?.message,
    ).toBe('Nested error');
  });

  it('covers OpenCodeDiscoveryService caching, throttling, config updates, error states, and export fallback', async () => {
    const cacheDir = path.join(tempRoot, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    // Corrupt cache file is handled gracefully
    fs.writeFileSync(
      path.join(cacheDir, 'opencode-discovery-cache.json'),
      '{bad',
      'utf8',
    );

    const svc = new OpenCodeDiscoveryService({
      config: { enabled: false },
      cacheDir,
      minRefreshIntervalMs: 60_000,
    });
    const disabledSnap = await svc.discoverSessions();
    expect(disabledSnap.state).toBe('unavailable');

    // Re-enable with mocked fetch + experimental export fallback
    let fetchCount = 0;
    const svc2 = new OpenCodeDiscoveryService({
      config: { enabled: true, serverUrl: 'http://127.0.0.1:49990' },
      cacheDir,
      cwd: tempRoot,
      minRefreshIntervalMs: 60_000,
      fetchFn: vi.fn(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/api/session/ses_exp/message')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (s.includes('/api/experimental/session/ses_exp/export')) {
          return new Response(
            JSON.stringify({
              data: {
                info: { id: 'ses_exp', time: { created: 1796750000000 } },
                messages: [
                  {
                    id: 'exp_m1',
                    type: 'user',
                    time: { created: 1796750001000 },
                    text: 'From export',
                  },
                ],
              },
            }),
            { status: 200 },
          );
        }
        if (s.includes('/api/session/ses_exp')) {
          return new Response(
            JSON.stringify({ id: 'ses_exp', time: { created: 1796750000000 } }),
            { status: 200 },
          );
        }
        fetchCount++;
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'ses_exp',
                title: 'Newer',
                time: { created: 1, updated: 2000 },
              },
              {
                id: 'ses_exp',
                title: 'Older',
                time: { created: 1, updated: 1000 },
              },
              { notValidSession: true }, // malformed summary skipped
            ],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
      lookupEnv: {
        pathExists: () => false,
        isExecutable: () => false,
      },
    });

    // Concurrent inflight calls dedupe
    const [r1, r2] = await Promise.all([
      svc2.refreshInBackground('startup'),
      svc2.discoverSessions(),
    ]);
    expect(r1.sessions).toHaveLength(1);
    expect(r2.sessions).toHaveLength(1);
    expect(fetchCount).toBe(1);

    // Throttled second call returns cached snapshot without re-fetching
    await svc2.discoverSessions();
    expect(fetchCount).toBe(1);

    svc2.updateConfig({ serverUrl: 'http://127.0.0.1:49990' });
    svc2.setWorkspaceDirectory(path.join(tempRoot, 'other'));

    const fetched = await svc2.fetchNormalizedTranscript('ses_exp');
    expect(fetched.messages[0].text).toBe('From export');
    expect(fetched.warnings.some((w) => w.includes('experimental'))).toBe(true);

    // Auth error updates snapshot state to 'error'
    const authFailSvc = new OpenCodeDiscoveryService({
      config: { enabled: true, serverUrl: 'http://127.0.0.1:49991' },
      cacheDir: path.join(tempRoot, 'cache2'),
      fetchFn: (async () =>
        new Response('no', { status: 401 })) as unknown as typeof fetch,
      lookupEnv: { pathExists: () => false, isExecutable: () => false },
    });
    const authSnap = await authFailSvc.discoverSessions({ force: true });
    expect(authSnap.state).toBe('error');
  });

  it('covers continuationAssessment branches (non-git, detached git, branch checks, workspace ADRs, conflicts, brief truncation)', async () => {
    // 1. Non-git directory + inaccessible directory + empty transcript fallback
    const emptyTranscript = normalizeOpenCodeTranscript(
      {
        id: 'ses_empty',
        title: '',
        time: { created: 1796750000000, updated: 1796750000000 },
        location: { directory: tempRoot },
        branch: 'feat/test',
      },
      [
        {
          id: 'sh_inc',
          type: 'shell',
          time: { created: 1796750001000 },
          command: 'sleep 10',
        },
        {
          id: 'sh_fail',
          type: 'shell',
          time: { created: 1796750002000 },
          command: 'false',
          output: 'err',
          exitCode: 1,
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );

    const nonGitAssess = await buildContinuationAssessment(emptyTranscript, {
      projectDirectory: tempRoot,
      maxBriefChars: 450,
    });
    expect(nonGitAssess.currentProjectState.isGitRepo).toBe(false);
    expect(nonGitAssess.compactBrief).toContain(
      'Brief truncated to fit context budget',
    );

    // 2. Mocked git runner covering staged/untracked/post-session commits, detached HEAD, branch check
    const repoDir = path.join(tempRoot, 'mock-git-repo');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'keep.ts'), 'export {};\n', 'utf8');

    const storage = new Storage(repoDir);
    const isolatedEngTmp = path.join(tempRoot, 'eng-tmp');
    storage.getProjectTempDir = () => isolatedEngTmp;
    storage.getProjectRuntimeEngineeringDir = () =>
      path.join(isolatedEngTmp, 'engineering');
    await storage.initialize();
    const spaceDir = storage.getEngineeringSpaceDir();
    const m31aDir = storage.getM31aDir();
    const ws = new EngineeringWorkspaceManager(repoDir, m31aDir, spaceDir);
    await ws.initializeWorkspace({ projectName: 'cov-proj' });
    await ws.writeDocument(
      'governance/ADR/ADR-001.md',
      {
        docId: 'ADR-001',
        title: 'Keep auth stateless',
        type: 'ADR',
        category: 'governance',
        version: 1,
        status: 'approved',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        relatedDocs: [],
      },
      '# ADR-001\n\nAuth tokens must remain stateless across workers.\n',
      { allowCreate: true },
    );
    await ws.writeDocument(
      'governance/ADR/ADR-002.md',
      {
        docId: 'ADR-002',
        title: 'Old superseded ADR',
        type: 'ADR',
        category: 'governance',
        version: 1,
        status: 'superseded',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        relatedDocs: [],
      },
      '# Old\n\nSuperseded body.\n',
      { allowCreate: true },
    );
    await ws.writeDocument(
      'delivery/work-packages/WP-001.md',
      {
        docId: 'WP-001',
        title: 'Finish keep implementation',
        type: 'WORK_PACKAGE',
        category: 'delivery',
        version: 1,
        status: 'approved',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        relatedDocs: [],
      },
      '# WP-001\n\nWork package.\n',
      { allowCreate: true },
    );
    const runtimeStore = new EngineeringRuntimeStore(
      storage.getProjectRuntimeEngineeringDir(),
      getProjectHash(repoDir).slice(0, 12),
      repoDir,
      spaceDir,
    );
    await runtimeStore.update((state) => {
      state.tasks['TASK-1'] = CanonicalEngineeringTaskSchema.parse({
        id: 'TASK-1',
        workPackageId: 'WP-001',
        title: 'Verify keep.ts',
        description: 'Verify keep.ts changes against ADR-001.',
        status: 'in_progress',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
    });

    const richTranscript = normalizeOpenCodeTranscript(
      {
        id: 'ses_git_cov',
        title: 'Update keep',
        time: { created: 1796750000000, updated: 1796750010000 },
        location: { directory: repoDir },
        branch: 'missing-branch',
      },
      [
        {
          id: 'u1',
          type: 'user',
          time: { created: 1796750001000 },
          text: 'Must update keep.ts.\n- Must follow ADR-001',
        },
        {
          id: 'a1',
          type: 'assistant',
          time: { created: 1796750002000, completed: 1796750003000 },
          finish: 'stop',
          content: [
            { type: 'text', text: 'Architecture decision: keep stateless.' },
            {
              type: 'tool',
              id: 't_edit',
              name: 'edit',
              state: {
                status: 'completed',
                input: { path: 'keep.ts' },
                metadata: { files: [{ file: 'keep.ts', status: 'modified' }] },
              },
            },
            {
              type: 'tool',
              id: 't_escape',
              name: 'write',
              state: {
                status: 'completed',
                input: { path: '../outside.ts' },
                metadata: {
                  files: [{ file: '../outside.ts', status: 'added' }],
                },
              },
            },
          ],
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );

    const mockGitAssess = await buildContinuationAssessment(richTranscript, {
      projectDirectory: repoDir,
      storage,
      readOnlyGitRunner: async (_cwd, args) => {
        if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') {
          return { stdout: 'true', stderr: '' };
        }
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
          throw new Error('detached');
        }
        if (args[0] === 'rev-parse' && args[1] === '--short') {
          throw new Error('no commits');
        }
        if (args[0] === 'show-ref') {
          throw new Error('missing branch');
        }
        if (args[0] === 'status') {
          return {
            stdout: 'A  staged.ts\n?? untracked.ts\n M keep.ts\n',
            stderr: '',
          };
        }
        if (args[0] === 'log') {
          return {
            stdout: 'abc123\t2027-01-01T00:00:00.000Z\tlater commit\n',
            stderr: '',
          };
        }
        return { stdout: '', stderr: '' };
      },
    });
    expect(mockGitAssess.currentProjectState.stagedFiles).toContain(
      'staged.ts',
    );
    expect(mockGitAssess.currentProjectState.untrackedFiles).toContain(
      'untracked.ts',
    );
    expect(mockGitAssess.currentProjectState.missingClaimedFiles).toContain(
      '../outside.ts',
    );
    expect(mockGitAssess.currentProjectState.changesAfterSourceSession).toBe(
      true,
    );
    // Generic ADR consistency reminders are review areas, never conflicts;
    // consistency was not evaluated.
    expect(
      mockGitAssess.currentProjectState.workspaceReviewAreas.length,
    ).toBeGreaterThan(0);
    expect(mockGitAssess.currentProjectState.workspaceConflicts).toEqual([]);
    expect(
      mockGitAssess.currentProjectState.workspaceConsistencyEvaluated,
    ).toBe(false);
    expect(
      mockGitAssess.pendingWork.some((p) => p.text.includes('TASK-1')),
    ).toBe(true);
    expect(
      mockGitAssess.pendingWork.some((p) => p.text.includes('WP-001')),
    ).toBe(true);

    // 3. Non-existent directory in buildContinuationAssessment directly
    const missingDirAssess = await buildContinuationAssessment(richTranscript, {
      projectDirectory: path.join(tempRoot, 'nope'),
    });
    expect(missingDirAssess.currentProjectState.directoryExists).toBe(false);
  });

  it('covers sessionImporter error paths, registry methods, message kinds, and assessmentError fallback', async () => {
    const regDir = path.join(tempRoot, 'reg');
    fs.mkdirSync(regDir, { recursive: true });
    const registryIndexPath = path.join(regDir, 'external-imports.json');
    fs.writeFileSync(registryIndexPath, '{corrupt', 'utf8');
    const registry = new ExternalImportRegistry(regDir);
    await expect(registry.listAll()).rejects.toThrow(/malformed JSON/);
    await expect(
      registry.markContinued('opencode', 'inst', 'missing'),
    ).rejects.toThrow(/malformed JSON/);
    expect(fs.readFileSync(registryIndexPath, 'utf8')).toBe('{corrupt');
    fs.unlinkSync(registryIndexPath);

    const projDir = path.join(tempRoot, 'proj');
    fs.mkdirSync(projDir, { recursive: true });

    const allKindsTranscript = normalizeOpenCodeTranscript(
      {
        id: 'ses_kinds',
        title: 'All kinds',
        time: { created: 1796750000000, updated: 1796750005000 },
        location: { directory: projDir },
      },
      [
        {
          id: 'm_user',
          type: 'user',
          time: { created: 1796750001000 },
          text: 'User',
          files: [{ path: 'README.md' }],
        },
        {
          id: 'm_sys',
          type: 'system',
          time: { created: 1796750002000 },
          text: 'Sys note',
        },
        {
          id: 'm_comp',
          type: 'compaction',
          time: { created: 1796750003000 },
          summary: 'Compacted',
        },
        {
          id: 'm_idle',
          type: 'idle',
          time: { created: 1796750004000 },
          error: { message: 'Stopped' },
        },
        {
          id: 'm_unk_err',
          type: 'future',
          time: { created: 1796750004500 },
          error: { message: 'Unknown err' },
        },
        {
          id: 'm_asst',
          type: 'assistant',
          time: { created: 1796750005000, completed: 1796750005100 },
          model: { id: 'only-model' },
          finish: 'stop',
          content: [
            { type: 'text', text: 'Reply' },
            {
              type: 'tool',
              id: 't_big',
              name: 'custom',
              state: {
                status: 'completed',
                input: { blob: 'x'.repeat(500) },
                output: 'y'.repeat(1300),
                error: 'minor warning',
              },
            },
          ],
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'project' },
    );

    const nativeMsgs = convertOpenCodeTranscriptToNativeMessages(
      allKindsTranscript,
      '2026-12-08T10:00:00.000Z',
    );
    expect(
      nativeMsgs.some((m) =>
        String(m.content).includes('Historical OpenCode system note'),
      ),
    ).toBe(true);
    expect(
      nativeMsgs.some((m) =>
        String(m.content).includes('Historical OpenCode compaction summary'),
      ),
    ).toBe(true);
    expect(
      nativeMsgs.some((m) =>
        String(m.content).includes('OpenCode session lifecycle: idle'),
      ),
    ).toBe(true);

    // TRANSCRIPT_TOO_LARGE
    await expect(
      importOpenCodeSession(allKindsTranscript, {
        maxTranscriptBytes: 10,
      }),
    ).rejects.toMatchObject({ code: 'TRANSCRIPT_TOO_LARGE' });

    // Missing projectDirectory
    const noDirTranscript = {
      ...allKindsTranscript,
      session: { ...allKindsTranscript.session, projectDirectory: undefined },
    };
    await expect(importOpenCodeSession(noDirTranscript)).rejects.toMatchObject({
      code: 'PROJECT_DIRECTORY_MISSING',
    });

    // File instead of directory
    const fileAsDir = path.join(tempRoot, 'a-file');
    fs.writeFileSync(fileAsDir, 'x', 'utf8');
    await expect(
      importOpenCodeSession(allKindsTranscript, {
        targetProjectDirectory: fileAsDir,
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_DIRECTORY_INACCESSIBLE' });

    // Assessment failure preserves imported history and returns readyForContinuation = false
    const tempBase = path.join(tempRoot, 'tmp-storage');
    const partialRes = await importOpenCodeSession(allKindsTranscript, {
      registryDir: regDir,
      createStorage: (dir) => {
        const s = new Storage(dir);
        s.getProjectTempDir = () => tempBase;
        return s;
      },
      buildAssessmentFn: async () => {
        throw new Error('assessment exploded');
      },
    });
    expect(partialRes.readyForContinuation).toBe(false);
    expect(partialRes.assessmentError).toBe('assessment exploded');
    expect(fs.existsSync(partialRes.resumedSessionData.filePath)).toBe(true);

    // markContinued works after import
    await registry.markContinued(
      'opencode',
      allKindsTranscript.session.sourceInstance,
      allKindsTranscript.session.externalSessionId,
    );
    const listed = await registry.listAll();
    expect(listed[0].continuedInM31a).toBe(true);

    // buildActiveContinuationHistory handles string/object/empty content and zero-user compaction
    const built = buildActiveContinuationHistory(
      {
        sessionId: 's',
        projectHash: 'h',
        startTime: '2026-01-01T00:00:00.000Z',
        lastUpdated: '2026-01-01T00:00:00.000Z',
        messages: [
          {
            id: '1',
            type: 'm31a',
            timestamp: '2026-01-01T00:00:00.000Z',
            content: '   ',
          },
          {
            id: '2',
            type: 'm31a',
            timestamp: '2026-01-01T00:00:01.000Z',
            content: 'A'.repeat(200),
          },
          {
            id: '3',
            type: 'm31a',
            timestamp: '2026-01-01T00:00:02.000Z',
            content: { text: 'obj' },
          },
          {
            id: '4',
            type: 'm31a',
            timestamp: '2026-01-01T00:00:03.000Z',
            content: ['B'.repeat(200)],
          },
        ],
      },
      undefined,
      250,
    );
    expect(built.length).toBeGreaterThan(0);

    // Error class sanity
    const impErr = new ExternalImportError('SESSION_INIT_FAILED', 'failed');
    expect(impErr.code).toBe('SESSION_INIT_FAILED');
  });

  it('covers remaining edge branches across redaction, executable, client, parser, discovery, assessment, and importer', async () => {
    // 1. secretRedaction: plain object directly passed to redactUnknownTranscriptValue
    expect(
      redactUnknownTranscriptValue({ token: 'abc', nested: { ok: 'val' } }),
    ).toEqual({ token: '[REDACTED]', nested: { ok: 'val' } });

    // 2. executable: empty homeDir across platforms + non-existent custom path
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      expect(
        resolveOpenCodeExecutable(undefined, {
          platform,
          env: {},
          homeDir: '',
          pathExists: () => false,
          isExecutable: () => false,
        }).source,
      ).toBe('unavailable');
    }

    // 3. client: uncovered branches in requestHttpJson, requestCliApiJson, extractPagedData, listSessions, getSessionMessages, getExperimentalSessionExport
    const badFetchClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: (async () =>
        new Response(JSON.stringify([{ id: 'arr_1' }]), {
          status: 200,
        })) as unknown as typeof fetch,
    });
    expect((await badFetchClient.listSessions()).sessions).toHaveLength(1);
    await expect(badFetchClient.getJson('api/session')).resolves.toEqual([
      { id: 'arr_1' },
    ]);

    const missingDataClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: (async () =>
        new Response(JSON.stringify({ wrong: true }), {
          status: 200,
        })) as unknown as typeof fetch,
    });
    await expect(missingDataClient.listSessions()).rejects.toMatchObject({
      code: 'MALFORMED_RESPONSE',
    });

    const expDirectClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: (async (url: RequestInfo | URL) => {
        if (String(url).includes('experimental')) {
          return new Response(
            JSON.stringify({ info: { id: 's' }, messages: [{ id: 'm' }] }),
            { status: 200 },
          );
        }
        return new Response('null', { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(await expDirectClient.getExperimentalSessionExport('s')).toEqual({
      info: { id: 's' },
      messages: [{ id: 'm' }],
    });
    await expect(expDirectClient.getSession('s')).rejects.toMatchObject({
      code: 'MALFORMED_RESPONSE',
    });

    const cliInvalidListFallback = new OpenCodeClient({
      executablePath: '/usr/bin/opencode',
      runCommand: async (_cmd, args) => {
        if (args[0] === 'api') throw new Error('unknown command "api"');
        return { stdout: JSON.stringify({ weird: 1 }), stderr: '' };
      },
    });
    expect((await cliInvalidListFallback.listSessions()).sessions).toEqual([]);

    const expNullClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:4096',
      fetchFn: (async () =>
        new Response('42', { status: 200 })) as unknown as typeof fetch,
    });
    expect(await expNullClient.getExperimentalSessionExport('s')).toBeNull();

    // 4. discovery: persistCache failure, probeOpenCodeServiceUrl during discovery, warnings, non-Error throw, truncatedBySafetyLimit
    const fileAsCacheDir = path.join(tempRoot, 'file-cache');
    fs.writeFileSync(fileAsCacheDir, 'not-a-dir', 'utf8');
    const warnSvc = new OpenCodeDiscoveryService({
      config: { enabled: true },
      cacheDir: fileAsCacheDir,
      lookupEnv: {
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        pathExists: (p) => p === '/usr/bin/opencode',
        isExecutable: () => true,
        runCommand: async (_cmd, args) => {
          if (args[0] === '--version')
            return { stdout: 'opencode v2.4.6', stderr: '' };
          if (args[0] === 'service')
            return { stdout: 'http://127.0.0.1:49995', stderr: '' };
          throw new Error('api unavailable');
        },
      },
      fetchFn: (async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/api/session/s_big/message')) {
          return new Response(
            JSON.stringify({
              data: [
                { id: 'm1', type: 'user', time: { created: 1 }, text: 'hi' },
              ],
              cursor: { next: 'c2' },
            }),
            { status: 200 },
          );
        }
        if (s.includes('/api/session/s_big')) {
          return new Response(
            JSON.stringify({ id: 's_big', time: { created: 1 } }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              { id: 's_big', title: 'Big', time: { created: 1, updated: 2 } },
            ],
            cursor: { next: 'dup_cur' },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });
    const warnSnap = await warnSvc.discoverSessions({ force: true });
    expect(warnSnap.state).toBe('ready');
    expect(warnSnap.error).toContain('duplicate cursor');

    const listSpy = vi
      .spyOn(OpenCodeClient.prototype, 'listSessions')
      .mockRejectedValueOnce('raw-string-error');
    const nonErrThrowSvc = new OpenCodeDiscoveryService({
      config: { enabled: true, serverUrl: 'http://127.0.0.1:49996' },
      cacheDir: path.join(tempRoot, 'c-nonerr'),
      lookupEnv: { pathExists: () => false, isExecutable: () => false },
    });
    const nonErrSnap = await nonErrThrowSvc.discoverSessions({ force: true });
    expect(nonErrSnap.state).toBe('error');
    expect(nonErrSnap.error).toBe('Failed to discover OpenCode sessions.');
    listSpy.mockRestore();

    // Lazy fetchNormalizedTranscript before discoverSessions
    const lazySvc = new OpenCodeDiscoveryService({
      config: { enabled: true, serverUrl: 'http://127.0.0.1:49997' },
      cacheDir: path.join(tempRoot, 'c-lazy'),
      fetchFn: (async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/api/session/s1/message')) {
          return new Response(
            JSON.stringify({
              data: [
                { id: 'm1', type: 'user', time: { created: 1 }, text: 'hi' },
              ],
            }),
            { status: 200 },
          );
        }
        if (s.includes('/api/session/s1')) {
          return new Response(
            JSON.stringify({ id: 's1', time: { created: 1 } }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }) as unknown as typeof fetch,
      lookupEnv: { pathExists: () => false, isExecutable: () => false },
    });
    const lazyTranscript = await lazySvc.fetchNormalizedTranscript('s1');
    expect(lazyTranscript.messages).toHaveLength(1);

    // 5. parser: remaining edge branches
    expect(normalizeTimestampToIso({})).toBeUndefined();
    const edgeTranscript = normalizeOpenCodeTranscript(
      { id: 's_edge', time: { created: 1796750000000 } },
      [
        {
          id: 'm_parts_in_info',
          type: 'assistant',
          time: { created: 'invalid' },
          content: [
            { type: 'compaction' },
            { type: 'step-start', files: [] },
            {
              type: 'tool',
              id: 't_part_meta',
              name: 'read',
              state: { status: 'completed', output: 'raw-out' },
              metadata: { truncated: true },
            },
          ],
          finish: 'stop',
        },
        {
          id: 'm_sort_tie',
          type: 'user',
          time: { created: 'invalid' },
          content: '',
        },
        {
          id: 'm_idle_fail',
          type: 'idle',
          time: { created: 1796750001000 },
          outcome: 'failed',
        },
        {
          id: 'm_err_no_msg',
          type: 'assistant',
          time: { created: 1796750002000 },
          error: { unknownField: true },
          content: 'string-content-on-assistant',
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );
    expect(
      edgeTranscript.messages.some(
        (m) => m.id === 'm_idle_fail' && m.isIncomplete,
      ),
    ).toBe(true);
    expect(
      edgeTranscript.messages.find((m) => m.id === 'm_err_no_msg')?.text,
    ).toBe('string-content-on-assistant');

    // 6. continuationAssessment: sourceBranchExists=true, PRD doc, git status error, git log error, read tool, empty objective
    const prdRepo = path.join(tempRoot, 'prd-repo');
    fs.mkdirSync(prdRepo, { recursive: true });
    fs.writeFileSync(
      path.join(prdRepo, 'inspected.ts'),
      'export const a = 1;\n',
      'utf8',
    );
    const prdStorage = new Storage(prdRepo);
    const prdTmp = path.join(tempRoot, 'prd-tmp');
    prdStorage.getProjectTempDir = () => prdTmp;
    prdStorage.getProjectRuntimeEngineeringDir = () => path.join(prdTmp, 'eng');
    await prdStorage.initialize();
    const prdWs = new EngineeringWorkspaceManager(
      prdRepo,
      prdStorage.getM31aDir(),
      prdStorage.getEngineeringSpaceDir(),
    );
    await prdWs.initializeWorkspace({ projectName: 'prd-proj' });
    await prdWs.writeDocument(
      'product/PRD.md',
      {
        docId: 'PRD-001',
        title: 'Product Requirements',
        type: 'PRD',
        category: 'product',
        version: 1,
        status: 'approved',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        relatedDocs: [],
      },
      '# PRD\n\n- REQ-1: Handle continuation safely.\n',
      { allowCreate: true },
    );

    const readToolTranscript = normalizeOpenCodeTranscript(
      {
        id: 'ses_prd',
        title: '',
        time: { created: 1796750000000, updated: 1796750010000 },
        location: { directory: prdRepo },
        branch: 'main',
      },
      [
        {
          id: 'a_read',
          type: 'assistant',
          time: { created: 1796750002000, completed: 1796750003000 },
          finish: 'stop',
          content: [
            {
              type: 'tool',
              id: 't_read',
              name: 'read',
              state: { status: 'completed', input: { path: 'inspected.ts' } },
            },
            {
              type: 'tool',
              id: 't_other',
              name: 'custom_analyzer',
              state: {
                status: 'completed',
                input: { mode: 'fast' },
                metadata: {
                  files: [{ file: 'inspected.ts', status: 'checked' }],
                },
              },
            },
          ],
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );

    const prdAssess = await buildContinuationAssessment(readToolTranscript, {
      projectDirectory: prdRepo,
      storage: prdStorage,
      readOnlyGitRunner: async (_cwd, args) => {
        if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') {
          return { stdout: 'true', stderr: '' };
        }
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
          return { stdout: 'main', stderr: '' };
        }
        if (args[0] === 'rev-parse' && args[1] === '--short') {
          return { stdout: 'abc123', stderr: '' };
        }
        if (args[0] === 'show-ref') {
          return { stdout: '', stderr: '' };
        }
        if (args[0] === 'status') {
          throw new Error('status failed');
        }
        if (args[0] === 'log') {
          throw new Error('log failed');
        }
        return { stdout: '', stderr: '' };
      },
    });
    expect(prdAssess.currentProjectState.sourceBranchExists).toBe(true);
    expect(prdAssess.requirements.some((r) => r.text.includes('REQ-1'))).toBe(
      true,
    );
    expect(prdAssess.nextAction.evidence).toBe('reported');

    const emptyGoalTranscript = normalizeOpenCodeTranscript(
      { id: 'ses_empty_goal', time: { created: 1, updated: 2 } },
      [],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );
    emptyGoalTranscript.session.title = '';
    const emptyGoalAssess = await buildContinuationAssessment(
      emptyGoalTranscript,
      { projectDirectory: tempRoot },
    );
    expect(emptyGoalAssess.nextAction.evidence).toBe('unknown');

    // 7. sessionImporter: unknown kind with text, incomplete assistant without error, collision index, write failure
    const unkTranscript = normalizeOpenCodeTranscript(
      {
        id: 'ses_unk_imp',
        title: 'Unknown & collision',
        time: { created: 1796750000000, updated: 1796750005000 },
        location: { directory: prdRepo },
      },
      [
        {
          id: 'u1',
          type: 'user',
          time: { created: 1796750001000 },
          text: 'Do task',
        },
        {
          id: 'a_stream',
          type: 'assistant',
          time: { created: 1796750002000 },
          content: [{ type: 'text', text: 'Partial' }],
        },
        {
          id: 'unk_txt',
          type: 'future_type',
          time: { created: 1796750003000 },
          text: 'Future info',
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );
    const unkMsgs = convertOpenCodeTranscriptToNativeMessages(
      unkTranscript,
      '2026-12-08T10:00:00.000Z',
    );
    expect(
      unkMsgs.some((m) =>
        String(m.content).includes('Historical OpenCode future_type'),
      ),
    ).toBe(true);
    expect(
      unkMsgs.some(
        (m) => m.type === 'warning' && String(m.content).includes('streaming'),
      ),
    ).toBe(true);

    // Registry error path when registryDir is a file
    const fileReg = path.join(tempRoot, 'file-reg');
    fs.writeFileSync(fileReg, 'not-dir', 'utf8');
    await expect(
      importOpenCodeSession(unkTranscript, {
        registryDir: fileReg,
        createStorage: (d) => {
          const s = new Storage(d);
          s.getProjectTempDir = () => path.join(tempRoot, 'imp-fail-tmp');
          return s;
        },
      }),
    ).rejects.toMatchObject({ code: 'SESSION_INIT_FAILED' });
  });

  it('reaches full branch/line coverage for remaining edge paths', async () => {
    // executable.ts: win32 defaultIsExecutable with real file + defaultCommandRunner options
    const fakeWinExe = path.join(tempRoot, 'opencode.exe');
    fs.writeFileSync(fakeWinExe, 'echo', 'utf8');
    const winRes = resolveOpenCodeExecutable(fakeWinExe, {
      platform: 'win32',
    });
    expect(winRes.executablePath).toBe(fakeWinExe);
    const cmdOut = await defaultCommandRunner(
      process.execPath,
      ['-e', 'console.log("ok")'],
      {
        cwd: tempRoot,
        timeoutMs: 3000,
        env: process.env,
      },
    );
    expect(cmdOut.stdout.trim()).toBe('ok');

    // client.ts: HTTP fail without executablePath throws primaryError; page 0 throw; export non-array messages & throw
    const httpOnlyFailClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:49991',
      fetchFn: (async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/export')) {
          return new Response(
            JSON.stringify({ info: { id: 's1' }, messages: 'not-an-array' }),
            { status: 200 },
          );
        }
        if (s.includes('/api/session/s_prim/message')) {
          return new Response(JSON.stringify('not-an-object'), { status: 200 });
        }
        return new Response('err', { status: 500 });
      }) as unknown as typeof fetch,
    });
    await expect(httpOnlyFailClient.listSessions()).rejects.toThrow(
      OpenCodeApiError,
    );
    await expect(
      httpOnlyFailClient.getSessionMessages('s_prim'),
    ).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });
    await expect(
      httpOnlyFailClient.getSessionMessages('s_err500'),
    ).rejects.toMatchObject({ code: 'SERVER_UNAVAILABLE' });
    const expNonArr =
      await httpOnlyFailClient.getExperimentalSessionExport('s1');
    expect(expNonArr?.messages).toBeUndefined();

    const exportFailClient = new OpenCodeClient({
      serverUrl: 'http://127.0.0.1:49992',
      fetchFn: (async () =>
        new Response('fail', { status: 500 })) as unknown as typeof fetch,
    });
    expect(
      await exportFailClient.getExperimentalSessionExport('s1'),
    ).toBeNull();

    // discovery.ts: createClient uses integrationConfig.executablePath + truncatedBySafetyLimit warning
    const cliCfgSvc = new OpenCodeDiscoveryService({
      config: { enabled: true, executablePath: '/mock/oc' },
      cacheDir: path.join(tempRoot, 'c-clipath'),
      runCommand: async () => ({ stdout: '[]', stderr: '' }),
    });
    const earlyClient = cliCfgSvc.createClient();
    expect(earlyClient.getSourceInstance()).toContain('/mock/oc');

    const msgSpy = vi
      .spyOn(OpenCodeClient.prototype, 'getSessionMessages')
      .mockResolvedValueOnce({
        messages: [],
        pageCount: 50,
        truncatedBySafetyLimit: true,
        paginationFailed: false,
        usedExperimentalExportFallback: false,
      });
    const getSessSpy = vi
      .spyOn(OpenCodeClient.prototype, 'getSession')
      .mockResolvedValueOnce({
        id: 's_trunc',
        title: 'Truncated',
        time: { created: 1, updated: 2 },
      });
    const truncSvc = new OpenCodeDiscoveryService({
      config: { enabled: true, serverUrl: 'http://127.0.0.1:49993' },
      cacheDir: path.join(tempRoot, 'c-trunc'),
      fetchFn: (async () =>
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
        })) as unknown as typeof fetch,
    });
    await truncSvc.discoverSessions({ force: true });
    const truncTranscript = await truncSvc.fetchNormalizedTranscript('s_trunc');
    expect(
      truncTranscript.warnings.some((w) => w.includes('pagination page limit')),
    ).toBe(true);
    msgSpy.mockRestore();
    getSessSpy.mockRestore();

    // parser.ts: invalid non-object session, empty model object, tool string/array content, file url/filename, rawItem id/role, providerID/modelID, unknownFields
    expect(() =>
      normalizeOpenCodeSessionSummary('not-an-object', {
        sourceInstance: 'x',
        discoveryScope: 'global',
      }),
    ).toThrow(OpenCodeTranscriptError);

    const richSummary = normalizeOpenCodeSessionSummary(
      {
        id: 'ses_rich',
        title: 'Rich',
        time: {
          created: 1796750000000,
          updated: 1796750005000,
          archived: 1796750009000,
        },
        model: {},
        outcome: 'done',
      },
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );
    expect(richSummary.archived).toBe(true);
    expect(richSummary.model).toBeUndefined();

    const tsFallbackSummary = normalizeOpenCodeSessionSummary(
      { id: 'ses_ts_fb' },
      {
        sourceInstance: 'opencode-local',
        discoveryScope: 'global',
        fallbackTimestamp: '2026-01-01T00:00:00.000Z',
      },
    );
    expect(tsFallbackSummary.createdAt).toBe('2026-01-01T00:00:00.000Z');

    const richTranscript = normalizeOpenCodeTranscript(
      {
        id: 'ses_rich',
        title: 'Rich',
        time: { created: 1796750000000, updated: 1796750005000 },
      },
      [
        {
          id: 'raw_m1',
          role: 'assistant',
          info: {
            time: { created: 1796750001000, completed: 1796750002000 },
            providerID: 'openai',
            modelID: 'gpt-5',
            files: [{ url: 'file:///from-url.ts' }],
            customExtra: { secret: 'sk-1234567890abcdef' },
          },
          parts: [
            {
              type: 'tool',
              id: 'tp1',
              tool: 'custom_str',
              state: { status: 123, content: 'text-str' },
            },
            {
              type: 'tool',
              id: 'tp2',
              tool: 'custom_arr',
              content: ['arr-line-1', { text: 'arr-line-2' }],
              state: { status: 'error' },
            },
            { type: 'file', filename: 'named.ts' },
            { type: 'file', url: 'file:///part-url.ts' },
          ],
        },
        {
          id: 'sh_raw',
          type: 'shell',
          time: { created: 1796750003000 },
          cmd: 'echo hello',
          stdout: 'hello',
          exit: 0,
        },
        {
          role: 'assistant',
          time: { created: 1796750004000 },
          providerID: 'anthropic',
          parts: [
            { type: 'tool', id: 'tp_num', tool: 'num_state', state: 123 },
          ],
        },
        {
          role: 'assistant',
          time: { created: 1796750004500 },
          modelID: 'claude-only',
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );
    expect(richTranscript.messages[0].model).toEqual({
      providerId: 'openai',
      modelId: 'gpt-5',
    });
    expect(richTranscript.messages[0].fileReferences).toContain('named.ts');
    expect(richTranscript.messages[0].toolActivities[0].output).toBe(
      'text-str',
    );
    expect(richTranscript.messages[0].toolActivities[1].output).toContain(
      'arr-line-1',
    );

    // continuationAssessment.ts: uncommitted changes without post-session flag, superseded doc, workspace error swallow, args-only/empty tool, error tool, multi-user messages, abs outside path
    const assessRepo = path.join(tempRoot, 'assess-edge-repo');
    fs.mkdirSync(assessRepo, { recursive: true });
    const assessStorage = new Storage(assessRepo);
    assessStorage.getProjectTempDir = () => path.join(tempRoot, 'assess-tmp');
    assessStorage.getProjectRuntimeEngineeringDir = () =>
      path.join(tempRoot, 'assess-rt');
    await assessStorage.initialize();
    const assessWs = new EngineeringWorkspaceManager(
      assessRepo,
      assessStorage.getM31aDir(),
      assessStorage.getEngineeringSpaceDir(),
    );
    await assessWs.initializeWorkspace({ projectName: 'assess-edge' });
    await assessWs.writeDocument(
      'decisions/ADR-099.md',
      {
        docId: 'ADR-099',
        title: 'Superseded Edge assessment decision',
        type: 'ADR',
        category: 'technology',
        version: 1,
        status: 'superseded',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        relatedDocs: [],
      },
      '# ADR-099\n\nOld design\n',
      { allowCreate: true },
    );

    const edgeTranscript = normalizeOpenCodeTranscript(
      {
        id: 'ses_edge_ass',
        title: 'Edge assessment',
        time: { created: 4102444800000, updated: 4102444801000 },
        location: { directory: assessRepo },
      },
      [
        {
          id: 'u1',
          type: 'user',
          time: { created: 4102444800100 },
          text: 'First goal',
        },
        {
          id: 'u2',
          type: 'user',
          time: { created: 4102444800200 },
          text: 'Latest goal step',
        },
        {
          id: 'a1',
          type: 'assistant',
          time: { created: 4102444800300, completed: 4102444800400 },
          parts: [
            {
              type: 'tool',
              id: 'ta1',
              tool: 'args_only',
              state: { status: 'completed', input: { k: 'v' } },
            },
            {
              type: 'tool',
              id: 'ta2',
              tool: 'bare_tool',
              state: { status: 'error' },
            },
            {
              type: 'tool',
              id: 'ta3',
              tool: 'gen_tool',
              state: {
                status: 'completed',
                metadata: {
                  files: [
                    { file: 'gen.ts', status: 'added' },
                    { file: '/outside/abs.ts', status: 'modified' },
                  ],
                },
              },
            },
          ],
        },
      ],
      { sourceInstance: 'opencode-local', discoveryScope: 'global' },
    );

    const edgeAssess = await buildContinuationAssessment(edgeTranscript, {
      projectDirectory: assessRepo,
      storage: assessStorage,
      readOnlyGitRunner: async (_cwd, args) => {
        if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') {
          return { stdout: 'true', stderr: '' };
        }
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
          return { stdout: 'main', stderr: '' };
        }
        if (args[0] === 'rev-parse' && args[1] === '--short') {
          return { stdout: 'abc', stderr: '' };
        }
        if (args[0] === 'status') {
          return { stdout: ' M modified.ts\n', stderr: '' };
        }
        return { stdout: '', stderr: '' };
      },
    });
    expect(
      edgeAssess.currentProjectState.notes.some((n) =>
        n.includes('uncommitted changes'),
      ),
    ).toBe(true);
    expect(
      edgeAssess.pendingWork.some((p) => p.text.includes('Latest goal step')),
    ).toBe(true);
    expect(edgeAssess.risks.some((r) => r.text.includes('bare_tool'))).toBe(
      true,
    );
    expect(
      edgeAssess.executionHistory.some((e) => e.summary.includes('args_only(')),
    ).toBe(true);
    expect(
      edgeAssess.executionHistory.some((e) => e.summary === 'bare_tool'),
    ).toBe(true);

    // Swallow workspace discovery error branch
    const wsDiscSpy = vi
      .spyOn(EngineeringWorkspaceManager.prototype, 'discoverDocuments')
      .mockRejectedValueOnce(new Error('corrupt workspace'));
    const wsErrAssess = await buildContinuationAssessment(edgeTranscript, {
      projectDirectory: assessRepo,
      storage: assessStorage,
      readOnlyGitRunner: async () => {
        throw new Error('no git');
      },
    });
    expect(wsErrAssess.currentProjectState.workspaceDocsConsulted).toEqual([]);
    wsDiscSpy.mockRestore();

    // Inaccessible directory (0o000 on Linux non-root)
    const lockedDir = path.join(tempRoot, 'locked-dir');
    fs.mkdirSync(lockedDir, { recursive: true });
    fs.chmodSync(lockedDir, 0o000);
    try {
      const uid = process.getuid?.();
      // chmod 0o000 only denies the owner on POSIX; Windows owners retain access.
      if (uid !== 0 && process.platform !== 'win32') {
        const lockedAssess = await buildContinuationAssessment(edgeTranscript, {
          projectDirectory: lockedDir,
        });
        expect(lockedAssess.currentProjectState.directoryAccessible).toBe(
          false,
        );
        await expect(
          importOpenCodeSession(edgeTranscript, {
            targetProjectDirectory: lockedDir,
            registryDir: path.join(tempRoot, 'reg-locked'),
          }),
        ).rejects.toMatchObject({ code: 'PROJECT_DIRECTORY_INACCESSIBLE' });
      }
    } finally {
      fs.chmodSync(lockedDir, 0o755);
    }

    // sessionImporter.ts: shell record conversion, createStorage omitted, historyEvents + memoryScratchpad preservation on refresh, writeJsonlAtomically failure, filename collision
    const richNative = convertOpenCodeTranscriptToNativeMessages(
      richTranscript,
      '2026-12-08T10:00:00.000Z',
    );
    expect(
      richNative.some((m) =>
        String(m.content).includes('[Historical OpenCode shell] echo hello'),
      ),
    ).toBe(true);

    const impProj = path.join(tempRoot, 'imp-default-storage');
    fs.mkdirSync(impProj, { recursive: true });
    const tmpChatsParent = path.join(tempRoot, 'def-tmp-root');
    const storageTmpSpy = vi
      .spyOn(Storage.prototype, 'getProjectTempDir')
      .mockReturnValue(tmpChatsParent);

    const impRegDir = path.join(tempRoot, 'imp-reg-edge');
    const fixedId = 'sameid01-0000-0000-0000-000000000001';
    const firstImp = await importOpenCodeSession(richTranscript, {
      targetProjectDirectory: impProj,
      registryDir: impRegDir,
      generateSessionId: () => fixedId,
    });
    expect(firstImp.action).toBe('created');

    // Inject historyEvents + memoryScratchpad into native file then refresh before M31A continuation
    const origRaw = fs.readFileSync(
      firstImp.resumedSessionData.filePath,
      'utf8',
    );
    fs.writeFileSync(
      firstImp.resumedSessionData.filePath,
      `${origRaw}${JSON.stringify({
        $historyEvent: {
          version: 2,
          id: 'ev_1',
          type: 'session.metadata.updated',
          conversationId: firstImp.resumedSessionData.conversation.sessionId,
          branchId: 'main',
          timestamp: '2026-12-08T10:00:00.000Z',
        },
      })}\n${JSON.stringify({ $set: { memoryScratchpad: 'notes' } })}\n`,
      'utf8',
    );
    const trimmedTurns = buildActiveContinuationHistory(
      {
        sessionId: 's_trim',
        projectHash: 'h',
        startTime: '2026-12-08T00:00:00.000Z',
        lastUpdated: '2026-12-08T00:00:00.000Z',
        messages: [
          {
            id: 'oc-m1',
            type: 'm31a',
            timestamp: '2026-12-08T00:00:01Z',
            content: [{ text: 'M'.repeat(80) }],
          },
          {
            id: 'oc-u1',
            type: 'user',
            timestamp: '2026-12-08T00:00:00Z',
            content: [
              { text: 'U'.repeat(60) },
              { other: 1 } as unknown as { text: string },
            ],
          },
          {
            id: 'oc-m2',
            type: 'm31a',
            timestamp: '2026-12-08T00:00:02Z',
            content: [{ text: 'N'.repeat(40) }],
          },
        ],
      },
      undefined,
      130,
    );
    expect(
      trimmedTurns.some((t) =>
        Boolean(
          t.content.parts?.some(
            (p) =>
              'text' in p && p.text?.includes('exceeded active context budget'),
          ),
        ),
      ),
    ).toBe(true);
    const updatedRich = {
      ...richTranscript,
      sourceFingerprint: `${richTranscript.sourceFingerprint}-v2`,
    };
    const refreshedImp = await importOpenCodeSession(updatedRich, {
      targetProjectDirectory: impProj,
      registryDir: impRegDir,
    });
    expect(refreshedImp.action).toBe('refreshed');
    const refreshedText = fs.readFileSync(
      refreshedImp.resumedSessionData.filePath,
      'utf8',
    );
    expect(refreshedText).toContain('$historyEvent');
    expect(refreshedText).toContain('memoryScratchpad');

    // Filename collision on branched import
    const regObj = new ExternalImportRegistry(impRegDir);
    await regObj.markContinued('opencode', 'opencode-local', 'ses_rich');
    const branchedImp = await importOpenCodeSession(
      {
        ...updatedRich,
        sourceFingerprint: `${richTranscript.sourceFingerprint}-v3`,
      },
      {
        targetProjectDirectory: impProj,
        registryDir: impRegDir,
        generateSessionId: () => fixedId,
      },
    );
    expect(branchedImp.action).toBe('branched_new_import');
    expect(branchedImp.resumedSessionData.filePath).toContain('-1-');

    // writeConversationAtomically failure inside refresh catch -> SESSION_INIT_FAILED
    const chatsDirPath = path.join(tmpChatsParent, 'chats');
    fs.chmodSync(chatsDirPath, 0o555);
    try {
      // Directory mode bits do not deny the owner on Windows.
      if (process.getuid?.() !== 0 && process.platform !== 'win32') {
        await expect(
          importOpenCodeSession(
            {
              ...updatedRich,
              sourceFingerprint: `${richTranscript.sourceFingerprint}-v4`,
            },
            {
              targetProjectDirectory: impProj,
              registryDir: impRegDir,
            },
          ),
        ).rejects.toMatchObject({ code: 'SESSION_INIT_FAILED' });
      }
    } finally {
      fs.chmodSync(chatsDirPath, 0o755);
    }
    storageTmpSpy.mockRestore();

    // Registry saveIndex error & non-Error throw in buildAssessmentFn
    const badRegFile = path.join(tempRoot, 'bad-reg-file');
    fs.writeFileSync(badRegFile, 'x', 'utf8');
    await expect(
      new ExternalImportRegistry(badRegFile).upsert({
        version: 1,
        provider: 'opencode',
        sourceInstance: 'opencode-local',
        externalSessionId: 's_x',
        nativeSessionId: 'n_x',
        nativeFilePath: '/tmp/n_x.jsonl',
        projectDirectory: impProj,
        sourceFingerprint: 'fp',
        importedAt: '2026-12-08T00:00:00Z',
        updatedAt: '2026-12-08T00:00:00Z',
        continuedInM31a: false,
      }),
    ).rejects.toThrow();

    const nonErrAss = await importOpenCodeSession(
      normalizeOpenCodeTranscript(
        {
          id: 'ses_non_err_ass',
          title: 'NonErr',
          time: { created: 1, updated: 2 },
        },
        [],
        { sourceInstance: 'opencode-local', discoveryScope: 'global' },
      ),
      {
        targetProjectDirectory: impProj,
        registryDir: impRegDir,
        createStorage: (d) => {
          const s = new Storage(d);
          s.getProjectTempDir = () => tmpChatsParent;
          return s;
        },
        buildAssessmentFn: vi
          .fn()
          .mockRejectedValueOnce('string-assessment-failure'),
      },
    );
    expect(nonErrAss.readyForContinuation).toBe(false);
    expect(nonErrAss.assessmentError).toBe(
      'Failed to generate continuation assessment.',
    );
  });
});
