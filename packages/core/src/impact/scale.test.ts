/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from '../utils/paths.js';
import { WorkspaceContext } from '../utils/workspaceContext.js';
import { ImpactIndexer } from './indexer.js';
import { ImpactAnalysisEngine } from './engine.js';

describe('M31A Impact scalability & incremental performance', () => {
  let tempRoot: string;
  let repoDir: string;
  let indexFile: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-impact-scale-'));
    tempRoot = await fs.realpath(tempRoot);
    repoDir = path.join(tempRoot, 'large-repo');
    indexFile = path.join(tempRoot, 'cache', 'index.json');
    await fs.mkdir(path.join(repoDir, 'src'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('indexes a 200+ file project, performs fast incremental single-file refresh, and bounds traversal', async () => {
    const fileCount = 220;
    await fs.writeFile(
      path.join(repoDir, 'src/leaf.ts'),
      'export function leafFn(x: number): number { return x + 1; }\n',
    );
    for (let i = 0; i < fileCount; i++) {
      const prev = i === 0 ? './leaf.js' : `./mod_${i - 1}.js`;
      const prevSym = i === 0 ? 'leafFn' : `fn_${i - 1}`;
      await fs.writeFile(
        path.join(repoDir, `src/mod_${i}.ts`),
        `import { ${prevSym} } from '${prev}';\nexport function fn_${i}(v: number): number { return ${prevSym}(v); }\n`,
      );
    }

    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
    });

    const initialStats = await indexer.ensureIndexed();
    expect(initialStats.indexedFiles).toBe(fileCount + 1);
    expect(initialStats.parsedFiles).toBe(fileCount + 1);

    // Edit one leaf file and ensure incremental re-sync only parses 1 file
    await new Promise((r) => setTimeout(r, 20));
    await fs.writeFile(
      path.join(repoDir, 'src/leaf.ts'),
      'export function leafFn(x: number): number { return x + 2; }\n',
    );

    const incStats = await indexer.ensureIndexed();
    expect(incStats.parsedFiles).toBe(1);
    expect(incStats.reusedCachedFiles).toBe(fileCount);

    const engine = new ImpactAnalysisEngine(indexer);
    const bounded = await engine.analyzeFile({
      filePath: 'src/leaf.ts',
      maxDepth: 5,
      maxResults: 10,
    });
    expect(bounded.directlyAffectedFiles).toHaveLength(1);
    expect(bounded.indirectlyAffectedFiles.length).toBeLessThanOrEqual(10);
    expect(bounded.indirectlyAffectedFiles.every((f) => f.distance <= 5)).toBe(
      true,
    );

    indexer.dispose();
  });
});
