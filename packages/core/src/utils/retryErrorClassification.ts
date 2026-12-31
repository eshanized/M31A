/**
 * Provider-agnostic error classification for retry decisions.
 *
 * This module is deliberately pure and self-contained: it walks plain object
 * shapes found on *unknown* errors and never imports an SDK, reads the
 * filesystem, or mutates its input. Provider-specific adapters can pass any
 * error they like (structured errors, flattened messages, gateway JSON, ...)
 * and get one of four stable classes back.
 *
 * The four classes drive the retry layers:
 * - `auth` and `context_window_exceeded` are terminal for a repeated request;
 * - `transient` may be retried (with backoff) by a bounded layer;
 * - `non_retryable` is everything else (client errors, blocked content, ...).
 */

export type RetryErrorClass =
  'auth' | 'context_window_exceeded' | 'transient' | 'non_retryable';

/** Provider codes that unambiguously identify a context-window overflow. */
const CONTEXT_WINDOW_CODES = new Set([
  'context_length_exceeded',
  'context_window_exceeded',
  'max_context_length_exceeded',
]);

/**
 * Wire messages providers use for context-window overflow. Status codes alone
 * are not enough: a 400 can mean anything, so a message (or an explicit code)
 * is required before we call an error an overflow.
 */
const CONTEXT_WINDOW_PATTERNS = [
  /\bcontext\s*(?:length|window|limit)\b/i,
  /\bmaximum\s*context\b/i,
  /\b(?:input\s*)?tokens?\s+exceeds?\b/i,
  /\btoo\s*many\s*tokens?\b/i,
  /\binput\s+is\s+too\s+long\b/i,
  /\bprompt\s+is\s+too\s+long\b/i,
  /reduce\s+the\s+length\s+of\s+the\s+messages\s+or\s+completion/i,
  /requested\s+input\s+length\s+.*exceeds\s+.*maximum/i,
];

/**
 * Throughput/quota failures also talk about tokens being "exceeded". These
 * veto a context-window verdict so a rate limit never turns into a
 * "compact and retry" loop.
 */
const RATE_LIMIT_PATTERNS = [
  /rate[\s_-]?limit/i,
  /per[\s_-]?minute\b/i,
  /tokens?\s+per\s+minute/i,
];

/** Overflow rejections arrive as invalid-request-family statuses. */
const CONTEXT_WINDOW_STATUSES = new Set([400, 413, 422]);
/** Credential rejections are identified by status only, never by message text. */
const AUTH_STATUSES = new Set([401, 403]);

/**
 * HTTP statuses that a bounded retry may plausibly recover from. `499` is
 * included for parity with M31A's legacy retry predicate; transient 5xx codes
 * are retryable while permanent 5xx codes (501, 505, 511) are excluded.
 */
const TRANSIENT_STATUSES = new Set([
  408, 409, 425, 429, 499, 500, 502, 503, 504, 529,
]);

const PERMANENT_5XX_STATUSES = new Set([501, 505, 511]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

const NON_RETRYABLE_NETWORK_CODES = new Set([
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'EHOSTDOWN',
  'EACCES',
  'EPERM',
  'ERR_INVALID_URL',
  'UND_ERR_INVALID_ARG',
  'UND_ERR_NOT_SUPPORTED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_UNTRUSTED',
]);

/** OpenSSL reason strings vary between versions; match the stable suffix. */
const SSL_BAD_RECORD_MAC_PATTERN = /^ERR_SSL_.*BAD_RECORD_MAC/i;

/** Statusless provider quirk: a gateways forwards an upstream failure as text. */
const PROVIDER_RETURNED_ERROR_PATTERN = /provider returned error/i;

/**
 * OpenRouter-style upstream failures: the gateway's top-level message is a
 * generic "Provider returned error" and the cause lives in
 * `error.metadata.raw` ("<model> is temporarily rate-limited upstream...").
 * Such a 429 comes from an upstream provider's shared pool, so re-issuing
 * the identical request a few seconds later cannot succeed — fail fast
 * instead of classifying it as a retryable own-key rate limit.
 */
const UPSTREAM_SHARED_POOL_RATE_LIMIT_PATTERNS = [
  /temporarily rate-limited upstream/i,
  /upstream_provider_shared_pool/,
];
const FETCH_FAILED_PATTERN = /\bfetch failed\b/i;
const INCOMPLETE_JSON_PATTERN = /\bincomplete json segment\b/i;

const MAX_WALK_DEPTH = 8;

/** Keys whose values may carry another status number. */
const STATUS_KEYS = ['status', 'statusCode', 'code'] as const;
/** Keys whose values may carry a provider code/type/name. */
const CODE_KEYS = ['code', 'type', 'name'] as const;
/** Keys whose values carry nested error detail. */
const DETAIL_KEYS = [
  'message',
  'detail',
  'error_message',
  'error',
  'errors',
  'cause',
  'responseBody',
  'data',
  'value',
  'param',
  // Gateway errors (e.g. OpenRouter) nest the actionable cause under
  // error.metadata.raw, behind a generic top-level message.
  'metadata',
  'raw',
] as const;

interface ErrorSignals {
  messages: string[];
  statuses: Set<number>;
  codes: Set<string>;
  explicitlyNonRetryable: boolean;
}

function recordStatus(signals: ErrorSignals, value: unknown): void {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d{3}$/.test(value.trim())
        ? Number(value.trim())
        : undefined;
  if (numeric !== undefined && numeric >= 100 && numeric <= 599) {
    signals.statuses.add(numeric);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function tryParseJsonObject(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Walk an error-like value and collect only the signals classification needs.
 * Cycles and JSON-in-JSON payloads are handled; the depth cap keeps a hostile
 * error object from exhausting the stack.
 */
function collectSignals(
  value: unknown,
  signals: ErrorSignals,
  visited: Set<unknown>,
  depth: number,
): void {
  if (value == null || depth > MAX_WALK_DEPTH) {
    return;
  }

  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) {
      return;
    }
    signals.messages.push(text);
    const parsed = tryParseJsonObject(text);
    if (parsed !== undefined && typeof parsed === 'object') {
      collectSignals(parsed, signals, visited, depth + 1);
    } else {
      // Even a non-JSON message can embed `"code": 400`.
      const embedded = text.match(/"(?:code|status)"\s*:\s*"?(\d{3})"?/);
      if (embedded) {
        recordStatus(signals, embedded[1]);
      }
    }
    return;
  }

  if (typeof value !== 'object' || visited.has(value)) {
    return;
  }
  visited.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      collectSignals(item, signals, visited, depth + 1);
    }
    return;
  }

  if (!isRecord(value)) {
    return;
  }
  // Structured errors (e.g. ApiError) may explicitly opt out of retries even
  // when their HTTP status would normally look transient (429, 5xx).
  if (value['retryable'] === false) {
    signals.explicitlyNonRetryable = true;
  }
  for (const key of STATUS_KEYS) {
    recordStatus(signals, value[key]);
  }
  for (const key of CODE_KEYS) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim()) {
      signals.codes.add(candidate.trim());
    }
  }
  for (const key of DETAIL_KEYS) {
    const nested: unknown = value[key];
    if (
      nested !== undefined &&
      nested !== value &&
      typeof nested !== 'number'
    ) {
      collectSignals(nested, signals, visited, depth + 1);
    }
  }
}

function collectSignalsFrom(error: unknown): ErrorSignals {
  const signals: ErrorSignals = {
    messages: [],
    statuses: new Set(),
    codes: new Set(),
    explicitlyNonRetryable: false,
  };
  try {
    collectSignals(error, signals, new Set(), 0);
  } catch {
    // A hostile getter must not turn classification into a second failure.
  }
  return signals;
}

function matchesAny(message: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(message));
}

function verdictFromSignals(signals: ErrorSignals): RetryErrorClass {
  const codes = [...signals.codes];
  const statuses = [...signals.statuses];

  if (codes.some((code) => CONTEXT_WINDOW_CODES.has(code))) {
    return 'context_window_exceeded';
  }
  if (statuses.some((status) => AUTH_STATUSES.has(status))) {
    return 'auth';
  }

  if (signals.explicitlyNonRetryable) {
    return 'non_retryable';
  }

  // Veto before the rate-limit check below: an upstream shared-pool 429 is
  // not recoverable by retrying the identical request.
  if (
    signals.messages.some((message) =>
      matchesAny(message, UPSTREAM_SHARED_POOL_RATE_LIMIT_PATTERNS),
    )
  ) {
    return 'non_retryable';
  }

  const rateLimited =
    statuses.includes(429) ||
    signals.messages.some((message) =>
      matchesAny(message, RATE_LIMIT_PATTERNS),
    );
  if (rateLimited) {
    return 'transient';
  }

  const hasContextMessage = signals.messages.some((message) =>
    matchesAny(message, CONTEXT_WINDOW_PATTERNS),
  );
  if (
    hasContextMessage &&
    // A 500 carrying an echoed overflow string is a server failure, not an
    // overflow the client can fix by shortening the request.
    (statuses.length === 0 ||
      statuses.every((status) => CONTEXT_WINDOW_STATUSES.has(status)))
  ) {
    return 'context_window_exceeded';
  }

  if (
    statuses.some(
      (status) =>
        TRANSIENT_STATUSES.has(status) ||
        (status >= 500 && status <= 599 && !PERMANENT_5XX_STATUSES.has(status)),
    )
  ) {
    return 'transient';
  }

  if (
    codes.some(
      (code) =>
        TRANSIENT_NETWORK_CODES.has(code) ||
        SSL_BAD_RECORD_MAC_PATTERN.test(code),
    )
  ) {
    return 'transient';
  }
  if (codes.some((code) => NON_RETRYABLE_NETWORK_CODES.has(code))) {
    return 'non_retryable';
  }

  // Any other visible 4xx is a client error that an identical request cannot fix.
  if (statuses.some((status) => status >= 400 && status < 500)) {
    return 'non_retryable';
  }

  if (
    signals.messages.some((message) =>
      matchesAny(message, [
        PROVIDER_RETURNED_ERROR_PATTERN,
        FETCH_FAILED_PATTERN,
        INCOMPLETE_JSON_PATTERN,
      ]),
    )
  ) {
    return 'transient';
  }

  return 'non_retryable';
}

/**
 * Classify an arbitrary error-like value without consulting any SDK.
 *
 * Pure: repeated calls with the same input produce the same class, and the
 * input is never mutated.
 */
export function classifyRetryError(error: unknown): RetryErrorClass {
  return verdictFromSignals(collectSignalsFrom(error));
}

/** Convenience predicate for callers that only need a yes/no retry decision. */
export function isTransientRetryError(error: unknown): boolean {
  return classifyRetryError(error) === 'transient';
}

/** Terminal classes are never worth re-issuing an identical request for. */
export function isTerminalRetryError(error: unknown): boolean {
  const errorClass = classifyRetryError(error);
  return errorClass === 'auth' || errorClass === 'context_window_exceeded';
}
