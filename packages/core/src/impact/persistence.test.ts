/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from '../utils/paths.js';
import { ImpactIndexStore } from './persistence.js';
import { IMPACT_SCHEMA_VERSION, type SerializedImpactIndex } from './types.js';

describe('ImpactIndexStore', () => {
  let tempRoot: string;
  let indexPath: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-impact-persist-'));
    indexPath = path.join(tempRoot, 'impact', 'index-v1.json');
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  function makeSampleIndex(): SerializedImpactIndex {
    return {
      schemaVersion: IMPACT_SCHEMA_VERSION,
      workspaceRoots: ['/workspace'],
      configFingerprint: 'abc123',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      files: {},
    };
  }

  it('returns missing when index file does not exist', async () => {
    const store = new ImpactIndexStore(indexPath);
    const result = await store.load();
    expect(result.status).toBe('missing');
    expect(result.index).toBeNull();
  });

  it('saves and loads an index atomically with checksum verification', async () => {
    const store = new ImpactIndexStore(indexPath);
    const sample = makeSampleIndex();
    await store.save(sample);

    const loaded = await store.load();
    expect(loaded.status).toBe('loaded');
    expect(loaded.index).toEqual(sample);
  });

  it('recovers cleanly from malformed JSON or checksum mismatch', async () => {
    const store = new ImpactIndexStore(indexPath);
    await fs.mkdir(path.dirname(indexPath), { recursive: true });
    await fs.writeFile(indexPath, '{"broken": true', 'utf8');

    const malformedResult = await store.load();
    expect(malformedResult.status).toBe('corrupted');
    expect(malformedResult.index).toBeNull();

    // Now test valid JSON with tampered checksum
    const sample = makeSampleIndex();
    await store.save(sample);
    const raw = JSON.parse(await fs.readFile(indexPath, 'utf8')) as {
      schemaVersion: number;
      checksumSha256: string;
      payload: SerializedImpactIndex;
    };
    raw.checksumSha256 = 'deadbeef';
    await fs.writeFile(indexPath, JSON.stringify(raw), 'utf8');

    const tamperedResult = await store.load();
    expect(tamperedResult.status).toBe('corrupted');
    expect(tamperedResult.index).toBeNull();
  });

  it('detects schema version mismatches cleanly', async () => {
    const store = new ImpactIndexStore(indexPath);
    await fs.mkdir(path.dirname(indexPath), { recursive: true });
    await fs.writeFile(
      indexPath,
      JSON.stringify({
        schemaVersion: 999,
        checksumSha256: 'abc',
        payload: makeSampleIndex(),
      }),
      'utf8',
    );

    const result = await store.load();
    expect(result.status).toBe('version_mismatch');
    expect(result.index).toBeNull();
  });
});
