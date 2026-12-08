/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Storage } from '../config/storage.js';
import {
  M31A_DIR,
  hasBlockedPathSegment,
  homedir,
  isSubpath,
  normalizePath,
  resolveToRealPath,
} from '../utils/paths.js';
import { validatePath } from '../utils/path-validator.js';
import { findGitRoot } from '../utils/gitUtils.js';
import { ENGINEERING_SPACE_DIR_NAME } from './types.js';

export const SPACE_SUBDIRECTORIES = [
  'product',
  'technology',
  'discovery',
  'discovery/research',
  'delivery',
  'delivery/work-packages',
  'governance',
  'governance/ADR',
] as const;

export interface ResolvedEngineeringPaths {
  projectRoot: string;
  realProjectRoot: string;
  m31aDir: string;
  spaceDir: string;
  realSpaceDir: string;
  runtimeEngineeringDir: string;
}

export interface GitignoreSpaceStatus {
  hasGitignore: boolean;
  gitignorePath: string;
  spaceDirIgnored: boolean;
  indexMdIgnored: boolean;
  broadM31aIgnored: boolean;
  recommendedRules: string[];
}

/**
 * Resolves the authoritative project root, preferring M31A's configured project root
 * and validating that it is neither empty, filesystem root, nor the user's home directory.
 */
export function resolveAuthoritativeProjectRoot(
  storageOrRoot: Storage | string,
): string {
  const rawRoot =
    typeof storageOrRoot === 'string'
      ? storageOrRoot
      : storageOrRoot.getProjectRoot();

  if (!rawRoot || !rawRoot.trim()) {
    throw new Error('Project root cannot be empty.');
  }

  const pathCheck = validatePath(rawRoot);
  if (!pathCheck.isValid) {
    throw new Error(`Invalid project root: ${pathCheck.error}`);
  }

  const resolved = path.resolve(rawRoot);
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    throw new Error(
      `Refusing to use filesystem root '${resolved}' as Engineering Workspace project root.`,
    );
  }

  const userHome = homedir();
  if (
    userHome &&
    normalizePath(resolveToRealPath(resolved)) ===
      normalizePath(resolveToRealPath(userHome))
  ) {
    throw new Error(
      `Refusing to initialize Engineering Workspace directly in home directory '${resolved}'.`,
    );
  }

  if (typeof storageOrRoot === 'string') {
    const gitRoot = findGitRoot(resolved);
    if (gitRoot && isSubpath(gitRoot, resolved)) {
      return gitRoot;
    }
  }

  return resolved;
}

/**
 * Resolves all authoritative Engineering Workspace paths from M31A Storage.
 */
export function resolveEngineeringPaths(
  storage: Storage,
): ResolvedEngineeringPaths {
  const projectRoot = resolveAuthoritativeProjectRoot(storage);
  const realProjectRoot = resolveToRealPath(projectRoot);
  const m31aDir = storage.getM31aDir();
  const spaceDir = storage.getEngineeringSpaceDir();
  const realSpaceDir = resolveToRealPath(spaceDir);
  const runtimeEngineeringDir = storage.getProjectRuntimeEngineeringDir();

  if (isSubpath(realSpaceDir, resolveToRealPath(runtimeEngineeringDir))) {
    throw new Error(
      'Architecture invariant violated: runtime engineering state must not live inside .m31a/.space/.',
    );
  }

  return {
    projectRoot,
    realProjectRoot,
    m31aDir,
    spaceDir,
    realSpaceDir,
    runtimeEngineeringDir,
  };
}

/**
 * Validates that a relative path inside `.m31a/.space/` is clean, non-escaping,
 * free of blocked segments, and normalizes to POSIX separators.
 */
export function normalizeSpaceRelativePath(relativePath: string): string {
  const trimmed = relativePath.trim();
  if (!trimmed) {
    throw new Error('Workspace document path cannot be empty.');
  }
  const pathCheck = validatePath(trimmed);
  if (!pathCheck.isValid) {
    throw new Error(`Invalid workspace path '${trimmed}': ${pathCheck.error}`);
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(
      `Workspace document path must be relative to .m31a/.space/: '${trimmed}'.`,
    );
  }

  const posixNormalized = path.posix.normalize(trimmed.replace(/\\/g, '/'));
  if (
    !posixNormalized ||
    posixNormalized === '.' ||
    posixNormalized === '..' ||
    posixNormalized.startsWith('../') ||
    posixNormalized.startsWith('/')
  ) {
    throw new Error(`Path traversal rejected: '${relativePath}'.`);
  }

  if (hasBlockedPathSegment(posixNormalized)) {
    throw new Error(
      `Blocked path segment rejected in Engineering Workspace: '${relativePath}'.`,
    );
  }

  const lower = posixNormalized.toLowerCase();
  if (
    lower.endsWith('.env') ||
    lower.includes('/.env') ||
    lower.endsWith('.secret') ||
    lower.endsWith('.key')
  ) {
    throw new Error(
      `Refusing to store potential secret file in Engineering Workspace: '${relativePath}'.`,
    );
  }

  return posixNormalized;
}

/**
 * Ensures no intermediate path segment between `rootDir` and `targetPath` is a symlink
 * pointing outside `rootDir`, and rejects symlinks for leaf documents inside `.space/`.
 */
export function assertSafeSpaceContainment(
  spaceDir: string,
  targetPath: string,
): { normalizedRelative: string; resolvedAbsolute: string } {
  const realSpaceDir = resolveToRealPath(spaceDir);
  const relativeFromSpace = path.relative(spaceDir, targetPath);
  const normalizedRelative = path.isAbsolute(targetPath)
    ? normalizeSpaceRelativePath(relativeFromSpace)
    : normalizeSpaceRelativePath(targetPath);

  const resolvedAbsolute = path.resolve(spaceDir, normalizedRelative);
  const realTarget = resolveToRealPath(resolvedAbsolute);
  if (!isSubpath(realSpaceDir, realTarget)) {
    throw new Error(
      `Symlink containment check failed: '${resolvedAbsolute}' resolves to '${realTarget}', outside '${realSpaceDir}'.`,
    );
  }

  // Explicitly reject symbolic links along existing segments within spaceDir
  const segments = normalizedRelative.split('/');
  let current = spaceDir;
  for (const segment of segments) {
    current = path.join(current, segment);
    if (fs.existsSync(current)) {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new Error(
          `Symbolic links are not permitted inside Engineering Workspace: '${current}'.`,
        );
      }
    }
  }

  return { normalizedRelative, resolvedAbsolute };
}

/**
 * Resolves a relative path inside `.m31a/.space/` safely.
 */
export function resolveSpaceDocumentPath(
  spaceDir: string,
  relativePath: string,
): { normalizedRelative: string; absolutePath: string } {
  const normalizedRelative = normalizeSpaceRelativePath(relativePath);
  const candidate = path.resolve(spaceDir, normalizedRelative);
  const checked = assertSafeSpaceContainment(spaceDir, candidate);
  return {
    normalizedRelative: checked.normalizedRelative,
    absolutePath: checked.resolvedAbsolute,
  };
}

/**
 * Inspects `.gitignore` for `.m31a/` and `.m31a/.space/` rules without modifying anything.
 */
export function inspectGitignoreForSpace(
  projectRoot: string,
): GitignoreSpaceStatus {
  const gitignorePath = path.join(projectRoot, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    return {
      hasGitignore: false,
      gitignorePath,
      spaceDirIgnored: false,
      indexMdIgnored: false,
      broadM31aIgnored: false,
      recommendedRules: [],
    };
  }

  const content = fs.readFileSync(gitignorePath, 'utf8');
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const hasSpaceNegation = lines.some(
    (l) =>
      l === `!.m31a/${ENGINEERING_SPACE_DIR_NAME}/` ||
      l === `!/.m31a/${ENGINEERING_SPACE_DIR_NAME}/` ||
      l === `!.m31a/${ENGINEERING_SPACE_DIR_NAME}`,
  );
  const hasRootM31aNegation = lines.some(
    (l) => l === `!/${M31A_DIR}/` || l === `!${M31A_DIR}/`,
  );
  const hasBroadM31aIgnore = lines.some(
    (l) =>
      l === `${M31A_DIR}/` ||
      l === `${M31A_DIR}` ||
      l === `/${M31A_DIR}/` ||
      l === `**/${M31A_DIR}/`,
  );
  const hasM31aWildcardIgnore = lines.some(
    (l) => l === `${M31A_DIR}/*` || l === `/${M31A_DIR}/*`,
  );

  // If parent directory is ignored without negation, child `!` negation won't work in Git.
  const parentBlocked = hasBroadM31aIgnore && !hasRootM31aNegation;
  const spaceBlockedByWildcard = hasM31aWildcardIgnore && !hasSpaceNegation;
  const spaceDirIgnored = parentBlocked || spaceBlockedByWildcard;

  const recommendedRules: string[] = [];
  if (parentBlocked) {
    recommendedRules.push(`!/${M31A_DIR}/`, `${M31A_DIR}/*`);
  }
  if (spaceDirIgnored || !hasSpaceNegation) {
    if (hasBroadM31aIgnore || hasM31aWildcardIgnore) {
      recommendedRules.push(
        `!.m31a/${ENGINEERING_SPACE_DIR_NAME}/`,
        `.m31a/${ENGINEERING_SPACE_DIR_NAME}/**/.env`,
        `.m31a/${ENGINEERING_SPACE_DIR_NAME}/**/.env.*`,
        `.m31a/${ENGINEERING_SPACE_DIR_NAME}/**/*.secret`,
        `.m31a/${ENGINEERING_SPACE_DIR_NAME}/**/*.tmp`,
      );
    }
  }

  return {
    hasGitignore: true,
    gitignorePath,
    spaceDirIgnored,
    indexMdIgnored: spaceDirIgnored,
    broadM31aIgnored: hasBroadM31aIgnore || hasM31aWildcardIgnore,
    recommendedRules,
  };
}

/**
 * Narrowly updates `.gitignore` so `.m31a/.space/` can be tracked while preserving all
 * existing `.m31a/` ignore rules and keeping transient/local `.m31a/` files ignored.
 */
export function ensureSpaceGitignoreRules(projectRoot: string): {
  updated: boolean;
  gitignorePath: string;
  addedRules: string[];
} {
  const status = inspectGitignoreForSpace(projectRoot);
  if (!status.hasGitignore || status.recommendedRules.length === 0) {
    return {
      updated: false,
      gitignorePath: status.gitignorePath,
      addedRules: [],
    };
  }

  const original = fs.readFileSync(status.gitignorePath, 'utf8');
  const existingLines = new Set(
    original.split(/\r?\n/).map((line) => line.trim()),
  );
  const rulesToAdd = status.recommendedRules.filter(
    (rule) => !existingLines.has(rule),
  );

  const separator =
    original.endsWith('\n') || original.length === 0 ? '' : '\n';
  const block = `${separator}\n# M31A Engineering Workspace (tracked project knowledge)\n${rulesToAdd.join('\n')}\n`;
  fs.writeFileSync(status.gitignorePath, `${original}${block}`, 'utf8');

  return {
    updated: true,
    gitignorePath: status.gitignorePath,
    addedRules: rulesToAdd,
  };
}
