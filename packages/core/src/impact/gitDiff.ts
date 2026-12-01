/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { getSafeGitEnv, isGitRepository } from '../utils/gitUtils.js';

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
  if (raw.startsWith('"') && raw.endsWith('"')) {
    return raw.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return raw;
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
      const match = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      const relB = match ? unquoteGitPath(match[2]) : '';
      const relA = match ? unquoteGitPath(match[1]) : '';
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
    if (line.startsWith('+++ b/')) {
      const rel = toPosix(unquoteGitPath(line.slice('+++ b/'.length).trim()));
      current.relativePath = rel;
      current.filePath = toPosix(path.resolve(normalizedRoot, rel));
      continue;
    }
    if (line.startsWith('+++ /dev/null')) {
      current.status = 'deleted';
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
  const repoRoot = path.resolve(options.repoRoot);
  if (!isGitRepository(repoRoot)) {
    throw new Error(`Directory "${repoRoot}" is not a Git repository.`);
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
      ['ls-files', '--others', '--exclude-standard'],
      {
        cwd: repoRoot,
        env: getSafeGitEnv(),
        timeout: GIT_DIFF_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        signal: options.abortSignal,
      },
    );
    const untrackedLines = String(untrackedRes.stdout ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const existingSet = new Set(changes.map((c) => c.filePath));
    for (const rel of untrackedLines) {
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
