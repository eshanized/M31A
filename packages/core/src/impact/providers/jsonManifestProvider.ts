/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import stripJsonComments from 'strip-json-comments';
import type {
  ManifestMetadata,
  PackageExportTarget,
  ParsedFileFacts,
} from '../types.js';
import type { LanguageProvider, LanguageProviderContext } from './provider.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePackageExportTarget(
  value: unknown,
): PackageExportTarget | undefined {
  if (typeof value === 'string' || value === null) return value;
  if (Array.isArray(value)) {
    const targets = value
      .map(parsePackageExportTarget)
      .filter((target): target is PackageExportTarget => target !== undefined);
    return targets.length > 0 ? targets : undefined;
  }
  if (!isRecord(value)) return undefined;
  const conditions: Record<string, PackageExportTarget> = {};
  for (const [condition, child] of Object.entries(value)) {
    const target = parsePackageExportTarget(child);
    if (target !== undefined) conditions[condition] = target;
  }
  return Object.keys(conditions).length > 0 ? conditions : undefined;
}

function extractExportsMap(
  rawExports: unknown,
): Record<string, PackageExportTarget> | undefined {
  if (typeof rawExports === 'string') return { '.': rawExports };
  if (!isRecord(rawExports)) return undefined;
  const entries = Object.entries(rawExports);
  const isSubpathMap = entries.some(([key]) => key.startsWith('.'));
  if (!isSubpathMap) {
    const rootTarget = parsePackageExportTarget(rawExports);
    return rootTarget === undefined ? undefined : { '.': rootTarget };
  }
  const map: Record<string, PackageExportTarget> = {};
  for (const [subpath, target] of entries) {
    const parsedTarget = parsePackageExportTarget(target);
    if (parsedTarget !== undefined) map[subpath] = parsedTarget;
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

export class JsonManifestProvider implements LanguageProvider {
  readonly id = 'json-manifest';
  readonly version = '1.3.0';
  readonly language = 'json-manifest';
  readonly supportedExtensions = ['.json'] as const;

  canHandle(filePath: string): boolean {
    const base = path.basename(filePath).toLowerCase();
    return (
      base === 'package.json' ||
      base === 'tsconfig.json' ||
      /^tsconfig\..+\.json$/.test(base)
    );
  }

  parseFile(ctx: LanguageProviderContext): ParsedFileFacts {
    const base = path.basename(ctx.filePath).toLowerCase();
    const isPackageJson = base === 'package.json';
    const unresolved: ParsedFileFacts['unresolved'] = [];
    let manifest: ManifestMetadata | undefined;

    try {
      const stripped = stripJsonComments(ctx.content, { whitespace: false });
      const parsed: unknown = JSON.parse(stripped);
      if (isRecord(parsed)) {
        if (isPackageJson) {
          const rawName = parsed['name'];
          const rawMain = parsed['main'];
          const rawModule = parsed['module'];
          const packageName = typeof rawName === 'string' ? rawName : undefined;
          const mainEntry =
            typeof rawMain === 'string'
              ? rawMain
              : typeof rawModule === 'string'
                ? rawModule
                : undefined;
          const workspaces = Array.isArray(parsed['workspaces'])
            ? parsed['workspaces'].filter(
                (w): w is string => typeof w === 'string',
              )
            : undefined;
          const deps = new Set<string>();
          for (const field of [
            'dependencies',
            'devDependencies',
            'peerDependencies',
          ]) {
            const depObj = parsed[field];
            if (isRecord(depObj)) {
              for (const key of Object.keys(depObj)) {
                deps.add(key);
              }
            }
          }
          manifest = {
            kind: 'package-json',
            packageName,
            workspaces,
            mainEntry,
            exportsMap: extractExportsMap(parsed['exports']),
            dependencies: Array.from(deps).sort(),
          };
        } else {
          const compilerOptions = parsed['compilerOptions'];
          const rawExtends = parsed['extends'];
          const extendsConfigs =
            typeof rawExtends === 'string'
              ? [rawExtends]
              : Array.isArray(rawExtends)
                ? rawExtends.filter(
                    (value): value is string => typeof value === 'string',
                  )
                : undefined;

          for (const extendsSpecifier of extendsConfigs ?? []) {
            if (
              !extendsSpecifier.startsWith('.') &&
              !path.isAbsolute(extendsSpecifier)
            ) {
              unresolved.push({
                sourceFile: ctx.filePath,
                specifierOrName: extendsSpecifier,
                reason: 'external_package',
                detail:
                  'Package-based tsconfig extends is outside the indexed workspace resolution boundary.',
              });
              continue;
            }

            const base = path.resolve(
              path.dirname(ctx.filePath),
              extendsSpecifier,
            );
            const candidates = path.extname(base)
              ? [base]
              : [base, `${base}.json`, path.join(base, 'tsconfig.json')];
            if (
              !candidates.some((candidate) =>
                ctx.knownFiles.has(candidate.split(path.sep).join('/')),
              )
            ) {
              unresolved.push({
                sourceFile: ctx.filePath,
                specifierOrName: extendsSpecifier,
                reason: 'missing_target',
                detail: `Workspace tsconfig extends target "${extendsSpecifier}" could not be found in indexed files.`,
              });
            }
          }

          let baseUrl: string | undefined;
          let paths: Record<string, string[]> | undefined;
          if (isRecord(compilerOptions)) {
            const rawBaseUrl = compilerOptions['baseUrl'];
            if (typeof rawBaseUrl === 'string') {
              baseUrl = rawBaseUrl;
            }
            if (isRecord(compilerOptions['paths'])) {
              const collected: Record<string, string[]> = {};
              for (const [alias, targets] of Object.entries(
                compilerOptions['paths'],
              )) {
                if (Array.isArray(targets)) {
                  const stringTargets = targets.filter(
                    (t): t is string => typeof t === 'string',
                  );
                  if (stringTargets.length > 0) {
                    collected[alias] = stringTargets;
                  }
                }
              }
              if (Object.keys(collected).length > 0) {
                paths = collected;
              }
            }
          }
          manifest = {
            kind: 'tsconfig-json',
            baseUrl,
            paths,
            extends: extendsConfigs,
          };
        }
      }
    } catch (error) {
      unresolved.push({
        sourceFile: ctx.filePath,
        specifierOrName: base,
        reason: 'parse_error',
        detail: `Failed to parse ${base}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }

    return {
      filePath: ctx.filePath,
      workspaceRoot: ctx.workspaceRoot,
      relativePath: ctx.relativePath,
      contentHash: ctx.contentHash,
      language: 'json',
      providerId: this.id,
      providerVersion: this.version,
      isTestFile: false,
      symbols: [],
      imports: [],
      exports: [],
      calls: [],
      references: [],
      testCases: [],
      unresolved,
      unsupportedSyntax: [],
      manifest,
    };
  }
}
