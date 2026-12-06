/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import {
  hasBlockedPathSegment,
  isSubpath,
  resolveToRealPath,
} from '../utils/paths.js';
import { LspError } from './errors.js';

/**
 * Converts an OS filesystem path into a canonical `file://` URI.
 */
export function pathToFileUri(filePath: string): string {
  return pathToFileURL(path.resolve(filePath)).href;
}

/**
 * Converts a `file://` URI to an OS path.
 * Rejects any non-`file:` URI scheme (e.g. `http:`, `untitled:`, `vscode:`, `data:`).
 */
export function fileUriToPath(uri: string): string | null {
  if (!uri || typeof uri !== 'string') {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'file:') {
    return null;
  }
  try {
    return fileURLToPath(parsed);
  } catch {
    return null;
  }
}

/**
 * Validates that a URI uses `file:` and resolves within an authorized readable root.
 * Throws `LspError('WORKSPACE_BOUNDARY')` if the URI is invalid or escapes workspace boundaries.
 */
export function assertAuthorizedFileUri(
  uri: string,
  workspaceContext: WorkspaceContext,
): string {
  const fsPath = fileUriToPath(uri);
  if (!fsPath) {
    throw new LspError(
      `Unsupported or invalid document URI scheme: "${uri}". Only local file:// URIs are allowed.`,
      'WORKSPACE_BOUNDARY',
    );
  }
  const realPath = resolveToRealPath(fsPath);
  if (!workspaceContext.isPathReadable(realPath)) {
    throw new LspError(
      `URI "${uri}" resolves outside authorized workspace roots.`,
      'WORKSPACE_BOUNDARY',
    );
  }
  return realPath;
}

export interface SanitizedUriLocation {
  filePath: string;
  relativePath: string;
  uri: string;
}

/**
 * Formats a workspace-relative display path when the file falls under a workspace root.
 */
export function toWorkspaceRelativePath(
  filePath: string,
  workspaceContext: WorkspaceContext,
): string {
  const resolved = resolveToRealPath(filePath);
  for (const root of workspaceContext.getDirectories()) {
    const resolvedRoot = resolveToRealPath(root);
    if (isSubpath(resolvedRoot, resolved)) {
      const rel = path.relative(resolvedRoot, resolved).replace(/\\/g, '/');
      return rel || '.';
    }
  }
  return resolved.replace(/\\/g, '/');
}

/**
 * Sanitizes an LSP-returned URI against authorized workspace readable roots.
 * Returns `null` if the URI has an unsupported scheme, contains blocked segments,
 * or resolves outside authorized workspace roots.
 */
export function sanitizeLspUri(
  uri: string,
  workspaceContext: WorkspaceContext,
  pathAccessValidator?: (absolutePath: string) => string | null,
): SanitizedUriLocation | null {
  const fsPath = fileUriToPath(uri);
  if (!fsPath) {
    return null;
  }
  let realPath: string;
  try {
    realPath = resolveToRealPath(fsPath);
  } catch {
    return null;
  }
  if (hasBlockedPathSegment(realPath)) {
    return null;
  }
  if (!workspaceContext.isPathReadable(realPath)) {
    return null;
  }
  if (pathAccessValidator && pathAccessValidator(realPath) !== null) {
    return null;
  }
  return {
    filePath: realPath,
    relativePath: toWorkspaceRelativePath(realPath, workspaceContext),
    uri: pathToFileUri(realPath),
  };
}
