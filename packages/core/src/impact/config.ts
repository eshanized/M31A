/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import type { FileFilteringOptions } from '../config/constants.js';
import { DEFAULT_FILE_EXCLUDES } from '../utils/ignorePatterns.js';

export interface ImpactSettings {
  /** Custom glob exclusion patterns added on top of default excludes and ignore files. */
  excludePatterns: string[];
  /** Additional custom glob exclusion patterns from user configuration. */
  customExcludes: string[];
  /** Maximum single file size (in bytes) eligible for AST parsing. */
  maxFileSizeBytes: number;
  /** Maximum number of source files discovered per workspace root. */
  maxFiles: number;
  /** Default maximum reverse-dependency traversal depth. */
  defaultMaxDepth: number;
  /** Default maximum number of affected entries returned per section. */
  defaultMaxResults: number;
  /** Whether to persist the incremental index to disk under project temp storage. */
  enablePersistence: boolean;
  /** Respect .gitignore rules during discovery. */
  respectGitIgnore: boolean;
  /** Respect .m31aignore rules during discovery. */
  respectM31aIgnore: boolean;
  /** Custom ignore file paths (relative to workspace root or absolute). */
  customIgnoreFilePaths: string[];
}

export const DEFAULT_IMPACT_EXCLUDES: readonly string[] = [
  ...DEFAULT_FILE_EXCLUDES,
  '**/bundle/**',
  '**/out/**',
  '**/.next/**',
  '**/.nuxt/**',
  '**/.svelte-kit/**',
  '**/.turbo/**',
  '**/.cache/**',
  '**/.venv/**',
  '**/venv/**',
  '**/__tests__/__snapshots__/**',
  '**/*.snap',
  '**/*.map',
  '**/*.min.js',
  '**/*.min.css',
  '**/package-lock.json',
  '**/yarn.lock',
  '**/pnpm-lock.yaml',
];

export const DEFAULT_IMPACT_DIRECTORY_EXCLUDES: readonly string[] = [
  '.git',
  'node_modules',
  'bower_components',
  '.svn',
  '.hg',
  '.m31a',
  'dist',
  'build',
  'coverage',
  'bundle',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  '.vscode',
  '.idea',
];

export const DEFAULT_IMPACT_SETTINGS: ImpactSettings = {
  excludePatterns: [],
  customExcludes: [],
  maxFileSizeBytes: 1024 * 1024, // 1 MiB
  maxFiles: 20_000,
  defaultMaxDepth: 8,
  defaultMaxResults: 200,
  enablePersistence: true,
  respectGitIgnore: true,
  respectM31aIgnore: true,
  customIgnoreFilePaths: [],
};

export function createImpactSettings(
  overrides?: Partial<ImpactSettings>,
  fileFiltering?: Partial<FileFilteringOptions>,
): ImpactSettings {
  return {
    ...DEFAULT_IMPACT_SETTINGS,
    respectGitIgnore:
      overrides?.respectGitIgnore ??
      fileFiltering?.respectGitIgnore ??
      DEFAULT_IMPACT_SETTINGS.respectGitIgnore,
    respectM31aIgnore:
      overrides?.respectM31aIgnore ??
      fileFiltering?.respectM31aIgnore ??
      DEFAULT_IMPACT_SETTINGS.respectM31aIgnore,
    customIgnoreFilePaths:
      overrides?.customIgnoreFilePaths ??
      fileFiltering?.customIgnoreFilePaths ??
      DEFAULT_IMPACT_SETTINGS.customIgnoreFilePaths,
    customExcludes:
      overrides?.customExcludes ??
      fileFiltering?.customExcludes ??
      DEFAULT_IMPACT_SETTINGS.customExcludes,
    excludePatterns: overrides?.excludePatterns ?? [],
    maxFileSizeBytes:
      overrides?.maxFileSizeBytes ?? DEFAULT_IMPACT_SETTINGS.maxFileSizeBytes,
    maxFiles:
      overrides?.maxFiles ??
      fileFiltering?.maxFileCount ??
      DEFAULT_IMPACT_SETTINGS.maxFiles,
    defaultMaxDepth:
      overrides?.defaultMaxDepth ?? DEFAULT_IMPACT_SETTINGS.defaultMaxDepth,
    defaultMaxResults:
      overrides?.defaultMaxResults ?? DEFAULT_IMPACT_SETTINGS.defaultMaxResults,
    enablePersistence:
      overrides?.enablePersistence ?? DEFAULT_IMPACT_SETTINGS.enablePersistence,
  };
}

export function computeConfigFingerprint(parts: {
  settings: ImpactSettings;
  workspaceRoots: readonly string[];
  providerVersions: Record<string, string>;
  manifestHashes: Record<string, string>;
  ignoreFingerprints: Record<string, string>;
}): string {
  const hash = crypto.createHash('sha256');
  const sortedKeys = (obj: Record<string, string>) =>
    Object.keys(obj)
      .sort()
      .map((k) => [k, obj[k]]);

  hash.update(
    JSON.stringify({
      excludePatterns: [...parts.settings.excludePatterns].sort(),
      customExcludes: [...parts.settings.customExcludes].sort(),
      respectGitIgnore: parts.settings.respectGitIgnore,
      respectM31aIgnore: parts.settings.respectM31aIgnore,
      customIgnoreFilePaths: [...parts.settings.customIgnoreFilePaths].sort(),
      maxFileSizeBytes: parts.settings.maxFileSizeBytes,
      workspaceRoots: [...parts.workspaceRoots].sort(),
      providerVersions: sortedKeys(parts.providerVersions),
      manifestHashes: sortedKeys(parts.manifestHashes),
      ignoreFingerprints: sortedKeys(parts.ignoreFingerprints),
    }),
  );
  return hash.digest('hex').slice(0, 16);
}
