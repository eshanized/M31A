/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import stripJsonComments from 'strip-json-comments';
import type { ManifestMetadata, ParsedFileFacts } from '../types.js';
import type { LanguageProvider, LanguageProviderContext } from './provider.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractExportsMap(
  rawExports: unknown,
): Record<string, string> | undefined {
  if (typeof rawExports === 'string') {
    return { '.': rawExports };
  }
  if (!isRecord(rawExports)) {
    return undefined;
  }
  const map: Record<string, string> = {};
  for (const [subpath, target] of Object.entries(rawExports)) {
    if (typeof target === 'string') {
      map[subpath] = target;
    } else if (isRecord(target)) {
      const candidate =
        target['types'] ??
        target['import'] ??
        target['default'] ??
        target['require'];
      if (typeof candidate === 'string') {
        map[subpath] = candidate;
      }
    }
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

export class JsonManifestProvider implements LanguageProvider {
  readonly id = 'json-manifest';
  readonly version = '1.0.0';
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
