/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ImpactService } from '../../impact/service.js';
import { inspectSemanticTaskOwnership } from './semanticCoordination.js';
import type { SemanticTaskBoundary } from './semanticConflicts.js';

let temporaryRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fs.realpath(
    await fs.mkdtemp(
      path.join(os.tmpdir(), 'm31a-semantic-coordination-test-'),
    ),
  );
  temporaryRoots.push(root);
  return root;
}

async function writeSource(
  root: string,
  relativePath: string,
): Promise<string> {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, 'export const value = 1;\n');
  return filePath;
}

function activeTask(
  ownedPaths: readonly string[] = ['src/active.ts'],
): SemanticTaskBoundary {
  return {
    id: 'task-active',
    status: 'in_progress',
    ownedPaths,
  };
}

function makeImpactService(
  options: {
    syncError?: boolean;
    check?: (
      source: string,
      target: string,
    ) => Promise<'dependent' | 'independent' | 'unknown'>;
  } = {},
): Pick<ImpactService, 'syncIndex' | 'checkDependency'> {
  const syncIndex = vi.fn(async () => {
    if (options.syncError) {
      throw new Error('index unavailable');
    }
    return undefined;
  });
  const checkDependency = vi.fn(
    async (query: { source: string; target: string }) => ({
      relation: options.check
        ? await options.check(query.source, query.target)
        : ('unknown' as const),
      visitedFiles: 2,
    }),
  );
  return {
    syncIndex,
    checkDependency,
  } as unknown as Pick<ImpactService, 'syncIndex' | 'checkDependency'>;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.map((root) => fs.rm(root, { recursive: true, force: true })),
  );
  temporaryRoots = [];
});

describe('inspectSemanticTaskOwnership', () => {
  it('returns unchecked when no paths or no active tasks are supplied', async () => {
    const root = await makeRoot();
    const impactService = makeImpactService();

    const noPaths = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask()],
      getImpactService: () => impactService,
    });
    const noTasks = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [{ id: 'pending', status: 'pending', ownedPaths: ['src/a.ts'] }],
      ownedPaths: ['src/proposed.ts'],
      getImpactService: () => impactService,
    });

    const activeWithoutPaths = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [{ id: 'empty-active', status: 'in_progress' }],
      ownedPaths: ['src/proposed.ts'],
      getImpactService: () => impactService,
    });

    expect(noPaths).toEqual({
      checked: false,
      comparisons: 0,
      unresolvedPairs: 0,
      unresolvedPaths: 0,
      truncated: false,
    });
    expect(noTasks.checked).toBe(false);
    expect(activeWithoutPaths.checked).toBe(false);
    expect(impactService.syncIndex).not.toHaveBeenCalled();
  });

  it('returns unresolved paths when the proposed boundary has no source files', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    const result = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask()],
      ownedPaths: ['README.md'],
      getImpactService: () => makeImpactService(),
    });

    expect(result).toMatchObject({
      checked: false,
      unresolvedPaths: 1,
      comparisons: 0,
    });
  });

  it('returns unresolved paths when active task boundaries contain no source files', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/proposed.ts');
    const result = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask(['src/missing.ts'])],
      ownedPaths: ['src/proposed.ts'],
      getImpactService: () => makeImpactService(),
    });

    expect(result).toMatchObject({
      checked: false,
      unresolvedPaths: 1,
      comparisons: 0,
    });
  });

  it('keeps missing index results unknown and reports comparison truncation', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await writeSource(root, 'src/proposed.ts');
    const impactService = makeImpactService({ syncError: true });
    const result = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask()],
      ownedPaths: ['src/proposed.ts'],
      getImpactService: () => impactService,
      maxComparisons: 1,
    });

    expect(result).toMatchObject({
      checked: true,
      comparisons: 1,
      unresolvedPairs: 1,
      truncated: true,
    });
    expect(impactService.checkDependency).not.toHaveBeenCalled();
  });

  it('keeps an absent bounded dependency path unresolved rather than independent', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await writeSource(root, 'src/proposed.ts');
    const impactService = makeImpactService();
    const result = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask()],
      ownedPaths: ['src/proposed.ts'],
      getImpactService: () => impactService,
    });

    expect(result).toMatchObject({
      checked: true,
      comparisons: 2,
      unresolvedPairs: 1,
      truncated: false,
    });
    expect(impactService.checkDependency).toHaveBeenCalledTimes(2);
  });

  it('does not treat inferred or pathless dependency hops as proven conflicts', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await writeSource(root, 'src/proposed.ts');
    const impactService = makeImpactService({ check: async () => 'unknown' });
    const result = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask()],
      ownedPaths: ['src/proposed.ts'],
      getImpactService: () => impactService,
    });

    expect(result.unresolvedPairs).toBe(1);
  });

  it('turns dependency query errors into unresolved relationships', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await writeSource(root, 'src/proposed.ts');
    const impactService = makeImpactService({
      check: async () => {
        throw new Error('Impact query failed');
      },
    });
    const result = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask()],
      ownedPaths: ['src/proposed.ts'],
      getImpactService: () => impactService,
    });

    expect(result.unresolvedPairs).toBe(1);
    expect(impactService.checkDependency).toHaveBeenCalledTimes(2);
  });

  it('fails closed for unknown dependency relationships in strict mode', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await writeSource(root, 'src/proposed.ts');
    const impactService = makeImpactService();
    await expect(
      inspectSemanticTaskOwnership({
        workspaceRoot: root,
        tasks: [activeTask()],
        ownedPaths: ['src/proposed.ts'],
        requireCertainAnalysis: true,
        getImpactService: () => impactService,
      }),
    ).rejects.toThrow(
      /Cannot verify parallel task independence.*unresolved relationship/,
    );
    expect(impactService.checkDependency).toHaveBeenCalledTimes(2);
  });

  it('fails closed when strict analysis is truncated', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active/a.ts');
    await writeSource(root, 'src/active/b.ts');
    await writeSource(root, 'src/proposed/a.ts');
    await writeSource(root, 'src/proposed/b.ts');
    await expect(
      inspectSemanticTaskOwnership({
        workspaceRoot: root,
        tasks: [activeTask(['src/active'])],
        ownedPaths: ['src/proposed'],
        maxFiles: 1,
        requireCertainAnalysis: true,
        getImpactService: () => makeImpactService(),
      }),
    ).rejects.toThrow(/Cannot verify parallel task independence/);
  });

  it('fails closed when an already-active task has no ownedPaths', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/proposed.ts');
    await expect(
      inspectSemanticTaskOwnership({
        workspaceRoot: root,
        tasks: [{ id: 'active-without-paths', status: 'in_progress' }],
        ownedPaths: ['src/proposed.ts'],
        requireCertainAnalysis: true,
        getImpactService: () => makeImpactService(),
      }),
    ).rejects.toThrow(/active task\(s\) have no ownedPaths/);
  });
  it('requires ownedPaths before strict parallel analysis', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await expect(
      inspectSemanticTaskOwnership({
        workspaceRoot: root,
        tasks: [activeTask()],
        requireCertainAnalysis: true,
        getImpactService: () => makeImpactService(),
      }),
    ).rejects.toThrow(/proposed task has no ownedPaths/);
  });

  it('fails closed in strict mode when ownedPaths resolve to no indexed source files', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await expect(
      inspectSemanticTaskOwnership({
        workspaceRoot: root,
        tasks: [activeTask()],
        ownedPaths: ['README.md'],
        requireCertainAnalysis: true,
        getImpactService: () => makeImpactService(),
      }),
    ).rejects.toThrow(/did not resolve to indexed source files/);
  });

  it('fails closed in strict mode when file expansion is truncated without unresolved pairs', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/shared/a.ts');
    await writeSource(root, 'src/shared/b.ts');
    await expect(
      inspectSemanticTaskOwnership({
        workspaceRoot: root,
        tasks: [activeTask(['src/shared'])],
        ownedPaths: ['src/shared'],
        maxFiles: 1,
        requireCertainAnalysis: true,
        getImpactService: () => makeImpactService(),
      }),
    ).rejects.toThrow(/and was truncated/);
  });

  it('fails closed in strict mode when unresolved ownership paths remain alongside valid paths', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await expect(
      inspectSemanticTaskOwnership({
        workspaceRoot: root,
        tasks: [activeTask()],
        ownedPaths: ['src/active.ts', 'src/missing.ts'],
        requireCertainAnalysis: true,
        getImpactService: () => makeImpactService(),
      }),
    ).rejects.toThrow(/1 unresolved ownership path\(s\)/);
  });

  it('rejects a statically resolved dependency between active task boundaries', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await writeSource(root, 'src/proposed.ts');
    const impactService = makeImpactService({ check: async () => 'dependent' });

    await expect(
      inspectSemanticTaskOwnership({
        workspaceRoot: root,
        tasks: [activeTask()],
        ownedPaths: ['src/proposed.ts'],
        getImpactService: () => impactService,
      }),
    ).rejects.toThrow(/Static dependency conflict/);
  });

  it('propagates truncation when proposed or existing owned directories exceed the file cap', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active/a.ts');
    await writeSource(root, 'src/active/b.ts');
    await writeSource(root, 'src/proposed/a.ts');
    await writeSource(root, 'src/proposed/b.ts');

    const proposedTruncated = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask(['src/active.ts'])],
      ownedPaths: ['src/proposed'],
      getImpactService: () => makeImpactService(),
      maxFiles: 1,
    });
    const existingTruncated = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask(['src/active'])],
      ownedPaths: ['src/proposed/a.ts'],
      getImpactService: () => makeImpactService(),
      maxFiles: 1,
    });

    expect(proposedTruncated.truncated).toBe(true);
    expect(existingTruncated.truncated).toBe(true);
  });

  it('allows parallel ownership when Impact verifies a complete independent closure', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await writeSource(root, 'src/proposed.ts');
    const impactService = makeImpactService({
      check: async () => 'independent',
    });
    const result = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask()],
      ownedPaths: ['src/proposed.ts'],
      requireCertainAnalysis: true,
      getImpactService: () => impactService,
    });
    expect(result).toMatchObject({
      checked: true,
      comparisons: 2,
      unresolvedPairs: 0,
      unresolvedPaths: 0,
      truncated: false,
    });
    expect(impactService.checkDependency).toHaveBeenCalledTimes(2);
  });

  it('includes blocked tasks in the semantic boundary set', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/blocked.ts');
    await writeSource(root, 'src/proposed.ts');
    const impactService = makeImpactService();
    const result = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [
        {
          id: 'task-blocked',
          status: 'blocked',
          ownedPaths: ['src/blocked.ts'],
        },
      ],
      ownedPaths: ['src/proposed.ts'],
      getImpactService: () => impactService,
    });

    expect(result.checked).toBe(true);
    expect(result.comparisons).toBe(2);
  });

  it('excludes explicit dependencies and ignored task IDs from active boundaries', async () => {
    const root = await makeRoot();
    await writeSource(root, 'src/active.ts');
    await writeSource(root, 'src/proposed.ts');
    const impactService = makeImpactService({ check: async () => 'dependent' });

    const excludedByDep = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask()],
      ownedPaths: ['src/proposed.ts'],
      dependsOn: ['task-active'],
      getImpactService: () => impactService,
    });
    const excludedBySelf = await inspectSemanticTaskOwnership({
      workspaceRoot: root,
      tasks: [activeTask()],
      ownedPaths: ['src/proposed.ts'],
      ignoredTaskId: 'task-active',
      getImpactService: () => impactService,
    });

    expect(excludedByDep.checked).toBe(false);
    expect(excludedBySelf.checked).toBe(false);
    expect(impactService.checkDependency).not.toHaveBeenCalled();
  });
});
