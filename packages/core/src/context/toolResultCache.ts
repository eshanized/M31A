import { randomUUID } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';

/**
 * AC-7: bounded, session-owned tool-result cache.
 *
 * Oversized results are written to a real file below a session-scoped
 * directory and referenced by a `m31a://cache/<session>/<id>.result.txt` URI.
 * The file is an ordinary text file, so the existing `read_file` tool can read
 * it without any new tool surface. Only the resolver is session-aware: a cache
 * instance never serves a URI that belongs to another session.
 */

export const CACHE_URI_SCHEME = 'm31a://cache/';
export const CACHE_FILE_SUFFIX = '.result.txt';
export const DEFAULT_MAX_CACHE_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_IDLE_ITERATIONS = 5;
export const DEFAULT_ADMISSION_THRESHOLD_BYTES = 2 * 1024;
export const DEFAULT_PREVIEW_BYTES = 2 * 1024;

const URI_PATTERN = /^m31a:\/\/cache\/([^/]+)\/([A-Za-z0-9_-]+)\.result\.txt$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Encode a session id so it is safe both in a URI segment and as a directory name. */
export function encodeSessionIdForUri(sessionId: string): string {
  if (!sessionId) {
    throw new TypeError('sessionId must be a non-empty string');
  }
  const encoded = encodeURIComponent(sessionId);
  // encodeURIComponent leaves dots alone; keep ".." from becoming traversal.
  return encoded.startsWith('.') ? `s${encoded}` : encoded;
}

/** Build a recovery URI for a session and cache entry id. */
export function formatCacheUri(sessionId: string, id: string): string {
  if (!SAFE_ID_PATTERN.test(id)) {
    throw new TypeError('cache entry id contains unsafe characters');
  }
  return `${CACHE_URI_SCHEME}${encodeSessionIdForUri(sessionId)}/${id}${CACHE_FILE_SUFFIX}`;
}

/** Produce a bounded UTF-8 safe preview of a cached result. */
export function buildResultPreview(text: string, maxBytes: number): string {
  const budget = Number.isFinite(maxBytes)
    ? Math.max(0, Math.floor(maxBytes))
    : 0;
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.byteLength <= budget) {
    return text;
  }
  const headBytes = Math.floor(budget * 0.6);
  const tailBytes = Math.max(0, budget - headBytes);

  // Avoid cutting through a multi-byte UTF-8 sequence.
  let safeHeadBytes = headBytes;
  while (
    safeHeadBytes > 0 &&
    safeHeadBytes < buffer.byteLength &&
    (buffer[safeHeadBytes]! & 0xc0) === 0x80
  ) {
    safeHeadBytes--;
  }
  let tailStart = buffer.byteLength - tailBytes;
  while (
    tailStart > 0 &&
    tailStart < buffer.byteLength &&
    (buffer[tailStart]! & 0xc0) === 0x80
  ) {
    tailStart++;
  }

  const head = buffer.subarray(0, safeHeadBytes).toString('utf8');
  const tail = buffer.subarray(tailStart).toString('utf8');
  const omitted =
    buffer.byteLength - safeHeadBytes - (buffer.byteLength - tailStart);
  return `${head}\n... [${omitted} bytes omitted; open the cache URI for the full result] ...\n${tail}`;
}

export interface ToolResultCacheOptions {
  sessionId: string;
  /** Base directory; files live in `<cacheDir>/<encoded-session-id>/`. */
  cacheDir: string;
  /** Aggregate UTF-8 byte budget for this session. Defaults to 16 MiB. */
  maxBytes?: number;
  /** Model iterations an entry may stay unread before it expires. Defaults to 5. */
  maxIdleIterations?: number;
  /** Results at or below this size stay inline and are not cached. */
  admissionThresholdBytes?: number;
  /** Preview size in bytes for cached results. */
  previewBytes?: number;
  /** Test seam for deterministic entry ids. */
  idFactory?: (sequence: number) => string;
}

export interface StoreResultOptions {
  admissionThresholdBytes?: number;
  previewBytes?: number;
}

export interface StoredToolResult {
  cached: boolean;
  sizeBytes: number;
  preview: string;
  uri?: string;
  /** Why a result was not cached, when relevant. */
  reason?: 'below-threshold' | 'individually-too-large';
}

export interface CacheMiss {
  found: false;
  uri: string;
  reason:
    'malformed-uri' | 'foreign-session' | 'expired' | 'evicted' | 'missing';
  /** Explicit instruction; the caller decides whether to refetch. The cache never retries tools. */
  refetchInstruction: string;
}

export interface CacheHit {
  found: true;
  uri: string;
  content: string;
  path: string;
}

export type CacheResolution = CacheHit | CacheMiss;

interface CacheEntry {
  id: string;
  bytes: number;
  path: string;
  lastReadIteration: number;
}

function sanitizeNonNegative(
  value: number | undefined,
  fallback: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, value);
}

const MISS_INSTRUCTION =
  'Cached tool result is unavailable. Read the file with read_file if it still exists, or refetch the tool result; no tool is retried automatically.';

export class ToolResultCache {
  private readonly sessionToken: string;
  private readonly sessionDir: string;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly expiredIds = new Set<string>();
  private opChain: Promise<void> = Promise.resolve();
  private readonly maxBytes: number;
  private readonly maxIdleIterations: number;
  private readonly defaultThreshold: number;
  private readonly defaultPreviewBytes: number;
  private totalBytes = 0;
  private iteration = 0;
  private sequence = 0;

  constructor(private readonly options: ToolResultCacheOptions) {
    if (!options.cacheDir) {
      throw new TypeError('cacheDir must be a non-empty string');
    }
    this.sessionToken = encodeSessionIdForUri(options.sessionId);
    this.sessionDir = path.join(options.cacheDir, this.sessionToken);
    this.maxBytes = sanitizeNonNegative(
      options.maxBytes,
      DEFAULT_MAX_CACHE_BYTES,
    );
    this.maxIdleIterations = sanitizeNonNegative(
      options.maxIdleIterations,
      DEFAULT_MAX_IDLE_ITERATIONS,
    );
    this.defaultThreshold = sanitizeNonNegative(
      options.admissionThresholdBytes,
      DEFAULT_ADMISSION_THRESHOLD_BYTES,
    );
    this.defaultPreviewBytes = sanitizeNonNegative(
      options.previewBytes,
      DEFAULT_PREVIEW_BYTES,
    );
  }

  get sessionId(): string {
    return this.options.sessionId;
  }

  get currentIteration(): number {
    return this.iteration;
  }

  get cacheDirectory(): string {
    return this.sessionDir;
  }

  /** Advance the session-level model iteration counter and prune stale entries. */
  async noteIteration(times = 1): Promise<number> {
    this.iteration += Math.max(0, Math.floor(times));
    return this.pruneExpired();
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.opChain.then(fn, fn);
    this.opChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Store a result if it is oversized but individually smaller than the budget.
   * Returns a bounded preview and, when cached, a recovery URI.
   */
  async store(
    text: string,
    options: StoreResultOptions = {},
  ): Promise<StoredToolResult> {
    return this.withLock(async () => {
      const sizeBytes = Buffer.byteLength(text, 'utf8');
      const threshold = sanitizeNonNegative(
        options.admissionThresholdBytes,
        this.defaultThreshold,
      );
      const previewBytes = sanitizeNonNegative(
        options.previewBytes,
        this.defaultPreviewBytes,
      );
      const preview = buildResultPreview(text, previewBytes);

      if (sizeBytes <= threshold) {
        return {
          cached: false,
          sizeBytes,
          preview: text,
          reason: 'below-threshold',
        };
      }
      if (sizeBytes > this.maxBytes) {
        return {
          cached: false,
          sizeBytes,
          preview,
          reason: 'individually-too-large',
        };
      }

      await this.pruneExpired();
      await fsPromises.mkdir(this.sessionDir, { recursive: true });

      const id = this.nextEntryId();
      this.expiredIds.delete(id);
      const filePath = path.join(this.sessionDir, `${id}${CACHE_FILE_SUFFIX}`);
      await fsPromises.writeFile(filePath, text, 'utf8');

      this.entries.set(id, {
        id,
        bytes: sizeBytes,
        path: filePath,
        lastReadIteration: this.iteration,
      });
      this.totalBytes += sizeBytes;
      await this.enforceByteLimit();

      // The entry may have been evicted if the budget changed between checks.
      if (!this.entries.has(id)) {
        return {
          cached: false,
          sizeBytes,
          preview,
          reason: 'individually-too-large',
        };
      }

      return {
        cached: true,
        sizeBytes,
        preview,
        uri: formatCacheUri(this.options.sessionId, id),
      };
    });
  }

  /** Read a cached result. A read refreshes both LRU order and iteration age. */
  async resolve(uri: string): Promise<CacheResolution> {
    return this.withLock(async () => {
      const parsed = this.parseOwnedUri(uri);
      if (!parsed.ok) {
        return {
          found: false,
          uri,
          reason: parsed.reason,
          refetchInstruction: MISS_INSTRUCTION,
        };
      }

      await this.pruneExpired();
      const entry = this.entries.get(parsed.id);
      if (!entry) {
        return {
          found: false,
          uri,
          reason: this.expiredIds.has(parsed.id) ? 'expired' : 'evicted',
          refetchInstruction: MISS_INSTRUCTION,
        };
      }

      try {
        const content = await fsPromises.readFile(entry.path, 'utf8');
        this.touch(entry);
        return { found: true, uri, content, path: entry.path };
      } catch {
        await this.dropEntry(entry);
        return {
          found: false,
          uri,
          reason: 'missing',
          refetchInstruction: MISS_INSTRUCTION,
        };
      }
    });
  }

  /**
   * Resolve a URI to its on-disk path without loading the text. Intended for a
   * file reader that applies its own bounded line/output limits. Also counts
   * as a read for expiry and LRU purposes.
   */
  async resolvePath(uri: string): Promise<string | undefined> {
    const result = await this.resolve(uri);
    return result.found ? result.path : undefined;
  }

  /** Remove every cache-owned file and reset accounting (shutdown/history reset). */
  async clear(): Promise<void> {
    return this.withLock(async () => {
      const paths = [...this.entries.values()].map((entry) => entry.path);
      this.entries.clear();
      this.expiredIds.clear();
      this.totalBytes = 0;
      this.iteration = 0;
      await Promise.all(
        paths.map((filePath) =>
          fsPromises.unlink(filePath).catch(() => undefined),
        ),
      );
    });
  }

  stats(): {
    sessionId: string;
    iteration: number;
    entryCount: number;
    bytes: number;
    maxBytes: number;
  } {
    return {
      sessionId: this.options.sessionId,
      iteration: this.iteration,
      entryCount: this.entries.size,
      bytes: this.totalBytes,
      maxBytes: this.maxBytes,
    };
  }

  private nextEntryId(): string {
    this.sequence += 1;
    const candidate = this.options.idFactory?.(this.sequence);
    if (candidate !== undefined) {
      if (!SAFE_ID_PATTERN.test(candidate)) {
        throw new TypeError('idFactory produced an unsafe cache entry id');
      }
      if (this.entries.has(candidate)) {
        throw new Error(`duplicate cache entry id: ${candidate}`);
      }
      return candidate;
    }
    return `r${this.sequence.toString(36)}-${randomUUID().slice(0, 8)}`;
  }

  private parseOwnedUri(
    uri: string,
  ): { ok: true; id: string } | { ok: false; reason: CacheMiss['reason'] } {
    const match = URI_PATTERN.exec(uri);
    if (!match) {
      return { ok: false, reason: 'malformed-uri' };
    }
    const [, sessionToken, id] = match;
    if (sessionToken !== this.sessionToken) {
      return { ok: false, reason: 'foreign-session' };
    }
    return { ok: true, id };
  }

  private touch(entry: CacheEntry): void {
    this.entries.delete(entry.id);
    entry.lastReadIteration = this.iteration;
    this.entries.set(entry.id, entry);
  }

  private async dropEntry(entry: CacheEntry): Promise<void> {
    if (this.entries.delete(entry.id)) {
      this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
    }
    await fsPromises.unlink(entry.path).catch(() => undefined);
  }

  /** Evict least-recently-read entries until the aggregate byte budget is met. */
  private async enforceByteLimit(): Promise<number> {
    let evicted = 0;
    while (this.totalBytes > this.maxBytes && this.entries.size > 0) {
      const oldest = this.entries.values().next().value;
      if (!oldest) {
        break;
      }
      await this.dropEntry(oldest);
      evicted += 1;
    }
    return evicted;
  }

  /** Expire entries idle for more than `maxIdleIterations` model iterations. */
  private async pruneExpired(): Promise<number> {
    let pruned = 0;
    for (const entry of [...this.entries.values()]) {
      if (this.iteration - entry.lastReadIteration > this.maxIdleIterations) {
        this.expiredIds.add(entry.id);
        await this.dropEntry(entry);
        pruned += 1;
      }
    }
    return pruned;
  }
}
