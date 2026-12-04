/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Config } from '../config/config.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import { tmpdir } from '../utils/paths.js';
import {
  formatImpactReportMarkdown,
  ImpactAnalysisTool,
} from './impact-analysis.js';
import type { ImpactReport } from '../impact/types.js';
import { ToolErrorType } from './tool-error.js';
import { IMPACT_ANALYSIS_TOOL_NAME } from './tool-names.js';

describe('ImpactAnalysisTool', () => {
  let tempRoot: string;
  let repoDir: string;
  let outsideDir: string;
  let config: Config;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-impact-tool-'));
    tempRoot = await fs.realpath(tempRoot);
    const homeDir = path.join(tempRoot, 'home');
    repoDir = path.join(tempRoot, 'repo');
    outsideDir = path.join(tempRoot, 'outside');
    await fs.mkdir(homeDir, { recursive: true });
    vi.stubEnv('M31A_HOME', homeDir);
    await fs.mkdir(path.join(repoDir, 'src'), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    await fs.writeFile(
      path.join(repoDir, 'src/core.ts'),
      'export function formatId(id: string): string { return id.trim(); }\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'src/consumer.ts'),
      'import { formatId } from "./core.js";\nexport function run(x: string) { return formatId(x); }\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'src/consumer.test.ts'),
      'import { describe, it, expect } from "vitest";\nimport { run } from "./consumer.js";\ndescribe("run", () => { it("works", () => { expect(run(" a ")).toBe("a"); }); });\n',
    );
    await fs.writeFile(
      path.join(outsideDir, 'secret.ts'),
      'export const secret = 1;\n',
    );

    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
    });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    config = new Config({
      sessionId: 'test-session',
      targetDir: repoDir,
      debugMode: false,
      cwd: repoDir,
      model: 'test-model',
    });
    await config.initialize();
  });

  afterEach(async () => {
    await config.dispose();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('registers impact_analysis in ToolRegistry and executes symbol/file/explain/diff/status modes without IDE', async () => {
    const tool = config.getToolRegistry().getTool(IMPACT_ANALYSIS_TOOL_NAME);
    expect(tool).toBeInstanceOf(ImpactAnalysisTool);

    const abortSignal = new AbortController().signal;

    const symbolResult = await tool!.buildAndExecute(
      { mode: 'symbol', target: 'formatId' },
      abortSignal,
    );
    expect(symbolResult.error).toBeUndefined();
    expect(String(symbolResult.llmContent)).toContain('src/consumer.ts');
    expect(String(symbolResult.llmContent)).toContain('src/consumer.test.ts');

    const fileResult = await tool!.buildAndExecute(
      { mode: 'file', file_path: 'src/core.ts' },
      abortSignal,
    );
    expect(fileResult.error).toBeUndefined();
    expect(String(fileResult.llmContent)).toContain('src/consumer.ts');

    const explainResult = await tool!.buildAndExecute(
      {
        mode: 'explain',
        target: 'src/consumer.ts',
        explain_target: 'src/core.ts',
      },
      abortSignal,
    );
    expect(explainResult.error).toBeUndefined();
    expect(String(explainResult.llmContent)).toContain('Dependency Chains');

    // Modify core.ts and verify diff mode
    await fs.writeFile(
      path.join(repoDir, 'src/core.ts'),
      'export function formatId(id: string): string { return id.trim().toLowerCase(); }\n',
    );
    const diffResult = await tool!.buildAndExecute(
      { mode: 'diff' },
      abortSignal,
    );
    expect(diffResult.error).toBeUndefined();
    expect(String(diffResult.llmContent)).toContain('formatId');
    expect(String(diffResult.llmContent)).toContain('src/consumer.ts');

    const statusResult = await tool!.buildAndExecute(
      { mode: 'status' },
      abortSignal,
    );
    expect(statusResult.error).toBeUndefined();
    expect(String(statusResult.llmContent)).toContain('Index Coverage');
  });

  it('builds index coverage on a first status call when refresh is omitted', async () => {
    const tool = config.getToolRegistry().getTool(IMPACT_ANALYSIS_TOOL_NAME);
    const result = await tool!.buildAndExecute(
      { mode: 'status' },
      new AbortController().signal,
    );
    expect(result.error).toBeUndefined();
    const content = String(result.llmContent);
    expect(content).toContain('"indexedFiles": 3');
    expect(content).not.toContain('1970-01-01T00:00:00.000Z');
  });

  it('enforces parameter validation and workspace path boundaries', async () => {
    const tool = new ImpactAnalysisTool(config, createMockMessageBus());
    const abortSignal = new AbortController().signal;

    // Invalid params
    const badRes = await tool.validateBuildAndExecute(
      { mode: 'symbol' },
      abortSignal,
    );
    expect(badRes.error?.type).toBe(ToolErrorType.INVALID_TOOL_PARAMS);

    // Path outside workspace must be denied
    const outsideRes = await tool.validateBuildAndExecute(
      { mode: 'file', file_path: path.join(outsideDir, 'secret.ts') },
      abortSignal,
    );
    expect(outsideRes.error?.type).toBe(ToolErrorType.PATH_NOT_IN_WORKSPACE);

    // Pre-aborted execution fails cleanly
    const ac = new AbortController();
    ac.abort();
    const abortedRes = await tool.validateBuildAndExecute(
      { mode: 'file', file_path: 'src/core.ts' },
      ac.signal,
    );
    expect(abortedRes.error?.type).toBe(ToolErrorType.EXECUTION_FAILED);
  });

  it('formats unmeasured and measured execution coverage without treating unmeasured as 0%', () => {
    const baseReport: ImpactReport = {
      schemaVersion: '1.0.0',
      analysisId: 'test-id',
      queryKind: 'file',
      workspaceIdentity: {
        roots: ['/repo'],
        primaryRoot: '/repo',
        indexTimestamp: '2026-01-01T00:00:00.000Z',
        configFingerprint: 'fp',
      },
      targets: [],
      resolvedSymbols: [],
      directlyAffectedFiles: [],
      indirectlyAffectedFiles: [],
      affectedModules: [],
      affectedTests: [],
      dependencyPaths: [],
      evidence: [],
      unresolvedReferences: [],
      analysisCoverage: {
        totalDiscoveredFiles: 1,
        indexedFiles: 1,
        supportedFiles: 1,
        unsupportedFiles: 0,
        skippedFiles: 0,
        staleFilesRefreshed: 0,
        languages: { typescript: 1 },
        truncated: false,
      },
      confidenceAndProvenance: {
        resolutionBreakdown: {
          statically_resolved: 0,
          partially_resolved: 0,
          inferred: 0,
          unresolved: 0,
        },
        provenanceBreakdown: {},
        ideEnrichmentUsed: false,
      },
      knownLimitations: [],
      riskAssessment: {
        level: 'low',
        score: 10,
        model: 'deterministic-v1',
        factors: [],
        explanation: 'Low risk',
      },
      executionCoverage: {
        available: true,
        reportPaths: ['/repo/coverage/lcov.info'],
        totals: {
          executableLines: 0,
          coveredLines: 0,
          missedLines: 0,
          coveragePercent: null,
        },
        files: [
          {
            filePath: '/repo/src/empty.ts',
            executableLines: 0,
            coveredLines: 0,
            missedLines: [],
            coveragePercent: null,
          },
        ],
        symbols: [
          {
            filePath: '/repo/src/missing.ts',
            qualifiedName: 'unmeasuredFn',
            executableLines: 0,
            coveredLines: 0,
            missedLines: [],
            coveragePercent: null,
          },
        ],
        diagnostics: [],
      },
    };

    const unmeasuredMd = formatImpactReportMarkdown(baseReport);
    expect(unmeasuredMd).toContain(
      'No matching executable lines in LCOV report',
    );
    expect(unmeasuredMd).toContain('not measured');
    expect(unmeasuredMd).not.toContain('0/0');
    expect(unmeasuredMd).not.toContain('(0%)');

    const measuredMd = formatImpactReportMarkdown({
      ...baseReport,
      executionCoverage: {
        available: true,
        reportPaths: ['/repo/coverage/lcov.info'],
        totals: {
          executableLines: 2,
          coveredLines: 1,
          missedLines: 1,
          coveragePercent: 50,
        },
        files: [
          {
            filePath: '/repo/src/a.ts',
            executableLines: 2,
            coveredLines: 1,
            missedLines: [2],
            coveragePercent: 50,
          },
        ],
        symbols: [
          {
            filePath: '/repo/src/a.ts',
            qualifiedName: 'fn',
            executableLines: 2,
            coveredLines: 1,
            missedLines: [2],
            coveragePercent: 50,
          },
        ],
        diagnostics: [],
      },
    });
    expect(measuredMd).toContain('**Measured lines:** 1/2 (50%)');
    expect(measuredMd).toContain('`src/a.ts`: 1/2 lines (50%)');
    expect(measuredMd).toContain('Symbol `fn`: 1/2 lines (50%)');
  });

  it('deduplicates dependency chains, collapses intra-file self-loops, and supports compact/maxResults options', () => {
    const makeEvidence = (relationshipType: 'imports' | 'calls') => ({
      sourceFile: '/repo/src/b.ts',
      relationshipType,
      resolutionStatus: 'statically_resolved' as const,
      provenance: 'typescript-ast' as const,
      providerId: 'typescript',
    });

    const baseReport: ImpactReport = {
      schemaVersion: '1.0.0',
      analysisId: 'test-id',
      queryKind: 'file',
      workspaceIdentity: {
        roots: ['/repo'],
        primaryRoot: '/repo',
        indexTimestamp: '2026-01-01T00:00:00.000Z',
        configFingerprint: 'fp',
      },
      targets: [
        { kind: 'file', identifier: 'src/a.ts', filePath: '/repo/src/a.ts' },
      ],
      resolvedSymbols: [],
      directlyAffectedFiles: [
        {
          filePath: '/repo/src/b.ts',
          relativePath: 'src/b.ts',
          distance: 1,
          reason: 'Imports "./a.js"',
          resolutionStatus: 'statically_resolved',
          provenance: 'typescript-ast',
          affectedSymbols: [],
        },
      ],
      indirectlyAffectedFiles: [
        {
          filePath: '/repo/src/c.ts',
          relativePath: 'src/c.ts',
          distance: 2,
          reason: 'Imports "./b.js"',
          resolutionStatus: 'statically_resolved',
          provenance: 'typescript-ast',
          affectedSymbols: [],
        },
      ],
      affectedModules: [],
      affectedTests: [],
      dependencyPaths: [
        {
          targetFile: '/repo/src/b.ts',
          distance: 1,
          hops: [
            {
              fromNodeId: 'f:b',
              toNodeId: 'f:a',
              fromFile: '/repo/src/b.ts',
              toFile: '/repo/src/a.ts',
              edgeKind: 'imports',
              resolutionStatus: 'statically_resolved',
              provenance: 'typescript-ast',
              evidence: makeEvidence('imports'),
            },
          ],
        },
        {
          targetFile: '/repo/src/b.ts',
          distance: 1,
          hops: [
            {
              fromNodeId: 's:b1',
              toNodeId: 's:b2',
              fromFile: '/repo/src/b.ts',
              toFile: '/repo/src/b.ts',
              edgeKind: 'calls',
              resolutionStatus: 'statically_resolved',
              provenance: 'typescript-ast',
              evidence: makeEvidence('calls'),
            },
            {
              fromNodeId: 's:b2',
              toNodeId: 's:a1',
              fromFile: '/repo/src/b.ts',
              toFile: '/repo/src/a.ts',
              edgeKind: 'calls',
              resolutionStatus: 'statically_resolved',
              provenance: 'typescript-ast',
              evidence: makeEvidence('calls'),
            },
          ],
        },
      ],
      evidence: [],
      unresolvedReferences: [],
      analysisCoverage: {
        totalDiscoveredFiles: 3,
        indexedFiles: 3,
        supportedFiles: 3,
        unsupportedFiles: 0,
        skippedFiles: 0,
        staleFilesRefreshed: 0,
        languages: { typescript: 3 },
        truncated: false,
      },
      confidenceAndProvenance: {
        resolutionBreakdown: {
          statically_resolved: 2,
          partially_resolved: 0,
          inferred: 0,
          unresolved: 0,
        },
        provenanceBreakdown: { 'typescript-ast': 2 },
        ideEnrichmentUsed: false,
      },
      knownLimitations: [],
      riskAssessment: {
        level: 'low',
        score: 10,
        model: 'deterministic-v1',
        factors: [],
        explanation: 'Low risk',
      },
    };

    const fullMd = formatImpactReportMarkdown(baseReport);
    expect(fullMd).toContain('### Dependency Chains (showing up to 1)');
    expect(fullMd).toContain('- b.ts -[imports]-> a.ts');
    expect(fullMd).not.toContain('b.ts -[calls]-> b.ts');
    expect(fullMd).toContain('### Indirectly Affected Files (1)');

    const compactMd = formatImpactReportMarkdown(baseReport, { compact: true });
    expect(compactMd).toContain('### Directly Affected Files (1)');
    expect(compactMd).not.toContain('### Indirectly Affected Files');
    expect(compactMd).not.toContain('### Dependency Chains');
  });
});
