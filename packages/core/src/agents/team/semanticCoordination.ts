/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type { ImpactService } from '../../impact/service.js';
import {
  expandOwnedSourceFiles,
  findSemanticOwnershipConflicts,
  type SemanticTaskBoundary,
} from './semanticConflicts.js';

export interface SemanticCoordinationResult {
  checked: boolean;
  comparisons: number;
  unresolvedPairs: number;
  unresolvedPaths: number;
  truncated: boolean;
}

export interface SemanticCoordinationInput {
  workspaceRoot: string;
  tasks: readonly SemanticTaskBoundary[];
  ownedPaths?: readonly string[];
  dependsOn?: readonly string[];
  ignoredTaskId?: string;
  getImpactService: () => Pick<
    ImpactService,
    'syncIndex' | 'explainDependency'
  >;
  maxFiles?: number;
  maxComparisons?: number;
}

const NOT_CHECKED: SemanticCoordinationResult = {
  checked: false,
  comparisons: 0,
  unresolvedPairs: 0,
  unresolvedPaths: 0,
  truncated: false,
};

/**
 * Compares proposed source files with active task boundaries through M31A
 * Impact. Only a positively resolved static path blocks parallel assignment.
 * Missing paths, unsupported syntax, and runtime relationships remain unknown.
 */
export async function inspectSemanticTaskOwnership(
  input: SemanticCoordinationInput,
): Promise<SemanticCoordinationResult> {
  const excludedTaskIds = new Set(input.dependsOn ?? []);
  if (input.ignoredTaskId) {
    excludedTaskIds.add(input.ignoredTaskId);
  }
  const activeTasks = input.tasks.filter(
    (task): task is SemanticTaskBoundary & { ownedPaths: readonly string[] } =>
      !excludedTaskIds.has(task.id) &&
      (task.status === 'in_progress' || task.status === 'blocked') &&
      (task.ownedPaths?.length ?? 0) > 0,
  );
  if (
    !input.ownedPaths ||
    input.ownedPaths.length === 0 ||
    activeTasks.length === 0
  ) {
    return { ...NOT_CHECKED };
  }

  const maxFiles = input.maxFiles ?? 500;
  const proposed = await expandOwnedSourceFiles(
    input.workspaceRoot,
    input.ownedPaths,
    maxFiles,
  );
  const expandedTasks = await Promise.all(
    activeTasks.map(async (task) => {
      const expanded = await expandOwnedSourceFiles(
        input.workspaceRoot,
        task.ownedPaths,
        maxFiles,
      );
      return {
        ...task,
        ownedPaths: expanded.files,
        unresolvedPaths: expanded.unresolvedPaths,
        truncated: expanded.truncated,
      };
    }),
  );

  const allExistingFiles = expandedTasks.flatMap((task) => task.ownedPaths);
  const unresolvedPaths =
    proposed.unresolvedPaths.length +
    expandedTasks.reduce(
      (count, task) => count + task.unresolvedPaths.length,
      0,
    );
  if (proposed.files.length === 0 || allExistingFiles.length === 0) {
    return {
      checked: false,
      comparisons: 0,
      unresolvedPairs: 0,
      unresolvedPaths,
      truncated:
        proposed.truncated || expandedTasks.some((task) => task.truncated),
    };
  }

  const impactService = input.getImpactService();
  const indexReady = await impactService.syncIndex().then(
    () => true,
    () => false,
  );
  const analysis = await findSemanticOwnershipConflicts(
    proposed.files,
    expandedTasks,
    async (sourceFile, targetFile) => {
      if (!indexReady) {
        return 'unknown';
      }
      try {
        const report = await impactService.explainDependency({
          source: path.resolve(input.workspaceRoot, sourceFile),
          target: path.resolve(input.workspaceRoot, targetFile),
          refresh: false,
        });
        const staticallyResolved = report.dependencyPaths.some(
          (dependency) =>
            dependency.hops.length > 0 &&
            dependency.hops.every(
              (hop) => hop.resolutionStatus === 'statically_resolved',
            ),
        );
        if (staticallyResolved) {
          return 'dependent';
        }
        return 'unknown';
      } catch {
        return 'unknown';
      }
    },
    input.maxComparisons ?? 200,
  );

  const conflict = analysis.conflicts[0];
  if (conflict) {
    throw new Error(
      'Static dependency conflict: proposed file "' +
        conflict.proposedFile +
        '" is connected to "' +
        conflict.existingFile +
        '" owned by active task "' +
        conflict.taskId +
        '". Add an explicit task dependency before assigning this work in parallel.',
    );
  }

  return {
    checked: true,
    comparisons: analysis.comparisons,
    unresolvedPairs: analysis.unresolvedPairs.length,
    unresolvedPaths,
    truncated:
      analysis.truncated ||
      proposed.truncated ||
      expandedTasks.some((task) => task.truncated),
  };
}
