/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { WorkspaceFolder } from 'vscode-languageserver-protocol';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import { isSubpath, resolveToRealPath } from '../utils/paths.js';
import { LspError } from './errors.js';
import { pathToFileUri } from './uriUtils.js';

/**
 * Finds the authorized workspace root directory containing `filePath`.
 */
export function findAuthorizedRootForFile(
  filePath: string,
  workspaceContext: WorkspaceContext,
): string {
  const realFile = resolveToRealPath(filePath);
  const roots = workspaceContext.getDirectories();
  let bestRoot: string | null = null;
  let bestLength = -1;

  for (const root of roots) {
    const realRoot = resolveToRealPath(root);
    if (isSubpath(realRoot, realFile) && realRoot.length > bestLength) {
      bestRoot = realRoot;
      bestLength = realRoot.length;
    }
  }

  if (!bestRoot) {
    throw new LspError(
      `File "${filePath}" is outside authorized workspace directories.`,
      'WORKSPACE_BOUNDARY',
    );
  }

  return bestRoot;
}

/**
 * Resolves the closest project/package root directory for `filePath` matching
 * any of `rootMarkers`, bounded strictly by the authorized workspace root.
 */
export function resolveWorkspaceRootForFile(
  filePath: string,
  rootMarkers: readonly string[],
  workspaceContext: WorkspaceContext,
): string {
  const authorizedRoot = findAuthorizedRootForFile(filePath, workspaceContext);
  const realFile = resolveToRealPath(filePath);
  if (rootMarkers.length === 0) {
    return authorizedRoot;
  }

  let currentDir = path.dirname(realFile);
  while (isSubpath(authorizedRoot, currentDir)) {
    for (const marker of rootMarkers) {
      const candidate = path.join(currentDir, marker);
      try {
        if (fs.existsSync(candidate)) {
          return currentDir;
        }
      } catch {
        // Ignore stat failures and continue climbing toward authorizedRoot
      }
    }
    if (currentDir === authorizedRoot) {
      break;
    }
    const parent = path.dirname(currentDir);
    if (parent === currentDir) {
      break;
    }
    currentDir = parent;
  }

  return authorizedRoot;
}

/**
 * Returns LSP WorkspaceFolder descriptors for all authorized workspace roots.
 */
export function getLspWorkspaceFolders(
  workspaceContext: WorkspaceContext,
  extraRoot?: string,
): WorkspaceFolder[] {
  const seen = new Set<string>();
  const folders: WorkspaceFolder[] = [];
  const candidates = extraRoot
    ? [extraRoot, ...workspaceContext.getDirectories()]
    : [...workspaceContext.getDirectories()];

  for (const dir of candidates) {
    let realDir: string;
    try {
      realDir = resolveToRealPath(dir);
    } catch {
      realDir = path.resolve(dir);
    }
    if (seen.has(realDir)) {
      continue;
    }
    seen.add(realDir);
    folders.push({
      uri: pathToFileUri(realDir),
      name: path.basename(realDir) || realDir,
    });
  }

  return folders;
}
