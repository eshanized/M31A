import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CACHE_URI_SCHEME,
  ToolResultCache,
  buildResultPreview,
  encodeSessionIdForUri,
  formatCacheUri,
} from './toolResultCache.js';

describe('ToolResultCache (AC-7)', () => {
  let baseDir: string;

  beforeEach(async () => {
    baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-tool-cache-'));
  });

  afterEach(async () => {
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  function createCache(
    sessionId: string,
    overrides: Partial<ConstructorParameters<typeof ToolResultCache>[0]> = {},
  ): ToolResultCache {
    return new ToolResultCache({
      sessionId,
      cacheDir: baseDir,
      maxBytes: 4096,
      admissionThresholdBytes: 8,
      maxIdleIterations: 5,
      ...overrides,
    });
  }

  it('stores an oversized result under a session-scoped directory and returns a URI plus preview', async () => {
    const cache = createCache('session-one', {
      previewBytes: 24,
      idFactory: () => 'fixed1',
    });
    const text = `${'A'.repeat(120)}TAIL`;

    const stored = await cache.store(text);

    expect(stored.cached).toBe(true);
    expect(stored.uri).toBe(`${CACHE_URI_SCHEME}session-one/fixed1.result.txt`);
    expect(stored.sizeBytes).toBe(Buffer.byteLength(text, 'utf8'));
    expect(stored.preview).toContain('bytes omitted');
    expect(stored.preview.endsWith('TAIL')).toBe(true);

    const filePath = path.join(baseDir, 'session-one', 'fixed1.result.txt');
    expect(await fs.readFile(filePath, 'utf8')).toBe(text);
    const resolved = await cache.resolve(stored.uri!);
    expect(resolved).toMatchObject({
      found: true,
      content: text,
      path: filePath,
    });
  });

  it('keeps small results inline without a URI', async () => {
    const cache = createCache('session-inline');

    const stored = await cache.store('tiny');

    expect(stored.cached).toBe(false);
    expect(stored.uri).toBeUndefined();
    expect(stored.reason).toBe('below-threshold');
    expect(stored.preview).toBe('tiny');
  });

  it('gives a preview only to a result larger than the whole byte budget', async () => {
    const cache = createCache('session-huge', {
      maxBytes: 100,
      previewBytes: 32,
    });

    const stored = await cache.store('H'.repeat(500));

    expect(stored.cached).toBe(false);
    expect(stored.uri).toBeUndefined();
    expect(stored.reason).toBe('individually-too-large');
    expect(stored.preview).toContain('bytes omitted');
    expect(cache.stats().entryCount).toBe(0);
  });

  it('evicts the least recently read entry until the byte budget is met', async () => {
    const cache = createCache('session-evict', {
      maxBytes: 300,
      maxIdleIterations: 100,
      idFactory: (sequence) => `e${sequence}`,
    });

    const a = await cache.store('A'.repeat(120));
    const b = await cache.store('B'.repeat(120));
    // Reading A makes B the least-recently-read entry.
    expect((await cache.resolve(a.uri!)).found).toBe(true);
    const c = await cache.store('C'.repeat(120));

    expect(c.cached).toBe(true);
    expect(cache.stats().bytes).toBeLessThanOrEqual(300);
    expect(cache.stats().entryCount).toBe(2);
    expect((await cache.resolve(b.uri!)).found).toBe(false);
    expect((await cache.resolve(a.uri!)).found).toBe(true);
    expect((await cache.resolve(c.uri!)).found).toBe(true);
    expect(
      await fs.stat(path.join(baseDir, 'session-evict', 'e1.result.txt')),
    ).toBeDefined();
    await expect(
      fs.stat(path.join(baseDir, 'session-evict', 'e2.result.txt')),
    ).rejects.toThrow();
  });

  it('expires entries after five idle model iterations and refreshes on read', async () => {
    const cache = createCache('session-expiry', {
      idFactory: (sequence) => `idle${sequence}`,
    });
    const stored = await cache.store('Z'.repeat(64));
    const uri = stored.uri!;

    await cache.noteIteration(5);
    expect((await cache.resolve(uri)).found).toBe(true); // read resets age

    await cache.noteIteration(5);
    // 5 <= 5: still alive. Inspect stats instead of reading, because a read
    // would itself refresh the idle age.
    expect(cache.stats().entryCount).toBe(1);

    await cache.noteIteration(1);
    const expired = await cache.resolve(uri);
    expect(expired.found).toBe(false);
    if (!expired.found) {
      expect(expired.reason).toBe('evicted');
      expect(expired.refetchInstruction).toContain('read_file');
    }
    await expect(
      fs.stat(path.join(baseDir, 'session-expiry', 'idle1.result.txt')),
    ).rejects.toThrow();
  });

  it('builds UTF-8 safe bounded previews and fails closed for zero/non-finite budgets', () => {
    const text = '漢'.repeat(100);
    const preview = buildResultPreview(text, 100);
    expect(preview).not.toContain('\uFFFD');
    expect(preview).toContain('bytes omitted');
    expect(preview).not.toContain(text);

    const zero = buildResultPreview('abcdef', 0);
    expect(zero).not.toBe('abcdef');
    expect(zero).toContain('6 bytes omitted');

    const nan = buildResultPreview('abcdef', NaN);
    expect(nan).not.toBe('abcdef');
    expect(nan).toContain('6 bytes omitted');
  });

  it('never serves a URI belonging to another session', async () => {
    const owner = createCache('alpha');
    const other = createCache('beta');
    const stored = await owner.store('Q'.repeat(64));
    const uri = stored.uri!;

    const foreign = await other.resolve(uri);
    expect(foreign.found).toBe(false);
    if (!foreign.found) {
      expect(foreign.reason).toBe('foreign-session');
    }

    const forged = uri.replace('/alpha/', '/beta/');
    expect(forged).not.toBe(uri);
    const forgedResult = await other.resolve(forged);
    expect(forgedResult.found).toBe(false);
    if (!forgedResult.found) {
      expect(forgedResult.reason).toBe('evicted');
    }

    expect((await owner.resolve(uri)).found).toBe(true);
  });

  it('rejects malformed URIs and exposes a path the existing file reader can use', async () => {
    const cache = createCache('session-path', {
      idFactory: () => 'reader1',
    });
    const stored = await cache.store('R'.repeat(64));

    const malformed = await cache.resolve('file:///etc/passwd');
    expect(malformed.found).toBe(false);
    if (!malformed.found) {
      expect(malformed.reason).toBe('malformed-uri');
    }

    const filePath = await cache.resolvePath(stored.uri!);
    expect(filePath).toBe(
      path.join(baseDir, 'session-path', 'reader1.result.txt'),
    );
    expect(await fs.readFile(filePath!, 'utf8')).toBe('R'.repeat(64));
  });

  it('clears cache-owned files on shutdown/history reset', async () => {
    const cache = createCache('session-clear', {
      idFactory: () => 'clear1',
    });
    const stored = await cache.store('D'.repeat(64));
    expect(cache.stats().bytes).toBeGreaterThan(0);

    await cache.clear();

    expect(cache.stats().entryCount).toBe(0);
    expect(cache.stats().bytes).toBe(0);
    expect((await cache.resolve(stored.uri!)).found).toBe(false);
    await expect(
      fs.stat(path.join(baseDir, 'session-clear', 'clear1.result.txt')),
    ).rejects.toThrow();
  });

  it('encodes session ids safely for URI and filesystem use', () => {
    expect(encodeSessionIdForUri('a/b')).toBe('a%2Fb');
    expect(encodeSessionIdForUri('..')).toBe('s..');
    expect(formatCacheUri('a/b', 'id_1')).toBe(
      `${CACHE_URI_SCHEME}a%2Fb/id_1.result.txt`,
    );
    expect(() => formatCacheUri('a', '../trap')).toThrow(TypeError);
  });
});
