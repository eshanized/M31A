import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CompactionSidecarError,
  computeSidecarHash,
  createCompactionSidecar,
  isCompactionSidecarValid,
  loadCompactionSidecar,
  parseCompactionSidecar,
  persistCompactionSidecar,
  projectCompactionSidecar,
  sourcePrefixHash,
  validateCompactionSidecar,
  type MessageLike,
} from './compactionSidecar.js';

describe('hash-validated compaction sidecars (AC-7)', () => {
  let dir: string;

  const sourceMessages: MessageLike[] = [
    {
      role: 'user',
      content: 'first question',
      id: 'm1',
      ts: 1000,
      metadata: { a: 1 },
    },
    { role: 'assistant', content: 'first answer', id: 'm2', ts: 1001 },
  ];
  const compactedMessages: MessageLike[] = [
    { role: 'user', content: 'summary of first exchange', id: 'c1', ts: 1002 },
  ];

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-compaction-sidecar-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  function makeSidecar() {
    return createCompactionSidecar({
      sourceMessages,
      compactedMessages,
      conversationId: 'conv-1',
      systemPrompt: 'be terse',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
  }

  it('produces a stable hash when volatile id/ts and updated_at change', () => {
    const original = makeSidecar();
    const regenerated = createCompactionSidecar({
      sourceMessages: sourceMessages.map((message, index) => ({
        ...message,
        id: `regenerated-${index}`,
        ts: 9000 + index,
      })),
      compactedMessages: compactedMessages.map((message) => ({
        ...message,
        id: 'regenerated-compact',
        ts: 9999,
      })),
      conversationId: 'conv-1',
      systemPrompt: 'be terse',
      updatedAt: '2030-12-31T23:59:59.999Z',
    });

    expect(regenerated.state.source_prefix_hash).toBe(
      original.state.source_prefix_hash,
    );
    expect(regenerated.hash).toBe(original.hash);
    expect(() => validateCompactionSidecar(regenerated)).not.toThrow();
  });

  it('changes the prefix hash when durable source content changes', () => {
    const sidecar = makeSidecar();
    const changed = sourceMessages.map((message, index) =>
      index === 0 ? { ...message, content: 'a different question' } : message,
    );

    expect(sourcePrefixHash(changed)).not.toBe(
      sidecar.state.source_prefix_hash,
    );
    expect(projectCompactionSidecar(sidecar, changed)).toBeUndefined();
  });

  it('changes the sidecar hash when durable compacted content changes', () => {
    const sidecar = makeSidecar();
    const tampered = {
      ...sidecar,
      state: {
        ...sidecar.state,
        messages: [{ role: 'user', content: 'injected summary' }],
      },
    };

    expect(computeSidecarHash(tampered.state)).not.toBe(sidecar.hash);
    expect(() => validateCompactionSidecar(tampered)).toThrow(
      CompactionSidecarError,
    );
    expect(isCompactionSidecarValid(tampered)).toBe(false);
  });

  it('rejects a tampered hash string', () => {
    const sidecar = makeSidecar();
    const tampered = { ...sidecar, hash: `sha256:${'0'.repeat(64)}` };

    expect(() => validateCompactionSidecar(tampered)).toThrow(/hash mismatch/);
    expect(isCompactionSidecarValid(tampered)).toBe(false);
  });

  it('rejects malformed and structurally invalid sidecars', () => {
    expect(() => parseCompactionSidecar('{not json')).toThrow(
      CompactionSidecarError,
    );
    expect(() => validateCompactionSidecar(null)).toThrow(
      CompactionSidecarError,
    );
    expect(() =>
      validateCompactionSidecar({ ...makeSidecar(), version: 2 }),
    ).toThrow(CompactionSidecarError);
    const sidecar = makeSidecar();
    expect(() =>
      validateCompactionSidecar({
        ...sidecar,
        state: { ...sidecar.state, messages: [{ role: 'user' }] },
      }),
    ).toThrow(CompactionSidecarError);
  });

  it('persists and loads a valid sidecar from JSON', async () => {
    const sidecar = makeSidecar();
    const filePath = path.join(dir, 'sidecars', 'current.json');

    await persistCompactionSidecar(filePath, sidecar);
    const loaded = await loadCompactionSidecar(filePath);

    expect(loaded).toEqual(sidecar);
    expect(isCompactionSidecarValid(loaded)).toBe(true);
  });

  it('rejects a sidecar file whose JSON was edited after writing', async () => {
    const sidecar = makeSidecar();
    const filePath = path.join(dir, 'sidecars', 'tampered.json');
    await persistCompactionSidecar(filePath, sidecar);

    const raw = JSON.parse(await fs.readFile(filePath, 'utf8')) as Record<
      string,
      unknown
    >;
    const state = raw['state'] as Record<string, unknown>;
    state['messages'] = [{ role: 'user', content: 'edited on disk' }];
    await fs.writeFile(filePath, JSON.stringify(raw), 'utf8');

    await expect(loadCompactionSidecar(filePath)).rejects.toThrow(
      CompactionSidecarError,
    );
  });

  it('projects compacted messages plus the uncompacted source tail', () => {
    const sidecar = makeSidecar();
    const extended = [
      ...sourceMessages,
      { role: 'user', content: 'a later turn', id: 'm3', ts: 1003 },
    ];

    const projected = projectCompactionSidecar(sidecar, extended);

    expect(projected).toEqual([...compactedMessages, extended[2]]);
  });

  it('rejects sidecars whose recorded source prefix no longer exists', () => {
    const sidecar = makeSidecar();
    const shortened = sourceMessages.slice(0, 1);

    expect(() => validateCompactionSidecar(sidecar)).not.toThrow();
    expect(projectCompactionSidecar(sidecar, shortened)).toBeUndefined();
  });
});
