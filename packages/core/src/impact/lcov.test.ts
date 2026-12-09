/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  getLcovReadErrorCode,
  parseLcov,
  readWorkspaceLcovReports,
  summarizeLcovCoverage,
  type WorkspaceLcovReports,
} from './lcov.js';

let temporaryRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-lcov-test-')),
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

describe('parseLcov', () => {
  it('merges duplicate source records and duplicate line hits deterministically', () => {
    const parsed = parseLcov(
      [
        'TN:unit',
        'SF:/workspace/src/math.ts',
        'DA:2,3',
        'DA:3,0',
        'FNF:1',
        'end_of_record',
        'SF:/workspace/src/math.ts',
        'DA:2,1',
        'DA:4,2,checksum',
        'end_of_record',
        '',
      ].join('\n'),
    );

    expect(parsed.files).toEqual([
      {
        sourceFile: '/workspace/src/math.ts',
        lineHits: { 2: 4, 3: 0, 4: 2 },
      },
    ]);
    expect(parsed.diagnostics).toEqual([]);
  });

  it('reports malformed and out-of-order records without inventing coverage', () => {
    const parsed = parseLcov(
      [
        'DA:1,4',
        'SF:',
        'DA:2,1',
        'end_of_record',
        'SF:src/bad.ts',
        'DA:0,1',
        'DA:2,-1',
        'DA:NaN,1',
        'DA:3',
        'DA:5,',
        'end_of_record',
      ].join('\n'),
    );

    expect(parsed.files).toEqual([{ sourceFile: 'src/bad.ts', lineHits: {} }]);
    expect(parsed.diagnostics).toHaveLength(9);
    expect(parsed.diagnostics).toContain(
      'Ignored an LCOV line record before a source file.',
    );
    expect(parsed.diagnostics).toContain(
      'Ignored an LCOV source record with an empty path.',
    );
  });

  it('flushes a pending source record when a new SF record begins', () => {
    const parsed = parseLcov(
      [
        'SF:src/first.ts',
        'DA:1,1',
        'SF:src/second.ts',
        'DA:2,2',
        'end_of_record',
      ].join('\n'),
    );

    expect(parsed.files).toEqual([
      { sourceFile: 'src/first.ts', lineHits: { 1: 1 } },
      { sourceFile: 'src/second.ts', lineHits: { 2: 2 } },
    ]);
    expect(parsed.diagnostics).toEqual([]);
  });

  it('flushes a final record at EOF and ignores unknown metadata and blank lines', () => {
    const parsed = parseLcov('\nTN:name\nSF:src/final.ts\nFN:1,fn\nDA:5,1\n');
    expect(parsed.files).toEqual([
      { sourceFile: 'src/final.ts', lineHits: { 5: 1 } },
    ]);
    expect(parsed.diagnostics).toEqual([]);
  });

  it('handles an empty report', () => {
    expect(parseLcov(' \n\n')).toEqual({ files: [], diagnostics: [] });
  });
});

describe('getLcovReadErrorCode', () => {
  it('extracts error codes and handles non-error values safely', () => {
    expect(getLcovReadErrorCode({ code: 'EACCES' })).toBe('EACCES');
    expect(getLcovReadErrorCode({ code: 7 })).toBe('7');
    expect(getLcovReadErrorCode({ message: 'no code' })).toBe('');
    expect(getLcovReadErrorCode('plain failure')).toBe('');
    expect(getLcovReadErrorCode(null)).toBe('');
    expect(getLcovReadErrorCode(undefined)).toBe('');
  });
});

describe('readWorkspaceLcovReports', () => {
  it('reads each distinct workspace report and tolerates missing reports', async () => {
    const root = await makeRoot();
    const packageRoot = path.join(root, 'packages', 'core');
    await fs.mkdir(path.join(root, 'coverage'), { recursive: true });
    await fs.mkdir(path.join(packageRoot, 'coverage'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'coverage', 'lcov.info'),
      'SF:src/root.ts\nDA:1,1\nend_of_record\n',
    );
    await fs.writeFile(
      path.join(packageRoot, 'coverage', 'lcov.info'),
      'SF:src/core.ts\nDA:2,0\nend_of_record\n',
    );
    await fs.writeFile(path.join(root, 'packages', 'README.md'), 'workspace');

    const reports = await readWorkspaceLcovReports([root, packageRoot]);

    expect(reports.available).toBe(true);
    expect(reports.reportPaths).toEqual([
      path.join(root, 'coverage', 'lcov.info'),
      path.join(packageRoot, 'coverage', 'lcov.info'),
    ]);
    expect(reports.files.map((entry) => entry.sourceFile)).toEqual([
      path.join(packageRoot, 'src', 'core.ts'),
      path.join(root, 'src', 'root.ts'),
    ]);
  });

  it('keeps identical relative SF paths from separate packages distinct and resolves monorepo-root SF paths', async () => {
    const root = await makeRoot();
    const pkgA = path.join(root, 'packages', 'alpha');
    const pkgB = path.join(root, 'packages', 'beta');
    await fs.mkdir(path.join(pkgA, 'coverage'), { recursive: true });
    await fs.mkdir(path.join(pkgB, 'coverage'), { recursive: true });
    await fs.mkdir(path.join(pkgB, 'src'), { recursive: true });
    await fs.writeFile(path.join(pkgB, 'src', 'shared.ts'), '');

    await fs.writeFile(
      path.join(pkgA, 'coverage', 'lcov.info'),
      'SF:src/index.ts\nDA:1,1\nend_of_record\n',
    );
    await fs.writeFile(
      path.join(pkgB, 'coverage', 'lcov.info'),
      [
        'SF:src/index.ts',
        'DA:1,0',
        'end_of_record',
        'SF:packages/beta/src/shared.ts',
        'DA:2,3',
        'end_of_record',
      ].join('\n'),
    );

    const reports = await readWorkspaceLcovReports([root]);
    expect(reports.files).toEqual([
      { sourceFile: path.join(pkgA, 'src', 'index.ts'), lineHits: { 1: 1 } },
      { sourceFile: path.join(pkgB, 'src', 'index.ts'), lineHits: { 1: 0 } },
      { sourceFile: path.join(pkgB, 'src', 'shared.ts'), lineHits: { 2: 3 } },
    ]);
  });

  it('caches parsed LCOV reports until mtime or size changes and bounds cache size', async () => {
    const root = await makeRoot();
    const lcovPath = path.join(root, 'coverage', 'lcov.info');
    await fs.mkdir(path.dirname(lcovPath), { recursive: true });
    await fs.writeFile(lcovPath, 'SF:src/a.ts\nDA:1,0\nend_of_record\n');

    const first = await readWorkspaceLcovReports([root]);
    const second = await readWorkspaceLcovReports([root]);
    expect(second).toEqual(first);

    await fs.writeFile(
      lcovPath,
      'SF:src/a.ts\nDA:1,2\nDA:2,1\nend_of_record\n',
    );
    const updated = await readWorkspaceLcovReports([root]);
    expect(updated.files[0].lineHits).toEqual({ 1: 2, 2: 1 });

    const manyRoot = await makeRoot();
    await Promise.all(
      Array.from({ length: 65 }, async (_, index) => {
        const covDir = path.join(
          manyRoot,
          'packages',
          `pkg-${index}`,
          'coverage',
        );
        await fs.mkdir(covDir, { recursive: true });
        await fs.writeFile(
          path.join(covDir, 'lcov.info'),
          `SF:src/f${index}.ts\nDA:1,1\nend_of_record\n`,
        );
      }),
    );
    const manyReports = await readWorkspaceLcovReports([manyRoot]);
    expect(manyReports.reportPaths).toHaveLength(65);
  });

  it('returns unavailable when roots or conventional reports are absent', async () => {
    const root = await makeRoot();
    expect(await readWorkspaceLcovReports([])).toEqual({
      available: false,
      reportPaths: [],
      files: [],
      diagnostics: [],
    });
    expect(await readWorkspaceLcovReports([root])).toEqual({
      available: false,
      reportPaths: [],
      files: [],
      diagnostics: [],
    });
  });

  it('handles non-Error read rejections without losing diagnostics', async () => {
    const root = await makeRoot();
    const coverageDirectory = path.join(root, 'coverage');
    await fs.mkdir(path.join(coverageDirectory, 'lcov.info'), {
      recursive: true,
    });

    const reports = await readWorkspaceLcovReports([root], async () =>
      Promise.reject('plain read failure'),
    );

    expect(reports.available).toBe(false);
    expect(reports.diagnostics).toHaveLength(1);
    expect(reports.diagnostics[0]).toContain('plain read failure');

    const customReports = await readWorkspaceLcovReports(
      [root],
      (async () =>
        'SF:src/custom.ts\nDA:1,1\nend_of_record\n') as unknown as Parameters<
        typeof readWorkspaceLcovReports
      >[1],
    );
    expect(customReports.available).toBe(true);
    expect(customReports.files[0].lineHits).toEqual({ 1: 1 });
  });

  it('records non-ENOENT read failures as diagnostics', async () => {
    const root = await makeRoot();
    await fs.mkdir(path.join(root, 'coverage', 'lcov.info'), {
      recursive: true,
    });

    const reports = await readWorkspaceLcovReports([root]);

    expect(reports.available).toBe(false);
    expect(reports.diagnostics[0]).toContain('Could not read LCOV report');
  });
});

describe('summarizeLcovCoverage', () => {
  it('maps absolute and workspace-relative records to files and symbol ranges', async () => {
    const root = await makeRoot();
    const mathFile = path.join(root, 'src', 'math.ts');
    const otherFile = path.join(root, 'src', 'other.ts');
    const reports: WorkspaceLcovReports = {
      available: true,
      reportPaths: [path.join(root, 'coverage', 'lcov.info')],
      diagnostics: ['fixture warning'],
      files: [
        { sourceFile: mathFile, lineHits: { 1: 1, 2: 0, 3: 4 } },
        { sourceFile: 'src/other.ts', lineHits: { 4: 0 } },
        { sourceFile: 'outside.ts', lineHits: { 1: 1 } },
      ],
    };

    const summary = summarizeLcovCoverage(
      reports,
      [mathFile, otherFile],
      [root],
      [
        {
          qualifiedName: 'math.add',
          filePath: mathFile,
          startLine: 1,
          endLine: 2,
        },
        {
          qualifiedName: 'math.missing',
          filePath: path.join(root, 'src', 'missing.ts'),
          startLine: 1,
          endLine: 3,
        },
        {
          qualifiedName: 'math.subtract',
          filePath: mathFile,
          startLine: 3,
          endLine: 3,
        },
      ],
    );

    expect(summary.available).toBe(true);
    expect(summary.files).toEqual([
      {
        filePath: mathFile,
        executableLines: 3,
        coveredLines: 2,
        missedLines: [2],
        coveragePercent: 66.67,
      },
      {
        filePath: otherFile,
        executableLines: 1,
        coveredLines: 0,
        missedLines: [4],
        coveragePercent: 0,
      },
    ]);
    expect(summary.symbols).toEqual([
      {
        filePath: mathFile,
        qualifiedName: 'math.add',
        executableLines: 2,
        coveredLines: 1,
        missedLines: [2],
        coveragePercent: 50,
      },
      {
        filePath: path.join(root, 'src', 'missing.ts'),
        qualifiedName: 'math.missing',
        executableLines: 0,
        coveredLines: 0,
        missedLines: [],
        coveragePercent: null,
      },
      {
        filePath: mathFile,
        qualifiedName: 'math.subtract',
        executableLines: 1,
        coveredLines: 1,
        missedLines: [],
        coveragePercent: 100,
      },
    ]);
    expect(summary.totals).toEqual({
      executableLines: 4,
      coveredLines: 2,
      missedLines: 2,
      coveragePercent: 50,
    });
    expect(summary.diagnostics).toEqual(['fixture warning']);
  });

  it('uses unique suffix matches but does not guess when suffixes are ambiguous', () => {
    const uniqueTarget = path.resolve('/project-a/src/unique.ts');
    const ambiguousA = path.resolve('/project-a/src/shared.ts');
    const ambiguousB = path.resolve('/project-b/src/shared.ts');
    const summary = summarizeLcovCoverage(
      {
        available: true,
        reportPaths: [],
        files: [
          { sourceFile: 'src/unique.ts', lineHits: { 1: 1 } },
          { sourceFile: 'src/shared.ts', lineHits: { 1: 1 } },
        ],
        diagnostics: [],
      },
      [uniqueTarget, ambiguousA, ambiguousB],
      ['/unrelated-root'],
    );

    expect(summary.files.map((file) => file.filePath)).toEqual([uniqueTarget]);
    expect(summary.totals.coveragePercent).toBe(100);
  });

  it('does not assign hits via suffix fallback when the LCOV path resolves to a real non-target file', async () => {
    const root = await makeRoot();
    const nonTarget = path.join(root, 'src', 'shared.ts');
    const target = path.join(root, 'packages', 'app', 'src', 'shared.ts');
    await fs.mkdir(path.dirname(nonTarget), { recursive: true });
    await fs.writeFile(nonTarget, 'export const other = 1;\n');

    const summary = summarizeLcovCoverage(
      {
        available: true,
        reportPaths: [],
        files: [{ sourceFile: 'src/shared.ts', lineHits: { 1: 1 } }],
        diagnostics: [],
      },
      [target],
      [root],
    );

    expect(summary.files).toEqual([]);
    expect(summary.totals.coveragePercent).toBeNull();
  });

  it('represents unavailable or empty coverage without treating missing files as zero percent', () => {
    const summary = summarizeLcovCoverage(
      { available: false, reportPaths: [], files: [], diagnostics: [] },
      ['/workspace/src/not-measured.ts'],
      ['/workspace'],
      [
        {
          qualifiedName: 'notMeasured',
          filePath: '/workspace/src/not-measured.ts',
          startLine: 1,
          endLine: 2,
        },
      ],
    );

    expect(summary.available).toBe(false);
    expect(summary.files).toEqual([]);
    expect(summary.symbols).toEqual([]);
    expect(summary.totals).toEqual({
      executableLines: 0,
      coveredLines: 0,
      missedLines: 0,
      coveragePercent: null,
    });
  });

  it('orders summarized files by target priority rather than alphabetically', () => {
    const targetZ = path.resolve('/workspace/src/z-target.ts');
    const indirectA = path.resolve('/workspace/src/a-indirect.ts');
    const summary = summarizeLcovCoverage(
      {
        available: true,
        reportPaths: [],
        files: [
          { sourceFile: indirectA, lineHits: { 1: 1 } },
          { sourceFile: targetZ, lineHits: { 1: 0 } },
        ],
        diagnostics: [],
      },
      [targetZ, targetZ, indirectA],
      ['/workspace'],
    );

    expect(summary.files.map((file) => file.filePath)).toEqual([
      targetZ,
      indirectA,
    ]);
  });

  it('handles an LCOV record with no executable lines', () => {
    const summary = summarizeLcovCoverage(
      {
        available: true,
        reportPaths: [],
        files: [{ sourceFile: '/workspace/src/empty.ts', lineHits: {} }],
        diagnostics: [],
      },
      ['/workspace/src/empty.ts'],
      ['/workspace'],
    );

    expect(summary.files[0]).toEqual({
      filePath: path.resolve('/workspace/src/empty.ts'),
      executableLines: 0,
      coveredLines: 0,
      missedLines: [],
      coveragePercent: null,
    });
  });
});
