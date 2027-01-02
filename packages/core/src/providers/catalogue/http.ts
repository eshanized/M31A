/**
 * Safe HTTP JSON fetcher for provider model discovery endpoints.
 */

import {
  ProviderDiscoveryError,
  classifyHttpDiscoveryError,
  classifyNetworkDiscoveryError,
} from '../errors.js';
import { mergeHeadersCaseInsensitive } from '../types.js';

export const DEFAULT_DISCOVERY_TIMEOUT_MS = 10_000;
export const MAX_DISCOVERY_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MiB

export interface FetchDiscoveryJsonOptions {
  providerId: string;
  url: string;
  apiKey?: string;
  headers?: Record<string, string>;
  etag?: string;
  timeoutMs?: number;
  maxBytes?: number;
  /** Top-level array key expected in the provider's discovery response. */
  responseArrayKey?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface FetchDiscoveryJsonResult {
  notModified: boolean;
  etag?: string;
  payload?: Record<string, unknown>;
}

export interface ProbeProviderAuthOptions {
  providerId: string;
  url: string;
  apiKey: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function readResponseTextBounded(
  res: Response,
  maxBytes: number,
  providerId: string,
): Promise<string> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      throw new ProviderDiscoveryError({
        providerId,
        code: 'invalid_response',
        retryable: false,
        message: `Discovery response from "${providerId}" exceeded size limit (${declaredBytes} bytes > ${maxBytes} bytes)`,
      });
    }
  }

  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new ProviderDiscoveryError({
        providerId,
        code: 'invalid_response',
        retryable: false,
        message: `Discovery response from "${providerId}" exceeded size limit (${maxBytes} bytes)`,
      });
    }
    return text;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ProviderDiscoveryError({
          providerId,
          code: 'invalid_response',
          retryable: false,
          message: `Discovery response from "${providerId}" exceeded size limit (${maxBytes} bytes)`,
        });
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function fetchDiscoveryJson(
  options: FetchDiscoveryJsonOptions,
): Promise<FetchDiscoveryJsonResult> {
  const {
    providerId,
    url,
    apiKey,
    headers,
    etag,
    timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS,
    maxBytes = MAX_DISCOVERY_RESPONSE_BYTES,
    responseArrayKey = 'data',
    signal,
    fetchImpl = fetch,
  } = options;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new ProviderDiscoveryError({
      providerId,
      code: 'invalid_response',
      retryable: false,
      message: `Invalid discovery URL for "${providerId}"`,
    });
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new ProviderDiscoveryError({
      providerId,
      code: 'invalid_response',
      retryable: false,
      message: `Unsupported discovery URL protocol for "${providerId}": ${parsedUrl.protocol}`,
    });
  }

  const requestHeaders = mergeHeadersCaseInsensitive(
    { Accept: 'application/json' },
    headers,
    apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
    etag ? { 'If-None-Match': etag } : undefined,
  );

  const controller = new AbortController();
  let timedOut = false;
  const timeoutHandle =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;

  const onCallerAbort = () => {
    controller.abort();
  };
  if (signal) {
    if (signal.aborted) {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      throw new ProviderDiscoveryError({
        providerId,
        code: 'network_timeout',
        retryable: true,
        message: `Discovery request cancelled for "${providerId}"`,
      });
    }
    signal.addEventListener('abort', onCallerAbort, { once: true });
  }

  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: requestHeaders,
      signal: controller.signal,
    });

    const responseEtag = res.headers.get('etag')?.trim() || etag;

    if (res.status === 304) {
      return {
        notModified: true,
        etag: responseEtag,
      };
    }

    if (!res.ok) {
      const errText = await readResponseTextBounded(
        res,
        Math.min(maxBytes, 64 * 1024),
        providerId,
      ).catch(() => '');
      throw classifyHttpDiscoveryError(
        providerId,
        res.status,
        errText,
        res.headers,
        apiKey,
      );
    }

    const rawText = await readResponseTextBounded(res, maxBytes, providerId);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      throw new ProviderDiscoveryError({
        providerId,
        code: 'invalid_json',
        retryable: false,
        cause: error,
        message: `Provider "${providerId}" returned invalid JSON from discovery endpoint`,
      });
    }

    if (!isPlainRecord(parsed) || !Array.isArray(parsed[responseArrayKey])) {
      throw new ProviderDiscoveryError({
        providerId,
        code: 'invalid_response',
        retryable: false,
        message: `Provider "${providerId}" returned an invalid discovery response structure (expected { ${responseArrayKey}: [...] })`,
      });
    }

    return {
      notModified: false,
      etag: res.headers.get('etag')?.trim() || undefined,
      payload: parsed,
    };
  } catch (error) {
    if (error instanceof ProviderDiscoveryError) {
      throw error;
    }
    if (timedOut) {
      throw new ProviderDiscoveryError({
        providerId,
        code: 'network_timeout',
        retryable: true,
        cause: error,
        message: `Model discovery timed out after ${timeoutMs}ms for "${providerId}"`,
      });
    }
    throw classifyNetworkDiscoveryError(providerId, error, apiKey);
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
    signal?.removeEventListener('abort', onCallerAbort);
  }
}

/**
 * Probes an authenticated provider endpoint to verify the API key is accepted.
 *
 * Some providers (OpenRouter, RapidRouter) serve a public `/models` catalogue
 * that returns 200 even for an invalid key, so model discovery alone cannot
 * distinguish a working key from a revoked one. This probe hits the provider's
 * authenticated key-info endpoint first. Only 401/403 are treated as fatal
 * auth failures; unsupported endpoints (404/405) and transient probe issues
 * are ignored so model discovery still runs and reports its own result.
 */
export async function probeProviderAuth(
  options: ProbeProviderAuthOptions,
): Promise<void> {
  const {
    providerId,
    url,
    apiKey,
    headers,
    timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS,
    signal,
    fetchImpl = fetch,
  } = options;

  const requestHeaders = mergeHeadersCaseInsensitive(
    { Accept: 'application/json' },
    headers,
    { Authorization: `Bearer ${apiKey}` },
  );

  const controller = new AbortController();
  let timedOut = false;
  const timeoutHandle =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;
  const onCallerAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      return;
    }
    signal.addEventListener('abort', onCallerAbort, { once: true });
  }

  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: requestHeaders,
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      const errText = await readResponseTextBounded(
        res,
        Math.min(MAX_DISCOVERY_RESPONSE_BYTES, 64 * 1024),
        providerId,
      ).catch(() => '');
      throw classifyHttpDiscoveryError(
        providerId,
        res.status,
        errText,
        res.headers,
        apiKey,
      );
    }
    // Drain/cancel the probe body; nothing else from it is needed.
    await res.body?.cancel().catch(() => undefined);
  } catch (error) {
    if (error instanceof ProviderDiscoveryError) {
      throw error;
    }
    // Transient/unreachable probe must not block model discovery; the models
    // request will surface a real network/auth error if the endpoint is down.
    if (timedOut) {
      return;
    }
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    signal?.removeEventListener('abort', onCallerAbort);
  }
}
