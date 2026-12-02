/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from '../utils/paths.js';
import { collectGitDiffChanges, parseUnifiedGitDiff } from './gitDiff.js';

describe('Impact Git diff collection', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-impact-git-'));
    tempRoot = await fs.realpath(tempRoot);
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('parses quoted whitespace and UTF-8 octal paths with evidence ranges', () => {
    const diff = [
      'diff --git "a/caf\\303\\251 name.ts" "b/caf\\303\\251 name.ts"',
      'index 1111111..2222222 100644',
      '--- "a/caf\\303\\251 name.ts"',
      '+++ "b/caf\\303\\251 name.ts"',
      '@@ -1 +1 @@',
      '-export const value = 1;',
      '+export const value = 2;',
      '',
    ].join('\n');

    expect(parseUnifiedGitDiff(diff, tempRoot)).toEqual([
      {
        filePath: path.join(tempRoot, 'café name.ts').replace(/\\/g, '/'),
        relativePath: 'café name.ts',
        status: 'modified',
        changedLineRanges: [{ startLine: 1, endLine: 1 }],
      },
    ]);
  });

  it('uses the actual Git root from a nested workdir and preserves untracked names', async () => {
    const repo = path.join(tempRoot, 'repo');
    const workdir = path.join(repo, 'packages/app');
    const source = path.join(workdir, 'src/a.ts');
    await fs.mkdir(path.dirname(source), { recursive: true });
    await fs.writeFile(source, 'export const a = 1;\n');
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repo,
    });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], {
      cwd: repo,
      stdio: 'ignore',
    });

    await fs.writeFile(source, 'export const a = 2;\n');
    const untrackedName = '  spaced å.ts  ';
    const untracked = path.join(workdir, 'src', untrackedName);
    await fs.writeFile(untracked, 'export const untracked = true;\n');

    const { changes } = await collectGitDiffChanges({
      repoRoot: workdir,
      includeUntracked: true,
    });
    const modified = changes.find(
      (change) => change.relativePath === 'packages/app/src/a.ts',
    );
    expect(modified?.filePath).toBe(source.replace(/\\/g, '/'));
    expect(modified?.changedLineRanges).toEqual([{ startLine: 1, endLine: 1 }]);

    const added = changes.find((change) => change.isUntracked);
    expect(added?.relativePath).toBe(`packages/app/src/${untrackedName}`);
    expect(added?.filePath).toBe(untracked.replace(/\\/g, '/'));
  });

  it('rejects ambiguous staged-plus-ref queries instead of silently choosing one', async () => {
    await expect(
      collectGitDiffChanges({
        repoRoot: tempRoot,
        staged: true,
        baseRef: 'HEAD',
      }),
    ).rejects.toThrow('not a Git repository');

    const repo = path.join(tempRoot, 'repo');
    await fs.mkdir(repo, { recursive: true });
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    await expect(
      collectGitDiffChanges({
        repoRoot: repo,
        staged: true,
        baseRef: 'HEAD',
      }),
    ).rejects.toThrow('cannot be combined');
  });
});
