/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { findGitRoot, getSafeGitEnv } from '../utils/gitUtils.js';

const execFileAsync = promisify(execFile);
const GIT_DIFF_TIMEOUT_MS = 15_000;

export interface DiffLineRange {
  startLine: number;
  endLine: number;
}

export interface DiffFileChange {
  filePath: string;
  relativePath: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  previousRelativePath?: string;
  changedLineRanges: DiffLineRange[];
  isUntracked?: boolean;
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function assertSafeGitRef(ref: string): void {
  if (!ref || ref.startsWith('-') || /[\0\r\n]/.test(ref)) {
    throw new Error(`Invalid git ref: "${ref}"`);
  }
}

function parseHunkHeader(header: string): {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
} | null {
  const match = header.match(
    /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/,
  );
  if (!match) {
    return null;
  }
  const oldStart = Number.parseInt(match[1], 10);
  const oldCount = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
  const newStart = Number.parseInt(match[3], 10);
  const newCount = match[4] !== undefined ? Number.parseInt(match[4], 10) : 1;
  return { oldStart, oldCount, newStart, newCount };
}

function unquoteGitPath(raw: string): string {
  if (!(raw.startsWith('"') && raw.endsWith('"'))) {
    return raw;
  }

  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  const simpleEscapes: Record<string, string> = {
    a: '\x07',
    b: '\b',
    t: '\t',
    n: '\n',
    v: '\v',
    f: '\f',
    r: '\r',
    '"': '"',
    '\\': '\\',
  };
  const appendText = (text: string) => {
    bytes.push(...Buffer.from(text, 'utf8'));
  };

  for (let i = 0; i < inner.length; i++) {
    const codePoint = inner.codePointAt(i)!;
    const char = String.fromCodePoint(codePoint);
    if (codePoint > 0xffff) {
      i++;
    }
    if (char !== '\\') {
      appendText(char);
      continue;
    }
    const escaped = inner[++i];
    if (escaped === undefined) {
      appendText('\\');
      break;
    }
    if (/[0-7]/.test(escaped)) {
      let octal = escaped;
      while (
        octal.length < 3 &&
        i + 1 < inner.length &&
        /[0-7]/.test(inner[i + 1])
      ) {
        octal += inner[++i];
      }
      bytes.push(Number.parseInt(octal, 8));
      continue;
    }
    appendText(simpleEscapes[escaped] ?? escaped);
  }
  return Buffer.from(bytes).toString('utf8');
}

function readGitHeaderToken(
  input: string,
  start: number,
): { value: string; next: number } | null {
  if (start >= input.length) {
    return null;
  }
  if (input[start] !== '"') {
    let end = start;
    while (end < input.length && input[end] !== ' ') {
      end++;
    }
    return { value: input.slice(start, end), next: end };
  }

  let escaped = false;
  for (let i = start + 1; i < input.length; i++) {
    if (!escaped && input[i] === '"') {
      const raw = input.slice(start, i + 1);
      return { value: unquoteGitPath(raw), next: i + 1 };
    }
    if (input[i] === '\\' && !escaped) {
      escaped = true;
    } else {
      escaped = false;
    }
  }
  return null;
}

function parseDiffGitHeader(
  line: string,
): { oldPath: string; newPath: string } | null {
  const rest = line.slice('diff --git '.length);
  const oldToken = readGitHeaderToken(rest, 0);
  if (!oldToken) {
    return null;
  }
  const newToken = readGitHeaderToken(rest, oldToken.next + 1);
  if (!newToken) {
    return null;
  }
  return {
    oldPath: oldToken.value.replace(/^a\//, ''),
    newPath: newToken.value.replace(/^b\//, ''),
  };
}

function parseDiffMarkerPath(line: string, marker: '---' | '+++'): string {
  const raw = line.slice(marker.length).trim();
  const token = readGitHeaderToken(raw, 0);
  const value = token?.value ?? raw;
  return value.replace(/^[ab]\//, '');
}

/**
 * Parses unified git diff text into per-file changed line ranges.
 */
export function parseUnifiedGitDiff(
  diffText: string,
  repoRoot: string,
): DiffFileChange[] {
  const normalizedRoot = toPosix(path.resolve(repoRoot));
  const lines = diffText.split(/\r?\n/);
  const changes: DiffFileChange[] = [];
  let current: DiffFileChange | null = null;

  const flush = () => {
    if (current) {
      changes.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flush();
      const header = parseDiffGitHeader(line);
      const relB = header?.newPath ?? '';
      const relA = header?.oldPath ?? '';
      current = {
        filePath: toPosix(path.resolve(normalizedRoot, relB || relA)),
        relativePath: toPosix(relB || relA),
        status: 'modified',
        changedLineRanges: [],
      };
      continue;
    }

    if (!current) {
      continue;
    }

    if (line.startsWith('new file mode ')) {
      current.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode ')) {
      current.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ')) {
      current.status = 'renamed';
      current.previousRelativePath = toPosix(
        unquoteGitPath(line.slice('rename from '.length).trim()),
      );
      continue;
    }
    if (line.startsWith('rename to ')) {
      current.status = 'renamed';
      const rel = toPosix(
        unquoteGitPath(line.slice('rename to '.length).trim()),
      );
      current.relativePath = rel;
      current.filePath = toPosix(path.resolve(normalizedRoot, rel));
      continue;
    }
    if (line.startsWith('+++ ')) {
      const rel = toPosix(parseDiffMarkerPath(line, '+++'));
      if (rel === '/dev/null') {
        current.status = 'deleted';
      } else {
        current.relativePath = rel;
        current.filePath = toPosix(path.resolve(normalizedRoot, rel));
      }
      continue;
    }
    if (line.startsWith('@@ ')) {
      const hunk = parseHunkHeader(line);
      if (hunk) {
        if (current.status === 'deleted') {
          const start = Math.max(1, hunk.oldStart);
          const end = Math.max(
            start,
            hunk.oldStart + Math.max(1, hunk.oldCount) - 1,
          );
          current.changedLineRanges.push({ startLine: start, endLine: end });
        } else {
          const start = Math.max(1, hunk.newStart);
          const end = Math.max(
            start,
            hunk.newStart + Math.max(1, hunk.newCount) - 1,
          );
          current.changedLineRanges.push({ startLine: start, endLine: end });
        }
      }
    }
  }

  flush();
  return changes;
}

export async function collectGitDiffChanges(options: {
  repoRoot: string;
  staged?: boolean;
  baseRef?: string;
  targetRef?: string;
  includeUntracked?: boolean;
  abortSignal?: AbortSignal;
}): Promise<{ changes: DiffFileChange[]; rawDiffCommand: string }> {
  const requestedRoot = path.resolve(options.repoRoot);
  const repoRoot = findGitRoot(requestedRoot);
  if (!repoRoot) {
    throw new Error(`Directory "${requestedRoot}" is not a Git repository.`);
  }

  if (options.staged && (options.baseRef || options.targetRef)) {
    throw new Error('Git diff staged mode cannot be combined with refs.');
  }

  const args = ['diff', '--unified=0', '--no-color', '--find-renames'];
  if (options.staged) {
    args.push('--staged');
  } else if (options.baseRef) {
    assertSafeGitRef(options.baseRef);
    if (options.targetRef) {
      assertSafeGitRef(options.targetRef);
      args.push(`${options.baseRef}..${options.targetRef}`);
    } else {
      args.push(options.baseRef);
    }
  } else if (options.targetRef) {
    assertSafeGitRef(options.targetRef);
    args.push(options.targetRef);
  }

  const { stdout } = await execFileAsync('git', args, {
    cwd: repoRoot,
    env: getSafeGitEnv(),
    timeout: GIT_DIFF_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
    signal: options.abortSignal,
  });

  const changes = parseUnifiedGitDiff(String(stdout ?? ''), repoRoot);

  if (options.includeUntracked && !options.staged && !options.baseRef) {
    const untrackedRes = await execFileAsync(
      'git',
      ['ls-files', '--others', '--exclude-standard', '-z'],
      {
        cwd: repoRoot,
        env: getSafeGitEnv(),
        timeout: GIT_DIFF_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        signal: options.abortSignal,
      },
    );
    const untrackedPaths = String(untrackedRes.stdout ?? '')
      .split('\0')
      .filter((entry) => entry.length > 0);
    const existingSet = new Set(changes.map((c) => c.filePath));
    for (const rel of untrackedPaths) {
      const abs = toPosix(path.resolve(repoRoot, rel));
      if (!existingSet.has(abs)) {
        changes.push({
          filePath: abs,
          relativePath: toPosix(rel),
          status: 'added',
          changedLineRanges: [],
          isUntracked: true,
        });
      }
    }
  }

  return {
    changes,
    rawDiffCommand: `git ${args.join(' ')}`,
  };
}
