/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import type {
  ManifestMetadata,
  PackageExportTarget,
  ParsedFileFacts,
} from '../types.js';

export interface WorkspacePackageEntry {
  packageName: string;
  packageDir: string;
  manifestPath: string;
  mainEntry?: string;
  exportsMap?: Record<string, PackageExportTarget>;
}

export interface TsConfigPathMapping {
  tsconfigDir: string;
  baseUrl?: string;
  paths?: Record<string, string[]>;
}

export interface LanguageProviderContext {
  filePath: string;
  workspaceRoot: string;
  relativePath: string;
  content: string;
  contentHash: string;
  /** Canonical absolute paths (POSIX forward slashes) of all discovered workspace files. */
  knownFiles: ReadonlySet<string>;
  /** Indexed workspace package.json metadata keyed by package name. */
  workspacePackages: ReadonlyMap<string, WorkspacePackageEntry>;
  /** Indexed tsconfig path mappings keyed by tsconfig directory. */
  tsconfigMappings: readonly TsConfigPathMapping[];
}

export interface LanguageProvider {
  readonly id: string;
  readonly version: string;
  readonly language: string;
  readonly supportedExtensions: readonly string[];
  canHandle(filePath: string): boolean;
  /** Optional async initialization (e.g., lazy-loading a parser library). */
  prepare?(): Promise<void>;
  parseFile(ctx: LanguageProviderContext): ParsedFileFacts;
}

const TEST_FILE_PATTERNS = [
  /\.test\.[cm]?[jt]sx?$/i,
  /\.spec\.[cm]?[jt]sx?$/i,
  /_test\.py$/i,
  /^test_.*\.py$/i,
  /(^|\/)(__tests__|tests?)\//i,
];

export function isHeuristicTestFilePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/');
  return TEST_FILE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export class LanguageProviderRegistry {
  private readonly providers: LanguageProvider[] = [];

  register(provider: LanguageProvider): void {
    this.providers.push(provider);
  }

  getProvider(filePath: string): LanguageProvider | undefined {
    return this.providers.find((provider) => provider.canHandle(filePath));
  }

  getProviders(): readonly LanguageProvider[] {
    return this.providers;
  }

  getProviderVersions(): Record<string, string> {
    const versions: Record<string, string> = {};
    for (const provider of this.providers) {
      versions[provider.id] = provider.version;
    }
    return versions;
  }

  createUnsupportedFacts(params: {
    filePath: string;
    workspaceRoot: string;
    relativePath: string;
    contentHash: string;
  }): ParsedFileFacts {
    const ext = path.extname(params.filePath).toLowerCase() || '(no extension)';
    return {
      filePath: params.filePath,
      workspaceRoot: params.workspaceRoot,
      relativePath: params.relativePath,
      contentHash: params.contentHash,
      language: `unsupported(${ext})`,
      providerId: 'unsupported',
      providerVersion: '1',
      isTestFile: isHeuristicTestFilePath(params.relativePath),
      symbols: [],
      imports: [],
      exports: [],
      calls: [],
      references: [],
      testCases: [],
      unresolved: [
        {
          sourceFile: params.filePath,
          specifierOrName: ext,
          reason: 'unsupported_language',
          detail: `No language intelligence provider is registered for extension "${ext}".`,
        },
      ],
      unsupportedSyntax: [`Unsupported file type: ${ext}`],
    };
  }
}

export function extractManifestFromFacts(
  facts: ParsedFileFacts,
): ManifestMetadata | undefined {
  return facts.manifest;
}
