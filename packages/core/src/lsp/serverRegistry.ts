/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { WorkspaceContext } from '../utils/workspaceContext.js';
import { toPathKey } from '../utils/paths.js';
import { EXTENSION_LANGUAGE_ID_MAP, normalizeExtension } from './config.js';
import { LspError } from './errors.js';
import type { LspConfig, LspServerConfig } from './types.js';

/**
 * Computes a deterministic instance key isolating a server per workspace root.
 */
export function buildServerInstanceKey(
  serverId: string,
  workspaceRoot: string,
): string {
  return `${serverId}::${toPathKey(workspaceRoot)}`;
}

function sourcePriority(source: LspServerConfig['source']): number {
  switch (source) {
    case 'system':
      return 3;
    case 'workspace':
      return 2;
    case 'user':
      return 1;
    case 'preset':
      return 0;
    default:
      return 0;
  }
}

/**
 * Finds enabled server configs matching the given file extension or explicit language hint.
 */
export function findCandidateServersForFile(
  filePath: string,
  config: LspConfig,
  languageHint?: string,
): LspServerConfig[] {
  const ext = normalizeExtension(path.extname(filePath));
  const hint = languageHint?.trim().toLowerCase();
  const candidates: LspServerConfig[] = [];

  for (const server of Object.values(config.servers)) {
    if (!server.enabled) {
      continue;
    }
    if (hint) {
      const idMatches = server.id.toLowerCase() === hint;
      const langMatches = Object.values(server.languageIds).some(
        (lang) => lang.toLowerCase() === hint,
      );
      const extLangMatches =
        ext &&
        (server.languageIds[ext]?.toLowerCase() === hint ||
          EXTENSION_LANGUAGE_ID_MAP[ext]?.toLowerCase() === hint) &&
        server.extensions.includes(ext);
      if (idMatches || langMatches || extLangMatches) {
        candidates.push(server);
      }
      continue;
    }

    if (ext && server.extensions.includes(ext)) {
      candidates.push(server);
    }
  }

  candidates.sort(
    (a, b) => sourcePriority(b.source) - sourcePriority(a.source),
  );
  return candidates;
}

/**
 * Selects candidate servers for a workspace-level operation (such as `workspace_symbols`)
 * when no specific `file_path` is provided.
 */
export function findCandidateServersForWorkspace(
  config: LspConfig,
  workspaceContext: WorkspaceContext,
  languageHint?: string,
): LspServerConfig[] {
  const enabledServers = Object.values(config.servers).filter((s) => s.enabled);
  const hint = languageHint?.trim().toLowerCase();

  if (hint) {
    const matched = enabledServers.filter(
      (s) =>
        s.id.toLowerCase() === hint ||
        Object.values(s.languageIds).some((l) => l.toLowerCase() === hint) ||
        s.extensions.some(
          (ext) =>
            EXTENSION_LANGUAGE_ID_MAP[ext]?.toLowerCase() === hint ||
            ext.slice(1) === hint,
        ),
    );
    if (matched.length === 0) {
      throw new LspError(
        `No enabled language server matches language "${languageHint}".`,
        'SERVER_NOT_CONFIGURED',
      );
    }
    return matched.sort(
      (a, b) => sourcePriority(b.source) - sourcePriority(a.source),
    );
  }

  // Prefer servers whose rootMarkers exist in any authorized workspace directory
  const roots = workspaceContext.getDirectories();
  const markerMatches: LspServerConfig[] = [];
  for (const server of enabledServers) {
    const hasMarker = roots.some((root) =>
      server.rootMarkers.some((marker) => {
        try {
          return fs.existsSync(path.join(root, marker));
        } catch {
          return false;
        }
      }),
    );
    if (hasMarker) {
      markerMatches.push(server);
    }
  }

  if (markerMatches.length > 0) {
    return markerMatches.sort(
      (a, b) => sourcePriority(b.source) - sourcePriority(a.source),
    );
  }

  return enabledServers.sort(
    (a, b) => sourcePriority(b.source) - sourcePriority(a.source),
  );
}
