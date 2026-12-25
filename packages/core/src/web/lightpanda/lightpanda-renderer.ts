/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync, { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { debugLogger } from '../../utils/debugLogger.js';
import { getErrorMessage, isNodeError } from '../../utils/errors.js';
import {
  getMaxWebFetchResponseBytes,
  isPrivateIp,
  sanitizeHostname,
} from '../../utils/fetch.js';
import { PageRenderError } from '../rendering/page-renderer.js';
import type {
  PageRenderer,
  RenderPageOptions,
} from '../rendering/page-renderer.js';
import {
  DEFAULT_LIGHTPANDA_EXECUTABLE,
  type LightpandaConfig,
  type RenderedPage,
} from '../rendering/rendered-page.js';
import { parseLightpandaOutput } from './lightpanda-output.js';

export const LIGHTPANDA_INSTALL_URL =
  'https://github.com/lightpanda-io/browser#install';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Bundled Lightpanda binary file name for a platform/arch, or null when
 * upstream publishes no native binary (Windows has none; WSL2 only).
 * Mirrors the names produced by scripts/download-lightpanda-binaries.mjs.
 */
export function getBundledLightpandaBinaryName(
  platform: NodeJS.Platform,
  arch: string,
): string | null {
  if (
    (platform === 'linux' || platform === 'darwin') &&
    (arch === 'x64' || arch === 'arm64')
  ) {
    return `lightpanda-${platform}-${arch}`;
  }
  return null;
}

/**
 * Candidate paths for the bundled Lightpanda binary, mirroring the ripgrep
 * vendor layouts in tools/ripGrep.ts:
 * 1. Flattened next to this module (SEA bundle root).
 * 2. SEA vendor subdirectory: `<runtimeDir>/vendor/lightpanda/...`, which
 *    is also the npm bundle layout (`bundle/vendor/lightpanda/...`).
 * 3. Dev/dist layout with `src/`: `dist/src/web/lightpanda/` ->
 *    `packages/core/vendor/lightpanda/`.
 * 4. Source/dev layout: `src/web/lightpanda/` -> `packages/core/vendor/lightpanda/`.
 */
export function getBundledLightpandaCandidates(
  platform: NodeJS.Platform,
  arch: string,
  baseDir: string = __dirname,
): string[] {
  const binName = getBundledLightpandaBinaryName(platform, arch);
  if (!binName) {
    return [];
  }
  return [
    path.resolve(baseDir, binName),
    path.resolve(baseDir, 'vendor/lightpanda', binName),
    path.resolve(baseDir, '../../../../vendor/lightpanda', binName),
    path.resolve(baseDir, '../../../vendor/lightpanda', binName),
  ];
}

const DEFAULT_MAX_STDERR_BYTES = 256 * 1024;
const MAX_STDOUT_BYTES_CAP = 16 * 1024 * 1024;
const MIN_STDOUT_BYTES = 512 * 1024;
const AVAILABILITY_CACHE_TTL_MS = 30_000;
const DEFAULT_TERMINATION_GRACE_MS = 1_000;
export const DEFAULT_FINAL_DESTINATION_DNS_TIMEOUT_MS = 5_000;
const LIGHTPANDA_MAX_CONCURRENT_REQUESTS = 8;
const LIGHTPANDA_MAX_HOST_OPEN_CONNECTIONS = 2;
export const DEFAULT_MAX_CONCURRENT_LIGHTPANDA_PROCESSES = 4;

interface ConcurrencyWaiter {
  resolve: () => void;
  reject: (err: PageRenderError) => void;
  cleanup: () => void;
}

let activeLightpandaProcesses = 0;
const lightpandaWaitQueue: ConcurrencyWaiter[] = [];

async function acquireRenderSlot(
  signal: AbortSignal,
  maxConcurrent: number,
): Promise<() => void> {
  if (signal.aborted) {
    throw new PageRenderError('Web render was cancelled.', 'ABORTED', {
      cause: signal.reason,
    });
  }

  if (activeLightpandaProcesses < maxConcurrent) {
    activeLightpandaProcesses += 1;
    return releaseRenderSlot;
  }

  await new Promise<void>((resolve, reject) => {
    const waiter: ConcurrencyWaiter = {
      resolve: () => {
        waiter.cleanup();
        activeLightpandaProcesses += 1;
        resolve();
      },
      reject: (err) => {
        waiter.cleanup();
        reject(err);
      },
      cleanup: () => {
        signal.removeEventListener('abort', onAbort);
        const index = lightpandaWaitQueue.indexOf(waiter);
        if (index !== -1) {
          lightpandaWaitQueue.splice(index, 1);
        }
      },
    };

    const onAbort = () => {
      waiter.reject(
        new PageRenderError('Web render was cancelled.', 'ABORTED', {
          cause: signal.reason,
        }),
      );
    };

    lightpandaWaitQueue.push(waiter);
    signal.addEventListener('abort', onAbort, { once: true });
  });

  return releaseRenderSlot;
}

function releaseRenderSlot(): void {
  activeLightpandaProcesses = Math.max(0, activeLightpandaProcesses - 1);
  const next = lightpandaWaitQueue.shift();
  if (next) {
    next.resolve();
  }
}

const SAFE_CHILD_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'LD_LIBRARY_PATH',
  'DYLD_LIBRARY_PATH',
] as const;

type AvailabilityCacheEntry =
  | { available: true; resolvedPath: string; expiresAt: number }
  | { available: false; error: PageRenderError; expiresAt: number };

const availabilityCache = new Map<string, AvailabilityCacheEntry>();

/**
 * Clears the cached Lightpanda executable resolution state. Primarily used in tests.
 */
export function resetLightpandaAvailabilityCache(): void {
  availabilityCache.clear();
}

/**
 * Sanitizes a URL for diagnostic logging by stripping query strings, fragments,
 * and credentials.
 */
export function sanitizeUrlForLog(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '[invalid-url]';
  }
}

export interface BuildLightpandaArgsOptions {
  url: string;
  maxOutputBytes: number;
  maxResponseBytes: number;
  timeoutMs: number;
  /**
   * Internal test-only CIDR exemption (strictly limited to loopback literals
   * such as `127.0.0.1/32` or `::1/128`) for local fixture smoke testing.
   * Never exposed via settings or WebFetch configuration.
   */
  allowLoopbackCidrForTesting?: '127.0.0.1/32' | '::1/128';
}

/**
 * Constructs the CLI argument array for a single-URL `lightpanda fetch` invocation.
 */
export function buildLightpandaFetchArgs(
  options: BuildLightpandaArgsOptions,
): string[] {
  const httpTimeoutMs = Math.max(1_000, Math.min(10_000, options.timeoutMs));
  const waitMs = Math.max(500, Math.min(5_000, options.timeoutMs - 500));

  const args: string[] = [
    'fetch',
    '--json',
    '--dump',
    'markdown',
    '--dump-max-bytes',
    String(options.maxOutputBytes),
    '--obey-robots',
    '--block-private-networks',
  ];

  if (options.allowLoopbackCidrForTesting) {
    args.push('--block-cidrs', `-${options.allowLoopbackCidrForTesting}`);
  }

  args.push(
    '--http-max-response-size',
    String(options.maxResponseBytes),
    '--http-timeout',
    String(httpTimeoutMs),
    '--wait-until',
    'networkidle',
    '--wait-ms',
    String(waitMs),
    '--http-max-concurrent',
    String(LIGHTPANDA_MAX_CONCURRENT_REQUESTS),
    '--http-max-host-open',
    String(LIGHTPANDA_MAX_HOST_OPEN_CONNECTIONS),
    '--fail-on-http-error',
    options.url,
  );

  return args;
}

/**
 * Builds a minimal child environment for Lightpanda with telemetry and core
 * dumps disabled and without M31A model/search credentials.
 */
export function buildLightpandaEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {
    LIGHTPANDA_DISABLE_TELEMETRY: 'true',
    LIGHTPANDA_DISABLE_CORE_DUMP: 'true',
  };

  for (const key of SAFE_CHILD_ENV_KEYS) {
    const value = sourceEnv[key];
    if (typeof value === 'string' && value.length > 0) {
      childEnv[key] = value;
    }
  }

  return childEnv;
}

function makeMissingExecutableError(
  executable: string,
  cause?: unknown,
): PageRenderError {
  const target = executable || '(empty)';
  return new PageRenderError(
    `Lightpanda executable "${target}" was not found (no bundled binary in this build and none on PATH). Install Lightpanda separately (${LIGHTPANDA_INSTALL_URL}) or set web.lightpanda.executable to its path, or switch web.renderer to "auto" or "http".`,
    'EXECUTABLE_NOT_FOUND',
    {
      cause,
      remediation: `Install Lightpanda from ${LIGHTPANDA_INSTALL_URL}, use a build that bundles Lightpanda, or configure web.lightpanda.executable.`,
    },
  );
}

function makePermissionDeniedError(
  executablePath: string,
  cause?: unknown,
): PageRenderError {
  return new PageRenderError(
    `Lightpanda executable "${executablePath}" is not executable (permission denied). Check file permissions (chmod +x) or web.lightpanda.executable.`,
    'PERMISSION_DENIED',
    {
      cause,
      remediation: `Ensure "${executablePath}" has execute permissions.`,
    },
  );
}

function makeUnsupportedPlatformError(): PageRenderError {
  return new PageRenderError(
    `Lightpanda has no native Windows binary. Run M31A inside WSL2 with Lightpanda installed (${LIGHTPANDA_INSTALL_URL}), or set web.renderer to "http" or "auto".`,
    'EXECUTABLE_UNSUPPORTED_PLATFORM',
    {
      remediation: `Install Lightpanda in WSL2 (${LIGHTPANDA_INSTALL_URL}) or use web.renderer="http".`,
    },
  );
}

function makeIncompatibleBinaryError(
  executablePath: string,
  cause?: unknown,
): PageRenderError {
  return new PageRenderError(
    `Lightpanda binary "${executablePath}" exists and is executable, but could not be started by the OS loader (missing dynamic linker/glibc or incompatible architecture). On Linux, prebuilt Lightpanda binaries require glibc; musl-based distributions (such as Alpine) require a glibc environment or building from source (${LIGHTPANDA_INSTALL_URL}).`,
    'EXECUTABLE_UNSUPPORTED_PLATFORM',
    {
      cause,
      remediation: `Ensure host glibc/architecture matches Lightpanda requirements (${LIGHTPANDA_INSTALL_URL}) or set web.renderer to "http" or "auto".`,
    },
  );
}

function isExecutableFileSync(candidatePath: string): boolean {
  try {
    const stat = fsSync.statSync(candidatePath);
    if (!stat.isFile()) {
      return false;
    }
    fsSync.accessSync(candidatePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function checkExecutableFile(
  candidatePath: string,
): Promise<'ok' | 'not_found' | 'permission_denied'> {
  try {
    const stat = await fs.stat(candidatePath);
    if (!stat.isFile()) {
      return 'not_found';
    }
    await fs.access(candidatePath, fsConstants.X_OK);
    return 'ok';
  } catch (error) {
    if (isNodeError(error)) {
      if (error.code === 'EACCES' || error.code === 'EPERM') {
        return 'permission_denied';
      }
      if (
        error.code === 'ENOENT' ||
        error.code === 'ENOTDIR' ||
        error.code === 'ELOOP'
      ) {
        return 'not_found';
      }
    }
    return 'not_found';
  }
}

export interface ResolveExecutableOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  pathEnv?: string;
  useCache?: boolean;
  /**
   * Bundled-binary candidates to try for the default bare executable name,
   * before PATH. Defaults to getBundledLightpandaCandidates(); pass an
   * explicit list (possibly empty) in tests to isolate PATH resolution.
   */
  bundledCandidates?: string[];
}

function lightpandaAvailabilityCacheKey(
  platform: NodeJS.Platform,
  arch: string,
  trimmed: string,
  pathEnv: string,
  bundledCandidates: string[],
): string {
  return [platform, arch, trimmed, pathEnv, ...bundledCandidates].join('\0');
}

function effectiveBundledCandidates(
  trimmed: string,
  platform: NodeJS.Platform,
  arch: string,
  bundledCandidates?: string[],
): string[] {
  if (trimmed !== DEFAULT_LIGHTPANDA_EXECUTABLE) {
    return [];
  }
  return bundledCandidates ?? getBundledLightpandaCandidates(platform, arch);
}

/**
 * Resolves the configured Lightpanda executable path without invoking a shell
 * or performing any automatic installation.
 *
 * Resolution order:
 * 1. An explicit path (absolute or containing a separator) is honored as-is
 *    and never substituted with a bundled binary.
 * 2. For the default bare name (`lightpanda`), a bundled vendor binary
 *    (SEA/installer builds, or a local `npm run download:lightpanda`) wins
 *    over PATH, mirroring the ripgrep resolver.
 * 3. PATH lookup for bare names.
 */
export async function resolveLightpandaExecutable(
  executable: string,
  options?: ResolveExecutableOptions,
): Promise<string> {
  const platform = options?.platform ?? process.platform;
  if (platform === 'win32') {
    throw makeUnsupportedPlatformError();
  }

  const trimmed = executable.trim();
  if (!trimmed) {
    throw makeMissingExecutableError(executable);
  }

  const arch = options?.arch ?? process.arch;
  const pathEnv = options?.pathEnv ?? process.env['PATH'] ?? '';
  const useCache = options?.useCache ?? true;
  const bundledCandidates = effectiveBundledCandidates(
    trimmed,
    platform,
    arch,
    options?.bundledCandidates,
  );
  const cacheKey = lightpandaAvailabilityCacheKey(
    platform,
    arch,
    trimmed,
    pathEnv,
    bundledCandidates,
  );

  if (useCache) {
    const cached = availabilityCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.available) {
        return cached.resolvedPath;
      }
      throw cached.error;
    }
  }

  const cacheFailure = (error: PageRenderError): never => {
    if (useCache) {
      availabilityCache.set(cacheKey, {
        available: false,
        error,
        expiresAt: Date.now() + AVAILABILITY_CACHE_TTL_MS,
      });
    }
    throw error;
  };

  const cacheSuccess = (resolvedPath: string): string => {
    if (useCache) {
      availabilityCache.set(cacheKey, {
        available: true,
        resolvedPath,
        expiresAt: Date.now() + AVAILABILITY_CACHE_TTL_MS,
      });
    }
    return resolvedPath;
  };

  const hasPathSeparator =
    path.isAbsolute(trimmed) ||
    trimmed.includes('/') ||
    trimmed.includes(path.sep);

  if (hasPathSeparator) {
    const resolved = path.resolve(trimmed);
    const status = await checkExecutableFile(resolved);
    if (status === 'ok') {
      return cacheSuccess(resolved);
    }
    if (status === 'permission_denied') {
      return cacheFailure(makePermissionDeniedError(resolved));
    }
    return cacheFailure(makeMissingExecutableError(trimmed));
  }

  let permissionDeniedCandidate: string | undefined;

  // Bundled vendor binary first (default bare name only), like ripgrep.
  for (const candidate of bundledCandidates) {
    const status = await checkExecutableFile(candidate);
    if (status === 'ok') {
      return cacheSuccess(candidate);
    }
    if (status === 'permission_denied' && !permissionDeniedCandidate) {
      permissionDeniedCandidate = candidate;
    }
  }

  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, trimmed);
    const status = await checkExecutableFile(candidate);
    if (status === 'ok') {
      return cacheSuccess(candidate);
    }
    if (status === 'permission_denied' && !permissionDeniedCandidate) {
      permissionDeniedCandidate = candidate;
    }
  }

  if (permissionDeniedCandidate) {
    return cacheFailure(makePermissionDeniedError(permissionDeniedCandidate));
  }
  return cacheFailure(makeMissingExecutableError(trimmed));
}

function killChildProcess(
  child: ChildProcess,
  signal: 'SIGTERM' | 'SIGKILL',
): void {
  const pid = child.pid;
  if (pid !== undefined && process.platform !== 'win32') {
    try {
      // Negative PID signals the entire detached process group to avoid orphans.
      process.kill(-pid, signal);
      return;
    } catch {
      // Fallback to signaling the direct child if process-group signaling fails.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Process already exited.
  }
}

export interface LightpandaRendererOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  /**
   * Bundled-binary candidates for the default bare executable name.
   * Defaults to getBundledLightpandaCandidates(); pass [] to disable.
   */
  bundledCandidates?: string[];
  pathEnv?: string;
  useAvailabilityCache?: boolean;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
  terminationGraceMs?: number;
  maxConcurrentProcesses?: number;
  /**
   * Finite bound for post-render final-destination DNS validation.
   * Defaults to DEFAULT_FINAL_DESTINATION_DNS_TIMEOUT_MS.
   */
  finalDestinationDnsTimeoutMs?: number;
  /**
   * Internal test-only option allowing loopback URLs for local fixture smoke
   * testing. Must never be exposed in user settings or production WebFetch.
   */
  allowLoopbackCidrForTesting?: '127.0.0.1/32' | '::1/128';
}

export class LightpandaRenderer implements PageRenderer {
  readonly id = 'lightpanda';

  constructor(
    private readonly config: LightpandaConfig,
    private readonly options?: LightpandaRendererOptions,
  ) {}

  private resolveExecutableOptions(): ResolveExecutableOptions {
    return {
      platform: this.options?.platform,
      arch: this.options?.arch,
      bundledCandidates: this.options?.bundledCandidates,
      pathEnv: this.options?.pathEnv,
      useCache: this.options?.useAvailabilityCache,
    };
  }

  async isAvailable(): Promise<boolean> {
    try {
      await resolveLightpandaExecutable(
        this.config.executable,
        this.resolveExecutableOptions(),
      );
      return true;
    } catch {
      return false;
    }
  }

  async render(
    url: string,
    renderOptions: RenderPageOptions,
  ): Promise<RenderedPage> {
    if (renderOptions.signal.aborted) {
      throw new PageRenderError('Web render was cancelled.', 'ABORTED', {
        cause: renderOptions.signal.reason,
      });
    }

    const resolvedExecutable = await resolveLightpandaExecutable(
      this.config.executable,
      this.resolveExecutableOptions(),
    );

    if (renderOptions.signal.aborted) {
      throw new PageRenderError('Web render was cancelled.', 'ABORTED', {
        cause: renderOptions.signal.reason,
      });
    }

    const maxOutputBytes = renderOptions.maxOutputBytes;
    const maxResponseBytes =
      renderOptions.maxResponseBytes ?? getMaxWebFetchResponseBytes();
    const timeoutMs = renderOptions.timeoutMs;

    const maxStdoutBytes =
      this.options?.maxStdoutBytes ??
      Math.min(
        MAX_STDOUT_BYTES_CAP,
        Math.max(MIN_STDOUT_BYTES, maxOutputBytes * 2 + 65_536),
      );
    const maxStderrBytes =
      this.options?.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
    const terminationGraceMs =
      this.options?.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS;

    const args = buildLightpandaFetchArgs({
      url,
      maxOutputBytes,
      maxResponseBytes,
      timeoutMs,
      allowLoopbackCidrForTesting: this.options?.allowLoopbackCidrForTesting,
    });

    debugLogger.debug(
      `[LightpandaRenderer] Rendering ${sanitizeUrlForLog(url)} with timeout=${timeoutMs}ms maxOutputBytes=${maxOutputBytes}`,
    );

    const maxConcurrentProcesses = Math.max(
      1,
      this.options?.maxConcurrentProcesses ??
        DEFAULT_MAX_CONCURRENT_LIGHTPANDA_PROCESSES,
    );
    const releaseSlot = await acquireRenderSlot(
      renderOptions.signal,
      maxConcurrentProcesses,
    );

    let processResult: {
      stdoutText: string;
      stderrText: string;
      exitCode: number | null;
      exitSignal: NodeJS.Signals | null;
    };
    try {
      processResult = await this.runProcess(resolvedExecutable, args, {
        signal: renderOptions.signal,
        timeoutMs,
        maxStdoutBytes,
        maxStderrBytes,
        terminationGraceMs,
      });
    } catch (error) {
      if (
        error instanceof PageRenderError &&
        error.code === 'EXECUTABLE_UNSUPPORTED_PLATFORM' &&
        (this.options?.useAvailabilityCache ?? true)
      ) {
        const platform = this.options?.platform ?? process.platform;
        const arch = this.options?.arch ?? process.arch;
        const pathEnv = this.options?.pathEnv ?? process.env['PATH'] ?? '';
        const trimmedExecutable = this.config.executable.trim();
        const cacheKey = lightpandaAvailabilityCacheKey(
          platform,
          arch,
          trimmedExecutable,
          pathEnv,
          effectiveBundledCandidates(
            trimmedExecutable,
            platform,
            arch,
            this.options?.bundledCandidates,
          ),
        );
        availabilityCache.set(cacheKey, {
          available: false,
          error,
          expiresAt: Date.now() + AVAILABILITY_CACHE_TTL_MS,
        });
      }
      throw error;
    } finally {
      releaseSlot();
    }

    const { stdoutText, stderrText, exitCode, exitSignal } = processResult;

    let rendered: RenderedPage;
    try {
      rendered = parseLightpandaOutput(stdoutText, {
        requestedUrl: url,
        maxOutputBytes,
        allowLoopbackForTesting: Boolean(
          this.options?.allowLoopbackCidrForTesting,
        ),
      });
    } catch (error) {
      if (error instanceof PageRenderError && error.code !== 'INVALID_OUTPUT') {
        throw error;
      }
      if (exitCode !== 0 || exitSignal !== null) {
        const stderrSnippet = stderrText.trim().slice(0, 300);
        const exitDetail =
          exitSignal !== null
            ? `signal ${exitSignal}`
            : `exit code ${String(exitCode)}`;
        const baseMsg = `Lightpanda exited with ${exitDetail}${stderrSnippet ? `: ${stderrSnippet}` : '.'}`;
        if (
          error instanceof PageRenderError &&
          error.code === 'INVALID_OUTPUT' &&
          stdoutText.trim().length > 0
        ) {
          throw new PageRenderError(
            `${baseMsg} (${error.message})`,
            'INVALID_OUTPUT',
            {
              cause: error,
            },
          );
        }
        throw new PageRenderError(baseMsg, 'PROCESS_ERROR', { cause: error });
      }
      throw error;
    }

    if (exitCode !== 0 || exitSignal !== null) {
      throw new PageRenderError(
        `Lightpanda exited abnormally (${exitSignal ?? `code ${String(exitCode)}`}).`,
        'PROCESS_ERROR',
      );
    }

    // Re-validate final URL asynchronously (including DNS resolution) using M31A's SSRF defense.
    const isTestingLoopback =
      Boolean(this.options?.allowLoopbackCidrForTesting) &&
      isLoopbackLiteralUrl(rendered.finalUrl);

    if (
      !isTestingLoopback &&
      (await this.isBlockedFinalDestination(
        rendered.finalUrl,
        renderOptions.signal,
      ))
    ) {
      throw new PageRenderError(
        `Lightpanda redirected to a blocked or private destination: ${sanitizeUrlForLog(rendered.finalUrl)}`,
        'BLOCKED_DESTINATION',
      );
    }

    if (renderOptions.signal.aborted) {
      throw new PageRenderError('Web render was cancelled.', 'ABORTED', {
        cause: renderOptions.signal.reason,
      });
    }

    return rendered;
  }

  /**
   * Validates the post-render final destination with a finite deadline and
   * the caller's abort signal. A lookup that cannot settle in time (or whose
   * signal aborts) fails closed as blocked/cancelled instead of leaving the
   * render pending past the caller's deadline. Returns true when the final
   * destination is private or could not be verified.
   */
  private async isBlockedFinalDestination(
    finalUrl: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const configuredTimeoutMs = this.options?.finalDestinationDnsTimeoutMs;
    const timeoutMs =
      configuredTimeoutMs !== undefined &&
      Number.isFinite(configuredTimeoutMs) &&
      configuredTimeoutMs > 0
        ? configuredTimeoutMs
        : DEFAULT_FINAL_DESTINATION_DNS_TIMEOUT_MS;

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        reject(
          new PageRenderError(
            `Lightpanda final destination could not be verified within ${timeoutMs}ms: ${sanitizeUrlForLog(finalUrl)}`,
            'BLOCKED_DESTINATION',
          ),
        );
      }, timeoutMs);
    });
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        reject(
          new PageRenderError('Web render was cancelled.', 'ABORTED', {
            cause: signal.reason,
          }),
        );
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    });

    try {
      return await Promise.race([
        // skipCache: this runs after navigation, potentially long after any
        // preflight verdict for the same host was cached. A cached "public"
        // verdict must not mask a rebinding flip during the render.
        isPrivateIp(finalUrl, { signal, timeoutMs, skipCache: true }).catch(
          () => true,
        ),
        aborted,
        timedOut,
      ]);
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      if (onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }

  private runProcess(
    executablePath: string,
    args: string[],
    opts: {
      signal: AbortSignal;
      timeoutMs: number;
      maxStdoutBytes: number;
      maxStderrBytes: number;
      terminationGraceMs: number;
    },
  ): Promise<{
    stdoutText: string;
    stderrText: string;
    exitCode: number | null;
    exitSignal: NodeJS.Signals | null;
  }> {
    return new Promise((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(executablePath, args, {
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: buildLightpandaEnv(),
          detached: process.platform !== 'win32',
        });
      } catch (error) {
        reject(
          new PageRenderError(
            `Failed to launch Lightpanda: ${getErrorMessage(error)}`,
            'PROCESS_ERROR',
            { cause: error },
          ),
        );
        return;
      }

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      let closed = false;
      let terminationStarted = false;
      let outcomeError: PageRenderError | undefined;
      let wallTimer: ReturnType<typeof setTimeout> | undefined;
      let killEscalationTimer: ReturnType<typeof setTimeout> | undefined;

      const onStdoutData = (chunk: Buffer) => {
        if (terminationStarted) return;
        stdoutBytes += chunk.byteLength;
        if (stdoutBytes > opts.maxStdoutBytes) {
          beginTermination(
            new PageRenderError(
              `Lightpanda stdout exceeded limit of ${opts.maxStdoutBytes} bytes.`,
              'OUTPUT_TOO_LARGE',
            ),
          );
          return;
        }
        stdoutChunks.push(chunk);
      };

      const onStderrData = (chunk: Buffer) => {
        if (terminationStarted) return;
        stderrBytes += chunk.byteLength;
        if (stderrBytes > opts.maxStderrBytes) {
          beginTermination(
            new PageRenderError(
              `Lightpanda stderr exceeded limit of ${opts.maxStderrBytes} bytes.`,
              'OUTPUT_TOO_LARGE',
            ),
          );
          return;
        }
        stderrChunks.push(chunk);
      };

      const onAbort = () => {
        beginTermination(
          new PageRenderError('Web render was cancelled.', 'ABORTED', {
            cause: opts.signal.reason,
          }),
        );
      };

      const cleanup = () => {
        if (wallTimer !== undefined) {
          clearTimeout(wallTimer);
          wallTimer = undefined;
        }
        if (killEscalationTimer !== undefined) {
          clearTimeout(killEscalationTimer);
          killEscalationTimer = undefined;
        }
        opts.signal.removeEventListener('abort', onAbort);
        child.stdout?.removeListener('data', onStdoutData);
        child.stderr?.removeListener('data', onStderrData);
        child.removeListener('error', onError);
        child.removeListener('close', onClose);
      };

      const beginTermination = (reasonError: PageRenderError) => {
        if (terminationStarted || closed) {
          return;
        }
        terminationStarted = true;
        outcomeError ??= reasonError;
        killChildProcess(child, 'SIGTERM');
        killEscalationTimer = setTimeout(() => {
          if (!closed) {
            killChildProcess(child, 'SIGKILL');
          }
        }, opts.terminationGraceMs);
        killEscalationTimer.unref?.();
      };

      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (isNodeError(err)) {
          if (err.code === 'ENOEXEC') {
            reject(makeIncompatibleBinaryError(executablePath, err));
            return;
          }
          if (err.code === 'ENOENT') {
            if (isExecutableFileSync(executablePath)) {
              reject(makeIncompatibleBinaryError(executablePath, err));
              return;
            }
            reject(makeMissingExecutableError(executablePath, err));
            return;
          }
          if (err.code === 'EACCES' || err.code === 'EPERM') {
            reject(makePermissionDeniedError(executablePath, err));
            return;
          }
        }
        reject(
          new PageRenderError(
            `Lightpanda process error: ${err.message}`,
            'PROCESS_ERROR',
            { cause: err },
          ),
        );
      };

      const onClose = (
        code: number | null,
        signalName: NodeJS.Signals | null,
      ) => {
        closed = true;
        if (settled) return;
        settled = true;
        cleanup();

        if (outcomeError) {
          reject(outcomeError);
          return;
        }

        if (opts.signal.aborted) {
          reject(
            new PageRenderError('Web render was cancelled.', 'ABORTED', {
              cause: opts.signal.reason,
            }),
          );
          return;
        }

        resolve({
          stdoutText: Buffer.concat(stdoutChunks, stdoutBytes).toString('utf8'),
          stderrText: Buffer.concat(stderrChunks, stderrBytes).toString('utf8'),
          exitCode: code,
          exitSignal: signalName,
        });
      };

      child.stdout?.on('data', onStdoutData);
      child.stderr?.on('data', onStderrData);
      child.once('error', onError);
      child.once('close', onClose);

      wallTimer = setTimeout(() => {
        beginTermination(
          new PageRenderError(
            `Lightpanda process timed out after ${opts.timeoutMs}ms.`,
            'TIMEOUT',
          ),
        );
      }, opts.timeoutMs);

      if (opts.signal.aborted) {
        onAbort();
      } else {
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}

function isLoopbackLiteralUrl(urlStr: string): boolean {
  try {
    const hostname = sanitizeHostname(new URL(urlStr).hostname).toLowerCase();
    return (
      hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost'
    );
  } catch {
    return false;
  }
}
