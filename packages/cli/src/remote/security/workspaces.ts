import { realpathSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { tildeifyPath } from '@m31a/core';
import type { PublicWorkspaceInfo, RemoteWorkspace } from '../types/index.js';

const WORKSPACE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export function normalizeWorkspaceId(rawId: string): string {
  const normalized = rawId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!normalized || !WORKSPACE_ID_PATTERN.test(normalized)) {
    throw new Error(
      `Invalid workspace identifier "${rawId}". Use letters, digits, "-" or "_".`,
    );
  }
  return normalized;
}

export function isValidWorkspaceId(id: string): boolean {
  return (
    WORKSPACE_ID_PATTERN.test(id) && !id.includes('..') && !id.includes('/')
  );
}

/**
 * Validates that a local path exists, is a directory, and resolves its
 * canonical realpath so symlink escapes cannot bypass the workspace boundary.
 */
export function canonicalizeWorkspaceDirectory(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error('Workspace path cannot be empty.');
  }
  const resolvedPath = resolve(trimmed);
  let stats;
  try {
    stats = statSync(resolvedPath);
  } catch {
    throw new Error(`Workspace path does not exist: ${resolvedPath}`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${resolvedPath}`);
  }
  return realpathSync(resolvedPath);
}

export function buildWorkspaceEntry(options: {
  id?: string;
  name?: string;
  path: string;
  now?: number;
}): RemoteWorkspace {
  const canonicalPath = canonicalizeWorkspaceDirectory(options.path);
  const derivedName =
    options.name?.trim() || basename(canonicalPath) || 'workspace';
  const id = normalizeWorkspaceId(options.id?.trim() || derivedName);
  return {
    id,
    name: derivedName,
    path: canonicalPath,
    addedAt: options.now ?? Date.now(),
  };
}

export function resolveAuthorizedWorkspace(
  workspaces: readonly RemoteWorkspace[],
  workspaceId: string,
): RemoteWorkspace | undefined {
  if (!isValidWorkspaceId(workspaceId)) {
    return undefined;
  }
  const key = workspaceId.trim().toLowerCase();
  const entry = workspaces.find((ws) => ws.id.toLowerCase() === key);
  if (!entry) {
    return undefined;
  }
  // Re-canonicalize on lookup to ensure the directory still exists and matches.
  try {
    const canonical = canonicalizeWorkspaceDirectory(entry.path);
    return { ...entry, path: canonical };
  } catch {
    return undefined;
  }
}

export function toPublicWorkspaceInfo(
  workspace: RemoteWorkspace,
): PublicWorkspaceInfo {
  return {
    id: workspace.id,
    name: workspace.name,
    displayPath: tildeifyPath(workspace.path),
  };
}
