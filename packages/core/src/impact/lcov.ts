/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface LcovFileRecord {
  sourceFile: string;
  lineHits: Record<number, number>;
}

export interface ParsedLcovReport {
  files: LcovFileRecord[];
  diagnostics: string[];
}

export interface WorkspaceLcovReports extends ParsedLcovReport {
  available: boolean;
  reportPaths: string[];
}

export interface CoverageSymbolRange {
  qualifiedName: string;
  filePath: string;
  startLine: number;
  endLine: number;
}

export interface CoverageFileSummary {
  filePath: string;
  executableLines: number;
  coveredLines: number;
  missedLines: number[];
  coveragePercent: number | null;
}

export interface CoverageSymbolSummary extends CoverageFileSummary {
  qualifiedName: string;
}

export interface ExecutionCoverageSummary {
  available: boolean;
  reportPaths: string[];
  totals: {
    executableLines: number;
    coveredLines: number;
    missedLines: number;
    coveragePercent: number | null;
  };
  files: CoverageFileSummary[];
  symbols: CoverageSymbolSummary[];
  diagnostics: string[];
}

function mergeHits(
  target: Record<number, number>,
  source: Record<number, number>,
): void {
  for (const [rawLine, hits] of Object.entries(source)) {
    const line = Number(rawLine);
    target[line] = (target[line] ?? 0) + hits;
  }
}

/**
 * Parses LCOV source and line records. Unknown records are ignored; malformed
 * line records are reported rather than being promoted into coverage evidence.
 */
export function parseLcov(content: string): ParsedLcovReport {
  const records = new Map<string, Record<number, number>>();
  const diagnostics: string[] = [];
  let sourceFile: string | undefined;
  let lineHits: Record<number, number> = {};

  const finishRecord = (): void => {
    if (!sourceFile) {
      diagnostics.push('Ignored an LCOV record without a source file.');
      lineHits = {};
      return;
    }
    const existing = records.get(sourceFile) ?? {};
    mergeHits(existing, lineHits);
    records.set(sourceFile, existing);
    sourceFile = undefined;
    lineHits = {};
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    if (line.startsWith('SF:')) {
      if (sourceFile) {
        finishRecord();
      }
      const candidate = line.slice(3).trim();
      if (candidate.length === 0) {
        diagnostics.push('Ignored an LCOV source record with an empty path.');
        sourceFile = undefined;
      } else {
        sourceFile = candidate;
      }
      continue;
    }
    if (line.startsWith('DA:')) {
      if (!sourceFile) {
        diagnostics.push('Ignored an LCOV line record before a source file.');
        continue;
      }
      const fields = line.slice(3).split(',');
      const lineNumber = /^\d+$/.test(fields[0]) ? Number(fields[0]) : NaN;
      const hits =
        fields.length >= 2 && /^\d+$/.test(fields[1]) ? Number(fields[1]) : NaN;
      if (
        !Number.isSafeInteger(lineNumber) ||
        lineNumber < 1 ||
        !Number.isSafeInteger(hits)
      ) {
        diagnostics.push('Ignored malformed LCOV line record: ' + line);
        continue;
      }
      lineHits[lineNumber] = (lineHits[lineNumber] ?? 0) + hits;
      continue;
    }
    if (line === 'end_of_record') {
      finishRecord();
    }
  }

  if (sourceFile) {
    finishRecord();
  }

  return {
    files: [...records.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([file, hits]) => ({ sourceFile: file, lineHits: hits })),
    diagnostics,
  };
}

interface CachedLcovEntry {
  mtimeMs: number;
  size: number;
  parsed: ParsedLcovReport;
}

const MAX_LCOV_CACHE_ENTRIES = 64;
const lcovReportCache = new Map<string, CachedLcovEntry>();

async function readAndParseLcovReport(
  reportPath: string,
  readFile: typeof fs.readFile,
): Promise<ParsedLcovReport> {
  if (readFile === fs.readFile) {
    const stat = await fs.stat(reportPath);
    const cached = lcovReportCache.get(reportPath);
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      return cached.parsed;
    }
    const content = await readFile(reportPath, 'utf8');
    const parsed = parseLcov(content);
    if (lcovReportCache.size >= MAX_LCOV_CACHE_ENTRIES) {
      const oldestKey = lcovReportCache.keys().next().value!;
      lcovReportCache.delete(oldestKey);
    }
    lcovReportCache.set(reportPath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      parsed,
    });
    return parsed;
  }
  const content = await readFile(reportPath, 'utf8');
  return parseLcov(content);
}

function resolveReportRecordPath(
  sourceFile: string,
  reportPath: string,
  workspaceRoot: string,
): string {
  if (path.isAbsolute(sourceFile)) {
    return path.resolve(sourceFile);
  }
  const reportBaseDir = path.dirname(path.dirname(reportPath));
  const fromReportBase = path.resolve(reportBaseDir, sourceFile);
  if (
    reportBaseDir !== workspaceRoot &&
    !fsSync.existsSync(fromReportBase) &&
    fsSync.existsSync(path.resolve(workspaceRoot, sourceFile))
  ) {
    return path.resolve(workspaceRoot, sourceFile);
  }
  return fromReportBase;
}

/** Reads the conventional coverage/lcov.info file for each workspace root. */
export function getLcovReadErrorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : '';
}

export async function readWorkspaceLcovReports(
  workspaceRoots: readonly string[],
  readFile: typeof fs.readFile = fs.readFile,
): Promise<WorkspaceLcovReports> {
  const roots = [...new Set(workspaceRoots.map((root) => path.resolve(root)))];
  const reportPaths: string[] = [];
  const records = new Map<string, Record<number, number>>();
  const diagnostics: string[] = [];

  const seenReports = new Set<string>();
  for (const root of roots) {
    const candidatePaths = [path.join(root, 'coverage', 'lcov.info')];
    const packageDirectory = path.join(root, 'packages');
    try {
      const packageEntries = await fs.readdir(packageDirectory, {
        withFileTypes: true,
      });
      for (const entry of packageEntries) {
        if (entry.isDirectory()) {
          candidatePaths.push(
            path.join(packageDirectory, entry.name, 'coverage', 'lcov.info'),
          );
        }
      }
    } catch {
      // Most repositories do not use the packages/* workspace convention.
    }

    for (const reportPath of candidatePaths) {
      if (seenReports.has(reportPath)) {
        continue;
      }
      seenReports.add(reportPath);
      let parsed: ParsedLcovReport;
      try {
        parsed = await readAndParseLcovReport(reportPath, readFile);
      } catch (error) {
        const code = getLcovReadErrorCode(error);
        if (code !== 'ENOENT') {
          diagnostics.push(
            'Could not read LCOV report ' +
              reportPath +
              ': ' +
              (error instanceof Error ? error.message : String(error)),
          );
        }
        continue;
      }

      reportPaths.push(reportPath);
      diagnostics.push(
        ...parsed.diagnostics.map((entry) => reportPath + ': ' + entry),
      );
      for (const record of parsed.files) {
        const key = resolveReportRecordPath(
          record.sourceFile,
          reportPath,
          root,
        );
        const existing = records.get(key) ?? {};
        mergeHits(existing, record.lineHits);
        records.set(key, existing);
      }
    }
  }

  return {
    available: reportPaths.length > 0,
    reportPaths,
    files: [...records.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([sourceFile, lineHits]) => ({ sourceFile, lineHits })),
    diagnostics,
  };
}

function toPosix(value: string): string {
  return value.replace(/\\/g, '/');
}

function resolveCoverageSource(
  sourceFile: string,
  targets: ReadonlySet<string>,
  workspaceRoots: readonly string[],
): string | undefined {
  const candidates = [
    ...(path.isAbsolute(sourceFile) ? [path.resolve(sourceFile)] : []),
    ...workspaceRoots.map((root) => path.resolve(root, sourceFile)),
  ];
  for (const candidate of candidates) {
    if (targets.has(candidate)) {
      return candidate;
    }
  }
  if (candidates.some((candidate) => fsSync.existsSync(candidate))) {
    return undefined;
  }

  const suffix = toPosix(sourceFile).replace(/^\.\//, '');
  const suffixMatches = [...targets].filter((target) => {
    const normalized = toPosix(target);
    return normalized.endsWith('/' + suffix) || normalized === suffix;
  });
  return suffixMatches.length === 1 ? suffixMatches[0] : undefined;
}

function makeFileSummary(
  filePath: string,
  lineHits: Record<number, number>,
): CoverageFileSummary {
  const lineNumbers = Object.keys(lineHits)
    .map(Number)
    .filter((line) => Number.isSafeInteger(line) && line > 0)
    .sort((left, right) => left - right);
  const coveredLines = lineNumbers.filter((line) => lineHits[line] > 0).length;
  const missedLines = lineNumbers.filter((line) => lineHits[line] === 0);
  const executableLines = lineNumbers.length;
  return {
    filePath,
    executableLines,
    coveredLines,
    missedLines,
    coveragePercent:
      executableLines === 0
        ? null
        : Math.round((coveredLines / executableLines) * 10000) / 100,
  };
}

/**
 * Maps LCOV data onto selected Impact files and symbol source ranges. A missing
 * LCOV record means "not measured", never zero-percent coverage.
 */
export function summarizeLcovCoverage(
  reports: WorkspaceLcovReports,
  targetFilePaths: readonly string[],
  workspaceRoots: readonly string[],
  symbols: readonly CoverageSymbolRange[] = [],
): ExecutionCoverageSummary {
  const targetPriority = new Map<string, number>();
  for (const file of targetFilePaths) {
    const resolvedTarget = path.resolve(file);
    if (!targetPriority.has(resolvedTarget)) {
      targetPriority.set(resolvedTarget, targetPriority.size);
    }
  }
  const targets = new Set(targetPriority.keys());
  const merged = new Map<string, Record<number, number>>();

  for (const record of reports.files) {
    const resolved = resolveCoverageSource(
      record.sourceFile,
      targets,
      workspaceRoots,
    );
    if (!resolved) {
      continue;
    }
    const existing = merged.get(resolved) ?? {};
    mergeHits(existing, record.lineHits);
    merged.set(resolved, existing);
  }

  const files = [...merged.entries()]
    .sort(
      ([left], [right]) =>
        targetPriority.get(left)! - targetPriority.get(right)!,
    )
    .map(([filePath, hits]) => makeFileSummary(filePath, hits));

  const symbolSummaries: CoverageSymbolSummary[] = [];
  if (reports.available) {
    for (const symbol of symbols) {
      const resolvedPath = path.resolve(symbol.filePath);
      const fileHits = merged.get(resolvedPath);
      if (!fileHits) {
        symbolSummaries.push({
          ...makeFileSummary(resolvedPath, {}),
          qualifiedName: symbol.qualifiedName,
        });
        continue;
      }
      const symbolHits: Record<number, number> = {};
      for (const [rawLine, hits] of Object.entries(fileHits)) {
        const line = Number(rawLine);
        if (line >= symbol.startLine && line <= symbol.endLine) {
          symbolHits[line] = hits;
        }
      }
      symbolSummaries.push({
        ...makeFileSummary(resolvedPath, symbolHits),
        qualifiedName: symbol.qualifiedName,
      });
    }
  }

  const executableLines = files.reduce(
    (total, file) => total + file.executableLines,
    0,
  );
  const coveredLines = files.reduce(
    (total, file) => total + file.coveredLines,
    0,
  );

  return {
    available: reports.available,
    reportPaths: [...reports.reportPaths],
    totals: {
      executableLines,
      coveredLines,
      missedLines: executableLines - coveredLines,
      coveragePercent:
        executableLines === 0
          ? null
          : Math.round((coveredLines / executableLines) * 10000) / 100,
    },
    files,
    symbols: symbolSummaries.sort((left, right) =>
      left.qualifiedName.localeCompare(right.qualifiedName),
    ),
    diagnostics: [...reports.diagnostics],
  };
}
