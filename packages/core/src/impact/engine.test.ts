/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { tmpdir } from '../utils/paths.js';
import { WorkspaceContext } from '../utils/workspaceContext.js';
import { getSafeGitEnv } from '../utils/gitUtils.js';
import { ImpactIndexer } from './indexer.js';
import { ImpactAnalysisEngine } from './engine.js';

const execFileAsync = promisify(execFile);

describe('ImpactAnalysisEngine', () => {
  let tempRoot: string;
  let repoDir: string;
  let indexFile: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-impact-engine-'));
    tempRoot = await fs.realpath(tempRoot);
    repoDir = path.join(tempRoot, 'repo');
    indexFile = path.join(tempRoot, 'cache', 'index.json');
    await fs.mkdir(path.join(repoDir, 'packages/core/src'), {
      recursive: true,
    });
    await fs.mkdir(path.join(repoDir, 'packages/app/src'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  async function seedMonorepoFixture() {
    await fs.writeFile(
      path.join(repoDir, 'packages/core/package.json'),
      JSON.stringify({ name: '@acme/core', main: 'dist/index.js' }),
    );
    await fs.writeFile(
      path.join(repoDir, 'packages/app/package.json'),
      JSON.stringify({ name: '@acme/app', main: 'src/index.ts' }),
    );
    await fs.writeFile(
      path.join(repoDir, 'packages/core/src/math.ts'),
      `
export function add(a: number, b: number): number {
  return a + b;
}

export function subtract(a: number, b: number): number {
  return a - b;
}
`,
    );
    await fs.writeFile(
      path.join(repoDir, 'packages/core/src/service.ts'),
      `
import { add } from './math.js';
export function computeTotal(x: number): number {
  return add(x, 10);
}
`,
    );
    await fs.writeFile(
      path.join(repoDir, 'packages/core/src/index.ts'),
      `
export { computeTotal } from './service.js';
export { add, subtract } from './math.js';
`,
    );
    await fs.writeFile(
      path.join(repoDir, 'packages/app/src/index.ts'),
      `
import { computeTotal } from '@acme/core';
export function runApp(): number {
  return computeTotal(5);
}
`,
    );
    await fs.writeFile(
      path.join(repoDir, 'packages/core/src/service.test.ts'),
      `
import { describe, it, expect } from 'vitest';
import { computeTotal } from './service.js';
describe('computeTotal', () => {
  it('adds 10', () => {
    expect(computeTotal(1)).toBe(11);
  });
});
`,
    );
    // Heuristic-only test (does not statically import math.ts)
    await fs.writeFile(
      path.join(repoDir, 'packages/core/src/math.test.ts'),
      `
import { describe, it, expect } from 'vitest';
describe('math placeholder', () => {
  it('runs without direct import', () => {
    expect(true).toBe(true);
  });
});
`,
    );
  }

  it('analyzes symbol impact with surgical precision and test association', async () => {
    await seedMonorepoFixture();
    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
    });
    await indexer.ensureIndexed();
    const engine = new ImpactAnalysisEngine(indexer);

    const addReport = await engine.analyzeSymbol({ symbol: 'add' });
    expect(addReport.resolvedSymbols).toHaveLength(1);
    expect(
      addReport.directlyAffectedFiles.map((f) => f.relativePath),
    ).toContain('packages/core/src/service.ts');
    expect(
      addReport.indirectlyAffectedFiles.map((f) => f.relativePath),
    ).toContain('packages/app/src/index.ts');

    const staticTest = addReport.affectedTests.find(
      (t) => t.relativePath === 'packages/core/src/service.test.ts',
    );
    expect(staticTest).toBeDefined();
    expect(staticTest?.isHeuristic).toBe(false);

    // Unused sibling subtract should NOT claim service.ts or app/src/index.ts
    // depend on it.
    const subReport = await engine.analyzeSymbol({ symbol: 'subtract' });
    expect(
      subReport.directlyAffectedFiles.map((f) => f.relativePath),
    ).not.toContain('packages/core/src/service.ts');
    expect(subReport.indirectlyAffectedFiles).toHaveLength(0);

    indexer.dispose();
  });

  it('analyzes file impact, distinguishes heuristic tests, and explains dependencies', async () => {
    await seedMonorepoFixture();
    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
    });
    await indexer.ensureIndexed();
    const engine = new ImpactAnalysisEngine(indexer);

    const fileReport = await engine.analyzeFile({
      filePath: 'packages/core/src/math.ts',
    });

    expect(
      fileReport.directlyAffectedFiles.map((f) => f.relativePath),
    ).toContain('packages/core/src/service.ts');
    expect(fileReport.affectedModules.map((m) => m.name)).toContain(
      '@acme/app',
    );

    const heuristicTest = fileReport.affectedTests.find(
      (t) => t.relativePath === 'packages/core/src/math.test.ts',
    );
    expect(heuristicTest).toBeDefined();
    expect(heuristicTest?.isHeuristic).toBe(true);
    expect(heuristicTest?.resolutionStatus).toBe('inferred');
    expect(heuristicTest?.provenance).toBe('test-heuristic');

    const limitedReport = await engine.analyzeFile({
      filePath: 'packages/core/src/math.ts',
      maxResults: 1,
    });
    const fullDirectFactor = fileReport.riskAssessment.factors.find(
      (factor) => factor.factor === 'direct_dependents',
    );
    const limitedDirectFactor = limitedReport.riskAssessment.factors.find(
      (factor) => factor.factor === 'direct_dependents',
    );
    expect(limitedReport.directlyAffectedFiles).toHaveLength(1);
    expect(fullDirectFactor?.value).toBeGreaterThan(1);
    expect(limitedDirectFactor?.value).toBe(fullDirectFactor?.value);
    expect(limitedReport.riskAssessment.score).toBe(
      fileReport.riskAssessment.score,
    );
    const fullRiskFactorValues = fileReport.riskAssessment.factors.map(
      (factor) => factor.value,
    );
    const limitedRiskFactorValues = limitedReport.riskAssessment.factors.map(
      (factor) => factor.value,
    );
    expect(limitedRiskFactorValues).toEqual(fullRiskFactorValues);

    const explained = await engine.explainDependency({
      source: 'packages/app/src/index.ts',
      target: 'packages/core/src/math.ts',
    });
    expect(explained.dependencyPaths.length).toBeGreaterThan(0);
    expect(explained.evidence.length).toBeGreaterThan(0);

    // Bounded maxDepth = 1 excludes distance > 1
    const depthOne = await engine.analyzeFile({
      filePath: 'packages/core/src/math.ts',
      maxDepth: 1,
    });
    expect(depthOne.indirectlyAffectedFiles).toHaveLength(0);

    expect(fileReport.riskAssessment.model).toBe('m31a-impact-risk-v1');
    expect(fileReport.riskAssessment.factors.length).toBe(5);
    expect(fileReport.confidenceAndProvenance.ideEnrichmentUsed).toBe(false);

    indexer.dispose();
  });

  it('analyzes real git diff changes and enriches with IDE diagnostics when connected', async () => {
    await seedMonorepoFixture();
    await fs.writeFile(path.join(repoDir, 'README.unsupported'), 'notes\n');

    const gitEnv = {
      ...getSafeGitEnv(),
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };

    await execFileAsync('git', ['init'], { cwd: repoDir, env: gitEnv });
    await execFileAsync('git', ['add', '.'], { cwd: repoDir, env: gitEnv });
    await execFileAsync('git', ['commit', '-m', 'init'], {
      cwd: repoDir,
      env: gitEnv,
    });

    // Modify only add inside math.ts and touch README.unsupported
    await fs.writeFile(
      path.join(repoDir, 'packages/core/src/math.ts'),
      `
export function add(a: number, b: number): number {
  return a + b + 1;
}

export function subtract(a: number, b: number): number {
  return a - b;
}
`,
    );
    await fs.writeFile(
      path.join(repoDir, 'README.unsupported'),
      'updated notes\n',
    );

    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
    });
    await indexer.ensureIndexed();

    const engineWithIde = new ImpactAnalysisEngine(indexer, {
      isConnected: () => true,
      getDiagnostics: async (fp) => [
        {
          filePath: fp ?? '',
          line: 1,
          character: 1,
          severity: 'warning',
          message: 'Sample IDE diagnostic',
          source: 'ts',
        },
      ],
    });

    const diffReport = await engineWithIde.analyzeDiff({ repoRoot: repoDir });
    expect(diffReport.queryKind).toBe('diff');
    expect(diffReport.resolvedSymbols.map((s) => s.name)).toContain('add');
    expect(diffReport.resolvedSymbols.map((s) => s.name)).not.toContain(
      'subtract',
    );
    expect(
      diffReport.directlyAffectedFiles.map((f) => f.relativePath),
    ).toContain('packages/core/src/service.ts');
    expect(diffReport.affectedTests.map((t) => t.relativePath)).toContain(
      'packages/core/src/service.test.ts',
    );
    expect(
      diffReport.unresolvedReferences.some(
        (u) => u.reason === 'unsupported_language',
      ),
    ).toBe(true);
    expect(diffReport.confidenceAndProvenance.ideEnrichmentUsed).toBe(true);
    expect(diffReport.ideDiagnostics?.length).toBeGreaterThan(0);

    indexer.dispose();
  });

  it('resolves real diff targets when the workspace is a Git subdirectory', async () => {
    const workdir = path.join(repoDir, 'packages/app');
    const source = path.join(workdir, 'src/nested.ts');
    await fs.writeFile(source, 'export function nested() { return 1; }\n');
    const gitEnv = {
      ...getSafeGitEnv(),
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    await execFileAsync('git', ['init'], { cwd: repoDir, env: gitEnv });
    await execFileAsync('git', ['add', '.'], { cwd: repoDir, env: gitEnv });
    await execFileAsync('git', ['commit', '-m', 'init'], {
      cwd: repoDir,
      env: gitEnv,
    });
    await fs.writeFile(source, 'export function nested() { return 2; }\n');

    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(workdir),
      indexFilePath: indexFile,
    });
    await indexer.ensureIndexed();
    const engine = new ImpactAnalysisEngine(indexer);
    const report = await engine.analyzeDiff({ repoRoot: workdir });
    const target = report.targets.find((item) =>
      item.identifier.endsWith('packages/app/src/nested.ts'),
    );
    expect(target?.resolvedNodeId).toBeDefined();
    expect(report.resolvedSymbols.map((symbol) => symbol.name)).toContain(
      'nested',
    );
    indexer.dispose();
  });

  it('maps actual LCOV execution data onto impacted files and symbol ranges', async () => {
    await seedMonorepoFixture();
    const coverageDir = path.join(repoDir, 'coverage');
    await fs.mkdir(coverageDir, { recursive: true });
    const mathFile = path.join(repoDir, 'packages/core/src/math.ts');
    await fs.writeFile(
      path.join(coverageDir, 'lcov.info'),
      ['SF:' + mathFile, 'DA:2,1', 'DA:3,0', 'DA:4,1', 'end_of_record'].join(
        '\n',
      ),
    );

    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
    });
    await indexer.ensureIndexed();
    const engine = new ImpactAnalysisEngine(indexer);
    const report = await engine.analyzeSymbol({ symbol: 'add' });

    expect(report.executionCoverage?.available).toBe(true);
    expect(report.executionCoverage?.files).toEqual([
      expect.objectContaining({
        filePath: mathFile,
        executableLines: 3,
        coveredLines: 2,
        missedLines: [3],
      }),
    ]);
    expect(
      report.executionCoverage?.symbols.find(
        (symbol) => symbol.qualifiedName === 'add',
      )?.coveragePercent,
    ).toBeGreaterThan(0);

    const limitedReport = await engine.analyzeFile({
      filePath: mathFile,
      maxResults: 1,
    });
    expect(limitedReport.executionCoverage?.files.length).toBeLessThanOrEqual(
      1,
    );
    expect(limitedReport.executionCoverage?.symbols.length).toBeLessThanOrEqual(
      1,
    );
    indexer.dispose();
  });

  it('keeps very large impact counts distinguishable while bounded to 100', () => {
    const engine = Object.create(
      ImpactAnalysisEngine.prototype,
    ) as ImpactAnalysisEngine;
    const compute = (
      engine as unknown as {
        computeRiskAssessment: (input: {
          directCount: number;
          indirectCount: number;
          exportedSymbolCount: number;
          affectedTests: [];
          hasNonTestTargets: boolean;
          unresolvedCount: number;
        }) => { score: number };
      }
    ).computeRiskAssessment.bind(engine);

    const atCaps = compute({
      directCount: 6,
      indirectCount: 10,
      exportedSymbolCount: 5,
      affectedTests: [],
      hasNonTestTargets: true,
      unresolvedCount: 5,
    });
    const farBeyond = compute({
      directCount: 600,
      indirectCount: 1000,
      exportedSymbolCount: 500,
      affectedTests: [],
      hasNonTestTargets: true,
      unresolvedCount: 500,
    });

    expect(farBeyond.score).toBeGreaterThan(atCaps.score);
    expect(farBeyond.score).toBeLessThanOrEqual(100);
    expect(atCaps.score).toBeLessThanOrEqual(100);
  });
});
