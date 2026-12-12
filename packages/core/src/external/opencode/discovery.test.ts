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
  defaultCommandRunner,
  detectOpenCodeInstallation,
  parseOpenCodeVersionOutput,
  resolveOpenCodeExecutable,
} from './executable.js';
import { OpenCodeDiscoveryService } from './discovery.js';

describe('OpenCode executable & version detection', () => {
  it('resolves Linux executable via PATH and standard locations', () => {
    const pathRes = resolveOpenCodeExecutable(undefined, {
      platform: 'linux',
      env: { PATH: '/usr/local/bin:/usr/bin' },
      homeDir: '/home/dev',
      pathExists: (p) => p === '/usr/bin/opencode',
      isExecutable: (p) => p === '/usr/bin/opencode',
    });
    expect(pathRes).toEqual({
      executablePath: '/usr/bin/opencode',
      source: 'path',
    });

    const stdRes = resolveOpenCodeExecutable(undefined, {
      platform: 'linux',
      env: { PATH: '' },
      homeDir: '/home/dev',
      pathExists: (p) => p === '/home/dev/.opencode/bin/opencode',
      isExecutable: (p) => p === '/home/dev/.opencode/bin/opencode',
    });
    expect(stdRes).toEqual({
      executablePath: '/home/dev/.opencode/bin/opencode',
      source: 'standard_location',
    });
  });

  it('resolves macOS executable in Homebrew and Application bundles', () => {
    const brewRes = resolveOpenCodeExecutable(undefined, {
      platform: 'darwin',
      env: { PATH: '/usr/bin' },
      homeDir: '/Users/dev',
      pathExists: (p) => p === '/opt/homebrew/bin/opencode',
      isExecutable: (p) => p === '/opt/homebrew/bin/opencode',
    });
    expect(brewRes).toEqual({
      executablePath: '/opt/homebrew/bin/opencode',
      source: 'standard_location',
    });

    const appRes = resolveOpenCodeExecutable(undefined, {
      platform: 'darwin',
      env: { PATH: '' },
      homeDir: '/Users/dev',
      pathExists: (p) =>
        p === '/Applications/OpenCode.app/Contents/MacOS/opencode',
      isExecutable: (p) =>
        p === '/Applications/OpenCode.app/Contents/MacOS/opencode',
    });
    expect(appRes).toEqual({
      executablePath: '/Applications/OpenCode.app/Contents/MacOS/opencode',
      source: 'standard_location',
    });
  });

  it('resolves Windows executable via PATHEXT and LocalAppData', () => {
    const pathRes = resolveOpenCodeExecutable(undefined, {
      platform: 'win32',
      env: {
        Path: 'C:\\Tools;C:\\Users\\dev\\AppData\\Local\\OpenCode',
        PATHEXT: '.EXE;.CMD',
      },
      homeDir: 'C:\\Users\\dev',
      pathExists: (p) =>
        p === 'C:\\Users\\dev\\AppData\\Local\\OpenCode\\opencode.exe',
      isExecutable: () => true,
    });
    expect(pathRes).toEqual({
      executablePath: 'C:\\Users\\dev\\AppData\\Local\\OpenCode\\opencode.exe',
      source: 'path',
    });

    const stdRes = resolveOpenCodeExecutable(undefined, {
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local', PATH: '' },
      homeDir: 'C:\\Users\\dev',
      pathExists: (p) =>
        p === 'C:\\Users\\dev\\AppData\\Local\\OpenCode\\opencode.exe',
      isExecutable: () => true,
    });
    expect(stdRes).toEqual({
      executablePath: 'C:\\Users\\dev\\AppData\\Local\\OpenCode\\opencode.exe',
      source: 'standard_location',
    });
  });

  it('supports custom executable paths and reports invalid ones', () => {
    const valid = resolveOpenCodeExecutable('/opt/custom/opencode', {
      platform: 'linux',
      pathExists: (p) => p === '/opt/custom/opencode',
      isExecutable: (p) => p === '/opt/custom/opencode',
    });
    expect(valid).toEqual({
      executablePath: '/opt/custom/opencode',
      source: 'custom',
    });

    const missing = resolveOpenCodeExecutable('/missing/opencode', {
      platform: 'linux',
      pathExists: () => false,
      isExecutable: () => false,
    });
    expect(missing.executablePath).toBeUndefined();
    expect(missing.source).toBe('unavailable');
    expect(missing.error).toContain('does not exist');
  });

  it('detects version via --version and handles unavailable OpenCode gracefully', async () => {
    expect(parseOpenCodeVersionOutput('opencode v2.4.6\n')).toBe('2.4.6');

    const detected = await detectOpenCodeInstallation(undefined, {
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      pathExists: (p) => p === '/usr/bin/opencode',
      isExecutable: () => true,
      runCommand: async () => ({ stdout: 'opencode v2.4.6\n', stderr: '' }),
    });
    expect(detected).toEqual({
      available: true,
      executablePath: '/usr/bin/opencode',
      version: '2.4.6',
      source: 'path',
    });

    const unavailable = await detectOpenCodeInstallation(undefined, {
      platform: 'linux',
      env: { PATH: '' },
      homeDir: '/nonexistent',
      pathExists: () => false,
      isExecutable: () => false,
    });
    expect(unavailable.available).toBe(false);
    expect(unavailable.source).toBe('unavailable');
  });

  it.skipIf(process.platform !== 'win32')(
    'executes real .cmd shims and native .exe files without shell injection',
    async () => {
      const tempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'm31a-opencode shim-'),
      );
      try {
        const customShim = path.join(tempDir, 'opencode custom.cmd');
        const binDir = path.join(tempDir, 'bin with spaces');
        const pathShim = path.join(binDir, 'opencode.cmd');
        const injectedFile = path.join(tempDir, 'injected.txt');
        fs.mkdirSync(binDir, { recursive: true });
        fs.writeFileSync(
          customShim,
          '@echo off\r\necho OpenCode v2.4.6\r\nexit /b 0\r\n',
          'utf8',
        );
        fs.writeFileSync(
          pathShim,
          '@echo off\r\necho OpenCode v2.4.7\r\nexit /b 0\r\n',
          'utf8',
        );

        const custom = await detectOpenCodeInstallation(customShim);
        expect(custom.available).toBe(true);
        expect(custom.version).toBe('2.4.6');

        const env = {
          ...process.env,
          PATH: `${binDir};${process.env['PATH'] ?? ''}`,
          PATHEXT: '.CMD;.EXE;.BAT;.COM',
        };
        expect(
          resolveOpenCodeExecutable(undefined, {
            platform: 'win32',
            env,
            homeDir: tempDir,
          }),
        ).toEqual({ executablePath: pathShim, source: 'path' });

        const fromPath = await detectOpenCodeInstallation(undefined, {
          platform: 'win32',
          env,
          homeDir: tempDir,
        });
        expect(fromPath.available).toBe(true);
        expect(fromPath.version).toBe('2.4.7');

        // Shell metacharacters must remain argv data, not become commands.
        await defaultCommandRunner(
          customShim,
          ['--version', `& type nul > "${injectedFile}"`],
          { timeoutMs: 5000 },
        );
        expect(fs.existsSync(injectedFile)).toBe(false);

        // A native executable continues to launch directly.
        const native = await detectOpenCodeInstallation(process.execPath);
        expect(native.available).toBe(true);
        expect(native.version).toBeTruthy();
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );
});

describe('OpenCodeDiscoveryService'
});

describe('OpenCodeDiscoveryService', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-oc-disc-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('discovers multi-project sessions across paginated HTTP GET /api/session responses and deduplicates', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cursor=page2')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'ses_child_1',
                parentID: 'ses_proj_a',
                projectID: 'proj_b',
                title: 'Child debugging session',
                time: { created: 1796750000000, updated: 1796751000000 },
                location: { directory: '/workspace/project-b' },
                outcome: 'failed',
              },
              // Duplicate of ses_proj_a with older timestamp (should keep newer)
              {
                id: 'ses_proj_a',
                projectID: 'proj_a',
                title: 'Older duplicate',
                time: { created: 1796740000000, updated: 1796745000000 },
                location: { directory: '/workspace/project-a' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'ses_proj_a',
              projectID: 'proj_a',
              title: 'Refactor auth module',
              time: {
                created: 1796740000000,
                updated: 1796760000000,
                busy: 1796760000000,
                idle: 1796759000000,
              },
              location: { directory: '/workspace/project-a' },
            },
          ],
          cursor: { next: 'page2' },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const service = new OpenCodeDiscoveryService({
      config: { enabled: true, serverUrl: 'http://127.0.0.1:49999' },
      cacheDir: tempDir,
      cwd: '/workspace/project-a',
      fetchFn: fetchMock,
      lookupEnv: {
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        pathExists: (p) => p === '/usr/bin/opencode',
        isExecutable: () => true,
        runCommand: async (_cmd, args) => {
          if (args[0] === '--version') {
            return { stdout: 'opencode v2.4.6', stderr: '' };
          }
          return { stdout: '', stderr: '' };
        },
      },
    });

    const snapshot = await service.discoverSessions({ force: true });
    expect(snapshot.state).toBe('ready');
    expect(snapshot.discoveryScope).toBe('global');
    expect(snapshot.version).toBe('2.4.6');
    expect(snapshot.sessions).toHaveLength(2);
    expect(snapshot.sessions[0].externalSessionId).toBe('ses_proj_a');
    expect(snapshot.sessions[0].isActive).toBe(true);
    expect(snapshot.sessions[0].title).toBe('Refactor auth module');
    expect(snapshot.sessions[1].externalSessionId).toBe('ses_child_1');
    expect(snapshot.sessions[1].parentSessionId).toBe('ses_proj_a');
    expect(snapshot.sessions[1].hasInterruptedTurn).toBe(true);
    expect(snapshot.sessions[1].projectDirectory).toBe('/workspace/project-b');

    // Verify metadata was cached to disk and reloads cleanly
    const service2 = new OpenCodeDiscoveryService({
      cacheDir: tempDir,
    });
    const cached = await service2.loadCachedMetadata();
    expect(cached.sessions).toHaveLength(2);
  });

  it('falls back to project-scoped `opencode session list` when server/API is unavailable and marks scope as project', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;

    const service = new OpenCodeDiscoveryService({
      config: { enabled: true, serverUrl: 'http://127.0.0.1:49998' },
      cacheDir: tempDir,
      cwd: '/workspace/only-this-project',
      fetchFn: fetchMock,
      lookupEnv: {
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        pathExists: (p) => p === '/usr/bin/opencode',
        isExecutable: () => true,
        runCommand: async (_cmd, args) => {
          if (args[0] === '--version') {
            return { stdout: 'opencode v1.9.0', stderr: '' };
          }
          if (args[0] === 'api') {
            throw new Error('unknown command "api"');
          }
          if (
            args[0] === 'session' &&
            args[1] === 'list' &&
            args.includes('--format') &&
            args.includes('json')
          ) {
            return {
              stdout: JSON.stringify([
                {
                  id: 'ses_cli_only',
                  title: 'Project CLI session',
                  created: 1796700000000,
                  updated: 1796701000000,
                  directory: '/workspace/only-this-project',
                },
              ]),
              stderr: '',
            };
          }
          return { stdout: '', stderr: '' };
        },
      },
    });

    const snapshot = await service.discoverSessions({ force: true });
    expect(snapshot.state).toBe('ready');
    expect(snapshot.discoveryScope).toBe('project');
    expect(snapshot.error).toContain('project-scoped');
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.sessions[0].externalSessionId).toBe('ses_cli_only');
  });

  it('records inbox state explicitly: verified-empty, unavailable (never empty), and unsupported', async () => {
    const makeService = (inboxStatus: number, inboxBody: string) => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/inbox')) {
          return new Response(inboxBody, { status: inboxStatus });
        }
        if (url.includes('/message')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'm1',
                  type: 'user',
                  time: { created: 1796750001000 },
                  text: 'hello',
                },
              ],
              cursor: { next: null },
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/session/ses_inbox')) {
          return new Response(
            JSON.stringify({
              data: {
                id: 'ses_inbox',
                title: 'Inbox test',
                time: { created: 1796750000000, updated: 1796750001000 },
                location: { directory: tempDir },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }) as unknown as typeof fetch;
      return new OpenCodeDiscoveryService({
        config: { enabled: true, serverUrl: 'http://127.0.0.1:49997' },
        cacheDir: tempDir,
        fetchFn: fetchMock,
      });
    };

    const emptySvc = makeService(200, JSON.stringify({ data: [] }));
    const emptyTranscript =
      await emptySvc.fetchNormalizedTranscript('ses_inbox');
    expect(emptyTranscript.inboxState).toBe('empty');
    expect(emptyTranscript.transcriptCompleteness).toBe('complete');
    expect(emptyTranscript.pendingInboxItems).toEqual([]);

    const failSvc = makeService(500, 'boom');
    const failTranscript = await failSvc.fetchNormalizedTranscript('ses_inbox');
    expect(failTranscript.inboxState).toBe('unavailable');
    expect(failTranscript.inboxError).toBeTruthy();
    expect(failTranscript.pendingInboxItems).toEqual([]);
    expect(failTranscript.warnings.some((w) => w.includes('inbox'))).toBe(true);

    const notFoundSvc = makeService(404, 'not found');
    const notFoundTranscript =
      await notFoundSvc.fetchNormalizedTranscript('ses_inbox');
    expect(notFoundTranscript.inboxState).toBe('unsupported');
  });

  it('reports unavailable cleanly when OpenCode is not installed', async () => {
    const service = new OpenCodeDiscoveryService({
      config: { enabled: true },
      cacheDir: tempDir,
      lookupEnv: {
        platform: 'linux',
        env: { PATH: '' },
        homeDir: '/nonexistent',
        pathExists: () => false,
        isExecutable: () => false,
      },
    });

    const snapshot = await service.discoverSessions({ force: true });
    expect(snapshot.state).toBe('unavailable');
    expect(snapshot.installed).toBe(false);
    expect(snapshot.apiAccessible).toBe(false);
    expect(snapshot.sessions).toEqual([]);
  });
});
