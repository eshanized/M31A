/**
 * Provider-specific discovery and runtime errors.
 *
 * Never includes credentials or raw Authorization headers in messages or metadata.
 */

import { redactSecret } from '../core/apiKeyCredentialStorage.js';

export type ProviderErrorCode =
  | 'missing_api_key'
  | 'missing_account_id'
  | 'invalid_credentials'
  | 'insufficient_permissions'
  | 'insufficient_credits'
  | 'unsupported_discovery_endpoint'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'network_timeout'
  | 'network_error'
  | 'invalid_json'
  | 'invalid_response'
  | 'empty_catalogue'
  | 'malformed_model_entry'
  | 'deprecated_model'
  | 'model_unavailable';

export interface ProviderDiscoveryErrorOptions {
  providerId: string;
  code: ProviderErrorCode;
  message: string;
  status?: number;
  retryAfterMs?: number;
  retryable?: boolean;
  cause?: unknown;
}

export class ProviderDiscoveryError extends Error {
  readonly providerId: string;
  readonly code: ProviderErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly retryable: boolean;

  constructor(options: ProviderDiscoveryErrorOptions) {
    super(redactSecret(options.message), { cause: options.cause });
    this.name = 'ProviderDiscoveryError';
    this.providerId = options.providerId;
    this.code = options.code;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.retryable =
      options.retryable ?? isTransientProviderErrorCode(options.code);
  }
}

export function isTransientProviderErrorCode(code: ProviderErrorCode): boolean {
  switch (code) {
    case 'rate_limited':
    case 'provider_unavailable':
    case 'network_timeout':
    case 'network_error':
      return true;
    case 'missing_api_key':
    case 'missing_account_id':
    case 'invalid_credentials':
    case 'insufficient_permissions':
    case 'insufficient_credits':
    case 'unsupported_discovery_endpoint':
    case 'invalid_json':
    case 'invalid_response':
    case 'empty_catalogue':
    case 'malformed_model_entry':
    case 'deprecated_model':
    case 'model_unavailable':
    default:
      return false;
  }
}

/**
 * Parses HTTP `Retry-After-Ms` or `Retry-After` (delta-seconds or HTTP-date) into milliseconds.
 */
export function parseRetryAfterMs(
  headers?: Headers | null,
): number | undefined {
  if (!headers) {
    return undefined;
  }
  const rawMs = headers.get('retry-after-ms')?.trim();
  if (rawMs) {
    const ms = Number(rawMs);
    if (Number.isFinite(ms) && ms >= 0) {
      return Math.round(ms);
    }
  }
  const raw = headers.get('retry-after')?.trim();
  if (!raw) {
    return undefined;
  }
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    return delta > 0 ? delta : 0;
  }
  return undefined;
}

interface ErrorPayloadShape {
  error?: unknown;
  errors?: unknown;
  message?: unknown;
  detail?: unknown;
  title?: unknown;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

function extractSafeErrorDetail(bodyText: string, secret?: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) {
    return '';
  }
  let detail = trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isPlainRecord(parsed)) {
      const record: ErrorPayloadShape = parsed;
      const err = record.error;
      let candidate: string | undefined;
      if (isPlainRecord(err)) {
        const nested: ErrorPayloadShape = err;
        const message = nonEmptyString(nested.message);
        const metadata = isPlainRecord(err['metadata'])
          ? err['metadata']
          : undefined;
        // Gateways such as OpenRouter return a generic top-level message
        // ("Provider returned error") and put the actionable cause in
        // error.metadata.raw. Surface it instead of failing opaque.
        const raw = metadata ? nonEmptyString(metadata['raw']) : undefined;
        if (message && raw && raw !== message) {
          candidate = `${message}: ${raw}`;
        } else {
          candidate =
            raw ??
            message ??
            nonEmptyString(nested.detail) ??
            nonEmptyString(nested.title);
        }
      } else if (Array.isArray(record.errors) && record.errors.length > 0) {
        const firstErr: unknown = record.errors[0];
        if (isPlainRecord(firstErr)) {
          const nestedErr: ErrorPayloadShape = firstErr;
          candidate = nonEmptyString(nestedErr.message);
        }
      } else if (typeof record.message === 'string') {
        candidate = nonEmptyString(record.message);
      } else {
        // NVIDIA NIM and similar APIs use top-level { title, detail }.
        const title = nonEmptyString(record.title);
        const detailField = nonEmptyString(record.detail);
        candidate =
          title && detailField
            ? `${title}: ${detailField}`
            : (detailField ?? title);
      }
      if (candidate) {
        detail = candidate;
      }
    }
  } catch {
    // Keep raw text snippet when response is not JSON.
  }
  const redacted = redactSecret(detail, secret);
  return redacted.length > 500 ? `${redacted.slice(0, 497)}...` : redacted;
}

export function classifyHttpDiscoveryError(
  providerId: string,
  status: number,
  bodyText: string,
  headers?: Headers | null,
  apiKey?: string,
): ProviderDiscoveryError {
  const detail = extractSafeErrorDetail(bodyText, apiKey);
  const suffix = detail ? `: ${detail}` : '';
  const retryAfterMs = parseRetryAfterMs(headers);

  if (status === 400 || status === 422) {
    return new ProviderDiscoveryError({
      providerId,
      code: 'invalid_response',
      status,
      retryable: false,
      message: `Provider "${providerId}" rejected the discovery request (HTTP ${status})${suffix}`,
    });
  }
  if (status === 401) {
    return new ProviderDiscoveryError({
      providerId,
      code: 'invalid_credentials',
      status,
      retryable: false,
      message: `Authentication failed for "${providerId}" (HTTP 401)${suffix}`,
    });
  }
  if (status === 402) {
    return new ProviderDiscoveryError({
      providerId,
      code: 'insufficient_credits',
      status,
      retryable: false,
      message: `Insufficient credits or provider budget for "${providerId}" (HTTP 402)${suffix}`,
    });
  }
  if (status === 403) {
    return new ProviderDiscoveryError({
      providerId,
      code: 'insufficient_permissions',
      status,
      retryable: false,
      message: `Insufficient permissions for "${providerId}" (HTTP 403)${suffix}`,
    });
  }
  if (status === 404) {
    return new ProviderDiscoveryError({
      providerId,
      code: 'unsupported_discovery_endpoint',
      status,
      retryable: false,
      message: `Discovery endpoint not found for "${providerId}" (HTTP 404)${suffix}`,
    });
  }
  if (status === 408) {
    return new ProviderDiscoveryError({
      providerId,
      code: 'network_timeout',
      status,
      retryable: true,
      message: `Request timed out for "${providerId}" (HTTP 408)${suffix}`,
    });
  }
  if (status === 429) {
    return new ProviderDiscoveryError({
      providerId,
      code: 'rate_limited',
      status,
      retryAfterMs,
      retryable: true,
      message: `Rate limit exceeded for "${providerId}" (HTTP 429)${
        retryAfterMs !== undefined
          ? `; retry after ${Math.ceil(retryAfterMs / 1000)}s`
          : ''
      }${suffix}`,
    });
  }
  if (status >= 500 && status <= 599) {
    return new ProviderDiscoveryError({
      providerId,
      code: 'provider_unavailable',
      status,
      retryAfterMs,
      retryable: true,
      message: `Provider "${providerId}" is temporarily unavailable (HTTP ${status})${suffix}`,
    });
  }

  return new ProviderDiscoveryError({
    providerId,
    code: 'provider_unavailable',
    status,
    retryAfterMs,
    retryable: false,
    message: `Provider "${providerId}" returned HTTP ${status}${suffix}`,
  });
}

export function classifyNetworkDiscoveryError(
  providerId: string,
  error: unknown,
  apiKey?: string,
): ProviderDiscoveryError {
  if (error instanceof ProviderDiscoveryError) {
    return error;
  }
  const rawMessage = error instanceof Error ? error.message : String(error);
  const safeMessage = redactSecret(rawMessage, apiKey);
  const isTimeout =
    (error instanceof Error &&
      (error.name === 'AbortError' || error.name === 'TimeoutError')) ||
    /timeout|timed out|ETIMEDOUT/i.test(safeMessage);

  return new ProviderDiscoveryError({
    providerId,
    code: isTimeout ? 'network_timeout' : 'network_error',
    retryable: true,
    cause: error,
    message: isTimeout
      ? `Model discovery timed out for "${providerId}": ${safeMessage}`
      : `Network error discovering models for "${providerId}": ${safeMessage}`,
  });
}
