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
    expect(mainReport.workspaceIdentity.roots).toEqual([repoDir]);

    await config.dispose();
  });
});
