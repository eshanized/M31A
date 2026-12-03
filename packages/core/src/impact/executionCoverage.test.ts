/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildImpactExecutionCoverage } from './executionCoverage.js';

let temporaryRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'm31a-impact-coverage-test-'),
  );
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.map((root) => fs.rm(root, { recursive: true, force: true })),
  );
  temporaryRoots = [];
});

describe('buildImpactExecutionCoverage', () => {
  it(
    'reports unavailable measurement for source queries when no LCOV report exists',
    async () => {
      const root = await makeRoot();
      const result = await buildImpactExecutionCoverage({
        queryKind: 'file',
        workspaceRoots: [root],
        seedFiles: [path.join(root, 'src', 'target.ts')],
        directlyAffectedFiles: [],
        indirectlyAffectedFiles: [],
        affectedTests: [],
        seedSymbols: [],
      });

      expect(result.executionCoverage.available).toBe(false);
      expect(result.knownLimitations).toEqual([
        'No coverage/lcov.info report was found in the workspace roots; execution coverage is unavailable.',
      ]);
      expect(result.executionCoverage.files).toEqual([]);
  });

  it(
    'does not add a missing-coverage limitation to index status reports',
    async () => {
      const result = await buildImpactExecutionCoverage({
        queryKind: 'index_status',
        workspaceRoots: [],
        seedFiles: [],
        directlyAffectedFiles: [],
        indirectlyAffectedFiles: [],
        affectedTests: [],
        seedSymbols: [],
      });

      expect(result.executionCoverage.available).toBe(false);
      expect(result.knownLimitations).toEqual([]);
  });

  it(
    'collects unique affected paths and maps actual line hits to symbol ranges',
    async () => {
      const root = await makeRoot();
      const coverageDirectory = path.join(root, 'coverage');
      const sourceDirectory = path.join(root, 'src');
      await fs.mkdir(coverageDirectory, { recursive: true });
      await fs.mkdir(sourceDirectory, { recursive: true });

      const seedFile = path.join(sourceDirectory, 'seed.ts');
      const directFile = path.join(sourceDirectory, 'direct.ts');
      const indirectFile = path.join(sourceDirectory, 'indirect.ts');
      const testFile = path.join(sourceDirectory, 'seed.test.ts');
      await Promise.all(
        [seedFile, directFile, indirectFile, testFile].map((filePath) =>
          fs.writeFile(filePath, 'export const value = 1;\n'),
        ),
      );

      await fs.writeFile(
        path.join(coverageDirectory, 'lcov.info'),
        [
          'SF:' + seedFile,
          'DA:1,1',
          'DA:2,0',
          'end_of_record',
          'SF:' + directFile,
          'DA:3,1',
          'end_of_record',
          'SF:' + indirectFile,
          'DA:4,0',
          'end_of_record',
          'SF:' + testFile,
          'DA:5,1',
          'end_of_record',
        ].join('\n'),
      );

      const result = await buildImpactExecutionCoverage({
        queryKind: 'diff',
        workspaceRoots: [root],
        seedFiles: [seedFile, seedFile],
        directlyAffectedFiles: [{ filePath: seedFile }, { filePath: directFile }],
        indirectlyAffectedFiles: [{ filePath: indirectFile }],
        affectedTests: [{ filePath: testFile }],
        seedSymbols: [
          {
            qualifiedName: 'seed.value',
            filePath: seedFile,
            location: { startLine: 1, endLine: 2 },
          },
        ],
      });

      expect(result.knownLimitations).toEqual([]);
      expect(result.executionCoverage.files).toHaveLength(4);
      expect(result.executionCoverage.totals).toEqual({
        executableLines: 5,
        coveredLines: 3,
        missedLines: 2,
        coveragePercent: 60,
      });
      expect(result.executionCoverage.symbols).toEqual([
        expect.objectContaining({
          qualifiedName: 'seed.value',
          executableLines: 2,
          coveredLines: 1,
          missedLines: [2],
          coveragePercent: 50,
        }),
      ]);
  });
});
