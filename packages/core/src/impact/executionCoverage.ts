/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import {
  readWorkspaceLcovReports,
  summarizeLcovCoverage,
  type ExecutionCoverageSummary,
} from './lcov.js';
import type { ImpactQueryKind } from './types.js';

export interface ImpactCoverageFileReference {
  filePath: string;
}

export interface ImpactCoverageSymbolReference {
  qualifiedName: string;
  filePath: string;
  location: {
    startLine: number;
    endLine: number;
  };
}

export interface ImpactExecutionCoverageInput {
  queryKind: ImpactQueryKind;
  workspaceRoots: readonly string[];
  seedFiles: readonly string[];
  directlyAffectedFiles: readonly ImpactCoverageFileReference[];
  indirectlyAffectedFiles: readonly ImpactCoverageFileReference[];
  affectedTests: readonly ImpactCoverageFileReference[];
  seedSymbols: readonly ImpactCoverageSymbolReference[];
}

export interface ImpactExecutionCoverageResult {
  executionCoverage: ExecutionCoverageSummary;
  knownLimitations: string[];
}

/**
 * Builds the execution-coverage section for an Impact report. LCOV absence is
 * represented as unavailable measurement, never as a zero-coverage result.
 */
export async function buildImpactExecutionCoverage(
  input: ImpactExecutionCoverageInput,
): Promise<ImpactExecutionCoverageResult> {
  const relevantCoveragePaths = Array.from(
    new Set([
      ...input.seedFiles,
      ...input.directlyAffectedFiles.map((file) => file.filePath),
      ...input.indirectlyAffectedFiles.map((file) => file.filePath),
      ...input.affectedTests.map((test) => test.filePath),
    ]),
  );
  const lcovReports = await readWorkspaceLcovReports(input.workspaceRoots);
  const executionCoverage = summarizeLcovCoverage(
    lcovReports,
    relevantCoveragePaths,
    input.workspaceRoots,
    input.seedSymbols.map((symbol) => ({
      qualifiedName: symbol.qualifiedName,
      filePath: symbol.filePath,
      startLine: symbol.location.startLine,
      endLine: symbol.location.endLine,
    })),
  );

  const knownLimitations =
    input.queryKind !== 'index_status' && !executionCoverage.available
      ? [
          'No coverage/lcov.info report was found in the workspace roots; execution coverage is unavailable.',
        ]
      : [];

  return { executionCoverage, knownLimitations };
}
