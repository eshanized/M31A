import { getErrorMessage } from './errors.js';
import { URL } from 'node:url';
import * as net from 'node:net';
import * as undici from 'undici';
import ipaddr from 'ipaddr.js';
import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';

export class FetchError extends Error {
  constructor(
    message: string,
    public code?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'FetchError';
  }
}

export class PrivateIpError extends Error {
  constructor(message = 'Access to private network is blocked') {
    super(message);
    this.name = 'PrivateIpError';
  }
}

const DEFAULT_HEADERS_TIMEOUT = 60000; // 60 seconds
const DEFAULT_BODY_TIMEOUT = 300000; // 5 minutes
let defaultHeadersTimeout = DEFAULT_HEADERS_TIMEOUT;
let defaultBodyTimeout = DEFAULT_BODY_TIMEOUT;
let currentProxy: string | undefined = undefined;

function getBuildConnector():
  ((options?: object) => undici.buildConnector.connector) | undefined {
  try {
    const fn = (
      undici as {
        buildConnector?: (options?: object) => undici.buildConnector.connector;
      }
    ).buildConnector;
    return typeof fn === 'function' ? fn : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Custom DNS lookup function for undici.buildConnector that resolves all IP addresses,
 * validates every address against private/reserved ranges, and passes back validated addresses
 * to preserve dual-stack fallback (Happy Eyeballs, RFC 8305) without risking DNS rebinding.
 */
export function safeLookup(
  hostname: string,
  options: { all?: boolean; family?: number },
  callback: (
    err: Error | null,
    address: string | LookupAddress[] | net.IPVersion,
    family?: number,
  ) => void,
): void {
  const sanitized = sanitizeHostname(hostname);

  // Block internal TLDs / loopback domain names
  if (
    sanitized === 'localhost' ||
    sanitized.endsWith('.localhost') ||
    sanitized.endsWith('.local') ||
    sanitized.endsWith('.internal')
  ) {
    callback(
      new PrivateIpError(`Access to internal host ${sanitized} is blocked`),
      '',
    );
    return;
  }

  // Direct IP literal check
  if (net.isIP(sanitized)) {
    if (isAddressPrivate(sanitized)) {
      callback(
        new PrivateIpError(`Access to private IP ${sanitized} is blocked`),
        '',
      );
      return;
    }
    if (options?.all) {
      callback(null, [{ address: sanitized, family: net.isIP(sanitized) }]);
    } else {
      callback(null, sanitized, net.isIP(sanitized));
    }
    return;
  }

  // Resolve all IP addresses via dns.lookup
  lookup(sanitized, { all: true })
    .then((addresses) => {
      if (!addresses || addresses.length === 0) {
        callback(new Error(`getaddrinfo ENOTFOUND ${sanitized}`), '');
        return;
      }

      // Evaluate ALL resolved addresses against private ranges
      for (const addr of addresses) {
        if (isAddressPrivate(addr.address)) {
          callback(
            new PrivateIpError(
              `Access to private IP ${addr.address} (resolved from ${sanitized}) is blocked`,
            ),
            '',
          );
          return;
        }
      }

      // Pass back safe addresses to undici connector
      if (options?.all) {
        callback(null, addresses);
      } else {
        const family = options?.family;
        const match = family
          ? addresses.find((a) => a.family === family) || addresses[0]
          : addresses[0];
        callback(null, match.address, match.family);
      }
    })
    .catch((err: unknown) => {
      callback(err instanceof Error ? err : new Error(String(err)), '');
    });
}

/**
 * Creates an undici connector that validates destination IP addresses and configures
 * a safe DNS lookup function to prevent DNS rebinding (TOCTOU) attacks while preserving
 * dual-stack resilience (Happy Eyeballs).
 */
export function createSafeConnector(
  connectorOpts?: undici.buildConnector.BuildOptions,
  customDefaultConnector?: undici.buildConnector.connector,
): undici.buildConnector.connector {
  const buildConnectorFn = getBuildConnector();

  const safeConnectorOpts = {
    ...connectorOpts,
    lookup: safeLookup,
  };

  const defaultConnector =
    customDefaultConnector ??
    (buildConnectorFn ? buildConnectorFn(safeConnectorOpts) : undefined);

  return function safeConnect(
    opts: undici.buildConnector.Options,
    callback: undici.buildConnector.Callback,
  ) {
    if (!defaultConnector) {
      callback(new Error('Connector is unavailable'), null);
      return;
    }

    const rawHostname = opts.hostname;
    const sanitized = sanitizeHostname(rawHostname);

    // Direct IP address literal check or internal TLD check
    if (
      sanitized === 'localhost' ||
      sanitized.endsWith('.localhost') ||
      sanitized.endsWith('.local') ||
      sanitized.endsWith('.internal')
    ) {
      callback(
        new PrivateIpError(`Access to internal host ${sanitized} is blocked`),
        null,
      );
      return;
    }

    if (net.isIP(sanitized) && isAddressPrivate(sanitized)) {
      callback(
        new PrivateIpError(`Access to private IP ${sanitized} is blocked`),
        null,
      );
      return;
    }

    defaultConnector(opts, callback);
  };
}

export function createSafeAgent(options?: {
  headersTimeout?: number;
  bodyTimeout?: number;
}): undici.Agent {
  const buildConnectorFn = getBuildConnector();
  if (!buildConnectorFn) {
    throw new Error(
      'Security initialization failed: undici.buildConnector is not available.',
    );
  }

  const connect = createSafeConnector();
  return new undici.Agent({
    headersTimeout: options?.headersTimeout ?? defaultHeadersTimeout,
    bodyTimeout: options?.bodyTimeout ?? defaultBodyTimeout,
    connect,
  });
}

let defaultSafeAgent = createSafeAgent();

// Configure default global dispatcher with higher timeouts
undici.setGlobalDispatcher(
  new undici.Agent({
    headersTimeout: defaultHeadersTimeout,
    bodyTimeout: defaultBodyTimeout,
  }),
);

export function updateGlobalFetchTimeouts(
  timeoutMs: number,
  bodyTimeoutMs?: number,
) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(
      `Invalid timeout value: ${timeoutMs}. Must be a positive finite number.`,
    );
  }
  if (
    bodyTimeoutMs !== undefined &&
    (!Number.isFinite(bodyTimeoutMs) || bodyTimeoutMs <= 0)
  ) {
    throw new RangeError(
      `Invalid body timeout value: ${bodyTimeoutMs}. Must be a positive finite number.`,
    );
  }
  defaultHeadersTimeout = timeoutMs;
  // We keep body timeout at least at the 5-minute default for LLM streaming responses,
  // while scaling it up when a larger request timeout is configured.
  defaultBodyTimeout =
    bodyTimeoutMs ?? Math.max(DEFAULT_BODY_TIMEOUT, timeoutMs);
  defaultSafeAgent = createSafeAgent({
    headersTimeout: defaultHeadersTimeout,
    bodyTimeout: defaultBodyTimeout,
  });
  if (currentProxy) {
    setGlobalProxy(currentProxy);
  } else {
    undici.setGlobalDispatcher(
      new undici.Agent({
        headersTimeout: defaultHeadersTimeout,
        bodyTimeout: defaultBodyTimeout,
      }),
    );
  }
}

/**
 * Sanitizes a hostname by stripping IPv6 brackets if present.
 */
export function sanitizeHostname(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

/**
 * Checks if a hostname is a local loopback address allowed for development/testing.
 */
export function isLoopbackHost(hostname: string): boolean {
  const sanitized = sanitizeHostname(hostname);
  return (
    sanitized === 'localhost' ||
    sanitized === '127.0.0.1' ||
    sanitized === '::1'
  );
}

/**
 * IANA Benchmark Testing Range (198.18.0.0/15).
 * Classified as 'unicast' by ipaddr.js but is reserved and should not be
 * accessible as public internet.
 */
const IANA_BENCHMARK_RANGE = ipaddr.parseCIDR('198.18.0.0/15');

/**
 * Deprecated IPv4-compatible IPv6 range (::/96, RFC 4291) and local-use
 * NAT64 translation prefix (64:ff9b:1::/48, RFC 8215). Classified as
 * 'unicast' by ipaddr.js, yet can embed loopback/private IPv4 addresses.
 */
const IPV4_COMPATIBLE_IPV6_RANGE = ipaddr.parseCIDR('::/96');
const NAT64_LOCAL_USE_RANGE = ipaddr.parseCIDR('64:ff9b:1::/48');

/**
 * Checks if an address falls within the IANA benchmark testing range.
 */
function isBenchmarkAddress(addr: ipaddr.IPv4 | ipaddr.IPv6): boolean {
  const [rangeAddr, rangeMask] = IANA_BENCHMARK_RANGE;
  return (
    addr instanceof ipaddr.IPv4 &&
    rangeAddr instanceof ipaddr.IPv4 &&
    addr.match(rangeAddr, rangeMask)
  );
}

function isReservedIpv6TransitionAddress(
  addr: ipaddr.IPv4 | ipaddr.IPv6,
): boolean {
  if (!(addr instanceof ipaddr.IPv6)) {
    return false;
  }
  const [compatAddr, compatMask] = IPV4_COMPATIBLE_IPV6_RANGE;
  if (compatAddr instanceof ipaddr.IPv6 && addr.match(compatAddr, compatMask)) {
    return true;
  }
  const [nat64Addr, nat64Mask] = NAT64_LOCAL_USE_RANGE;
  if (nat64Addr instanceof ipaddr.IPv6 && addr.match(nat64Addr, nat64Mask)) {
    return true;
  }
  return false;
}

/**
 * Internal helper to check if an IP address string is in a private or reserved range.
 */
export function isAddressPrivate(address: string): boolean {
  const sanitized = sanitizeHostname(address);

  if (
    sanitized === 'localhost' ||
    sanitized.endsWith('.localhost') ||
    sanitized.endsWith('.local') ||
    sanitized.endsWith('.internal')
  ) {
    return true;
  }

  try {
    if (!ipaddr.isValid(sanitized)) {
      // Fail closed if Node recognizes the literal as an IP (e.g., ::127.0.0.1)
      // but ipaddr.js cannot parse it.
      return net.isIP(sanitized) !== 0;
    }

    const addr = ipaddr.parse(sanitized);

    // Special handling for IPv4-mapped IPv6 (::ffff:x.x.x.x)
    // We unmap it and check the underlying IPv4 address.
    if (addr instanceof ipaddr.IPv6 && addr.isIPv4MappedAddress()) {
      return isAddressPrivate(addr.toIPv4Address().toString());
    }

    // Explicitly block IANA benchmark testing range and IPv4-compatible /
    // local-use NAT64 IPv6 transition prefixes.
    if (isBenchmarkAddress(addr) || isReservedIpv6TransitionAddress(addr)) {
      return true;
    }

    return addr.range() !== 'unicast';
  } catch {
    // If parsing fails despite isValid(), we treat it as potentially unsafe.
    return true;
  }
}

/**
 * Checks if a hostname or IP address belongs to an enterprise private network range
 * (RFC 1918, RFC 6598 Carrier-Grade NAT, RFC 4193 IPv6 Unique Local, or .internal/.local domains)
 * while excluding loopback, link-local, multicast, broadcast, unspecified, reserved, and benchmark ranges.
 */
export function isEnterprisePrivateAddress(addressOrHost: string): boolean {
  const normalized = sanitizeHostname(addressOrHost).toLowerCase();

  if (normalized.endsWith('.internal') || normalized.endsWith('.local')) {
    return true;
  }

  if (normalized === 'localhost' || normalized.endsWith('.localhost')) {
    return false;
  }

  try {
    if (!ipaddr.isValid(normalized)) {
      return false;
    }

    let addr: ipaddr.IPv4 | ipaddr.IPv6 = ipaddr.parse(normalized);

    if (addr instanceof ipaddr.IPv6 && addr.isIPv4MappedAddress()) {
      addr = addr.toIPv4Address();
    }

    if (isBenchmarkAddress(addr)) {
      return false;
    }

    const range = addr.range();
    return (
      range === 'private' ||
      range === 'carrierGradeNat' ||
      range === 'uniqueLocal'
    );
  } catch {
    return false;
  }
}

/**
 * Checks if a URL resolves to a private IP address.
 */
export async function isPrivateIpAsync(url: string): Promise<boolean> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch (error) {
    if (error instanceof TypeError) {
      return false;
    }
    throw error;
  }

  const hostname = sanitizeHostname(parsedUrl.hostname);

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return true;
  }

  if (net.isIP(hostname)) {
    return isAddressPrivate(hostname);
  }

  try {
    const addresses = await lookup(hostname, { all: true });
    if (!addresses || addresses.length === 0) {
      return true;
    }
    return addresses.some((addr) => isAddressPrivate(addr.address));
  } catch (error) {
    throw new Error('Failed to verify if URL resolves to private IP', {
      cause: error,
    });
  }
}

export interface PrivateIpCheckOptions {
  /** Abort waiting promptly; an aborted check reports unverified (private). */
  signal?: AbortSignal;
  /** Finite bound in milliseconds; expiry reports unverified (private). */
  timeoutMs?: number;
  /**
   * Bypass both the settled-result cache and any in-flight lookup to force a
   * fresh resolution. Use for gates that must not reuse an earlier verdict
   * (standalone validation, post-render final destination checks, proxy mode):
   * a cached or in-flight "public" result could otherwise mask a DNS-rebinding
   * flip within the cache TTL. The fresh result refreshes the cache.
   */
  skipCache?: boolean;
}

/**
 * How long a settled validation-layer DNS result may be reused. This only
 * coalesces repeated preflight/transport validation lookups within a normal
 * operation window; direct connections via `defaultSafeAgent` re-resolve and
 * validate addresses in `safeLookup` immediately before connecting
 * (anti-DNS-rebinding). Proxy mode (`createSafeProxyAgent`) does not attach
 * `safeLookup`, so `fetchWithTimeout` passes `skipCache: true` there.
 * Callers that use a verdict as a standalone gate (rather than pairing it
 * with `fetchWithTimeout`/`safeLookup`) must pass `skipCache` so a cached
 * "public" verdict cannot mask a rebinding flip inside the TTL window.
 */
export const PRIVATE_IP_DNS_CACHE_TTL_MS = 30_000;
const PRIVATE_IP_CACHE_MAX_ENTRIES = 1_000;

const privateIpCache = new Map<
  string,
  { isPrivate: boolean; expiresAt: number }
>();
const privateIpInFlight = new Map<string, Promise<boolean>>();
const privateIpGeneration = new Map<string, number>();

function bumpPrivateIpGeneration(hostname: string): number {
  const next = (privateIpGeneration.get(hostname) ?? 0) + 1;
  privateIpGeneration.set(hostname, next);
  return next;
}

function lookupPrivateIpCoalesced(
  hostname: string,
  url: string,
  skipCache = false,
): { pending: Promise<boolean>; generation: number } {
  const cached = privateIpCache.get(hostname);
  if (!skipCache && cached && cached.expiresAt > Date.now()) {
    return {
      pending: Promise.resolve(cached.isPrivate),
      generation: privateIpGeneration.get(hostname) ?? 0,
    };
  }
  if (cached && (skipCache || cached.expiresAt <= Date.now())) {
    privateIpCache.delete(hostname);
  }

  if (!skipCache) {
    const existing = privateIpInFlight.get(hostname);
    if (existing) {
      return {
        pending: existing,
        generation: privateIpGeneration.get(hostname) ?? 0,
      };
    }
  }

  const generation = bumpPrivateIpGeneration(hostname);
  const pending = isPrivateIpAsync(url)
    .then((isPrivate) => {
      if (privateIpGeneration.get(hostname) === generation) {
        if (privateIpCache.size >= PRIVATE_IP_CACHE_MAX_ENTRIES) {
          const oldest = privateIpCache.keys().next().value;
          if (oldest !== undefined) {
            privateIpCache.delete(oldest);
          }
        }
        privateIpCache.set(hostname, {
          isPrivate,
          expiresAt: Date.now() + PRIVATE_IP_DNS_CACHE_TTL_MS,
        });
      }
      return isPrivate;
    })
    .finally(() => {
      if (privateIpInFlight.get(hostname) === pending) {
        privateIpInFlight.delete(hostname);
      }
    });
  privateIpInFlight.set(hostname, pending);
  return { pending, generation };
}

/**
 * Checks if a URL targets or resolves to a private, loopback, or reserved network.
 * Fails closed on resolution errors or timeouts.
 *
 * Checks performed:
 * - RFC 1918 private ranges (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)
 * - Loopback addresses (127.0.0.0/8, ::1)
 * - Cloud Metadata and link-local addresses (169.254.0.0/16, fe80::/10)
 * - Carrier-Grade NAT (100.64.0.0/10)
 * - IANA benchmark testing range (198.18.0.0/15)
 * - IPv6 unique local addresses (fc00::/7) and IPv4-mapped IPv6 (::ffff:x.x.x.x)
 * - Internal top-level domains (.localhost, .local, .internal)
 * - Multi-IP resolution: rejects if ANY resolved address is private or reserved
 *
 * @param url - The URL string to inspect
 * @param options - Optional abort signal / finite timeout bounding the wait.
 *   Expiry or abort reports unverified as `true` (fail closed). Pass
 *   `skipCache` to force a fresh resolution instead of reusing a cached
 *   verdict (see {@link PrivateIpCheckOptions.skipCache}).
 * @returns Promise resolving to `true` if private/reserved or resolution failed, `false` if safe public IP
 */
export async function isPrivateIp(
  url: string,
  options?: PrivateIpCheckOptions,
): Promise<boolean> {
  let hostname: string;
  try {
    hostname = sanitizeHostname(new URL(url).hostname);
  } catch {
    return true; // Unparseable URL: fail closed.
  }

  const { signal, timeoutMs } = options ?? {};
  if (signal?.aborted) {
    return true; // Unverified within a cancelled operation: fail closed.
  }

  const { pending, generation } = lookupPrivateIpCoalesced(
    hostname,
    url,
    options?.skipCache === true,
  );
  const bounded =
    signal !== undefined ||
    (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0);
  if (!bounded) {
    try {
      return await pending;
    } catch {
      return true; // Fail closed
    }
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (value: boolean, abandonPending: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (abandonPending && privateIpInFlight.get(hostname) === pending) {
        // Invalidate this generation and remove it from in-flight so a later
        // check starts fresh and this abandoned lookup cannot overwrite cache.
        if (privateIpGeneration.get(hostname) === generation) {
          bumpPrivateIpGeneration(hostname);
        }
        privateIpInFlight.delete(hostname);
      }
      resolve(value);
    };
    const onAbort = () => finish(true, true);
    const timer =
      timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => finish(true, true), timeoutMs)
        : undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.then(
      (value) => finish(value, false),
      () => finish(true, false),
    );
  });
}

/**
 * Validates a URL destination to ensure it safely targets the public internet and
 * does not target private, local, internal, or reserved networks (SSRF defense).
 *
 * Returns `false` if the destination is private, reserved, invalid, or cannot be
 * resolved (fail-closed security posture).
 *
 * This always performs a fresh resolution (`skipCache`): because this is a
 * standalone gate, it must not reuse a cached "public" verdict that a DNS
 * rebinding flip could have invalidated. Pairing with `fetchWithTimeout`
 * (whose `safeLookup` re-validates at connect time) makes a cached
 * validation verdict safe; this standalone helper does not assume that.
 *
 * @example
 * ```ts
 * import { validateUrlDestination } from '@m31a/core';
 *
 * if (!(await validateUrlDestination(userSuppliedUrl))) {
 *   throw new Error('Access to private or blocked host is not allowed.');
 * }
 * ```
 *
 * @param url - The URL string to validate
 * @returns Promise resolving to `true` if safe for outbound fetching, `false` otherwise
 */
export async function validateUrlDestination(url: string): Promise<boolean> {
  try {
    const isPrivate = await isPrivateIp(url, { skipCache: true });
    return !isPrivate;
  } catch {
    return false; // Fail closed
  }
}

/**
 * Creates an undici EnvHttpProxyAgent that incorporates safe DNS lookup.
 */
export function createSafeProxyAgent(
  proxyUrl: string,
): undici.EnvHttpProxyAgent {
  const trimmedProxy = proxyUrl.trim();
  const noProxy = (
    process.env['NO_PROXY'] ??
    process.env['no_proxy'] ??
    ''
  )?.trim();
  return new undici.EnvHttpProxyAgent({
    httpProxy: trimmedProxy,
    httpsProxy: trimmedProxy,
    noProxy,
    headersTimeout: defaultHeadersTimeout,
    bodyTimeout: defaultBodyTimeout,
  });
}

/**
 * Reads a response body with a hard limit on the bytes exposed by Fetch.
 * Node's Fetch implementation transparently decompresses responses, so this
 * limit also applies to the decoded body rather than only the wire size.
 */
export async function readResponseBodyWithLimit(
  response: Response,
  limit: number,
  resourceName = 'Response',
): Promise<Buffer> {
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new RangeError(
      'Response size limit must be a positive safe integer.',
    );
  }

  const contentLength = response.headers.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength)) {
    const declaredLength = Number(contentLength);
    if (Number.isSafeInteger(declaredLength) && declaredLength > limit) {
      await response.body?.cancel().catch(() => {});
      throw new FetchError(
        resourceName + ' exceeds size limit of ' + limit + ' bytes.',
        'ERR_RESPONSE_TOO_LARGE',
      );
    }
  }

  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      totalLength += value.byteLength;
      if (totalLength > limit) {
        await reader.cancel().catch(() => {});
        throw new FetchError(
          resourceName + ' exceeds size limit of ' + limit + ' bytes.',
          'ERR_RESPONSE_TOO_LARGE',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalLength);
}

/**
 * Resolves the configurable maximum body size for normal WebFetch requests.
 * Values outside 1 KiB..50 MiB are ignored in favor of the safe default.
 */
export function getMaxWebFetchResponseBytes(): number {
  const fallback = 10 * 1024 * 1024;
  const configured = Number(process.env['M31A_WEB_FETCH_MAX_BYTES']);
  return Number.isSafeInteger(configured) &&
    configured >= 1024 &&
    configured <= 50 * 1024 * 1024
    ? configured
    : fallback;
}

export async function fetchWithTimeout(
  url: string,
  timeout: number,
  options?: RequestInit,
): Promise<Response> {
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new RangeError('Fetch timeout must be a positive finite number.');
  }

  const controller = new AbortController();
  let timedOut = false;
  let cleanedUp = false;
  let activeResponse: Response | undefined;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let ownedDispatcher: undici.Dispatcher | undefined;

  const cancelActiveBody = (reason?: unknown) => {
    const cancellation = activeReader
      ? activeReader.cancel(reason)
      : activeResponse?.body?.cancel(reason);
    if (cancellation) {
      void cancellation.catch(() => {}).finally(cleanup);
    } else {
      cleanup();
    }
  };

  const onExternalAbort = () => {
    controller.abort(options?.signal?.reason);
    if (activeReader || activeResponse) {
      cancelActiveBody(options?.signal?.reason);
    }
  };

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearTimeout(timeoutId);
    options?.signal?.removeEventListener('abort', onExternalAbort);
    const dispatcher = ownedDispatcher;
    ownedDispatcher = undefined;
    if (dispatcher && typeof dispatcher.close === 'function') {
      void dispatcher.close().catch(() => {});
    }
  };

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
    if (activeReader || activeResponse) {
      cancelActiveBody();
    } else {
      cleanup();
    }
  }, timeout);

  if (options?.signal) {
    if (options.signal.aborted) {
      onExternalAbort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const makeAbortError = (error: unknown): Error => {
    if (options?.signal?.aborted) {
      const reason: unknown = options.signal.reason;
      if (reason instanceof Error) return reason;
      const abortError = new Error('The operation was aborted', {
        cause: reason,
      });
      abortError.name = 'AbortError';
      return abortError;
    }
    if (timedOut) {
      return new FetchError(
        'Request timed out after ' + timeout + 'ms',
        'ETIMEDOUT',
      );
    }
    return error instanceof Error ? error : new Error(String(error));
  };

  const validateDestination = async (candidate: string): Promise<URL> => {
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch (error) {
      throw new FetchError(
        'Invalid fetch URL: ' + candidate,
        'ERR_INVALID_URL',
        {
          cause: error,
        },
      );
    }

    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    ) {
      throw new FetchError(
        'Only credential-free HTTP and HTTPS URLs may be fetched.',
        'ERR_INVALID_URL',
      );
    }

    const isPrivate = await new Promise<boolean>((resolve, reject) => {
      if (controller.signal.aborted) {
        reject(makeAbortError(new Error('The operation was aborted')));
        return;
      }

      const onAbort = () => {
        controller.signal.removeEventListener('abort', onAbort);
        reject(makeAbortError(new Error('The operation was aborted')));
      };
      controller.signal.addEventListener('abort', onAbort, { once: true });

      isPrivateIp(parsed.href, {
        signal: controller.signal,
        skipCache: Boolean(currentProxy),
      }).then(
        (value) => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });

    if (isPrivate) {
      throw new PrivateIpError(
        'Access to blocked or private host ' + parsed.href + ' is not allowed.',
      );
    }
    if (controller.signal.aborted) {
      throw makeAbortError(new Error('The operation was aborted'));
    }
    return parsed;
  };

  const defineResponseMetadata = (
    response: Response,
    responseUrl: string,
    wasRedirected: boolean,
  ) => {
    Object.defineProperty(response, 'url', {
      configurable: true,
      value: response.url || responseUrl,
    });
    Object.defineProperty(response, 'redirected', {
      configurable: true,
      value: wasRedirected,
    });
  };

  try {
    if (controller.signal.aborted) {
      throw makeAbortError(new Error('The operation was aborted'));
    }

    let currentUrl = await validateDestination(url);
    let requestMethod = (options?.method ?? 'GET').toUpperCase();
    let requestBody = options?.body;
    const requestHeaders = new Headers(options?.headers);
    const originalDispatcher = (
      options as (RequestInit & { dispatcher?: undici.Dispatcher }) | undefined
    )?.dispatcher;

    if (!originalDispatcher && currentProxy) {
      ownedDispatcher = createSafeProxyAgent(currentProxy);
    }
    const dispatcher =
      originalDispatcher ?? ownedDispatcher ?? defaultSafeAgent;

    const shouldFollowRedirects =
      options?.redirect === undefined || options.redirect === 'follow';
    const maxRedirects = 5;
    let redirectCount = 0;
    let redirected = false;
    const visitedUrls = new Set<string>([currentUrl.href]);

    while (true) {
      if (controller.signal.aborted) {
        throw makeAbortError(new Error('The operation was aborted'));
      }

      const fetchOptions: RequestInit & { dispatcher?: undici.Dispatcher } = {
        ...options,
        method: requestMethod,
        headers: requestHeaders,
        body: requestBody,
        redirect: shouldFollowRedirects ? 'manual' : options?.redirect,
        signal: controller.signal,
        dispatcher,
      };

      const response = await fetch(
        redirectCount === 0 ? url : currentUrl.href,
        fetchOptions,
      );
      if (controller.signal.aborted) {
        await response.body?.cancel().catch(() => {});
        throw makeAbortError(new Error('The operation was aborted'));
      }
      activeResponse = response;

      const isRedirect = [301, 302, 303, 307, 308].includes(response.status);
      const location = response.headers.get('location');

      if (!shouldFollowRedirects || !isRedirect || !location) {
        const wasRedirected = redirected;
        if (!response.body) {
          defineResponseMetadata(response, currentUrl.href, wasRedirected);
          cleanup();
          return response;
        }

        activeReader = response.body.getReader();
        const wrappedBody = new ReadableStream<Uint8Array>({
          async pull(streamController) {
            try {
              const chunk = await activeReader!.read();
              if (controller.signal.aborted) {
                activeReader = undefined;
                activeResponse = undefined;
                streamController.error(
                  makeAbortError(new Error('The operation was aborted')),
                );
                cleanup();
                return;
              }
              if (chunk.done) {
                activeReader = undefined;
                activeResponse = undefined;
                streamController.close();
                cleanup();
                return;
              }
              streamController.enqueue(chunk.value);
            } catch (error) {
              activeReader = undefined;
              activeResponse = undefined;
              streamController.error(makeAbortError(error));
              cleanup();
            }
          },
          async cancel(reason) {
            try {
              await activeReader?.cancel(reason);
            } finally {
              activeReader = undefined;
              activeResponse = undefined;
              cleanup();
            }
          },
        });

        const wrappedResponse = new Response(wrappedBody, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
        defineResponseMetadata(wrappedResponse, currentUrl.href, wasRedirected);
        return wrappedResponse;
      }

      if (redirectCount >= maxRedirects) {
        await response.body?.cancel().catch(() => {});
        activeResponse = undefined;
        throw new FetchError(
          'Too many redirects while fetching ' + url,
          'ERR_TOO_MANY_REDIRECTS',
        );
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch (error) {
        await response.body?.cancel().catch(() => {});
        activeResponse = undefined;
        throw new FetchError(
          'The server returned an invalid redirect location.',
          'ERR_INVALID_REDIRECT',
          { cause: error },
        );
      }

      if (visitedUrls.has(nextUrl.href)) {
        await response.body?.cancel().catch(() => {});
        activeResponse = undefined;
        throw new FetchError(
          'Redirect loop detected while fetching ' + url,
          'ERR_REDIRECT_LOOP',
        );
      }

      // Release intermediate response resources before DNS validation, which
      // may take time or be cancelled by the caller.
      await response.body?.cancel().catch(() => {});
      activeResponse = undefined;

      // Validate every hop before applying the transport downgrade policy. This
      // ensures a private redirect is reported and blocked as such.
      await validateDestination(nextUrl.href);
      if (currentUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
        throw new FetchError(
          'Refusing an HTTPS-to-HTTP redirect while fetching ' + url,
          'ERR_INSECURE_REDIRECT',
        );
      }

      const previousMethod = requestMethod;
      const switchToGet =
        ((response.status === 301 || response.status === 302) &&
          requestMethod === 'POST') ||
        (response.status === 303 && requestMethod !== 'HEAD');

      if (switchToGet) {
        requestMethod = 'GET';
        requestBody = undefined;
        for (const header of [
          'content-encoding',
          'content-language',
          'content-length',
          'content-location',
          'content-type',
          'digest',
          'last-modified',
          'transfer-encoding',
        ]) {
          requestHeaders.delete(header);
        }
      } else if (
        requestBody &&
        typeof ReadableStream !== 'undefined' &&
        requestBody instanceof ReadableStream
      ) {
        throw new FetchError(
          'Cannot replay a streaming request body across a redirect that preserves the HTTP method.',
          'ERR_UNREPLAYABLE_REDIRECT',
        );
      }

      if (nextUrl.origin !== currentUrl.origin) {
        // Only forward explicitly safe negotiation/presentation headers to a
        // different origin. Custom headers are never assumed to be non-secret.
        const safeRedirectHeaders = new Set([
          'accept',
          'accept-language',
          'content-type',
          'user-agent',
        ]);
        for (const header of [...requestHeaders.keys()]) {
          if (!safeRedirectHeaders.has(header)) {
            requestHeaders.delete(header);
          }
        }
      }

      if (previousMethod !== requestMethod) {
        requestHeaders.delete('content-type');
      }

      currentUrl = nextUrl;
      visitedUrls.add(currentUrl.href);
      redirected = true;
      redirectCount++;
    }
  } catch (error) {
    cleanup();
    if (controller.signal.aborted) {
      throw makeAbortError(error);
    }
    if (error instanceof PrivateIpError) {
      throw error;
    }
    if (
      error &&
      typeof error === 'object' &&
      'cause' in error &&
      error.cause instanceof PrivateIpError
    ) {
      throw error.cause;
    }
    if (error instanceof FetchError) {
      throw error;
    }
    throw new FetchError(getErrorMessage(error), undefined, { cause: error });
  }
}

export function setGlobalProxy(proxy: string) {
  const trimmedProxy = proxy.trim();
  currentProxy = trimmedProxy || undefined;
  if (!currentProxy) {
    undici.setGlobalDispatcher(
      new undici.Agent({
        headersTimeout: defaultHeadersTimeout,
        bodyTimeout: defaultBodyTimeout,
      }),
    );
    return;
  }
  const noProxy = (
    process.env['NO_PROXY'] ??
    process.env['no_proxy'] ??
    ''
  )?.trim();
  undici.setGlobalDispatcher(
    new undici.EnvHttpProxyAgent({
      httpProxy: trimmedProxy,
      httpsProxy: trimmedProxy,
      noProxy,
      headersTimeout: defaultHeadersTimeout,
      bodyTimeout: defaultBodyTimeout,
    }),
  );
}
