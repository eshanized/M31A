/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ExternalImportRegistry } from './sessionImporter.js';

const execFileAsync = promisify(execFile);

interface RegistryTestRecord {
  version: 1;
  provider: 'opencode';
  externalSessionId: string;
  sourceInstance: string;
  nativeSessionId: string;
  nativeFilePath: string;
  projectDirectory: string;
  sourceFingerprint: string;
  importedAt: string;
  updatedAt: string;
  continuedInM31a: boolean;
}

describe('ExternalImportRegistry concurrency and recovery', () => {
  let tempDir: string;
  let registry: ExternalImportRegistry;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'm31a-import-registry-'),
    );
    registry = new ExternalImportRegistry(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  function makeRecord(
    externalSessionId: string,
    overrides: Partial<RegistryTestRecord> = {},
  ): RegistryTestRecord {
    const now = new Date().toISOString();
    return {
      version: 1,
      provider: 'opencode',
      externalSessionId,
      sourceInstance: 'server:http://127.0.0.1:49991',
      nativeSessionId: `native-${externalSessionId}`,
      nativeFilePath: path.join(tempDir, `${externalSessionId}.jsonl`),
      projectDirectory: tempDir,
      sourceFingerprint: `fingerprint-${externalSessionId}`,
      importedAt: now,
      updatedAt: now,
      continuedInM31a: false,
      ...overrides,
    };
  }

  it('preserves records during concurrent same-process upserts', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        registry.upsert(makeRecord(`session-${index}`)),
      ),
    );

    const records = await registry.listAll();
    expect(records).toHaveLength(20);
    expect(
      new Set(records.map((record) => record.externalSessionId)).size,
    ).toBe(20);
  });

  it(
    'does not let a stale upsert clear a concurrently persisted continuation flag',
    async () => {
      const initial = makeRecord('continued-session');
      await registry.upsert(initial);

      await Promise.all([
        registry.upsert({ ...initial, continuedInM31a: false }),
        registry.markContinued(
          'opencode',
          initial.sourceInstance,
          initial.externalSessionId,
        ),
      ]);

      const persisted = await registry.find(
        'opencode',
        initial.sourceInstance,
        initial.externalSessionId,
      );
      expect(persisted?.continuedInM31a).toBe(true);
    },
  );

  it(
    'resets continuation when an import is branched into a new native session',
    async () => {
      const original = makeRecord('branched-session', {
        nativeSessionId: 'native-original',
        continuedInM31a: true,
      });
      await registry.upsert(original);

      await registry.upsert({
        ...original,
        nativeSessionId: 'native-branch',
        nativeFilePath: path.join(tempDir, 'native-branch.jsonl'),
        continuedInM31a: false,
      });

      const branched = await registry.find(
        'opencode',
        original.sourceInstance,
        original.externalSessionId,
      );
      expect(branched?.nativeSessionId).toBe('native-branch');
      expect(branched?.continuedInM31a).toBe(false);
    },
  );

  it(
    'serializes same-session import decisions so only one native session is created',
    async () => {
      let created = 0;
      const nativeDir = path.join(tempDir, 'native');
      await fs.mkdir(nativeDir, { recursive: true });

      const importOnce = () =>
        registry.withImportLock(
          'opencode',
          'server:http://127.0.0.1:49991',
          'same-external-session',
          async () => {
            const existing = await registry.find(
              'opencode',
              'server:http://127.0.0.1:49991',
              'same-external-session',
            );
            if (existing) return 'reused';

            const nativeSessionId = `native-${++created}`;
            const nativeFilePath = path.join(
              nativeDir,
              `${nativeSessionId}.jsonl`,
            );
            await fs.writeFile(nativeFilePath, '{"session":"one"}\n', 'utf8');
            await registry.upsert(
              makeRecord('same-external-session', {
                nativeSessionId,
                nativeFilePath,
              }),
            );
            return 'created';
          },
        );

      const outcomes = await Promise.all(
        Array.from({ length: 8 }, () => importOnce()),
      );
      expect(outcomes.filter((outcome) => outcome === 'created')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome === 'reused')).toHaveLength(7);
      expect(await fs.readdir(nativeDir)).toHaveLength(1);
    },
  );

  it(
    'preserves records when separate Node processes contend for the registry lock',
    async () => {
      const childScript = [
        "import lockfile from 'proper-lockfile';",
        "import * as fs from 'node:fs/promises';",
        "import * as path from 'node:path';",
        'const [registryDir, recordId] = process.argv.slice(1);',
        'await fs.mkdir(registryDir, { recursive: true });',
        'const release = await lockfile.lock(registryDir, { retries: { retries: 40, factor: 1.2, minTimeout: 25, maxTimeout: 500 }, stale: 30000, update: 10000, realpath: false });',
        'try {',
        "  const indexPath = path.join(registryDir, 'external-imports.json');",
        '  let index;',
        "  try { index = JSON.parse(await fs.readFile(indexPath, 'utf8')); }",
        "  catch (error) { if (error.code !== 'ENOENT') throw error; index = { version: 1, records: {} }; }",
        '  await new Promise((resolve) => setTimeout(resolve, 25));',
        '  const now = new Date().toISOString();',
        "  index.records['opencode::multiprocess::' + recordId] = { version: 1, provider: 'opencode', externalSessionId: recordId, sourceInstance: 'multiprocess', nativeSessionId: 'native-' + recordId, nativeFilePath: path.join(registryDir, recordId + '.jsonl'), projectDirectory: registryDir, sourceFingerprint: 'fp-' + recordId, importedAt: now, updatedAt: now, continuedInM31a: false };",
        '  const tmp = indexPath + ".tmp-" + process.pid + "-" + Date.now();',
        "  await fs.writeFile(tmp, JSON.stringify(index), { encoding: 'utf8', flag: 'wx' });",
        '  await fs.rename(tmp, indexPath);',
        '} finally { await release(); }',
      ].join('\n');

      await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          execFileAsync(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              childScript,
              tempDir,
              `process-${index}`,
            ],
            { cwd: process.cwd(), timeout: 60_000 },
          ),
        ),
      );

      const parsed = JSON.parse(
        await fs.readFile(path.join(tempDir, 'external-imports.json'), 'utf8'),
      ) as { records: Record<string, RegistryTestRecord> };
      expect(Object.keys(parsed.records)).toHaveLength(8);
    },
  );

  it(
    'recovers an abandoned stale lock left by an interrupted process',
    async () => {
      const staleLockDir = `${tempDir}.lock`;
      await fs.mkdir(staleLockDir, { recursive: true });
      const staleTime = new Date(Date.now() - 60_000);
      await fs.utimes(staleLockDir, staleTime, staleTime);

      await registry.upsert(makeRecord('after-stale-lock'));

      const result = await registry.find(
        'opencode',
        'server:http://127.0.0.1:49991',
        'after-stale-lock',
      );
      expect(result?.externalSessionId).toBe('after-stale-lock');
    },
  );

  it('does not replace a malformed registry with an empty index', async () => {
    const indexPath = path.join(tempDir, 'external-imports.json');
    const malformed = '{"version":1,"records":';
    await fs.writeFile(indexPath, malformed, 'utf8');

    await expect(
      registry.upsert(makeRecord('must-not-overwrite')),
    ).rejects.toThrow(/malformed JSON/);
    expect(await fs.readFile(indexPath, 'utf8')).toBe(malformed);
  });
});
