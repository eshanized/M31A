/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as net from 'node:net';
import {
  expandOwnedSourceFiles,
  findSemanticOwnershipConflicts,
} from './semanticConflicts.js';

let temporaryRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-semantic-team-')),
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

describe('expandOwnedSourceFiles', () => {
  it('expands source files while excluding generated and dependency directories', async () => {
    const root = await makeRoot();
    await fs.mkdir(path.join(root, 'src', 'nested'), { recursive: true });
    await fs.mkdir(path.join(root, 'src', 'node_modules'), { recursive: true });
    await fs.mkdir(path.join(root, 'src', 'coverage'), { recursive: true });
    await fs.mkdir(path.join(root, 'dist'), { recursive: true });
    await fs.writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;');
    await fs.writeFile(
      path.join(root, 'src', 'nested', 'b.py'),
      'def b(): pass',
    );
    await fs.writeFile(path.join(root, 'src', 'notes.md'), 'not source');
    await fs.writeFile(
      path.join(root, 'src', 'node_modules', 'ignored.ts'),
      '',
    );
    await fs.writeFile(path.join(root, 'src', 'coverage', 'ignored.ts'), '');
    await fs.writeFile(path.join(root, 'dist', 'ignored.js'), '');

    const result = await expandOwnedSourceFiles(root, ['src', 'dist']);

    expect(result.files).toEqual([
      path.join(root, 'src', 'a.ts'),
      path.join(root, 'src', 'nested', 'b.py'),
    ]);
    expect(result.unresolvedPaths).toContain(path.join('src', 'notes.md'));
    expect(result.truncated).toBe(false);
  });

  it('reports missing, blank, unsupported, escaping and symbolic-link paths', async () => {
    const root = await makeRoot();
    const outside = await makeRoot();
    await fs.writeFile(path.join(root, 'notes.txt'), 'not source');
    await fs.writeFile(path.join(outside, 'secret.ts'), 'export {};');
    await fs.writeFile(path.join(root, '..odd.ts'), 'export {};');
    await fs.symlink(
      path.join(outside, 'secret.ts'),
      path.join(root, 'linked.ts'),
    );
    await fs.mkdir(path.join(outside, 'sub'), { recursive: true });
    await fs.writeFile(path.join(outside, 'sub', 'leak.ts'), 'export {};');
    await fs.symlink(outside, path.join(root, 'linked-dir'));

    const result = await expandOwnedSourceFiles(root, [
      '',
      'missing.ts',
      'missing-dir/file.ts',
      'notes.txt',
      path.relative(root, path.join(outside, 'secret.ts')),
      '..odd.ts',
      'linked.ts',
      'linked-dir/sub/leak.ts',
    ]);

    expect(result.files).toEqual([path.join(root, '..odd.ts')]);
    expect(result.unresolvedPaths).toEqual([
      '',
      path.relative(root, path.join(outside, 'secret.ts')),
      'linked-dir/sub/leak.ts',
      'linked.ts',
      'missing-dir/file.ts',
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
    const singleAtLimit = await expandOwnedSourceFiles(root, ['src/one.ts'], 1);
    const duplicates = await expandOwnedSourceFiles(
      root,
      ['src/one.ts', 'src/one.ts'],
      1,
    );
    const capped = await expandOwnedSourceFiles(root, ['src'], 1);
    const cappedWithAnotherRoot = await expandOwnedSourceFiles(
      root,
      ['src/one.ts', 'src/two.ts', 'src/one.ts'],
      1,
    );

    expect(single.files).toEqual([path.join(root, 'src', 'one.ts')]);
    expect(single.truncated).toBe(false);
    expect(singleAtLimit.truncated).toBe(false);
    expect(duplicates.files).toEqual([path.join(root, 'src', 'one.ts')]);
    expect(duplicates.truncated).toBe(false);
    expect(capped.files).toHaveLength(1);
    expect(capped.truncated).toBe(true);
    expect(cappedWithAnotherRoot.files).toHaveLength(1);
    expect(cappedWithAnotherRoot.truncated).toBe(true);
  });

  // Relies on POSIX chmod-denied directories and unix-domain sockets;
  // Windows has neither (chmod does not deny the owner, listen() paths are
  // named pipes with different semantics).
  it.skipIf(process.platform === 'win32')(
    'reports unreadable directories and skips socket entries without following them',
    async () => {
      // macOS limits sockaddr_un.sun_path to 104 bytes (including NUL).
      // os.tmpdir() on macOS (/var/folders/.../T) is too long for nested socket paths.
      const socketTempBase =
        process.platform === 'darwin' ? '/tmp' : os.tmpdir();
      const root = await fs.realpath(
        await fs.mkdtemp(path.join(socketTempBase, 'm31a-sc-')),
      );
      temporaryRoots.push(root);
      const unreadable = path.join(root, 'unreadable');
      const socketDirectory = path.join(root, 'sock');
      await fs.mkdir(unreadable);
      await fs.mkdir(socketDirectory);
      await fs.chmod(unreadable, 0o000);

      const socketPath = path.join(socketDirectory, 'a.sock');
      const server = net.createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, resolve);
      });

      try {
        const unreadableResult = await expandOwnedSourceFiles(root, [
          'unreadable',
        ]);
        const socketResult = await expandOwnedSourceFiles(root, ['sock']);
        const directSocketResult = await expandOwnedSourceFiles(root, [
          'sock/a.sock',
        ]);
        expect(unreadableResult.unresolvedPaths).toContain('unreadable');
        expect(socketResult.files).toEqual([]);
        expect(socketResult.unresolvedPaths).toEqual([]);
        expect(directSocketResult.files).toEqual([]);
        expect(directSocketResult.unresolvedPaths).toEqual([
          path.join('sock', 'a.sock'),
        ]);
      } finally {
        await fs.chmod(unreadable, 0o700);
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );

  it('reports directory read errors as unresolved owned paths', async () => {
    const root = await makeRoot();
    await fs.mkdir(path.join(root, 'src'));
    const result = await expandOwnedSourceFiles(
      root,
      ['src'],
      500,
      async () => {
        throw new Error('readdir denied');
      },
    );

    expect(result.files).toEqual([]);
    expect(result.unresolvedPaths).toEqual(['src']);
    expect(result.truncated).toBe(false);
  });

  it('accepts the workspace root as an owned directory and does not follow nested symlink entries', async () => {
    const root = await makeRoot();
    const outside = await makeRoot();
    await fs.mkdir(path.join(root, 'src'));
    await fs.writeFile(path.join(root, 'src', 'main.ts'), 'export {};');
    await fs.writeFile(path.join(outside, 'escape.ts'), 'export {};');
    await fs.symlink(
      path.join(outside, 'escape.ts'),
      path.join(root, 'src', 'escape.ts'),
    );

    const result = await expandOwnedSourceFiles(root, ['.']);

    expect(result.files).toEqual([path.join(root, 'src', 'main.ts')]);
    expect(result.unresolvedPaths).toEqual([path.join('src', 'escape.ts')]);
    expect(result.truncated).toBe(false);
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
    expect(result.comparisons).toBe(2);
  });

  it('checks the reverse direction even when the forward query is unknown', async () => {
    const inspect = vi
      .fn()
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('dependent');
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
        direction: 'existing_depends_on_proposed',
      },
    ]);
    expect(result.comparisons).toBe(2);
    expect(inspect).toHaveBeenCalledTimes(2);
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
      ['/workspace/src/shared.ts', '/workspace/src/shared.ts/nested/file.ts'],
      [
        activeTask,
        {
          id: 'pending',
          status: 'pending',
          ownedPaths: ['/workspace/src/a.ts'],
        },
        {
          id: 'done',
          status: 'completed',
          ownedPaths: ['/workspace/src/b.ts'],
        },
        {
          id: 'without-path',
          status: 'in_progress',
        },
      ],
      inspect,
    );

    expect(result.comparisons).toBe(0);
    expect(result.conflicts).toEqual([]);
    expect(inspect).not.toHaveBeenCalled();
  });

  it('detects a proposed parent directory overlapping an existing child path', async () => {
    const inspect = vi.fn(async () => 'dependent' as const);
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src'],
      [
        {
          id: 'nested-owner',
          status: 'in_progress',
          ownedPaths: ['/workspace/src/shared.ts'],
        },
      ],
      inspect,
    );

    expect(result.comparisons).toBe(0);
    expect(result.conflicts).toEqual([]);
    expect(inspect).not.toHaveBeenCalled();
  });

  it('detects an existing parent directory overlapping a proposed child path', async () => {
    const inspect = vi.fn(async () => 'dependent' as const);
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src/shared/nested/file.ts'],
      [
        {
          id: 'parent-owner',
          status: 'in_progress',
          ownedPaths: ['/workspace/src/shared'],
        },
      ],
      inspect,
    );

    expect(result.comparisons).toBe(0);
    expect(result.conflicts).toEqual([]);
    expect(inspect).not.toHaveBeenCalled();
  });

  it('stops before comparing another pair when the comparison limit is exhausted', async () => {
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src/one.ts', '/workspace/src/two.ts'],
      [activeTask],
      async () => 'independent',
      2,
    );

    expect(result.comparisons).toBe(2);
    expect(result.conflicts).toEqual([]);
    expect(result.unresolvedPairs).toEqual([]);
    expect(result.truncated).toBe(true);
  });

  it('sorts conflicts by existing path after equal task and proposed paths', async () => {
    const result = await findSemanticOwnershipConflicts(
      ['/workspace/src/new.ts'],
      [
        {
          id: 'same-task',
          status: 'in_progress',
          ownedPaths: ['/workspace/src/z.ts', '/workspace/src/a.ts'],
        },
      ],
      async () => 'dependent',
    );

    expect(result.conflicts.map((conflict) => conflict.existingFile)).toEqual([
      '/workspace/src/a.ts',
      '/workspace/src/z.ts',
    ]);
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
    expect(result.unresolvedPairs).toEqual([
      {
        proposedFile: '/workspace/src/new.ts',
        existingFile: '/workspace/src/shared.ts',
      },
    ]);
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
