/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Config } from '../config/config.js';
import { Storage } from '../config/storage.js';
import {
  createScopedWorkspaceContext,
  runWithScopedWorkspaceContext,
} from '../config/scoped-config.js';
import { tmpdir } from '../utils/paths.js';
import { WorkspaceContext } from '../utils/workspaceContext.js';
import { ImpactService } from './service.js';

describe('ImpactService lifecycle and workspace ownership', () => {
  let tempRoot: string;
  let repoDir: string;
  let extraRoot: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-impact-service-'));
    tempRoot = await fs.realpath(tempRoot);
    const homeDir = path.join(tempRoot, 'home');
    repoDir = path.join(tempRoot, 'repo');
    extraRoot = path.join(tempRoot, 'extra');
    await fs.mkdir(homeDir, { recursive: true });
    vi.stubEnv('M31A_HOME', homeDir);
    await fs.mkdir(path.join(repoDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(extraRoot, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(repoDir, 'src/a.ts'),
      'export function a() { return 1; }\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'src/b.ts'),
      "import { a } from './a.js';\nexport function b() { return a(); }\n",
    );
    await fs.writeFile(
      path.join(extraRoot, 'src/extra.ts'),
      'export function extra() { return 1; }\n',
    );
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  function createService(
    storage = new Storage(repoDir, 'impact-service-test'),
  ) {
    return new ImpactService({
      workspaceContext: new WorkspaceContext(repoDir),
      storage,
      settings: { enablePersistence: false },
    });
  }

  it('single-flights concurrent first use with real indexing', async () => {
    const storage = new Storage(repoDir, 'impact-service-test');
    const service = createService(storage);
    const initializeSpy = vi.spyOn(storage, 'initialize');

    const [stats, report] = await Promise.all([
      service.syncIndex(),
      service.analyzeFile({ filePath: 'src/a.ts' }),
    ]);

    expect(initializeSpy).toHaveBeenCalledTimes(1);
    expect(stats.indexedFiles).toBe(2);
    expect(
      report.directlyAffectedFiles.map((file) => file.relativePath),
    ).toContain('src/b.ts');
    await service.dispose();
  });

  it('checks static dependencies and reports complete independent closures', async () => {
    const independentPath = path.join(repoDir, 'src/c.ts');
    await fs.writeFile(independentPath, 'export const c = 3;\n');
    await fs.writeFile(
      path.join(repoDir, 'README.md'),
      'unrelated unsupported documentation',
    );
    const service = createService();
    const dependent = await service.checkDependency({
      source: path.join(repoDir, 'src/b.ts'),
      target: path.join(repoDir, 'src/a.ts'),
    });
    const independent = await service.checkDependency({
      source: independentPath,
      target: path.join(repoDir, 'src/a.ts'),
    });
    expect(dependent.relation).toBe('dependent');
    expect(independent).toMatchObject({
      relation: 'independent',
      visitedFiles: 1,
    });
    await service.dispose();
  });

  it('validates equal paths against indexed nodes before reporting dependency', async () => {
    const excludedPath = path.join(repoDir, 'src/excluded.ts');
    await fs.writeFile(path.join(repoDir, '.gitignore'), 'src/excluded.ts\n');
    await fs.writeFile(excludedPath, 'export const excluded = true;\n');

    const service = createService();
    const indexedPath = path.join(repoDir, 'src/a.ts');
    const missingPath = path.join(repoDir, 'src/not-indexed.ts');

    const indexedSelf = await service.checkDependency({
      source: indexedPath,
      target: indexedPath,
    });
    const missingSelf = await service.checkDependency({
      source: missingPath,
      target: missingPath,
    });
    const excludedSelf = await service.checkDependency({
      source: excludedPath,
      target: excludedPath,
    });

    expect(indexedSelf).toEqual({ relation: 'dependent', visitedFiles: 1 });
    expect(missingSelf).toMatchObject({
      relation: 'unknown',
      visitedFiles: 0,
      reason: 'One or both files are not present in the Impact index.',
    });
    expect(excludedSelf).toMatchObject({
      relation: 'unknown',
      visitedFiles: 0,
      reason: 'One or both files are not present in the Impact index.',
    });
    await service.dispose();
  });

  it('returns unknown for dynamic, lexical, missing, or bounded dependency analysis', async () => {  it('returns unknown for dynamic, lexical, missing, or bounded dependency analysis', async () => {
    await fs.writeFile(
      path.join(repoDir, 'src/dynamic.ts'),
      'export async function load(name: string) { return import(name); }\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'src/transitive.ts'),
      "import { b } from './b.js'; export const value = b;\n",
    );
    await fs.writeFile(
      path.join(repoDir, 'src/worker.py'),
      'def run():\n    return 1\n',
    );
    const service = createService();
    const target = path.join(repoDir, 'src/a.ts');
    const dynamic = await service.checkDependency({
      source: path.join(repoDir, 'src/dynamic.ts'),
      target,
    });
    const lexical = await service.checkDependency({
      source: path.join(repoDir, 'src/worker.py'),
      target,
    });
    const missing = await service.checkDependency({
      source: path.join(repoDir, 'src/missing.ts'),
      target,
    });
    const bounded = await service.checkDependency({
      source: path.join(repoDir, 'src/transitive.ts'),
      target,
      maxDepth: 1,
    });
    expect(dynamic.relation).toBe('unknown');
    expect(lexical.relation).toBe('unknown');
    expect(missing.relation).toBe('unknown');
    expect(bounded.relation).toBe('unknown');
    await service.dispose();
  });

  it('does not claim independence when the nearest TypeScript config has unresolved package inheritance', async () => {
    await fs.writeFile(
      path.join(repoDir, 'src/c.ts'),
      'export const c = 3;\\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'tsconfig.json'),
      JSON.stringify({ extends: '@tsconfig/node20/tsconfig.json' }),
    );
    const service = createService();
    const result = await service.checkDependency({
      source: path.join(repoDir, 'src/a.ts'),
      target: path.join(repoDir, 'src/c.ts'),
    });
    expect(result.relation).toBe('unknown');
    expect(result.reason).toContain('configuration chain');
    await service.dispose();
  });

  it('aborts and awaits active work during idempotent disposal', async () => {
    const service = createService();
    await service.syncIndex();

    const pending = service.syncIndex({ forceRebuild: true });
    const disposal = service.dispose();
    await expect(pending).rejects.toThrow(/aborted|disposed/);
    await disposal;
    await service.dispose();
    await expect(service.syncIndex()).rejects.toThrow('disposed');
  });

  it('isolates scoped services from the main workspace and persistent cache', async () => {
    const config = new Config({
      sessionId: 'impact-scope-test',
      targetDir: repoDir,
      debugMode: false,
      cwd: repoDir,
      model: 'test-model',
    });
    const mainService = config.getImpactService();
    const scopedContext = createScopedWorkspaceContext(
      config.getWorkspaceContext(),
      [extraRoot],
    );
    const scopedService = runWithScopedWorkspaceContext(scopedContext, () =>
      config.getImpactService(),
    );

    expect(scopedService).not.toBe(mainService);
    expect(config.getImpactService()).toBe(mainService);
    expect(
      runWithScopedWorkspaceContext(scopedContext, () =>
        config.getImpactService(),
      ),
    ).toBe(scopedService);

    const scopedReport = await scopedService.analyzeFile({
      filePath: path.join(extraRoot, 'src/extra.ts'),
    });
    expect(scopedReport.targets[0]?.resolvedNodeId).toBeDefined();
    await expect(
      fs.stat(
        path.join(
          config.storage.getProjectTempDir(),
          'impact',
          'index-v1.json',
        ),
      ),
    ).rejects.toThrow();

    const mainReport = await mainService.analyzeSymbol({ symbol: 'extra' });
    expect(mainReport.resolvedSymbols).toHaveLength(0);
    expect(mainReport.workspaceIdentity.roots).toEqual([
      repoDir.replace(/\\/g, '/'),
    ]);

    await config.dispose();
  });
});
