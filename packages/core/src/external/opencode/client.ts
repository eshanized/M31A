/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { OpenCodeDiscoveryScope } from '../types.js';
import { defaultCommandRunner, type CommandRunner } from './executable.js';
import { redactSensitiveErrorText } from '../../utils/retryPolicy.js';

export type OpenCodeErrorCode =
  | 'NOT_INSTALLED'
  | 'INACCESSIBLE'
  | 'SERVER_UNAVAILABLE'
  | 'AUTH_FAILED'
  | 'SESSION_NOT_FOUND'
  | 'PAGINATION_FAILED'
  | 'MALFORMED_RESPONSE'
  | 'UNSUPPORTED_VERSION';

export class OpenCodeApiError extends Error {
  constructor(
    readonly code: OpenCodeErrorCode,
    message: string,
    readonly causeError?: unknown,
  ) {
    super(redactSensitiveErrorText(message));
    this.name = 'OpenCodeApiError';
  }
}

export interface OpenCodeCursorPage<T> {
  data: T[];
  cursor?: {
    previous?: string;
    next?: string;
  };
}

export interface OpenCodeSessionListResult {
  sessions: Array<Record<string, unknown>>;
  discoveryScope: OpenCodeDiscoveryScope;
  sourceInstance: string;
  warnings: string[];
}

export interface OpenCodeMessagesFetchResult {
  messages: Array<Record<string, unknown>>;
  pageCount: number;
  truncatedBySafetyLimit: boolean;
  usedExperimentalExportFallback: boolean;
}

export interface OpenCodeClientOptions {
  executablePath?: string;
  serverUrl?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  runCommand?: CommandRunner;
  requestTimeoutMs?: number;
}

const DEFAULT_PAGE_LIMIT = 50;
const DEFAULT_MAX_SESSION_PAGES = 20;
const DEFAULT_MAX_MESSAGE_PAGES = 100;
const DEFAULT_REQUEST_TIMEOUT_MS = 10000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getStringField(
  obj: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = obj[key];
  return typeof val === 'string' ? val : undefined;
}

function buildBasicAuthHeader(env: NodeJS.ProcessEnv): string | undefined {
  const password = env['OPENCODE_SERVER_PASSWORD'];
  if (!password) {
    return undefined;
  }
  const username = env['OPENCODE_SERVER_USERNAME'] || 'opencode';
  const encoded = Buffer.from(`${username}:${password}`, 'utf8').toString(
    'base64',
  );
  return `Basic ${encoded}`;
}

function unwrapEnvelope(raw: unknown): unknown {
  if (isRecord(raw) && 'data' in raw && !Array.isArray(raw)) {
    return raw;
  }
  return raw;
}

function throwIfTaggedError(raw: unknown): void {
  if (!isRecord(raw)) {
    return;
  }
  const errorTag = getStringField(raw, '_tag');
  if (errorTag && errorTag.includes('Error')) {
    const msg = getStringField(raw, 'message') ?? 'OpenCode API error';
    if (errorTag === 'UnauthorizedError') {
      throw new OpenCodeApiError('AUTH_FAILED', msg);
    }
    if (errorTag === 'NotFoundError') {
      throw new OpenCodeApiError('SESSION_NOT_FOUND', msg);
    }
    throw new OpenCodeApiError('SERVER_UNAVAILABLE', msg);
  }
}

function extractPagedData(raw: unknown): {
  items: Array<Record<string, unknown>>;
  nextCursor?: string;
} {
  if (Array.isArray(raw)) {
    return {
      items: raw.filter(isRecord),
      nextCursor: undefined,
    };
  }
  if (!isRecord(raw)) {
    throw new OpenCodeApiError(
      'MALFORMED_RESPONSE',
      'Expected JSON object or array from OpenCode API.',
    );
  }

  throwIfTaggedError(raw);

  const rawData = raw['data'];
  if (!Array.isArray(rawData)) {
    throw new OpenCodeApiError(
      'MALFORMED_RESPONSE',
      'OpenCode API response is missing a "data" array.',
    );
  }

  let nextCursor: string | undefined;
  const cursorObj = raw['cursor'];
  const cursorNext = isRecord(cursorObj)
    ? getStringField(cursorObj, 'next')
    : undefined;
  const topNext = getStringField(raw, 'nextCursor');
  if (cursorNext && cursorNext.trim().length > 0) {
    nextCursor = cursorNext.trim();
  } else if (topNext && topNext.trim().length > 0) {
    nextCursor = topNext.trim();
  }

  return {
    items: rawData.filter(isRecord),
    nextCursor,
  };
}

/**
 * Client for retrieving OpenCode session metadata and complete conversation
 * transcripts over OpenCode's supported HTTP server API and CLI boundaries.
 *
 * Never reads or modifies OpenCode's internal SQLite database directly.
 */
export class OpenCodeClient {
  private readonly executablePath?: string;
  private readonly serverUrl?: string;
  private readonly cwd?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchFn: typeof fetch;
  private readonly runCommand: CommandRunner;
  private readonly requestTimeoutMs: number;

  constructor(options: OpenCodeClientOptions = {}) {
    this.executablePath = options.executablePath;
    this.serverUrl = options.serverUrl?.replace(/\/+$/, '');
    this.cwd = options.cwd;
    this.env = options.env ?? process.env;
    this.fetchFn = options.fetchFn ?? fetch;
    this.runCommand = options.runCommand ?? defaultCommandRunner;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  getSourceInstance(): string {
    if (this.serverUrl) {
      return `server:${this.serverUrl}`;
    }
    if (this.executablePath) {
      return `cli:${this.executablePath}`;
    }
    return 'opencode-local';
  }

  private async requestHttpJson(apiPath: string): Promise<unknown> {
    if (!this.serverUrl) {
      throw new OpenCodeApiError(
        'SERVER_UNAVAILABLE',
        'No OpenCode HTTP server URL configured.',
      );
    }

    const url = `${this.serverUrl}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    const authHeader = buildBasicAuthHeader(this.env);
    if (authHeader) {
      headers['Authorization'] = authHeader;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    } catch (error) {
      throw new OpenCodeApiError(
        'SERVER_UNAVAILABLE',
        `Unable to reach OpenCode server at ${this.serverUrl}: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
    } finally {
      clearTimeout(timeout);
    }

    if (response.status === 401 || response.status === 403) {
      throw new OpenCodeApiError(
        'AUTH_FAILED',
        `OpenCode server at ${this.serverUrl} rejected authentication (HTTP ${response.status}).`,
      );
    }
    if (response.status === 404) {
      throw new OpenCodeApiError(
        'SESSION_NOT_FOUND',
        `OpenCode API resource not found: ${apiPath}`,
      );
    }
    if (!response.ok) {
      throw new OpenCodeApiError(
        'SERVER_UNAVAILABLE',
        `OpenCode server returned HTTP ${response.status} for ${apiPath}.`,
      );
    }

    const text = await response.text();
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new OpenCodeApiError(
        'MALFORMED_RESPONSE',
        `OpenCode HTTP API returned invalid JSON for ${apiPath}.`,
        error,
      );
    }
  }

  private async requestCliApiJson(
    apiPath: string,
    standalone: boolean,
  ): Promise<unknown> {
    if (!this.executablePath) {
      throw new OpenCodeApiError(
        'NOT_INSTALLED',
        'OpenCode executable is not available.',
      );
    }

    const args = ['api'];
    if (standalone) {
      args.push('--standalone');
    } else if (this.serverUrl) {
      args.push('--server', this.serverUrl);
    }
    args.push('GET', apiPath);

    let result: { stdout: string; stderr: string };
    try {
      result = await this.runCommand(this.executablePath, args, {
        cwd: this.cwd,
        timeoutMs: this.requestTimeoutMs + 5000,
        env: this.env,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/unknown command|unknown flag|invalid command/i.test(msg)) {
        throw new OpenCodeApiError(
          'UNSUPPORTED_VERSION',
          `OpenCode CLI does not support \`opencode api\`: ${msg}`,
          error,
        );
      }
      throw new OpenCodeApiError(
        'SERVER_UNAVAILABLE',
        `Failed to query OpenCode API via CLI (${apiPath}): ${msg}`,
        error,
      );
    }

    const stdout = result.stdout.trim();
    if (!stdout) {
      const stderr = result.stderr.trim();
      if (/401|unauthorized/i.test(stderr)) {
        throw new OpenCodeApiError('AUTH_FAILED', stderr);
      }
      if (/404|not found/i.test(stderr)) {
        throw new OpenCodeApiError('SESSION_NOT_FOUND', stderr);
      }
      throw new OpenCodeApiError(
        'MALFORMED_RESPONSE',
        stderr || `OpenCode CLI returned empty response for ${apiPath}.`,
      );
    }

    if (/^HTTP\s+404\b/i.test(stdout)) {
      throw new OpenCodeApiError('SESSION_NOT_FOUND', stdout);
    }
    if (/^HTTP\s+(401|403)\b/i.test(stdout)) {
      throw new OpenCodeApiError('AUTH_FAILED', stdout);
    }
    if (/^HTTP\s+[45]\d\d\b/i.test(stdout)) {
      throw new OpenCodeApiError('SERVER_UNAVAILABLE', stdout);
    }

    try {
      const parsed: unknown = JSON.parse(stdout);
      throwIfTaggedError(parsed);
      return parsed;
    } catch (error) {
      if (error instanceof OpenCodeApiError) {
        throw error;
      }
      throw new OpenCodeApiError(
        'MALFORMED_RESPONSE',
        `OpenCode CLI returned non-JSON output for ${apiPath}.`,
        error,
      );
    }
  }

  /**
   * Executes a GET request against OpenCode's supported API boundary:
   * 1. Direct HTTP when `serverUrl` is available and succeeds.
   * 2. `opencode api GET ...` (background service or explicit server).
   * 3. `opencode api --standalone GET ...` when no background service is active.
   */
  async getJson(apiPath: string): Promise<unknown> {
    let lastError: unknown;

    if (this.serverUrl) {
      try {
        return await this.requestHttpJson(apiPath);
      } catch (error) {
        lastError = error;
        if (
          error instanceof OpenCodeApiError &&
          error.code === 'SESSION_NOT_FOUND'
        ) {
          throw error;
        }
        // When HTTP returns 401 or server is unavailable, try CLI API transport
        // if an OpenCode executable is available.
        if (!this.executablePath) {
          throw error;
        }
      }
    }

    if (this.executablePath) {
      try {
        return await this.requestCliApiJson(apiPath, false);
      } catch (error) {
        lastError = error;
        if (
          error instanceof OpenCodeApiError &&
          (error.code === 'SESSION_NOT_FOUND' ||
            error.code === 'UNSUPPORTED_VERSION')
        ) {
          throw error;
        }
      }

      try {
        return await this.requestCliApiJson(apiPath, true);
      } catch (error) {
        lastError = error;
      }
    }

    if (lastError instanceof OpenCodeApiError) {
      throw lastError;
    }
    throw new OpenCodeApiError(
      'SERVER_UNAVAILABLE',
      'OpenCode local API is unavailable.',
      lastError,
    );
  }

  /**
   * Lists OpenCode sessions globally via `GET /api/session` with cursor
   * pagination, falling back to project-scoped `opencode session list --format json`
   * only when the global API is unavailable.
   */
  async listSessions(options?: {
    limitPerPage?: number;
    maxPages?: number;
  }): Promise<OpenCodeSessionListResult> {
    const limit = Math.max(
      1,
      Math.min(options?.limitPerPage ?? DEFAULT_PAGE_LIMIT, 200),
    );
    const maxPages = Math.max(
      1,
      options?.maxPages ?? DEFAULT_MAX_SESSION_PAGES,
    );
    const warnings: string[] = [];

    try {
      const sessions: Array<Record<string, unknown>> = [];
      const seenCursors = new Set<string>();
      let cursor: string | undefined;

      for (let page = 0; page < maxPages; page++) {
        const params = new URLSearchParams();
        params.set('limit', String(limit));
        if (cursor) {
          params.set('cursor', cursor);
        }
        const raw = await this.getJson(`/api/session?${params.toString()}`);
        const { items, nextCursor } = extractPagedData(raw);
        sessions.push(...items);

        if (!nextCursor || items.length === 0) {
          break;
        }
        if (seenCursors.has(nextCursor)) {
          warnings.push(
            'Stopped OpenCode session pagination because a duplicate cursor was returned.',
          );
          break;
        }
        seenCursors.add(nextCursor);
        cursor = nextCursor;
      }

      return {
        sessions,
        discoveryScope: 'global',
        sourceInstance: this.getSourceInstance(),
        warnings,
      };
    } catch (apiError) {
      // Fallback to project-scoped CLI `opencode session list --format json --max-count 100`
      if (!this.executablePath) {
        throw apiError;
      }
      return this.listSessionsViaCliFallback(apiError);
    }
  }

  private async listSessionsViaCliFallback(
    primaryError: unknown,
  ): Promise<OpenCodeSessionListResult> {
    if (!this.executablePath) {
      throw primaryError;
    }
    try {
      const result = await this.runCommand(
        this.executablePath,
        ['session', 'list', '--format', 'json', '--max-count', '100'],
        {
          cwd: this.cwd,
          timeoutMs: this.requestTimeoutMs + 5000,
          env: this.env,
        },
      );
      const parsed: unknown = JSON.parse(result.stdout.trim() || '[]');
      const items = Array.isArray(parsed)
        ? parsed.filter(isRecord)
        : isRecord(parsed) && Array.isArray(parsed['data'])
          ? parsed['data'].filter(isRecord)
          : [];

      const reason =
        primaryError instanceof Error
          ? primaryError.message
          : 'API unavailable';
      return {
        sessions: items,
        discoveryScope: 'project',
        sourceInstance: this.getSourceInstance(),
        warnings: [
          `Global OpenCode API discovery unavailable (${redactSensitiveErrorText(reason)}); fell back to project-scoped \`opencode session list\`. Only sessions for the current project directory are listed.`,
        ],
      };
    } catch (fallbackError) {
      if (primaryError instanceof OpenCodeApiError) {
        throw primaryError;
      }
      throw new OpenCodeApiError(
        'SERVER_UNAVAILABLE',
        `Unable to discover OpenCode sessions via API or CLI: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
        fallbackError,
      );
    }
  }

  /**
   * Retrieves session metadata from `GET /api/session/{sessionID}`.
   */
  async getSession(sessionId: string): Promise<Record<string, unknown>> {
    const encodedId = encodeURIComponent(sessionId);
    const raw = await this.getJson(`/api/session/${encodedId}`);
    if (!isRecord(raw)) {
      throw new OpenCodeApiError(
        'MALFORMED_RESPONSE',
        `Invalid metadata payload for OpenCode session ${sessionId}.`,
      );
    }
    const unwrapped = unwrapEnvelope(raw);
    if (isRecord(unwrapped) && isRecord(unwrapped['data'])) {
      return unwrapped['data'];
    }
    return raw;
  }

  /**
   * Retrieves complete message history from `GET /api/session/{sessionID}/message`
   * using ascending order and cursor pagination until all available records
   * are fetched. Never calls `/context` or sanitized exports.
   */
  async getSessionMessages(
    sessionId: string,
    options?: {
      pageSize?: number;
      maxPages?: number;
    },
  ): Promise<OpenCodeMessagesFetchResult> {
    const encodedId = encodeURIComponent(sessionId);
    const pageSize = Math.max(
      1,
      Math.min(options?.pageSize ?? DEFAULT_PAGE_LIMIT, 200),
    );
    const maxPages = Math.max(
      1,
      options?.maxPages ?? DEFAULT_MAX_MESSAGE_PAGES,
    );

    const messages: Array<Record<string, unknown>> = [];
    const seenIds = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    let pageCount = 0;
    let truncatedBySafetyLimit = false;

    for (let page = 0; page < maxPages; page++) {
      const params = new URLSearchParams();
      params.set('limit', String(pageSize));
      if (cursor) {
        params.set('cursor', cursor);
      } else {
        params.set('order', 'asc');
      }

      let raw: unknown;
      try {
        raw = await this.getJson(
          `/api/session/${encodedId}/message?${params.toString()}`,
        );
      } catch (error) {
        if (page > 0) {
          throw new OpenCodeApiError(
            'PAGINATION_FAILED',
            `Pagination failed on page ${page + 1} for OpenCode session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
            error,
          );
        }
        throw error;
      }

      const { items, nextCursor } = extractPagedData(raw);
      pageCount++;

      for (const item of items) {
        const id = getStringField(item, 'id');
        if (id && seenIds.has(id)) {
          continue;
        }
        if (id) {
          seenIds.add(id);
        }
        messages.push(item);
      }

      if (!nextCursor) {
        break;
      }
      if (seenCursors.has(nextCursor)) {
        throw new OpenCodeApiError(
          'PAGINATION_FAILED',
          `Pagination loop detected for OpenCode session ${sessionId} (repeated cursor).`,
        );
      }
      if (page === maxPages - 1) {
        truncatedBySafetyLimit = true;
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    return {
      messages,
      pageCount,
      truncatedBySafetyLimit,
      usedExperimentalExportFallback: false,
    };
  }

  /**
   * Optional version-sensitive supplemental fetch of
   * `GET /api/experimental/session/{sessionID}/export`.
   * Returns null when unsupported or unavailable.
   */
  async getExperimentalSessionExport(sessionId: string): Promise<{
    info?: Record<string, unknown>;
    messages?: Array<Record<string, unknown>>;
  } | null> {
    const encodedId = encodeURIComponent(sessionId);
    try {
      const raw = await this.getJson(
        `/api/experimental/session/${encodedId}/export`,
      );
      if (!isRecord(raw)) {
        return null;
      }
      const payload = isRecord(raw['data']) ? raw['data'] : raw;
      const info = isRecord(payload['info']) ? payload['info'] : undefined;
      const messages = Array.isArray(payload['messages'])
        ? payload['messages'].filter(isRecord)
        : undefined;
      return { info, messages };
    } catch {
      return null;
    }
  }
}
