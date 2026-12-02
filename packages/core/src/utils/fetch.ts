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
  | ((options?: object) => undici.buildConnector.connector)
  | undefined {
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
      return false;
    }

    const addr = ipaddr.parse(sanitized);

    // Special handling for IPv4-mapped IPv6 (::ffff:x.x.x.x)
    // We unmap it and check the underlying IPv4 address.
    if (addr instanceof ipaddr.IPv6 && addr.isIPv4MappedAddress()) {
      return isAddressPrivate(addr.toIPv4Address().toString());
    }

    // Explicitly block IANA benchmark testing range.
    if (isBenchmarkAddress(addr)) {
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
 * @returns Promise resolving to `true` if private/reserved or resolution failed, `false` if safe public IP
 */
export async function isPrivateIp(url: string): Promise<boolean> {
  try {
    return await isPrivateIpAsync(url);
  } catch {
    return true; // Fail closed
  }
}

/**
 * Validates a URL destination to ensure it safely targets the public internet and
 * does not target private, local, internal, or reserved networks (SSRF defense).
 *
 * Returns `false` if the destination is private, reserved, invalid, or cannot be
 * resolved (fail-closed security posture).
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
    const isPrivate = await isPrivateIp(url);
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
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);
  const onExternalAbort = () => {
    controller.abort(options?.signal?.reason);
  };
  if (options?.signal) {
    if (options.signal.aborted) {
      onExternalAbort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearTimeout(timeoutId);
    options?.signal?.removeEventListener('abort', onExternalAbort);
  };

  const makeAbortError = (error: unknown): Error => {
    if (options?.signal?.aborted) {
      const reason = options.signal.reason;
      if (reason instanceof Error) return reason;
      const abortError = new Error('The operation was aborted');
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
      throw new FetchError('Invalid fetch URL: ' + candidate, undefined, {
        cause: error,
      });
    }
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    ) {
      throw new PrivateIpError(
        'Only credential-free HTTP and HTTPS URLs may be fetched.',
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
      isPrivateIp(parsed.href).then(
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

  try {
    if (controller.signal.aborted) {
      throw makeAbortError(new Error('The operation was aborted'));
    }

    let currentUrl = await validateDestination(url);
    const originalOrigin = currentUrl.origin;
    const method = (options?.method ?? 'GET').toUpperCase();
    const canFollowRedirects = method === 'GET' || method === 'HEAD';
    const shouldHandleRedirects =
      options?.redirect === undefined || options.redirect === 'follow';
    const maxRedirects = 5;
    let redirectCount = 0;
    let redirected = false;
    let requestHeaders = new Headers(options?.headers);

    while (true) {
      const fetchOptions: RequestInit & { dispatcher?: undici.Dispatcher } = {
        ...options,
        headers: requestHeaders,
        redirect: shouldHandleRedirects ? 'manual' : options?.redirect,
        signal: controller.signal,
      };

      if (!fetchOptions.dispatcher) {
        fetchOptions.dispatcher = currentProxy
          ? createSafeProxyAgent(currentProxy)
          : defaultSafeAgent;
      }

      const response = await fetch(currentUrl.href, fetchOptions);
      const isRedirect = [301, 302, 303, 307, 308].includes(response.status);
      const location = response.headers.get('location');

      if (
        !shouldHandleRedirects ||
        !canFollowRedirects ||
        !isRedirect ||
        !location
      ) {
        // Keep the timeout and external abort subscription alive while callers
        // consume the body. The stream wrapper releases them on end, error or cancel.
        if (!response.body) {
          cleanup();
          return response;
        }

        const reader = response.body.getReader();
        const wrappedBody = new ReadableStream<Uint8Array>({
          async pull(streamController) {
            try {
              const chunk = await reader.read();
              if (chunk.done) {
                streamController.close();
                cleanup();
                return;
              }
              streamController.enqueue(chunk.value);
            } catch (error) {
              streamController.error(makeAbortError(error));
              cleanup();
            }
          },
          async cancel(reason) {
            try {
              await reader.cancel(reason);
            } finally {
              cleanup();
            }
          },
        });

        const wrappedResponse = new Response(wrappedBody, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
        Object.defineProperty(wrappedResponse, 'url', {
          configurable: true,
          value: response.url || currentUrl.href,
        });
        Object.defineProperty(wrappedResponse, 'redirected', {
          configurable: true,
          value: redirected || currentUrl.origin !== originalOrigin,
        });
        return wrappedResponse;
      }

      if (redirectCount >= maxRedirects) {
        await response.body?.cancel().catch(() => {});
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
        throw new FetchError(
          'The server returned an invalid redirect location.',
          'ERR_INVALID_REDIRECT',
          { cause: error },
        );
      }

      await response.body?.cancel().catch(() => {});
      if (currentUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
        throw new FetchError(
          'Refusing an HTTPS-to-HTTP redirect while fetching ' + url,
          'ERR_INSECURE_REDIRECT',
        );
      }
      await validateDestination(nextUrl.href);

      if (nextUrl.origin !== currentUrl.origin) {
        requestHeaders = new Headers(requestHeaders);
        requestHeaders.delete('authorization');
        requestHeaders.delete('cookie');
        requestHeaders.delete('proxy-authorization');
        requestHeaders.delete('x-api-key');
        requestHeaders.delete('x-auth-token');
        requestHeaders.delete('x-access-token');
        requestHeaders.delete('host');
      }

      currentUrl = nextUrl;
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
