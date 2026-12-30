import path from 'node:path';
import {
  getFileSystemCapabilities,
  type FileSystemService,
} from '../services/fileSystemService.js';
import { debugLogger } from '../utils/debugLogger.js';
import { MAX_LINE_LENGTH_TEXT_FILE } from '../utils/constants.js';
import { DEFAULT_MAX_GREP_FILE_BYTES } from './constants.js';
import type {
  GrepResult,
  GrepSearchDiagnostics,
  GrepSearchOutcome,
} from './tools.js';

/**
 * Result object for a single grep match
 */
export interface GrepMatch {
  filePath: string;
  absolutePath: string;
  lineNumber: number;
  line: string;
  isContext?: boolean;
}

/**
 * Platform-aware identity key for comparing file paths that may differ in
 * representation between search passes (relative vs absolute, separators,
 * `.`/`..` segments, Windows casing). Both passes derive paths from the
 * same resolved search root, so lexical normalization is sufficient and
 * avoids extra filesystem syscalls; symlink identity is already resolved
 * when the search root / file paths are canonicalized upstream.
 */
export function normalizePathForComparison(filePath: string): string {
  const resolved = path.normalize(path.resolve(filePath));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function matchIdentityKey(match: GrepMatch): string {
  return `${normalizePathForComparison(match.absolutePath)}:${match.lineNumber}`;
}

/**
 * Identity of a single match: platform-normalized absolute path + line
 * number. Two passes reporting the same match with different path
 * representations (relative vs absolute) produce the same identity.
 */
export function getGrepMatchIdentity(match: GrepMatch): string {
  return matchIdentityKey(match);
}

/**
 * Identity-based completeness check for enrichment: returns true only when
 * every authoritative (first-pass, non-context) match identity is present
 * among the enrichment pass's non-context matches. Counts alone are not
 * sufficient -- an enrichment pass returning a different match cannot
 * compensate for a missing authoritative one, and duplicates do not count
 * twice.
 */
export function containsAllMatchIdentities(
  authoritativeMatches: GrepMatch[],
  candidateMatches: GrepMatch[],
): boolean {
  const candidateIdentities = new Set(
    candidateMatches.filter((m) => !m.isContext).map(getGrepMatchIdentity),
  );
  return authoritativeMatches
    .filter((m) => !m.isContext)
    .every((m) => candidateIdentities.has(getGrepMatchIdentity(m)));
}

/**
 * Counters describing ripgrep JSON parsing. A successful search that drops
 * events must be distinguishable from a genuine zero-match search, so
 * dropped events are categorized instead of being silently ignored.
 */
export interface RipgrepParseStats {
  rawLines: number;
  matchEvents: number;
  contextEvents: number;
  parsedMatches: number;
  droppedMalformedJson: number;
  droppedUndecodable: number;
  droppedOutsideBasePath: number;
  ignoredNonMatchEvents: number;
  excludedByPattern: number;
}

export function createRipgrepParseStats(): RipgrepParseStats {
  return {
    rawLines: 0,
    matchEvents: 0,
    contextEvents: 0,
    parsedMatches: 0,
    droppedMalformedJson: 0,
    droppedUndecodable: 0,
    droppedOutsideBasePath: 0,
    ignoredNonMatchEvents: 0,
    excludedByPattern: 0,
  };
}

/**
 * Decodes a ripgrep JSON `bytes` field (base64) to a string. Returns null
 * when the field is absent/empty. Decoding is lossy UTF-8 (invalid sequences
 * become U+FFFD): ripgrep emits `bytes` precisely when a path or line is not
 * valid UTF-8, so a lossless round-trip to the on-disk name is impossible --
 * but preserving a visible, approximately-decoded match is strictly better
 * than silently discarding a confirmed match.
 */
export function decodeRipgrepBytesField(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) {
    return null;
  }
  try {
    return Buffer.from(value, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function ripgrepTextOrBytes(field: unknown): string | null {
  if (!isRecord(field)) {
    return null;
  }
  const text = asNonEmptyString(field['text']);
  if (text !== null) {
    return text;
  }
  return decodeRipgrepBytesField(field['bytes']);
}

/**
 * Parses one ripgrep `--json` output line into a GrepMatch. Handles both
 * `text` and base64 `bytes` representations for path and lines (ripgrep
 * uses `bytes` for non-UTF-8 values). Non-match events (begin/end/summary)
 * are expected and ignored. Malformed or undecodable match/context events
 * increment stats instead of vanishing silently.
 */
export function parseRipgrepJsonLine(
  line: string,
  basePath: string,
  stats?: RipgrepParseStats,
): GrepMatch | null {
  if (line.trim().length === 0) {
    return null;
  }
  if (stats) stats.rawLines++;
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    if (stats) stats.droppedMalformedJson++;
    return null;
  }
  if (!isRecord(json)) {
    if (stats) stats.droppedMalformedJson++;
    return null;
  }
  const eventType = json['type'];
  if (eventType !== 'match' && eventType !== 'context') {
    if (stats) stats.ignoredNonMatchEvents++;
    return null;
  }
  if (stats) {
    if (eventType === 'match') stats.matchEvents++;
    else stats.contextEvents++;
  }
  const rawData = json['data'];
  const data = isRecord(rawData) ? rawData : null;
  const pathText = data ? ripgrepTextOrBytes(data['path']) : null;
  const linesText = data ? ripgrepTextOrBytes(data['lines']) : null;
  const lineNumber = data ? asFiniteNumber(data['line_number']) : null;
  if (pathText === null || linesText === null || lineNumber === null) {
    if (stats) stats.droppedUndecodable++;
    return null;
  }
  const absoluteFilePath = path.resolve(basePath, pathText);
  const relativeCheck = path.relative(basePath, absoluteFilePath);
  if (
    relativeCheck === '..' ||
    relativeCheck.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeCheck)
  ) {
    if (stats) stats.droppedOutsideBasePath++;
    return null;
  }
  const relativeFilePath = path.relative(basePath, absoluteFilePath);
  if (stats) stats.parsedMatches++;
  return {
    absolutePath: absoluteFilePath,
    filePath: relativeFilePath || path.basename(absoluteFilePath),
    lineNumber,
    line: linesText.trimEnd(),
    isContext: eventType === 'context',
  };
}

/**
 * Merges first-pass (authoritative) matches with auto-context enrichment.
 *
 * Invariant: enrichment is optional presentation enrichment -- it must
 * never erase an already-confirmed match. Every initial non-context match
 * survives; enriched context lines are added; overlapping lines are
 * de-duplicated by platform-normalized path + line number, with the
 * fresher enriched rendering winning for lines present in both passes.
 * Result ordering is deterministic: file, line number, matches before
 * context lines on the same line.
 */
export function mergeEnrichedMatches(
  initialMatches: GrepMatch[],
  enrichedMatches: GrepMatch[],
): GrepMatch[] {
  if (enrichedMatches.length === 0) {
    return [...initialMatches];
  }
  const byKey = new Map<string, GrepMatch>();
  for (const match of initialMatches) {
    byKey.set(matchIdentityKey(match), match);
  }
  for (const match of enrichedMatches) {
    const key = matchIdentityKey(match);
    const existing = byKey.get(key);
    if (existing) {
      // A line confirmed as a match in either pass stays a match.
      byKey.set(key, {
        ...match,
        isContext: existing.isContext === false ? false : match.isContext,
      });
    } else {
      byKey.set(key, match);
    }
  }
  return Array.from(byKey.values()).sort((a, b) => {
    const aPath = normalizePathForComparison(a.absolutePath);
    const bPath = normalizePathForComparison(b.absolutePath);
    if (aPath !== bPath) return aPath < bPath ? -1 : 1;
    if (a.lineNumber !== b.lineNumber) return a.lineNumber - b.lineNumber;
    return (a.isContext ? 1 : 0) - (b.isContext ? 1 : 0);
  });
}

/**
 * Groups matches by their file path and ensures they are sorted by line number.
 */
export function groupMatchesByFile(
  allMatches: GrepMatch[],
): Record<string, GrepMatch[]> {
  const groups: Record<string, GrepMatch[]> = {};

  for (const match of allMatches) {
    if (!groups[match.filePath]) {
      groups[match.filePath] = [];
    }
    groups[match.filePath].push(match);
  }

  for (const filePath in groups) {
    groups[filePath].sort((a, b) => a.lineNumber - b.lineNumber);
  }

  return groups;
}

/**
 * Reads the content of a file through the configured FileSystemService and
 * splits it into lines. Returns null if the backend is unavailable, the file
 * exceeds `maxBytes`, or the read fails.
 */
export async function readFileLines(
  absolutePath: string,
  fileSystemService?: FileSystemService,
  maxBytes: number = DEFAULT_MAX_GREP_FILE_BYTES,
): Promise<string[] | null> {
  if (!fileSystemService) {
    return null;
  }
  try {
    const caps = getFileSystemCapabilities(fileSystemService, absolutePath);
    let content: string;
    if (caps.binary && typeof fileSystemService.readBinaryFile === 'function') {
      const buffer = await fileSystemService.readBinaryFile(
        absolutePath,
        maxBytes,
      );
      content = buffer.toString('utf8');
    } else if (caps.text) {
      content = await fileSystemService.readTextFile(absolutePath);
      if (Buffer.byteLength(content, 'utf8') > maxBytes) {
        return null;
      }
    } else {
      return null;
    }
    return content.split(/\r?\n/);
  } catch (err) {
    debugLogger.warn(`Failed to read file for context: ${absolutePath}`, err);
    return null;
  }
}

/**
 * Automatically enriches grep results with surrounding context if the match count is low
 * and no specific context was requested. This optimization can enable the agent
 * to skip turns that would be spent reading files after grep calls.
 */
export async function enrichWithAutoContext(
  matchesByFile: Record<string, GrepMatch[]>,
  matchCount: number,
  params: {
    names_only?: boolean;
    context?: number;
    before?: number;
    after?: number;
  },
  fileSystemService?: FileSystemService,
): Promise<void> {
  const { names_only, context, before, after } = params;

  if (
    matchCount >= 1 &&
    matchCount <= 3 &&
    !names_only &&
    context === undefined &&
    before === undefined &&
    after === undefined
  ) {
    const contextLines = matchCount === 1 ? 50 : 15;
    for (const filePath in matchesByFile) {
      const fileMatches = matchesByFile[filePath];
      if (fileMatches.length === 0) continue;

      const fileLines = await readFileLines(
        fileMatches[0].absolutePath,
        fileSystemService,
      );

      if (fileLines) {
        const newFileMatches: GrepMatch[] = [];
        const seenLines = new Set<number>();

        // Sort matches to process them in order
        fileMatches.sort((a, b) => a.lineNumber - b.lineNumber);

        for (const match of fileMatches) {
          const startLine = Math.max(0, match.lineNumber - 1 - contextLines);
          const endLine = Math.min(
            fileLines.length,
            match.lineNumber - 1 + contextLines + 1,
          );

          for (let i = startLine; i < endLine; i++) {
            const lineNum = i + 1;
            if (!seenLines.has(lineNum)) {
              newFileMatches.push({
                absolutePath: match.absolutePath,
                filePath: match.filePath,
                lineNumber: lineNum,
                line: fileLines[i],
                isContext: lineNum !== match.lineNumber,
              });
              seenLines.add(lineNum);
            } else if (lineNum === match.lineNumber) {
              const existing = newFileMatches.find(
                (m) => m.lineNumber === lineNum,
              );
              if (existing) {
                existing.isContext = false;
              }
            }
          }
        }
        matchesByFile[filePath] = newFileMatches.sort(
          (a, b) => a.lineNumber - b.lineNumber,
        );
      }
    }
  }
}

/**
 * Formats the grep results for the LLM, including optional context.
 */
export async function formatGrepResults(
  allMatches: GrepMatch[],
  params: {
    pattern: string;
    names_only?: boolean;
    include_pattern?: string;
    // Context params to determine if auto-context should be skipped
    context?: number;
    before?: number;
    after?: number;
  },
  searchLocationDescription: string,
  totalMaxMatches: number,
  fileSystemService?: FileSystemService,
  options?: {
    outcome?: GrepSearchOutcome;
    diagnostics?: GrepSearchDiagnostics;
  },
): Promise<{ llmContent: string; returnDisplay: GrepResult }> {
  const { pattern, names_only, include_pattern } = params;
  const diagnostics = options?.diagnostics;
  // Callers that predate structured outcomes (e.g. legacy GrepTool) get the
  // outcome inferred from the final array; lossy pipelines pass it explicitly.
  const outcome: GrepSearchOutcome =
    options?.outcome ??
    (allMatches.length === 0 ? 'no_matches' : 'matches_found');
  const isIncompleteOutcome =
    outcome === 'partial_results' ||
    outcome === 'parse_incomplete' ||
    outcome === 'enrichment_incomplete' ||
    outcome === 'matches_filtered';

  if (allMatches.length === 0) {
    const filterSuffix = include_pattern
      ? ` (filter: "${include_pattern}")`
      : '';
    let noMatchMsg: string;
    let summary = 'No matches found';
    switch (outcome) {
      case 'matches_filtered':
        noMatchMsg = `No matches found for pattern "${pattern}" ${searchLocationDescription}${filterSuffix}. All candidate matches were excluded by ignore/filter rules${
          diagnostics?.matchesBeforeFilter !== undefined
            ? ` (${diagnostics.matchesBeforeFilter} match(es) in ${diagnostics.candidateFiles ?? '?'} file(s) filtered out)`
            : ''
        }.`;
        summary = 'No matches found (all filtered)';
        break;
      case 'parse_incomplete': {
        const dropped =
          (diagnostics?.droppedMalformedJson ?? 0) +
          (diagnostics?.droppedUndecodable ?? 0);
        noMatchMsg = `No matches found for pattern "${pattern}" ${searchLocationDescription}${filterSuffix}, but ${dropped} match event(s) could not be parsed/decoded, so results may be incomplete.`;
        summary = 'No matches found (parse incomplete)';
        break;
      }
      case 'enrichment_incomplete':
        noMatchMsg = `No matches found for pattern "${pattern}" ${searchLocationDescription}${filterSuffix}. Automatic context enrichment was incomplete.`;
        summary = 'No matches found (enrichment incomplete)';
        break;
      case 'cancelled':
        noMatchMsg = `Search cancelled for pattern "${pattern}" ${searchLocationDescription}${filterSuffix}.`;
        summary = 'Search cancelled';
        break;
      case 'execution_failed':
        noMatchMsg = `Search failed for pattern "${pattern}" ${searchLocationDescription}${filterSuffix}.`;
        summary = 'Search failed';
        break;
      default:
        noMatchMsg = `No matches found for pattern "${pattern}" ${searchLocationDescription}${filterSuffix}.`;
        break;
    }
    return {
      llmContent: noMatchMsg,
      returnDisplay: {
        summary,
        matches: [],
        outcome,
        diagnostics,
      },
    };
  }

  const matchesByFile = groupMatchesByFile(allMatches);

  const matchesOnly = allMatches.filter((m) => !m.isContext);
  const matchCount = matchesOnly.length; // Count actual matches, not context lines
  const matchTerm = matchCount === 1 ? 'match' : 'matches';

  // If the result count is low and M31A didn't request before/after lines of context
  // add a small amount anyways to enable the agent to avoid one or more extra turns
  // reading the matched files. This optimization reduces turns count by ~10% in SWEBench.
  await enrichWithAutoContext(
    matchesByFile,
    matchCount,
    params,
    fileSystemService,
  );

  const wasTruncated = matchCount >= totalMaxMatches;

  if (names_only) {
    const filePaths = Object.keys(matchesByFile).sort();
    let llmContent = `Found ${filePaths.length} files with matches for pattern "${pattern}" ${searchLocationDescription}${
      include_pattern ? ` (filter: "${include_pattern}")` : ''
    }${
      wasTruncated
        ? ` (results limited to ${totalMaxMatches} matches for performance)`
        : ''
    }:\n`;
    llmContent += filePaths.join('\n');
    if (isIncompleteOutcome) {
      llmContent += `\nNote: results may be incomplete (outcome: ${outcome}).`;
    }
    return {
      llmContent: llmContent.trim(),
      returnDisplay: {
        summary: `Found ${filePaths.length} files${wasTruncated ? ' (limited)' : isIncompleteOutcome ? ' (partial)' : ''}`,
        matches: [],
        outcome,
        diagnostics,
      },
    };
  }

  let llmContent = `Found ${matchCount} ${matchTerm} for pattern "${pattern}" ${searchLocationDescription}${include_pattern ? ` (filter: "${include_pattern}")` : ''}`;

  if (wasTruncated) {
    llmContent += ` (results limited to ${totalMaxMatches} matches for performance)`;
  }

  llmContent += `:\n---\n`;

  for (const filePath in matchesByFile) {
    llmContent += `File: ${filePath}\n`;
    matchesByFile[filePath].forEach((match) => {
      // If isContext is undefined, assume it's a match (false)
      const separator = match.isContext ? '-' : ':';
      // trimEnd to avoid double newlines if line has them, but we want to preserve indentation
      let lineContent = match.line.trimEnd();
      const graphemes = Array.from(lineContent);
      if (graphemes.length > MAX_LINE_LENGTH_TEXT_FILE) {
        // Don't let a whitespace-only retained head crowd out the match:
        // if the first non-whitespace grapheme is at/after the limit, start
        // the retained slice there (mirrors textRangeReader truncation).
        const firstNonWhitespace = graphemes.findIndex((g) => /\S/.test(g));
        const start =
          firstNonWhitespace >= MAX_LINE_LENGTH_TEXT_FILE
            ? firstNonWhitespace
            : 0;
        lineContent = graphemes
          .slice(start, start + MAX_LINE_LENGTH_TEXT_FILE)
          .join('');
        if (start + MAX_LINE_LENGTH_TEXT_FILE < graphemes.length) {
          lineContent += '... [truncated]';
        }
      }
      llmContent += `L${match.lineNumber}${separator} ${lineContent}\n`;
    });
    llmContent += '---\n';
  }

  if (isIncompleteOutcome) {
    llmContent += `Note: results may be incomplete (outcome: ${outcome}).\n`;
  }

  return {
    llmContent: llmContent.trim(),
    returnDisplay: {
      summary: `Found ${matchCount} ${matchTerm}${wasTruncated ? ' (limited)' : isIncompleteOutcome ? ' (partial)' : ''}`,
      matches: allMatches
        .filter((m) => !m.isContext)
        .map((m) => ({
          filePath: m.filePath,
          absolutePath: m.absolutePath,
          lineNumber: m.lineNumber,
          line: m.line,
        })),
      outcome,
      diagnostics,
    },
  };
}
