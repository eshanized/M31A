/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  expandOwnedSourceFiles,
  findSemanticOwnershipConflicts,
} from './semanticConflicts.js';

let temporaryRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-semantic-team-'));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.map((root) => fs.rm(root, { recursive: true, force: true })),
  );
  temporaryRoots = [];
});

describe('expandOwnedSourceFiles', () => {
  it('expands source files while excluding generated and dependency directories', async () => {
    const root = await makeRoot();
    await fs.mkdir(path.join(root, 'src', 'nested'), { recursive: true });
    await fs.mkdir(path.join(root, 'src', 'node_modules'), { recursive: true });
    await fs.mkdir(path.join(root, 'src', 'coverage'), { recursive: true });
    await fs.mkdir(path.join(root, 'dist'), { recursive: true });
    await fs.writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;');
    await fs.writeFile(path.join(root, 'src', 'nested', 'b.py'), 'def b(): pass');
    await fs.writeFile(path.join(root, 'src', 'notes.md'), 'not source');
    await fs.writeFile(path.join(root, 'src', 'node_modules', 'ignored.ts'), '');
    await fs.writeFile(path.join(root, 'src', 'coverage', 'ignored.ts'), '');
    await fs.writeFile(path.join(root, 'dist', 'ignored.js'), '');

    const result = await expandOwnedSourceFiles(root, ['src']);

    expect(result.files).toEqual([
      path.join(root, 'src', 'a.ts'),
      path.join(root, 'src', 'nested', 'b.py'),
    ]);
    expect(result.unresolvedPaths).toContain('src/notes.md');
    expect(result.truncated).toBe(false);
  });

  it('reports missing, blank, unsupported, escaping and symbolic-link paths', async () => {
    const root = await makeRoot();
    const outside = await makeRoot();
    await fs.writeFile(path.join(root, 'notes.txt'), 'not source');
    await fs.writeFile(path.join(outside, 'secret.ts'), 'export {};');
    await fs.symlink(path.join(outside, 'secret.ts'), path.join(root, 'linked.ts'));

    const result = await expandOwnedSourceFiles(root, [
      '',
      'missing.ts',
      'notes.txt',
      '../semantic-team-outside/secret.ts',
      'linked.ts',
    ]);

    expect(result.files).toEqual([]);
    expect(result.unresolvedPaths).toEqual([
      '',
      '../semantic-team-outside/secret.ts',
      'linked.ts',
      'missing.ts',
      'notes.txt',
    ]);
  });

  it('accepts one explicit source file and stops once the configured file cap is reached', async () => {
    const root = await makeRoot();
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.writeFile(path.join(root, 'src', 'one.ts'), '');
    await fs.writeFile(path.join(root, 'src', 'two.ts'), '');

    const single = await expandOwnedSourceFiles(root, ['src/one.ts']);
    const capped = await expandOwnedSourceFiles(root, ['src'], 1);
    const cappedWithAnotherRoot = await expandOwnedSourceFiles(
      root,
      ['src/one.ts', 'src/two.ts'],
      1,
    );

    expect(single.files).toEqual([path.join(root, 'src', 'one.ts')]);
    expect(single.truncated).toBe(false);
    expect(capped.files).toHaveLength(1);
    expect(capped.truncated).toBe(true);
    expect(cappedWithAnotherRoot.files).toHaveLength(1);
    expect(cappedWithAnotherRoot.truncated).toBe(true);
  });

  it('rejects a non-positive or non-integral file cap', async () => {
    const root = await makeRoot();
    await expect(expandOwnedSourceFiles(root, [], 0)).rejects.toThrow(
      /positive integer/,
    );
    await expect(expandOwnedSourceFiles(root, [], 1.5)).rejects.toThrow(
      /positive integer/,
    );
  });
});

describe('findSemanticOwnershipConflicts', () => {
  const activeTask = {
    id: 'task-1',
    status: 'in_progress' as const,
    ownedPaths: ['/workspace/src/shared.ts'],
  };

  it('detects a statically resolved dependency in the proposed-to-existing direction', async () => {
    const inspect = vi.fn(async () => 'dependent' as const);
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src/new.ts'],
      [activeTask],
      inspect,
    );

    expect(result.conflicts).toEqual([
      {
        taskId: 'task-1',
        proposedFile: '/workspace/src/new.ts',
        existingFile: '/workspace/src/shared.ts',
        direction: 'proposed_depends_on_existing',
      },
    ]);
    expect(result.comparisons).toBe(1);
    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it('checks the reverse direction after independence and detects the dependency', async () => {
    const inspect = vi
      .fn()
      .mockResolvedValueOnce('independent')
      .mockResolvedValueOnce('dependent');
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src/new.ts'],
      [activeTask],
      inspect,
    );

    expect(result.conflicts[0].direction).toBe('existing_depends_on_proposed');
    expect(result.comparisons).toBe(2);
  });

  it('records an unknown reverse-direction relationship', async () => {
    const inspect = vi
      .fn()
      .mockResolvedValueOnce('independent')
      .mockResolvedValueOnce('unknown');
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src/new.ts'],
      [activeTask],
      inspect,
    );

    expect(result.conflicts).toEqual([]);
    expect(result.unresolvedPairs).toEqual([
      {
        proposedFile: '/workspace/src/new.ts',
        existingFile: '/workspace/src/shared.ts',
      },
    ]);
    expect(result.comparisons).toBe(2);
  });

  it('surfaces unknown graph relationships without treating them as independent', async () => {
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src/new.ts'],
      [activeTask],
      async () => 'unknown',
    );

    expect(result.conflicts).toEqual([]);
    expect(result.unresolvedPairs).toEqual([
      {
        proposedFile: '/workspace/src/new.ts',
        existingFile: '/workspace/src/shared.ts',
      },
    ]);
    expect(result.comparisons).toBe(1);
  });

  it('returns no conflicts when both directions are independently resolved', async () => {
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src/new.ts'],
      [activeTask],
      async () => 'independent',
    );

    expect(result.conflicts).toEqual([]);
    expect(result.unresolvedPairs).toEqual([]);
    expect(result.comparisons).toBe(2);
    expect(result.truncated).toBe(false);
  });

  it('ignores pending and completed tasks and overlapping paths already guarded by TeamService', async () => {
    const inspect = vi.fn(async () => 'dependent' as const);
    const result = await findSemanticOwnershipConflicts(
      [
        '/workspace/src/shared.ts',
        '/workspace/src/shared.ts/nested/file.ts',
      ],
      [
        activeTask,
        { id: 'pending', status: 'pending', ownedPaths: ['/workspace/src/a.ts'] },
        { id: 'done', status: 'completed', ownedPaths: ['/workspace/src/b.ts'] },
      ],
      inspect,
    );

    expect(result.comparisons).toBe(0);
    expect(result.conflicts).toEqual([]);
    expect(inspect).not.toHaveBeenCalled();
  });

  it('stops at the comparison limit and validates the limit', async () => {
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src/new.ts'],
      [activeTask],
      async () => 'independent',
      1,
    );

    expect(result.comparisons).toBe(1);
    expect(result.truncated).toBe(true);
    await expect(
      findSemanticOwnershipConflicts([], [], async () => 'independent', 0),
    ).rejects.toThrow(/positive integer/);
  });

  it('sorts the active tasks before inspecting their paths', async () => {
    const seen: string[] = [];
    await findSemanticOwnershipConflicts(
      ['/workspace/src/new.ts'],
      [
        { id: 'z-task', status: 'blocked', ownedPaths: ['/workspace/z.ts'] },
        { id: 'a-task', status: 'blocked', ownedPaths: ['/workspace/a.ts'] },
      ],
      async (_source, target) => {
        seen.push(target);
        return 'dependent';
      },
    );
    expect(seen).toEqual(['/workspace/a.ts', '/workspace/z.ts']);
  });
});
