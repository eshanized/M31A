/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.pyi',
]);

const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.m31a',
  'node_modules',
  'coverage',
  'dist',
  'build',
  '.venv',
  'venv',
]);

export interface ExpandedOwnedFiles {
  files: string[];
  unresolvedPaths: string[];
  truncated: boolean;
}

export interface SemanticTaskBoundary {
  id: string;
  status: 'pending' | 'in_progress' | 'blocked' | 'completed';
  ownedPaths?: readonly string[];
}

export type DependencyRelation = 'dependent' | 'independent' | 'unknown';

export interface SemanticOwnershipConflict {
  taskId: string;
  proposedFile: string;
  existingFile: string;
  direction: 'proposed_depends_on_existing' | 'existing_depends_on_proposed';
}

export interface SemanticOwnershipAnalysis {
  conflicts: SemanticOwnershipConflict[];
  unresolvedPairs: Array<{ proposedFile: string; existingFile: string }>;
  comparisons: number;
  truncated: boolean;
}

export type DependencyInspector = (
  sourceFile: string,
  targetFile: string,
) => Promise<DependencyRelation>;

function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith('..' + path.sep))
  );
}

function isSourceFile(filePath: string): boolean {
  return SOURCE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

async function hasInvalidAncestor(
  root: string,
  candidate: string,
): Promise<boolean> {
  if (!isPathInside(root, candidate)) {
    return true;
  }
  const segments = path.relative(root, candidate).split(path.sep);
  let current = root;
  for (let i = 0; i < segments.length - 1; i++) {
    current = path.join(current, segments[i]);
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch {
      return true;
    }
    if (stat.isSymbolicLink()) {
      return true;
    }
  }
  return false;
}

/**
 * Expands task-owned files without following symlinks or entering generated,
 * dependency, coverage, or M31A internal directories.
 */
export async function expandOwnedSourceFiles(
  workspaceRoot: string,
  ownedPaths: readonly string[],
  maxFiles = 500,
  readDirectory: typeof fs.readdir = fs.readdir,
): Promise<ExpandedOwnedFiles> {
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) {
    throw new Error('maxFiles must be a positive integer.');
  }
  const root = await fs.realpath(workspaceRoot);
  const files = new Set<string>();
  const unresolvedPaths: string[] = [];
  let truncated = false;

  const visit = async (candidate: string, original: string): Promise<void> => {
    if (truncated) {
      return;
    }
    let stat;
    try {
      stat = await fs.lstat(candidate);
    } catch {
      unresolvedPaths.push(original);
      return;
    }
    if (stat.isSymbolicLink()) {
      unresolvedPaths.push(original);
      return;
    }
    if (stat.isFile()) {
      if (!isSourceFile(candidate)) {
        unresolvedPaths.push(original);
        return;
      }
      const absolutePath = path.resolve(candidate);
      if (!files.has(absolutePath)) {
        if (files.size >= maxFiles) {
          truncated = true;
          return;
        }
        files.add(absolutePath);
      }
      return;
    }
    if (!stat.isDirectory()) {
      unresolvedPaths.push(original);
      return;
    }
    if (
      candidate !== root &&
      IGNORED_DIRECTORIES.has(path.basename(candidate))
    ) {
      return;
    }

    let entries;
    try {
      entries = await readDirectory(candidate, { withFileTypes: true });
    } catch {
      unresolvedPaths.push(original);
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        unresolvedPaths.push(path.join(original, entry.name));
        continue;
      }
      if (entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name)) {
        continue;
      }
      if (!entry.isDirectory() && !entry.isFile()) {
        continue;
      }
      await visit(
        path.join(candidate, entry.name),
        path.join(original, entry.name),
      );
      if (truncated) {
        return;
      }
    }
  };

  for (const ownedPath of ownedPaths) {
    const value = ownedPath.trim();
    if (!value) {
      unresolvedPaths.push(ownedPath);
      continue;
    }
    const candidate = path.resolve(root, value);
    if (await hasInvalidAncestor(root, candidate)) {
      unresolvedPaths.push(ownedPath);
      continue;
    }
    await visit(candidate, ownedPath);
  }

  return {
    files: [...files].sort((left, right) => left.localeCompare(right)),
    unresolvedPaths: [...new Set(unresolvedPaths)].sort((left, right) =>
      left.localeCompare(right),
    ),
    truncated,
  };
}

function pathsOverlap(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return (
    normalizedLeft === normalizedRight ||
    normalizedLeft.startsWith(normalizedRight + path.sep) ||
    normalizedRight.startsWith(normalizedLeft + path.sep)
  );
}

/**
 * Finds only statically established cross-boundary dependency paths. Unknown
 * analysis results are surfaced separately and never treated as independence.
 */
export async function findSemanticOwnershipConflicts(
  proposedFiles: readonly string[],
  existingTasks: readonly SemanticTaskBoundary[],
  inspectDependency: DependencyInspector,
  maxComparisons = 2000,
): Promise<SemanticOwnershipAnalysis> {
  if (!Number.isSafeInteger(maxComparisons) || maxComparisons < 1) {
    throw new Error('maxComparisons must be a positive integer.');
  }

  const conflicts: SemanticOwnershipConflict[] = [];
  const unresolvedPairs: Array<{
    proposedFile: string;
    existingFile: string;
  }> = [];
  let comparisons = 0;
  let truncated = false;

  const activeTasks = existingTasks
    .filter(
      (
        task,
      ): task is SemanticTaskBoundary & { ownedPaths: readonly string[] } =>
        (task.status === 'in_progress' || task.status === 'blocked') &&
        (task.ownedPaths?.length ?? 0) > 0,
    )
    .sort((left, right) => left.id.localeCompare(right.id));

  for (const task of activeTasks) {
    for (const existingFile of task.ownedPaths) {
      for (const proposedFile of proposedFiles) {
        if (pathsOverlap(proposedFile, existingFile)) {
          continue;
        }
        if (comparisons >= maxComparisons) {
          truncated = true;
          return { conflicts, unresolvedPairs, comparisons, truncated };
        }

        comparisons++;
        const forward = await inspectDependency(proposedFile, existingFile);
        if (forward === 'dependent') {
          conflicts.push({
            taskId: task.id,
            proposedFile,
            existingFile,
            direction: 'proposed_depends_on_existing',
          });
          continue;
        }

        if (comparisons >= maxComparisons) {
          unresolvedPairs.push({ proposedFile, existingFile });
          truncated = true;
          return { conflicts, unresolvedPairs, comparisons, truncated };
        }
        comparisons++;
        const reverse = await inspectDependency(existingFile, proposedFile);
        if (reverse === 'dependent') {
          conflicts.push({
            taskId: task.id,
            proposedFile,
            existingFile,
            direction: 'existing_depends_on_proposed',
          });
        } else if (forward === 'unknown' || reverse === 'unknown') {
          unresolvedPairs.push({ proposedFile, existingFile });
        }
      }
    }
  }

  return {
    conflicts: conflicts.sort(
      (left, right) =>
        left.taskId.localeCompare(right.taskId) ||
        left.proposedFile.localeCompare(right.proposedFile) ||
        left.existingFile.localeCompare(right.existingFile),
    ),
    unresolvedPairs,
    comparisons,
    truncated,
  };
}
