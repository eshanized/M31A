import { updateGlobalFetchTimeouts } from './fetch.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as dnsPromises from 'node:dns/promises';
import type { LookupAddress, LookupAllOptions } from 'node:dns';
import ipaddr from 'ipaddr.js';

const { setGlobalDispatcher, Agent, EnvHttpProxyAgent, mockHolder } =
  vi.hoisted(() => ({
    setGlobalDispatcher: vi.fn(),
    Agent: vi.fn(),
    EnvHttpProxyAgent: vi.fn(),
    mockHolder: {
      buildConnector: vi.fn(() => vi.fn()) as unknown,
    },
  }));

vi.mock('undici', () => ({
  setGlobalDispatcher,
  Agent,
  EnvHttpProxyAgent,
  get buildConnector() {
    return mockHolder.buildConnector;
  },
}));

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}));

// Import after mocks are established
const {
  isPrivateIp,
  isPrivateIpAsync,
  isAddressPrivate,
  fetchWithTimeout,
  readResponseBodyWithLimit,
  getMaxWebFetchResponseBytes,
  PrivateIpError,
  PRIVATE_IP_DNS_CACHE_TTL_MS,
  setGlobalProxy,
  createSafeProxyAgent,
  createSafeAgent,
  validateUrlDestination,
} = await import('./fetch.js');
interface ErrorWithCode extends Error {
  code?: string;
}

describe('fetch utils', () => {
  beforeEach(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.spyOn(global, 'fetch').mockImplementation(vi.fn() as any);
    // Default DNS lookup to return a public IP, or the IP itself if valid
    vi.mocked(
      dnsPromises.lookup as (
        hostname: string,
        options: LookupAllOptions,
      ) => Promise<LookupAddress[]>,
    ).mockImplementation(async (hostname: string) => {
      if (ipaddr.isValid(hostname)) {
        return [{ address: hostname, family: hostname.includes(':') ? 6 : 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    });
    vi.unstubAllEnvs();
    // Make proxy tests hermetic: this environment sets NO_PROXY globally.
    vi.stubEnv('NO_PROXY', '');
    vi.stubEnv('no_proxy', '');
    setGlobalProxy('');
    updateGlobalFetchTimeouts(60000);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('isAddressPrivate', () => {
    it('should identify private IPv4 addresses', () => {
      expect(isAddressPrivate('10.0.0.1')).toBe(true);
      expect(isAddressPrivate('127.0.0.1')).toBe(true);
      expect(isAddressPrivate('172.16.0.1')).toBe(true);
      expect(isAddressPrivate('192.168.1.1')).toBe(true);
    });

    it('should identify non-routable and reserved IPv4 addresses (RFC 6890)', () => {
      expect(isAddressPrivate('0.0.0.0')).toBe(true);
      expect(isAddressPrivate('100.64.0.1')).toBe(true);
      expect(isAddressPrivate('192.0.0.1')).toBe(true);
      expect(isAddressPrivate('192.0.2.1')).toBe(true);
      expect(isAddressPrivate('192.88.99.1')).toBe(true);
      // Benchmark range (198.18.0.0/15)
      expect(isAddressPrivate('198.18.0.0')).toBe(true);
      expect(isAddressPrivate('198.18.0.1')).toBe(true);
      expect(isAddressPrivate('198.19.255.255')).toBe(true);
      expect(isAddressPrivate('198.51.100.1')).toBe(true);
      expect(isAddressPrivate('203.0.113.1')).toBe(true);
      expect(isAddressPrivate('224.0.0.1')).toBe(true);
      expect(isAddressPrivate('240.0.0.1')).toBe(true);
    });

    it('should identify private IPv6 addresses', () => {
      expect(isAddressPrivate('::1')).toBe(true);
      expect(isAddressPrivate('fc00::')).toBe(true);
      expect(isAddressPrivate('fd00::')).toBe(true);
      expect(isAddressPrivate('fe80::')).toBe(true);
      expect(isAddressPrivate('febf::')).toBe(true);
    });

    it('should identify special local addresses', () => {
      expect(isAddressPrivate('0.0.0.0')).toBe(true);
      expect(isAddressPrivate('::')).toBe(true);
      expect(isAddressPrivate('localhost')).toBe(true);
    });

    it('should identify link-local addresses', () => {
      expect(isAddressPrivate('169.254.169.254')).toBe(true);
    });

    it('should identify IPv4-mapped IPv6 private addresses', () => {
      expect(isAddressPrivate('::ffff:127.0.0.1')).toBe(true);
      expect(isAddressPrivate('::ffff:10.0.0.1')).toBe(true);
      expect(isAddressPrivate('::ffff:169.254.169.254')).toBe(true);
      expect(isAddressPrivate('::ffff:192.168.1.1')).toBe(true);
      expect(isAddressPrivate('::ffff:172.16.0.1')).toBe(true);
      expect(isAddressPrivate('::ffff:0.0.0.0')).toBe(true);
      expect(isAddressPrivate('::ffff:100.64.0.1')).toBe(true);
      expect(isAddressPrivate('::ffff:a9fe:101')).toBe(true); // 169.254.1.1
    });

    it('should identify public addresses as non-private', () => {
      expect(isAddressPrivate('8.8.8.8')).toBe(false);
      expect(isAddressPrivate('93.184.216.34')).toBe(false);
      expect(isAddressPrivate('2001:4860:4860::8888')).toBe(false);
      expect(isAddressPrivate('::ffff:8.8.8.8')).toBe(false);
    });
  });

  describe('isPrivateIp', () => {
    it('should identify private IPs in URLs', async () => {
      expect(await isPrivateIp('http://10.0.0.1/')).toBe(true);
      expect(await isPrivateIp('https://127.0.0.1:8080/')).toBe(true);
      expect(await isPrivateIp('http://localhost/')).toBe(true);
      expect(await isPrivateIp('http://[::1]/')).toBe(true);
    });

    it('should identify public IPs in URLs as non-private', async () => {
      expect(await isPrivateIp('http://8.8.8.8/')).toBe(false);
      expect(await isPrivateIp('https://google.com/')).toBe(false);
    });

    it('fails closed promptly when DNS never settles and a timeout is given', async () => {
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(() => new Promise<LookupAddress[]>(() => {}));

      await expect(
        isPrivateIp('https://never-resolves-example.com/', {
          timeoutMs: 25,
        }),
      ).resolves.toBe(true);
    });

    it('fails closed promptly when aborted while DNS is pending', async () => {
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(() => new Promise<LookupAddress[]>(() => {}));

      const controller = new AbortController();
      const pending = isPrivateIp('https://abort-during-dns-example.com/', {
        signal: controller.signal,
      });
      controller.abort();
      await expect(pending).resolves.toBe(true);
    });

    it('coalesces concurrent and recent checks for a hostname into one lookup', async () => {
      let lookups = 0;
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(async () => {
        lookups += 1;
        return [{ address: '93.184.216.34', family: 4 }];
      });

      const url = 'https://coalesce-example.com/page';
      await Promise.all([isPrivateIp(url), isPrivateIp(url)]);
      expect(await isPrivateIp(url)).toBe(false);
      expect(lookups).toBe(1);
    });

    it('re-resolves past the cached verdict when skipCache is set', async () => {
      let lookups = 0;
      let currentAddress = '93.184.216.34';
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(async () => {
        lookups += 1;
        return [{ address: currentAddress, family: 4 }];
      });

      const url = 'https://skip-cache-example.com/page';
      expect(await isPrivateIp(url)).toBe(false);
      expect(await isPrivateIp(url)).toBe(false);
      expect(lookups).toBe(1);

      // DNS rebinding flip: a fresh check must observe the private address
      // even though a "public" verdict is still cached.
      currentAddress = '192.168.1.10';
      expect(await isPrivateIp(url, { skipCache: true })).toBe(true);
      expect(lookups).toBe(2);

      // The standalone gate always resolves fresh.
      expect(await validateUrlDestination(url)).toBe(false);
      expect(lookups).toBe(3);
    });

    it('expires cached verdicts after the TTL', async () => {
      let lookups = 0;
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(async () => {
        lookups += 1;
        return [{ address: '93.184.216.34', family: 4 }];
      });

      const nowSpy = vi.spyOn(Date, 'now');
      let now = 1_000_000;
      nowSpy.mockImplementation(() => now);
      try {
        const url = 'https://ttl-expiry-example.com/page';
        expect(await isPrivateIp(url)).toBe(false);
        expect(lookups).toBe(1);

        now += PRIVATE_IP_DNS_CACHE_TTL_MS - 1_000;
        expect(await isPrivateIp(url)).toBe(false);
        expect(lookups).toBe(1);

        now += 2_000;
        expect(await isPrivateIp(url)).toBe(false);
        expect(lookups).toBe(2);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('fails closed for an unparseable URL', async () => {
      expect(await isPrivateIp('not-a-url')).toBe(true);
      expect(await validateUrlDestination('not-a-url')).toBe(false);
    });

    it('fails closed without starting DNS lookup when signal is already aborted', async () => {
      const lookupMock = vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      );
      lookupMock.mockRejectedValue(new Error('DNS failure'));
      lookupMock.mockClear();

      const controller = new AbortController();
      controller.abort();
      await expect(
        isPrivateIp('https://pre-aborted-dns-example.com/', {
          signal: controller.signal,
        }),
      ).resolves.toBe(true);
      expect(lookupMock).not.toHaveBeenCalled();
    });

    it('bypasses in-flight lookups when skipCache is true', async () => {
      let resolveFirst!: (value: LookupAddress[]) => void;
      let calls = 0;
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(() => {
        calls += 1;
        if (calls === 1) {
          return new Promise<LookupAddress[]>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve([{ address: '192.168.1.10', family: 4 }]);
      });

      const url = 'https://skip-inflight-example.com/page';
      const first = isPrivateIp(url);
      const fresh = isPrivateIp(url, { skipCache: true });

      expect(await fresh).toBe(true);
      expect(calls).toBe(2);

      // Even if the older in-flight lookup resolves "public" later, it must
      // not overwrite the fresher "private" verdict in cache.
      resolveFirst([{ address: '93.184.216.34', family: 4 }]);
      await first;
      expect(await isPrivateIp(url)).toBe(true);
      expect(calls).toBe(2);
    });

    it('does not let an abandoned slow lookup overwrite a newer cached verdict', async () => {
      let resolveSlow!: (value: LookupAddress[]) => void;
      let calls = 0;
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(() => {
        calls += 1;
        if (calls === 1) {
          return new Promise<LookupAddress[]>((resolve) => {
            resolveSlow = resolve;
          });
        }
        return Promise.resolve([{ address: '127.0.0.1', family: 4 }]);
      });

      const url = 'https://abandoned-lookup-example.com/page';
      const controller = new AbortController();
      const abandoned = isPrivateIp(url, { signal: controller.signal });
      controller.abort();
      expect(await abandoned).toBe(true);

      // A newer check runs fresh and caches "private".
      expect(await isPrivateIp(url)).toBe(true);
      expect(calls).toBe(2);

      // Abandoned slow lookup resolves "public" afterwards; cache must stay private.
      resolveSlow([{ address: '93.184.216.34', family: 4 }]);
      await Promise.resolve();
      await Promise.resolve();
      expect(await isPrivateIp(url)).toBe(true);
      expect(calls).toBe(2);
    });
  });

  describe('isPrivateIpAsync', () => {
    it('should identify private IPs directly', async () => {
      expect(await isPrivateIpAsync('http://10.0.0.1/')).toBe(true);
    });

    it('should identify domains resolving to private IPs', async () => {
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(async () => [{ address: '10.0.0.1', family: 4 }]);
      expect(await isPrivateIpAsync('http://malicious.com/')).toBe(true);
    });

    it('should identify domains resolving to public IPs as non-private', async () => {
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(async () => [{ address: '8.8.8.8', family: 4 }]);
      expect(await isPrivateIpAsync('http://google.com/')).toBe(false);
    });

    it('should throw error if DNS resolution fails (fail closed)', async () => {
      vi.mocked(dnsPromises.lookup).mockRejectedValue(new Error('DNS Error'));
      await expect(isPrivateIpAsync('http://unreachable.com/')).rejects.toThrow(
        'Failed to verify if URL resolves to private IP',
      );
    });

    it('should return false for invalid URLs instead of throwing verification error', async () => {
      expect(await isPrivateIpAsync('not-a-url')).toBe(false);
    });
  });

  describe('readResponseBodyWithLimit', () => {
    it('rejects an oversized Content-Length and cancels the response body', async () => {
      const cancel = vi.fn(async () => {});
      const response = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1]));
          },
          cancel,
        }),
        { headers: { 'content-length': '100' } },
      );

      await expect(
        readResponseBodyWithLimit(response, 10),
      ).rejects.toMatchObject({
        code: 'ERR_RESPONSE_TOO_LARGE',
      });
      expect(cancel).toHaveBeenCalled();
    });

    it('limits streamed bodies when Content-Length is missing', async () => {
      const cancel = vi.fn(async () => {});
      const response = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(8));
            controller.enqueue(new Uint8Array(8));
          },
          cancel,
        }),
      );

      await expect(
        readResponseBodyWithLimit(response, 10),
      ).rejects.toMatchObject({
        code: 'ERR_RESPONSE_TOO_LARGE',
      });
      expect(cancel).toHaveBeenCalled();
    });

    it('does not trust an undersized Content-Length header', async () => {
      const response = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(20));
          },
        }),
        { headers: { 'content-length': '1' } },
      );

      await expect(
        readResponseBodyWithLimit(response, 10),
      ).rejects.toMatchObject({
        code: 'ERR_RESPONSE_TOO_LARGE',
      });
    });

    it('counts the decoded bytes exposed by Fetch for compressed responses', async () => {
      const decodedBody = new TextEncoder().encode('x'.repeat(32));
      const response = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(decodedBody);
          },
        }),
        { headers: { 'content-encoding': 'gzip' } },
      );

      await expect(
        readResponseBodyWithLimit(response, 16),
      ).rejects.toMatchObject({ code: 'ERR_RESPONSE_TOO_LARGE' });
    });

    it('returns the body when it is within the configured limit', async () => {
      const response = new Response('safe body');
      const content = await readResponseBodyWithLimit(response, 100);
      expect(content.toString('utf8')).toBe('safe body');
    });

    it('uses the documented default and accepts a safe configured limit', () => {
      expect(getMaxWebFetchResponseBytes()).toBe(10 * 1024 * 1024);
      vi.stubEnv('M31A_WEB_FETCH_MAX_BYTES', '2048');
      expect(getMaxWebFetchResponseBytes()).toBe(2048);
      vi.stubEnv('M31A_WEB_FETCH_MAX_BYTES', '100');
      expect(getMaxWebFetchResponseBytes()).toBe(10 * 1024 * 1024);
    });
  });

  describe('fetchWithTimeout', () => {
    it('should throw FetchError with ETIMEDOUT on an internal timeout', async () => {
      vi.mocked(global.fetch).mockImplementation(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            if (init?.signal) {
              init.signal.addEventListener('abort', () => {
                const error = new Error(
                  'The operation was aborted',
                ) as ErrorWithCode;
                error.name = 'AbortError';
                error.code = 'ABORT_ERR';
                reject(error);
              });
            }
          }),
      );

      await expect(fetchWithTimeout('http://example.com', 50)).rejects.toThrow(
        'Request timed out after 50ms',
      );
    });

    it('should throw an AbortError (not ETIMEDOUT) when the caller signal is aborted', async () => {
      vi.mocked(global.fetch).mockImplementation(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            const rejectWithAbortError = () => {
              const error = new Error('The operation was aborted');
              error.name = 'AbortError';
              // @ts-expect-error - for mocking purposes
              error.code = 'ABORT_ERR';
              reject(error);
            };

            // Handle the case where the signal is already aborted before
            // fetch is called (e.g. controller.abort() called synchronously).
            if (init?.signal?.aborted) {
              rejectWithAbortError();
              return;
            }

            if (init?.signal) {
              init.signal.addEventListener('abort', rejectWithAbortError, {
                once: true,
              });
            }
          }),
      );

      const controller = new AbortController();
      // Abort the external signal before the request even starts
      controller.abort();

      const rejection = fetchWithTimeout('http://example.com', 10_000, {
        signal: controller.signal,
      });

      await expect(rejection).rejects.toMatchObject({ name: 'AbortError' });
      // Must NOT be classified as a timeout
      await expect(rejection).rejects.not.toThrow('timed out');
    });

    it('blocks redirects to private or loopback destinations', async () => {
      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1/admin' },
        }),
      );

      await expect(
        fetchWithTimeout('https://public.example', 1000),
      ).rejects.toBeInstanceOf(PrivateIpError);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('follows public redirects after validating the redirect destination', async () => {
      vi.mocked(global.fetch)
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: 'https://redirected.example/docs' },
          }),
        )
        .mockResolvedValueOnce(new Response('retrieved'));

      const response = await fetchWithTimeout(
        'https://public.example/start',
        1000,
      );

      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect(global.fetch).toHaveBeenNthCalledWith(
        2,
        'https://redirected.example/docs',
        expect.objectContaining({ redirect: 'manual' }),
      );
      await expect(response.text()).resolves.toBe('retrieved');
    });

    it('removes sensitive headers on cross-origin redirects', async () => {
      vi.mocked(global.fetch)
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: 'https://other-origin.example/private' },
          }),
        )
        .mockResolvedValueOnce(new Response('ok'));

      const redirectedResponse = await fetchWithTimeout(
        'https://public.example/start',
        1000,
        {
          headers: {
            Authorization: 'Bearer secret',
            Cookie: 'session=secret',
            'X-Api-Key': 'api-secret',
            'X-Request-Id': 'safe-to-forward',
          },
        },
      );
      await redirectedResponse.text();

      const redirectedOptions = vi.mocked(global.fetch).mock.calls[1][1];
      const redirectedHeaders = new Headers(redirectedOptions?.headers);
      expect(redirectedHeaders.has('authorization')).toBe(false);
      expect(redirectedHeaders.has('cookie')).toBe(false);
      expect(redirectedHeaders.has('x-api-key')).toBe(false);
      expect(redirectedHeaders.has('x-request-id')).toBe(false);
    });

    it('rejects HTTPS redirects that downgrade to plain HTTP', async () => {
      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'http://downgrade.example/page' },
        }),
      );

      await expect(
        fetchWithTimeout('https://public.example/start', 1000),
      ).rejects.toThrow('Refusing an HTTPS-to-HTTP redirect');
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('preserves credentials for a same-origin redirect', async () => {
      vi.mocked(global.fetch)
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: '/next' },
          }),
        )
        .mockResolvedValueOnce(new Response('same origin'));

      const response = await fetchWithTimeout(
        'https://public.example/start',
        1000,
        { headers: { Authorization: 'Bearer same-origin-secret' } },
      );
      await response.text();

      const redirectedHeaders = new Headers(
        vi.mocked(global.fetch).mock.calls[1][1]?.headers,
      );
      expect(redirectedHeaders.get('authorization')).toBe(
        'Bearer same-origin-secret',
      );
    });

    it('strips credentials when the redirect changes only the port', async () => {
      vi.mocked(global.fetch)
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: 'https://public.example:8443/private' },
          }),
        )
        .mockResolvedValueOnce(new Response('other port'));

      const response = await fetchWithTimeout(
        'https://public.example/start',
        1000,
        { headers: { Authorization: 'Bearer port-secret' } },
      );
      await response.text();

      const redirectedHeaders = new Headers(
        vi.mocked(global.fetch).mock.calls[1][1]?.headers,
      );
      expect(redirectedHeaders.has('authorization')).toBe(false);
    });

    it('strips credentials when an HTTP redirect upgrades to HTTPS', async () => {
      vi.mocked(global.fetch)
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: 'https://secure.example/private' },
          }),
        )
        .mockResolvedValueOnce(new Response('secure destination'));

      const response = await fetchWithTimeout(
        'http://public.example/start',
        1000,
        { headers: { 'X-Api-Key': 'api-secret' } },
      );
      await response.text();

      const redirectedHeaders = new Headers(
        vi.mocked(global.fetch).mock.calls[1][1]?.headers,
      );
      expect(redirectedHeaders.has('x-api-key')).toBe(false);
    });

    it.each([
      {
        status: 301,
        method: 'POST',
        expectedMethod: 'GET',
        expectedBody: undefined,
      },
      {
        status: 302,
        method: 'POST',
        expectedMethod: 'GET',
        expectedBody: undefined,
      },
      {
        status: 303,
        method: 'PUT',
        expectedMethod: 'GET',
        expectedBody: undefined,
      },
      {
        status: 303,
        method: 'HEAD',
        expectedMethod: 'HEAD',
        expectedBody: undefined,
      },
      {
        status: 307,
        method: 'POST',
        expectedMethod: 'POST',
        expectedBody: 'payload',
      },
      {
        status: 308,
        method: 'PUT',
        expectedMethod: 'PUT',
        expectedBody: 'payload',
      },
    ])(
      'applies HTTP redirect semantics for $status $method',
      async ({ status, method, expectedMethod, expectedBody }) => {
        vi.mocked(global.fetch)
          .mockResolvedValueOnce(
            new Response(null, {
              status,
              headers: { location: 'https://public.example/next' },
            }),
          )
          .mockResolvedValueOnce(new Response('done'));

        const response = await fetchWithTimeout(
          'https://public.example/start',
          1000,
          {
            method,
            ...(method === 'HEAD' ? {} : { body: 'payload' }),
          },
        );
        await response.text();

        const redirectedOptions = vi.mocked(global.fetch).mock.calls[1][1];
        expect(redirectedOptions?.method).toBe(expectedMethod);
        expect(redirectedOptions?.body).toBe(expectedBody);
      },
    );

    it('rejects a redirect loop', async () => {
      vi.mocked(global.fetch).mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { location: 'https://public.example/start' },
        }),
      );

      await expect(
        fetchWithTimeout('https://public.example/start', 1000),
      ).rejects.toMatchObject({ code: 'ERR_REDIRECT_LOOP' });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('enforces a finite redirect limit', async () => {
      let redirectIndex = 0;
      vi.mocked(global.fetch).mockImplementation(async () => {
        redirectIndex++;
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://public.example/redirect-' + redirectIndex,
          },
        });
      });

      await expect(
        fetchWithTimeout('https://public.example/start', 1000),
      ).rejects.toMatchObject({ code: 'ERR_TOO_MANY_REDIRECTS' });
      expect(global.fetch).toHaveBeenCalledTimes(6);
    });

    it('reuses a single proxy dispatcher for every redirect hop', async () => {
      setGlobalProxy('http://proxy.example.com');
      vi.mocked(global.fetch)
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: 'https://public.example/next' },
          }),
        )
        .mockResolvedValueOnce(new Response('proxied'));

      const response = await fetchWithTimeout(
        'https://public.example/start',
        1000,
      );
      await response.text();

      const firstDispatcher = (
        vi.mocked(global.fetch).mock.calls[0][1] as RequestInit & {
          dispatcher?: unknown;
        }
      ).dispatcher;
      const nextDispatcher = (
        vi.mocked(global.fetch).mock.calls[1][1] as RequestInit & {
          dispatcher?: unknown;
        }
      ).dispatcher;
      expect(firstDispatcher).toBe(nextDispatcher);
    });

    it('preserves the redirect flag on a followed HEAD response with no body', async () => {
      vi.mocked(global.fetch)
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: 'https://public.example/final' },
          }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      const response = await fetchWithTimeout(
        'https://public.example/start',
        1000,
        { method: 'HEAD' },
      );

      expect(response.status).toBe(204);
      expect(response.redirected).toBe(true);
      expect(response.url).toBe('https://public.example/final');
    });

    it('propagates cancellation while waiting on the initial request', async () => {
      const controller = new AbortController();
      let markFetchStarted!: () => void;
      const fetchStarted = new Promise<void>((resolve) => {
        markFetchStarted = resolve;
      });
      vi.mocked(global.fetch).mockImplementationOnce(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            markFetchStarted();
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          }),
      );

      const pending = fetchWithTimeout('https://slow-request.example/', 1000, {
        signal: controller.signal,
      });
      await fetchStarted;
      controller.abort('caller cancelled');

      await expect(pending).rejects.toMatchObject({
        name: 'AbortError',
        cause: 'caller cancelled',
      });
    });

    it('propagates cancellation during redirect validation', async () => {
      const controller = new AbortController();
      let markRedirectLookupStarted!: () => void;
      const redirectLookupStarted = new Promise<void>((resolve) => {
        markRedirectLookupStarted = resolve;
      });
      vi.mocked(
        dnsPromises.lookup as (
          hostname: string,
          options: LookupAllOptions,
        ) => Promise<LookupAddress[]>,
      ).mockImplementation(async (hostname: string) => {
        if (hostname === 'redirect-pending.example') {
          markRedirectLookupStarted();
          return new Promise<LookupAddress[]>(() => {});
        }
        return [{ address: '93.184.216.34', family: 4 }];
      });
      vi.mocked(global.fetch).mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://redirect-pending.example/next' },
        }),
      );

      const pending = fetchWithTimeout('https://public.example/start', 1000, {
        signal: controller.signal,
      });
      await redirectLookupStarted;
      controller.abort('cancelled during redirect');

      await expect(pending).rejects.toMatchObject({
        name: 'AbortError',
        cause: 'cancelled during redirect',
      });
    });

    it('keeps the overall timeout active while the response body is read', async () => {
      vi.mocked(global.fetch).mockImplementationOnce(async (_input, init) => {
        const signal = init?.signal;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('partial'));
            signal?.addEventListener(
              'abort',
              () => controller.error(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          },
        });
        return new Response(body);
      });

      const response = await fetchWithTimeout('https://slow-body.example', 50);
      const bodyPromise = response.text();
      await expect(bodyPromise).rejects.toThrow('Request timed out after 50ms');
    });

    it('should route dispatcher to createSafeProxyAgent when proxy is configured', async () => {
      setGlobalProxy('http://proxy.example.com');
      vi.mocked(global.fetch).mockResolvedValueOnce(new Response('OK'));

      const response = await fetchWithTimeout('http://example.com', 10_000);
      await response.text();

      expect(global.fetch).toHaveBeenCalledWith(
        'http://example.com',
        expect.objectContaining({
          dispatcher: expect.any(Object),
        }),
      );
    });
  });

  describe('updateGlobalFetchTimeouts', () => {
    it('should scale bodyTimeout up alongside headersTimeout on global Agent and safe Agent when no proxy is set', () => {
      updateGlobalFetchTimeouts(900000);

      expect(Agent).toHaveBeenCalledWith({
        headersTimeout: 900000,
        bodyTimeout: 900000,
        connect: expect.any(Function),
      });
      expect(Agent).toHaveBeenLastCalledWith({
        headersTimeout: 900000,
        bodyTimeout: 900000,
      });
      expect(setGlobalDispatcher).toHaveBeenCalledTimes(1);
    });

    it('should scale bodyTimeout up on EnvHttpProxyAgent when a proxy is active or created', () => {
      setGlobalProxy('http://proxy.example.com');
      vi.clearAllMocks();

      updateGlobalFetchTimeouts(900000);

      expect(EnvHttpProxyAgent).toHaveBeenCalledWith({
        httpProxy: 'http://proxy.example.com',
        httpsProxy: 'http://proxy.example.com',
        noProxy: '',
        headersTimeout: 900000,
        bodyTimeout: 900000,
      });

      vi.clearAllMocks();
      createSafeProxyAgent('http://proxy.example.com');
      expect(EnvHttpProxyAgent).toHaveBeenCalledWith({
        httpProxy: 'http://proxy.example.com',
        httpsProxy: 'http://proxy.example.com',
        noProxy: '',
        headersTimeout: 900000,
        bodyTimeout: 900000,
      });
    });

    it('should preserve the 300s bodyTimeout floor when timeout is below 300000ms and reset after a higher timeout', () => {
      updateGlobalFetchTimeouts(900000);
      expect(Agent).toHaveBeenLastCalledWith({
        headersTimeout: 900000,
        bodyTimeout: 900000,
      });

      updateGlobalFetchTimeouts(120000);
      expect(Agent).toHaveBeenLastCalledWith({
        headersTimeout: 120000,
        bodyTimeout: 300000,
      });
    });

    it('should allow an explicit bodyTimeoutMs override both above and below the 300s default', () => {
      updateGlobalFetchTimeouts(60000, 1200000);
      expect(Agent).toHaveBeenLastCalledWith({
        headersTimeout: 60000,
        bodyTimeout: 1200000,
      });

      updateGlobalFetchTimeouts(60000, 150000);
      expect(Agent).toHaveBeenLastCalledWith({
        headersTimeout: 60000,
        bodyTimeout: 150000,
      });
    });

    it('should throw RangeError for invalid headers or body timeout values', () => {
      for (const invalid of [0, -100, NaN, Infinity]) {
        expect(() => updateGlobalFetchTimeouts(invalid)).toThrow(RangeError);
        expect(() => updateGlobalFetchTimeouts(60000, invalid)).toThrow(
          RangeError,
        );
      }
    });
  });

  describe('setGlobalProxy', () => {
    it('should configure EnvHttpProxyAgent with experiment flag timeout and noProxy', () => {
      const proxyUrl = ' http://proxy.example.com ';
      const noProxyValue = ' localhost,127.0.0.1 ';
      vi.stubEnv('NO_PROXY', noProxyValue);

      updateGlobalFetchTimeouts(45773134);
      setGlobalProxy(proxyUrl);

      expect(EnvHttpProxyAgent).toHaveBeenCalledWith({
        httpProxy: 'http://proxy.example.com',
        httpsProxy: 'http://proxy.example.com',
        noProxy: 'localhost,127.0.0.1',
        headersTimeout: 45773134,
        bodyTimeout: 45773134,
      });
      expect(setGlobalDispatcher).toHaveBeenCalled();
    });

    it('should fall back to no_proxy if NO_PROXY is not set', () => {
      const proxyUrl = 'http://proxy.example.com';
      const noProxyValue = 'localhost,127.0.0.1';
      vi.stubEnv('NO_PROXY', undefined);
      vi.stubEnv('no_proxy', noProxyValue);

      setGlobalProxy(proxyUrl);

      expect(EnvHttpProxyAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          noProxy: noProxyValue,
        }),
      );
    });

    it('should handle empty NO_PROXY', () => {
      const proxyUrl = 'http://proxy.example.com';
      vi.stubEnv('NO_PROXY', '');

      setGlobalProxy(proxyUrl);

      expect(EnvHttpProxyAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          noProxy: '',
        }),
      );
    });

    it('should handle multi-entry NO_PROXY with trimming', () => {
      const proxyUrl = 'http://proxy.example.com';
      const noProxyValue = '  google.com, 127.0.0.1 , localhost  ';
      vi.stubEnv('NO_PROXY', noProxyValue);

      setGlobalProxy(proxyUrl);

      expect(EnvHttpProxyAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          noProxy: 'google.com, 127.0.0.1 , localhost',
        }),
      );
    });

    it('should clear currentProxy and restore standard Agent when given an empty string', () => {
      setGlobalProxy('http://proxy.example.com');
      vi.clearAllMocks();

      updateGlobalFetchTimeouts(900000);
      setGlobalProxy('   ');

      expect(Agent).toHaveBeenLastCalledWith({
        headersTimeout: 900000,
        bodyTimeout: 900000,
      });
      expect(setGlobalDispatcher).toHaveBeenCalled();
    });
  });

  describe('createSafeProxyAgent', () => {
    it('should create an EnvHttpProxyAgent with trimmed values and default timeouts', () => {
      const proxyUrl = ' http://proxy.example.com ';
      const noProxyValue = ' localhost,127.0.0.1 ';
      vi.stubEnv('NO_PROXY', noProxyValue);

      createSafeProxyAgent(proxyUrl);

      expect(EnvHttpProxyAgent).toHaveBeenCalledWith({
        httpProxy: 'http://proxy.example.com',
        httpsProxy: 'http://proxy.example.com',
        noProxy: 'localhost,127.0.0.1',
        headersTimeout: 60000,
        bodyTimeout: 300000,
      });
    });
  });

  describe('createSafeAgent', () => {
    it('should instantiate undici.Agent with connect handler bound', () => {
      createSafeAgent();
      expect(Agent).toHaveBeenCalledWith(
        expect.objectContaining({
          connect: expect.any(Function),
        }),
      );
    });

    it('should throw fail-closed error if buildConnector is unavailable', () => {
      const original = mockHolder.buildConnector;
      mockHolder.buildConnector = undefined;
      try {
        expect(() => createSafeAgent()).toThrow(
          'Security initialization failed: undici.buildConnector is not available.',
        );
      } finally {
        mockHolder.buildConnector = original;
      }
    });
  });
});
