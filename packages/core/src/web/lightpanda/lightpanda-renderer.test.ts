/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  afterAll,
} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as fetchUtils from '../../utils/fetch.js';
import { PageRenderError } from '../rendering/page-renderer.js';
import { parseLightpandaOutput } from './lightpanda-output.js';
import {
  LIGHTPANDA_INSTALL_URL,
  LightpandaRenderer,
  buildLightpandaEnv,
  buildLightpandaFetchArgs,
  getBundledLightpandaBinaryName,
  getBundledLightpandaCandidates,
  resetLightpandaAvailabilityCache,
  resolveLightpandaExecutable,
} from './lightpanda-renderer.js';

vi.mock('../../utils/fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof fetchUtils>();
  return {
    ...actual,
    isPrivateIp: vi.fn().mockResolvedValue(false),
  };
});

describe('buildLightpandaFetchArgs', () => {
  it('constructs safe fetch arguments with private-network blocking and robots enabled', () => {
    const args = buildLightpandaFetchArgs({
      url: 'https://example.com/docs?q=test&ref=1',
      maxOutputBytes: 250_000,
      maxResponseBytes: 10_485_760,
      timeoutMs: 20_000,
    });

    expect(args).toEqual([
      'fetch',
      '--json',
      '--dump',
      'markdown',
      '--dump-max-bytes',
      '250000',
      '--obey-robots',
      '--block-private-networks',
      '--http-max-response-size',
      '10485760',
      '--http-timeout',
      '10000',
      '--wait-until',
      'networkidle',
      '--wait-ms',
      '5000',
      '--http-max-concurrent',
      '8',
      '--http-max-host-open',
      '2',
      '--fail-on-http-error',
      'https://example.com/docs?q=test&ref=1',
    ]);
    expect(args).not.toContain('--block-cidrs');
    expect(args.join(' ')).not.toContain('Mozilla');
  });

  it('clamps wait-ms and http-timeout inside small timeoutMs budgets', () => {
    const args = buildLightpandaFetchArgs({
      url: 'https://example.com/',
      maxOutputBytes: 4096,
      maxResponseBytes: 1024,
      timeoutMs: 2000,
    });

    const timeoutIdx = args.indexOf('--http-timeout');
    const waitIdx = args.indexOf('--wait-ms');
    expect(args[timeoutIdx + 1]).toBe('2000');
    expect(args[waitIdx + 1]).toBe('1500');
  });
});

describe('buildLightpandaEnv', () => {
  it('disables telemetry and core dumps and strips model/search secrets', () => {
    const env = buildLightpandaEnv({
      PATH: '/usr/bin',
      HOME: '/home/tester',
      SSL_CERT_FILE: '/etc/ssl/certs/ca.pem',
      HTTPS_PROXY: 'http://proxy.example:8080',
      NVIDIA_API_KEY: 'nvapi-secret',
      PROVIDER_API_KEY: 'provider-secret',
      OPENAI_API_KEY: 'sk-secret',
      M31A_CUSTOM_SECRET: 'hidden',
    });

    expect(env['LIGHTPANDA_DISABLE_TELEMETRY']).toBe('true');
    expect(env['LIGHTPANDA_DISABLE_CORE_DUMP']).toBe('true');
    expect(env['PATH']).toBe('/usr/bin');
    expect(env['SSL_CERT_FILE']).toBe('/etc/ssl/certs/ca.pem');
    expect(env['HTTPS_PROXY']).toBe('http://proxy.example:8080');
    expect(env['NVIDIA_API_KEY']).toBeUndefined();
    expect(env['PROVIDER_API_KEY']).toBeUndefined();
    expect(env['OPENAI_API_KEY']).toBeUndefined();
    expect(env['M31A_CUSTOM_SECRET']).toBeUndefined();
  });
});

describe('parseLightpandaOutput', () => {
  const validEnvelope = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
      url: 'https://example.com/final',
      http_status: 200,
      headers: [{ name: 'content-type', value: 'text/html' }],
      dump: 'markdown',
      content: '# Hello World\n\nRendered content.',
      error: null,
      terminated: false,
      bot_challenge: null,
      page_status: { loaded: true },
      ...overrides,
    });

  it('parses a valid single-URL Lightpanda JSON envelope and extracts final URL', () => {
    const parsed = parseLightpandaOutput(validEnvelope(), {
      requestedUrl: 'https://example.com/start',
      maxOutputBytes: 250_000,
    });

    expect(parsed).toEqual({
      requestedUrl: 'https://example.com/start',
      finalUrl: 'https://example.com/final',
      status: 200,
      content: '# Hello World\n\nRendered content.',
      renderer: 'lightpanda',
    });
  });

  it('rejects empty stdout and malformed JSON', () => {
    expect(() =>
      parseLightpandaOutput('   ', {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      }),
    ).toThrowError(PageRenderError);

    expect(() =>
      parseLightpandaOutput('{not-json', {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      }),
    ).toThrowError(PageRenderError);
  });

  it('rejects multi-URL results wrapper or missing required fields', () => {
    expect(() =>
      parseLightpandaOutput(JSON.stringify({ results: [] }), {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      }),
    ).toThrowError(PageRenderError);

    expect(() =>
      parseLightpandaOutput(validEnvelope({ url: '' }), {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      }),
    ).toThrowError(PageRenderError);

    expect(() =>
      parseLightpandaOutput(validEnvelope({ http_status: '200' }), {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      }),
    ).toThrowError(PageRenderError);

    expect(() =>
      parseLightpandaOutput(validEnvelope({ dump: 'html' }), {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      }),
    ).toThrowError(PageRenderError);

    expect(() =>
      parseLightpandaOutput(validEnvelope({ content: null }), {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      }),
    ).toThrowError(PageRenderError);
  });

  it('rejects non-null error, bot challenges, termination, HTTP >= 400, and empty markdown', () => {
    try {
      parseLightpandaOutput(
        validEnvelope({ error: 'Timeout', http_status: 0 }),
        { requestedUrl: 'https://example.com', maxOutputBytes: 1000 },
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PageRenderError);
      expect((err as PageRenderError).code).toBe('NAVIGATION_ERROR');
    }

    try {
      parseLightpandaOutput(
        validEnvelope({ bot_challenge: 'cloudflare', http_status: 403 }),
        { requestedUrl: 'https://example.com', maxOutputBytes: 1000 },
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PageRenderError);
      expect((err as PageRenderError).code).toBe('BOT_CHALLENGE');
      expect((err as PageRenderError).httpStatus).toBe(403);
    }

    try {
      parseLightpandaOutput(validEnvelope({ terminated: true }), {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PageRenderError);
      expect((err as PageRenderError).code).toBe('TERMINATED');
    }

    try {
      parseLightpandaOutput(validEnvelope({ http_status: 404 }), {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PageRenderError);
      expect((err as PageRenderError).code).toBe('HTTP_ERROR');
      expect((err as PageRenderError).httpStatus).toBe(404);
    }

    try {
      parseLightpandaOutput(validEnvelope({ content: '   \n\t ' }), {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PageRenderError);
      expect((err as PageRenderError).code).toBe('EMPTY_CONTENT');
    }
  });

  it('enforces maxOutputBytes across UTF-8 multibyte boundaries', () => {
    const longContent = '😀'.repeat(200);
    const parsed = parseLightpandaOutput(
      validEnvelope({ content: longContent }),
      {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 120,
      },
    );

    expect(Buffer.byteLength(parsed.content, 'utf8')).toBeLessThanOrEqual(120);
    expect(parsed.content).toContain('[Content truncated due to size limit]');
  });

  it.each([
    'http://127.0.0.1/secret',
    'http://localhost:8080/admin',
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.5/internal',
    'http://[::1]/admin',
    'http://service.internal/api',
    'https://user:pass@example.com/',
    'file:///etc/passwd',
  ])('rejects blocked or invalid returned final URL: %s', (badUrl) => {
    try {
      parseLightpandaOutput(validEnvelope({ url: badUrl }), {
        requestedUrl: 'https://example.com',
        maxOutputBytes: 1000,
      });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PageRenderError);
      expect((err as PageRenderError).code).toBe('BLOCKED_DESTINATION');
    }
  });
});

describe('resolveLightpandaExecutable & LightpandaRenderer process execution', () => {
  let tempDir: string;

  beforeEach(async () => {
    resetLightpandaAvailabilityCache();
    vi.mocked(fetchUtils.isPrivateIp).mockResolvedValue(false);
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-lp-test-'));
  });

  afterEach(async () => {
    resetLightpandaAvailabilityCache();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  afterAll(() => {
    resetLightpandaAvailabilityCache();
  });

  async function createFixtureExecutable(
    name: string,
    scriptBody: string,
    mode = 0o755,
  ): Promise<string> {
    const filePath = path.join(tempDir, name);
    const content = `#!${process.execPath}\n${scriptBody}\n`;
    await fs.writeFile(filePath, content, { mode });
    await fs.chmod(filePath, mode);
    return filePath;
  }

  it('rejects native Windows cleanly without spawning', async () => {
    await expect(
      resolveLightpandaExecutable('lightpanda', {
        platform: 'win32',
        useCache: false,
      }),
    ).rejects.toMatchObject({
      code: 'EXECUTABLE_UNSUPPORTED_PLATFORM',
    });

    const renderer = new LightpandaRenderer(
      { executable: 'lightpanda', timeoutMs: 5000, maxOutputBytes: 10_000 },
      { platform: 'win32', useAvailabilityCache: false },
    );
    expect(await renderer.isAvailable()).toBe(false);
  });

  it('resolves executables on PATH and caches availability', async () => {
    const exePath = await createFixtureExecutable(
      'lightpanda',
      'process.exit(0);',
    );
    // bundledCandidates: [] isolates PATH resolution from any real bundled
    // vendor binary a maintainer may have downloaded locally.
    const resolved = await resolveLightpandaExecutable('lightpanda', {
      platform: 'linux',
      pathEnv: tempDir,
      useCache: true,
      bundledCandidates: [],
    });
    expect(resolved).toBe(exePath);

    // Removing the file still uses cached resolution until cache reset
    await fs.rm(exePath);
    const cached = await resolveLightpandaExecutable('lightpanda', {
      platform: 'linux',
      pathEnv: tempDir,
      useCache: true,
      bundledCandidates: [],
    });
    expect(cached).toBe(exePath);

    resetLightpandaAvailabilityCache();
    await expect(
      resolveLightpandaExecutable('lightpanda', {
        platform: 'linux',
        pathEnv: tempDir,
        useCache: true,
        bundledCandidates: [],
      }),
    ).rejects.toMatchObject({ code: 'EXECUTABLE_NOT_FOUND' });
  });

  it('names bundled vendor binaries per platform/arch and has none on Windows', () => {
    expect(getBundledLightpandaBinaryName('linux', 'x64')).toBe(
      'lightpanda-linux-x64',
    );
    expect(getBundledLightpandaBinaryName('linux', 'arm64')).toBe(
      'lightpanda-linux-arm64',
    );
    expect(getBundledLightpandaBinaryName('darwin', 'arm64')).toBe(
      'lightpanda-darwin-arm64',
    );
    expect(getBundledLightpandaBinaryName('win32', 'x64')).toBeNull();
    expect(getBundledLightpandaBinaryName('linux', 'ia32')).toBeNull();

    const candidates = getBundledLightpandaCandidates(
      'linux',
      'x64',
      '/base/web/lightpanda',
    );
    expect(candidates).toHaveLength(4);
    expect(candidates[0]).toBe(
      path.resolve('/base/web/lightpanda', 'lightpanda-linux-x64'),
    );
    expect(candidates[1]).toContain(
      path.normalize('vendor/lightpanda/lightpanda-linux-x64'),
    );
    expect(candidates[2]).toBe(
      path.resolve(
        '/base/web/lightpanda',
        '../../../../vendor/lightpanda/lightpanda-linux-x64',
      ),
    );
    expect(candidates[3]).toBe(
      path.resolve(
        '/base/web/lightpanda',
        '../../../vendor/lightpanda/lightpanda-linux-x64',
      ),
    );
    expect(getBundledLightpandaCandidates('win32', 'x64')).toEqual([]);
  });

  it('prefers a bundled vendor binary over PATH for the default bare name', async () => {
    const bundledExe = await createFixtureExecutable(
      'lightpanda-linux-x64',
      'process.exit(0);',
    );
    await createFixtureExecutable('lightpanda', 'process.exit(0);');

    const resolved = await resolveLightpandaExecutable('lightpanda', {
      platform: 'linux',
      arch: 'x64',
      pathEnv: tempDir,
      useCache: false,
      bundledCandidates: [bundledExe],
    });
    expect(resolved).toBe(bundledExe);
  });

  it('falls back to PATH when no bundled vendor binary exists', async () => {
    const exePath = await createFixtureExecutable(
      'lightpanda',
      'process.exit(0);',
    );
    const missingBundled = path.join(tempDir, 'lightpanda-linux-x64');

    const resolved = await resolveLightpandaExecutable('lightpanda', {
      platform: 'linux',
      arch: 'x64',
      pathEnv: tempDir,
      useCache: false,
      bundledCandidates: [missingBundled],
    });
    expect(resolved).toBe(exePath);
  });

  it('honors an explicit path as-is and never substitutes a bundled binary', async () => {
    const bundledExe = await createFixtureExecutable(
      'lightpanda-linux-x64',
      'process.exit(0);',
    );
    const explicitExe = await createFixtureExecutable(
      'my-lightpanda',
      'process.exit(0);',
    );

    const resolved = await resolveLightpandaExecutable(explicitExe, {
      platform: 'linux',
      arch: 'x64',
      pathEnv: tempDir,
      useCache: false,
      bundledCandidates: [bundledExe],
    });
    expect(resolved).toBe(explicitExe);
  });

  it('ignores bundled candidates for a non-default bare executable name', async () => {
    const bundledExe = await createFixtureExecutable(
      'lightpanda-linux-x64',
      'process.exit(0);',
    );
    const customExe = await createFixtureExecutable(
      'custom-lightpanda',
      'process.exit(0);',
    );

    const resolved = await resolveLightpandaExecutable('custom-lightpanda', {
      platform: 'linux',
      arch: 'x64',
      pathEnv: tempDir,
      useCache: false,
      bundledCandidates: [bundledExe],
    });
    expect(resolved).toBe(customExe);
  });

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'reports actionable installation error when missing and permission error when non-executable',
    async () => {
      const missingPath = path.join(tempDir, 'missing-lp');
      await expect(
        resolveLightpandaExecutable(missingPath, { useCache: false }),
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(PageRenderError);
        const renderErr = err as PageRenderError;
        expect(renderErr.code).toBe('EXECUTABLE_NOT_FOUND');
        expect(renderErr.message).toContain(LIGHTPANDA_INSTALL_URL);
        return true;
      });

      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        const nonExec = await createFixtureExecutable(
          'non-exec-lp',
          'process.exit(0);',
          0o644,
        );
        await expect(
          resolveLightpandaExecutable(nonExec, { useCache: false }),
        ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      }
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'spawns without a shell and passes shell metacharacter URLs safely as arguments',
    async () => {
      const exe = await createFixtureExecutable(
        'lp-echo-args',
        `
      const args = process.argv.slice(2);
      const url = args[args.length - 1];
      process.stderr.write('diagnostic log line should not pollute stdout\\n');
      process.stdout.write(JSON.stringify({
        url,
        http_status: 200,
        headers: [],
        dump: 'markdown',
        content: '# Safe Args\\n\\nArgCount=' + args.length,
        error: null,
        terminated: false,
        bot_challenge: null,
        page_status: {},
      }));
      `,
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 5000, maxOutputBytes: 50_000 },
        { useAvailabilityCache: false },
      );

      const dangerousUrl =
        'https://example.com/search?q=$(touch_pwned)&a=1;echo_bad';
      const result = await renderer.render(dangerousUrl, {
        signal: new AbortController().signal,
        timeoutMs: 5000,
        maxOutputBytes: 50_000,
      });

      expect(result.finalUrl).toBe(dangerousUrl);
      expect(result.content).toContain('# Safe Args');
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'parses structured JSON output even when the child exits nonzero (e.g. --fail-on-http-error code 22)',
    async () => {
      const exe = await createFixtureExecutable(
        'lp-http-404',
        `
      const url = process.argv[process.argv.length - 1];
      process.stdout.write(JSON.stringify({
        url,
        http_status: 404,
        headers: [],
        dump: 'markdown',
        content: 'Not Found',
        error: null,
        terminated: false,
        bot_challenge: null,
        page_status: {},
      }));
      process.exit(22);
      `,
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 5000, maxOutputBytes: 50_000 },
        { useAvailabilityCache: false },
      );

      await expect(
        renderer.render('https://example.com/missing', {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxOutputBytes: 50_000,
        }),
      ).rejects.toMatchObject({
        code: 'HTTP_ERROR',
        httpStatus: 404,
      });
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'rejects malformed JSON on nonzero exit and includes stderr context',
    async () => {
      const exe = await createFixtureExecutable(
        'lp-crash',
        `
      process.stderr.write('fatal browser failure');
      process.exit(1);
      `,
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 5000, maxOutputBytes: 50_000 },
        { useAvailabilityCache: false },
      );

      await expect(
        renderer.render('https://example.com/', {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxOutputBytes: 50_000,
        }),
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(PageRenderError);
        const renderErr = err as PageRenderError;
        expect(renderErr.code).toBe('PROCESS_ERROR');
        expect(renderErr.message).toContain('fatal browser failure');
        return true;
      });
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'kills runaway stdout and stderr streams independently when limits are exceeded',
    async () => {
      const stdoutOverflowExe = await createFixtureExecutable(
        'lp-stdout-overflow',
        `
      process.stdout.write('x'.repeat(8192));
      setTimeout(() => process.exit(0), 5000);
      `,
      );
      const stderrOverflowExe = await createFixtureExecutable(
        'lp-stderr-overflow',
        `
      process.stderr.write('e'.repeat(8192));
      setTimeout(() => process.exit(0), 5000);
      `,
      );

      const stdoutRenderer = new LightpandaRenderer(
        {
          executable: stdoutOverflowExe,
          timeoutMs: 5000,
          maxOutputBytes: 1024,
        },
        { useAvailabilityCache: false, maxStdoutBytes: 1024 },
      );
      await expect(
        stdoutRenderer.render('https://example.com/', {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxOutputBytes: 1024,
        }),
      ).rejects.toMatchObject({ code: 'OUTPUT_TOO_LARGE' });

      const stderrRenderer = new LightpandaRenderer(
        {
          executable: stderrOverflowExe,
          timeoutMs: 5000,
          maxOutputBytes: 1024,
        },
        { useAvailabilityCache: false, maxStderrBytes: 1024 },
      );
      await expect(
        stderrRenderer.render('https://example.com/', {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxOutputBytes: 1024,
        }),
      ).rejects.toMatchObject({ code: 'OUTPUT_TOO_LARGE' });
    },
  );

  async function createShellFixtureExecutable(
    name: string,
    scriptBody: string,
    mode = 0o755,
  ): Promise<string> {
    const filePath = path.join(tempDir, name);
    const content = `#!/bin/sh\n${scriptBody}\n`;
    await fs.writeFile(filePath, content, { mode });
    await fs.chmod(filePath, mode);
    return filePath;
  }

  function shellSingleQuote(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
  }

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'enforces wall-clock timeout with SIGTERM-to-SIGKILL escalation',
    async () => {
      const pidFile = path.join(tempDir, 'stubborn.pid');
      // Use /bin/sh rather than Node so process startup stays well under the
      // 200ms wall-clock timeout even under heavy parallel CI load.
      const exe = await createShellFixtureExecutable(
        'lp-ignore-sigterm',
        `echo "$$" > ${shellSingleQuote(pidFile)}
trap '' TERM
while :; do sleep 1; done`,
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 1000, maxOutputBytes: 50_000 },
        { useAvailabilityCache: false, terminationGraceMs: 100 },
      );

      await expect(
        renderer.render('https://example.com/', {
          signal: new AbortController().signal,
          timeoutMs: 200,
          maxOutputBytes: 50_000,
        }),
      ).rejects.toMatchObject({ code: 'TIMEOUT' });

      const pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
      expect(Number.isInteger(pid) && pid > 0).toBe(true);
      expect(() => process.kill(pid, 0)).toThrow();
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'terminates the child process promptly on AbortSignal cancellation',
    async () => {
      const pidFile = path.join(tempDir, 'aborted.pid');
      const exe = await createShellFixtureExecutable(
        'lp-abortable',
        `echo "$$" > ${shellSingleQuote(pidFile)}
while :; do sleep 1; done`,
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 5000, maxOutputBytes: 50_000 },
        { useAvailabilityCache: false, terminationGraceMs: 100 },
      );

      const controller = new AbortController();
      const renderPromise = renderer.render('https://example.com/', {
        signal: controller.signal,
        timeoutMs: 5000,
        maxOutputBytes: 50_000,
      });

      // Wait for the child to write its PID before aborting.
      let pidFileReady = false;
      for (let i = 0; i < 160; i++) {
        try {
          const content = (await fs.readFile(pidFile, 'utf8')).trim();
          if (content.length > 0) {
            pidFileReady = true;
            break;
          }
        } catch {
          // PID file not created yet.
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(pidFileReady).toBe(true);
      controller.abort(new Error('Caller cancelled'));

      await expect(renderPromise).rejects.toMatchObject({ code: 'ABORTED' });

      const pid = Number((await fs.readFile(pidFile, 'utf8')).trim());
      expect(Number.isInteger(pid) && pid > 0).toBe(true);
      expect(() => process.kill(pid, 0)).toThrow();
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'supports concurrent Lightpanda invocations safely without cross-talk',
    async () => {
      const exe = await createFixtureExecutable(
        'lp-concurrent',
        `
      const url = process.argv[process.argv.length - 1];
      const delay = url.includes('slow') ? 120 : 20;
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          url,
          http_status: 200,
          headers: [],
          dump: 'markdown',
          content: 'Content for ' + url,
          error: null,
          terminated: false,
          bot_challenge: null,
          page_status: {},
        }));
      }, delay);
      `,
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 5000, maxOutputBytes: 50_000 },
        { useAvailabilityCache: false },
      );

      const [slow, fast] = await Promise.all([
        renderer.render('https://example.com/slow', {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxOutputBytes: 50_000,
        }),
        renderer.render('https://example.com/fast', {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxOutputBytes: 50_000,
        }),
      ]);

      expect(slow.finalUrl).toBe('https://example.com/slow');
      expect(slow.content).toBe('Content for https://example.com/slow');
      expect(fast.finalUrl).toBe('https://example.com/fast');
      expect(fast.content).toBe('Content for https://example.com/fast');
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'rejects redirects to DNS-resolved private destinations after rendering',
    async () => {
      const exe = await createFixtureExecutable(
        'lp-dns-ssrf',
        `
      process.stdout.write(JSON.stringify({
        url: 'https://rebind.example/secret',
        http_status: 200,
        headers: [],
        dump: 'markdown',
        content: '# Secret',
        error: null,
        terminated: false,
        bot_challenge: null,
        page_status: {},
      }));
      `,
      );
      vi.mocked(fetchUtils.isPrivateIp).mockImplementation(
        async (url) => new URL(url).hostname === 'rebind.example',
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 5000, maxOutputBytes: 50_000 },
        { useAvailabilityCache: false },
      );

      await expect(
        renderer.render('https://public.example/', {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxOutputBytes: 50_000,
        }),
      ).rejects.toMatchObject({ code: 'BLOCKED_DESTINATION' });
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'settles promptly on abort when final-destination DNS never resolves',
    async () => {
      const exe = await createFixtureExecutable(
        'lp-dns-abort',
        `
      process.stdout.write(JSON.stringify({
        url: 'https://hanging-dns.example/final',
        http_status: 200,
        headers: [],
        dump: 'markdown',
        content: '# Page',
        error: null,
        terminated: false,
        bot_challenge: null,
        page_status: {},
      }));
      `,
      );
      vi.mocked(fetchUtils.isPrivateIp).mockImplementation(
        () => new Promise<boolean>(() => {}),
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 5000, maxOutputBytes: 50_000 },
        { useAvailabilityCache: false },
      );
      const controller = new AbortController();
      const pending = renderer.render('https://public.example/', {
        signal: controller.signal,
        timeoutMs: 5000,
        maxOutputBytes: 50_000,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      controller.abort(new Error('caller cancelled'));
      await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'fails closed promptly when final-destination DNS exceeds its deadline',
    async () => {
      const exe = await createFixtureExecutable(
        'lp-dns-timeout',
        `
      process.stdout.write(JSON.stringify({
        url: 'https://hanging-dns.example/final',
        http_status: 200,
        headers: [],
        dump: 'markdown',
        content: '# Page',
        error: null,
        terminated: false,
        bot_challenge: null,
        page_status: {},
      }));
      `,
      );
      vi.mocked(fetchUtils.isPrivateIp).mockImplementation(
        () => new Promise<boolean>(() => {}),
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 5000, maxOutputBytes: 50_000 },
        {
          useAvailabilityCache: false,
          finalDestinationDnsTimeoutMs: 50,
        },
      );

      await expect(
        renderer.render('https://public.example/', {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxOutputBytes: 50_000,
        }),
      ).rejects.toMatchObject({ code: 'BLOCKED_DESTINATION' });
      // The post-render check must not reuse a cached preflight verdict.
      expect(vi.mocked(fetchUtils.isPrivateIp)).toHaveBeenCalledWith(
        'https://hanging-dns.example/final',
        expect.objectContaining({ skipCache: true }),
      );
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'classifies missing dynamic linker ENOENT on an existing executable as unsupported platform and caches it',
    async () => {
      const missingLinkerBin = path.join(tempDir, 'lp-musl-mismatch');
      await fs.writeFile(
        missingLinkerBin,
        '#!/nonexistent/ld-linux-x86-64.so.2\n',
        { mode: 0o755 },
      );
      await fs.chmod(missingLinkerBin, 0o755);

      const renderer = new LightpandaRenderer(
        {
          executable: missingLinkerBin,
          timeoutMs: 5000,
          maxOutputBytes: 50_000,
        },
        { useAvailabilityCache: true },
      );

      expect(await renderer.isAvailable()).toBe(true);

      await expect(
        renderer.render('https://example.com/', {
          signal: new AbortController().signal,
          timeoutMs: 5000,
          maxOutputBytes: 50_000,
        }),
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(PageRenderError);
        const renderErr = err as PageRenderError;
        expect(renderErr.code).toBe('EXECUTABLE_UNSUPPORTED_PLATFORM');
        expect(renderErr.message).toContain('glibc');
        return true;
      });

      // Subsequent availability checks see the cached unsupported-platform failure.
      expect(await renderer.isAvailable()).toBe(false);
    },
  );

  // Spawn-backed fixture tests cannot run on Windows: there is no native
  // Lightpanda binary (product returns EXECUTABLE_UNSUPPORTED_PLATFORM)
  // and fixture shell scripts cannot be spawned without a shell.
  it.skipIf(process.platform === 'win32')(
    'bounds concurrent Lightpanda processes and cancels queued waits on AbortSignal',
    async () => {
      const exe = await createFixtureExecutable(
        'lp-queued',
        `
      const url = process.argv[process.argv.length - 1];
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          url,
          http_status: 200,
          headers: [],
          dump: 'markdown',
          content: 'Rendered ' + url,
          error: null,
          terminated: false,
          bot_challenge: null,
          page_status: {},
        }));
      }, 150);
      `,
      );

      const renderer = new LightpandaRenderer(
        { executable: exe, timeoutMs: 5000, maxOutputBytes: 50_000 },
        { useAvailabilityCache: false, maxConcurrentProcesses: 1 },
      );

      const first = renderer.render('https://example.com/first', {
        signal: new AbortController().signal,
        timeoutMs: 5000,
        maxOutputBytes: 50_000,
      });
      const secondController = new AbortController();
      const second = renderer.render('https://example.com/second', {
        signal: secondController.signal,
        timeoutMs: 5000,
        maxOutputBytes: 50_000,
      });
      const third = renderer.render('https://example.com/third', {
        signal: new AbortController().signal,
        timeoutMs: 5000,
        maxOutputBytes: 50_000,
      });

      secondController.abort(new Error('Cancelled while queued'));

      const [firstResult, secondResult, thirdResult] = await Promise.allSettled(
        [first, second, third],
      );
      expect(firstResult.status).toBe('fulfilled');
      expect(secondResult.status).toBe('rejected');
      if (secondResult.status === 'rejected') {
        expect(secondResult.reason).toMatchObject({ code: 'ABORTED' });
      }
      expect(thirdResult.status).toBe('fulfilled');
    },
  );
});
