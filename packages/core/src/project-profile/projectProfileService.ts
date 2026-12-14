/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: Apache-2.0
 *
 * Lightweight, read-only project-profile detection (issue #192, stage 1).
 *
 * Deliberately separate from `EngineeringDiscoveryService`: that service is
 * synchronous-scan heavy, flattens dependencies across packages, and can
 * synchronize the Impact index. This service only stats/reads bounded
 * manifests and config files inside the workspace root. It never executes
 * project code, never installs anything, never touches the network, never
 * follows symlinks, and never reads secret-bearing files (`.env*`).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { z } from 'zod';
import { hasBlockedPathSegment } from '../utils/paths.js';
import type {
  DetectedTechnology,
  DetectionEvidence,
  LanguageVersion,
  ProjectPackageProfile,
  ProjectProfile,
  ProjectProfileServiceOptions,
  TechnologyCategory,
} from './types.js';

export const DEFAULT_MAX_MANIFEST_BYTES = 256 * 1024;
export const DEFAULT_MAX_PACKAGES = 50;
export const DEFAULT_MAX_SAMPLE_FILES_PER_PACKAGE = 400;
export const DEFAULT_MAX_ENTRIES_PER_DIRECTORY = 1000;
export const DEFAULT_MAX_DIRECTORIES_PER_PACKAGE = 200;
export const DEFAULT_MAX_CACHE_ENTRIES = 20;
/** Workspace glob expansion cap per path segment (existing bound). */
const MAX_EXPANSION_DIRS = 200;
const MAX_SAMPLE_DEPTH = 3;
const MAX_EVIDENCE_PER_TECH = 5;

const IGNORED_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  'bundle',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.astro',
  '.turbo',
  '.venv',
  'venv',
  '__pycache__',
  'vendor',
  'target',
  '.m31a',
]);

const PACKAGE_MANIFESTS = [
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'Pipfile',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'pubspec.yaml',
];

const LOCKFILES: ReadonlyArray<readonly [string, string]> = [
  ['package-lock.json', 'npm'],
  ['yarn.lock', 'yarn'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['poetry.lock', 'poetry'],
  ['uv.lock', 'uv'],
  ['Pipfile.lock', 'pipenv'],
  ['Cargo.lock', 'cargo'],
  ['go.sum', 'go-modules'],
];

const EXTENSION_LANGUAGES: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.mts': 'TypeScript',
  '.cts': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.py': 'Python',
  '.go': 'Go',
  '.rs': 'Rust',
  '.java': 'Java',
  '.rb': 'Ruby',
  '.php': 'PHP',
  '.swift': 'Swift',
  '.kt': 'Kotlin',
  '.kts': 'Kotlin',
  '.dart': 'Dart',
  '.vue': 'Vue',
  '.svelte': 'Svelte',
};

interface NodeDepRule {
  dep: string;
  id: string;
  name: string;
  category: TechnologyCategory;
}

const NODE_DEP_RULES: NodeDepRule[] = [
  { dep: 'next', id: 'next', name: 'Next.js', category: 'framework' },
  { dep: 'react', id: 'react', name: 'React', category: 'framework' },
  { dep: 'vue', id: 'vue', name: 'Vue', category: 'framework' },
  { dep: 'nuxt', id: 'nuxt', name: 'Nuxt', category: 'framework' },
  { dep: '@nuxt/kit', id: 'nuxt', name: 'Nuxt', category: 'framework' },
  { dep: 'svelte', id: 'svelte', name: 'Svelte', category: 'framework' },
  {
    dep: '@sveltejs/kit',
    id: 'sveltekit',
    name: 'SvelteKit',
    category: 'framework',
  },
  {
    dep: '@angular/core',
    id: 'angular',
    name: 'Angular',
    category: 'framework',
  },
  { dep: 'astro', id: 'astro', name: 'Astro', category: 'framework' },
  {
    dep: '@remix-run/react',
    id: 'remix',
    name: 'Remix',
    category: 'framework',
  },
  {
    dep: 'react-router',
    id: 'react-router',
    name: 'React Router',
    category: 'framework',
  },
  { dep: 'express', id: 'express', name: 'Express', category: 'backend' },
  { dep: 'fastify', id: 'fastify', name: 'Fastify', category: 'backend' },
  { dep: '@nestjs/core', id: 'nestjs', name: 'NestJS', category: 'backend' },
  { dep: 'hono', id: 'hono', name: 'Hono', category: 'backend' },
  { dep: 'vite', id: 'vite', name: 'Vite', category: 'build' },
  {
    dep: 'tailwindcss',
    id: 'tailwindcss',
    name: 'Tailwind CSS',
    category: 'styling',
  },
  { dep: 'sass', id: 'sass', name: 'Sass', category: 'styling' },
  { dep: '@mui/material', id: 'mui', name: 'Material UI', category: 'ui' },
  { dep: 'antd', id: 'antd', name: 'Ant Design', category: 'ui' },
  { dep: 'vitest', id: 'vitest', name: 'Vitest', category: 'test' },
  { dep: 'jest', id: 'jest', name: 'Jest', category: 'test' },
  { dep: 'cypress', id: 'cypress', name: 'Cypress', category: 'test' },
  {
    dep: '@playwright/test',
    id: 'playwright',
    name: 'Playwright',
    category: 'test',
  },
  {
    dep: 'playwright',
    id: 'playwright',
    name: 'Playwright',
    category: 'test',
  },
  {
    dep: '@testing-library/react',
    id: 'testing-library',
    name: 'Testing Library',
    category: 'test',
  },
  {
    dep: '@testing-library/vue',
    id: 'testing-library',
    name: 'Testing Library',
    category: 'test',
  },
  {
    dep: '@testing-library/svelte',
    id: 'testing-library',
    name: 'Testing Library',
    category: 'test',
  },
  { dep: 'pg', id: 'postgresql', name: 'PostgreSQL', category: 'database' },
  {
    dep: '@prisma/client',
    id: 'prisma',
    name: 'Prisma',
    category: 'database',
  },
  {
    dep: 'mongoose',
    id: 'mongodb',
    name: 'MongoDB (Mongoose)',
    category: 'database',
  },
  { dep: 'mongodb', id: 'mongodb', name: 'MongoDB', category: 'database' },
  { dep: 'mysql2', id: 'mysql', name: 'MySQL', category: 'database' },
  { dep: 'redis', id: 'redis', name: 'Redis', category: 'database' },
  {
    dep: 'better-sqlite3',
    id: 'sqlite',
    name: 'SQLite',
    category: 'database',
  },
  {
    dep: 'react-native',
    id: 'react-native',
    name: 'React Native',
    category: 'mobile',
  },
  { dep: 'expo', id: 'expo', name: 'Expo', category: 'mobile' },
  {
    dep: '@capacitor/core',
    id: 'capacitor',
    name: 'Capacitor',
    category: 'mobile',
  },
  { dep: 'electron', id: 'electron', name: 'Electron', category: 'framework' },
  {
    dep: '@tauri-apps/api',
    id: 'tauri',
    name: 'Tauri',
    category: 'framework',
  },
  {
    dep: 'styled-components',
    id: 'styled-components',
    name: 'styled-components',
    category: 'styling',
  },
  {
    dep: '@emotion/react',
    id: 'emotion',
    name: 'Emotion',
    category: 'styling',
  },
  {
    dep: '@chakra-ui/react',
    id: 'chakra',
    name: 'Chakra UI',
    category: 'ui',
  },
  { dep: 'detox', id: 'detox', name: 'Detox', category: 'test' },
];

/** Config filenames that corroborate a technology, keyed by tech id. */
const CONFIG_SIGNALS: Record<string, string[]> = {
  next: [
    'next.config.js',
    'next.config.mjs',
    'next.config.ts',
    'next.config.cjs',
  ],
  nuxt: ['nuxt.config.js', 'nuxt.config.ts', 'nuxt.config.mjs'],
  sveltekit: ['svelte.config.js', 'svelte.config.ts', 'svelte.config.mjs'],
  angular: ['angular.json'],
  astro: ['astro.config.js', 'astro.config.mjs', 'astro.config.ts'],
  vite: ['vite.config.js', 'vite.config.ts', 'vite.config.mjs'],
  tailwindcss: [
    'tailwind.config.js',
    'tailwind.config.ts',
    'tailwind.config.mjs',
    'tailwind.config.cjs',
  ],
  vitest: ['vitest.config.ts', 'vitest.config.js', 'vitest.config.mts'],
  jest: [
    'jest.config.js',
    'jest.config.ts',
    'jest.config.cjs',
    'jest.config.mjs',
  ],
  playwright: ['playwright.config.ts', 'playwright.config.js'],
  cypress: ['cypress.config.ts', 'cypress.config.js'],
  expo: ['app.json', 'app.config.js', 'app.config.ts'],
  tauri: ['src-tauri/tauri.conf.json'],
};

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStringValue(value: unknown): value is string {
  return typeof value === 'string';
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isStringValue) : [];
}

function cleanVersion(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith('workspace:') ||
    trimmed.startsWith('catalog:') ||
    trimmed.startsWith('file:') ||
    trimmed.startsWith('link:') ||
    trimmed.includes('://')
  ) {
    return undefined;
  }
  const first = trimmed
    .split('||')[0]
    .trim()
    .replace(/^[^\d]*/, '');
  const match = first.match(/^(\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : trimmed.slice(0, 32);
}

/** Strict version extraction for language-version evidence: only concrete
 * `X.Y[.Z]` values count; ranges collapse to their first concrete version
 * and non-numeric values yield undefined. */
function semverishVersion(raw: unknown): string | undefined {
  const cleaned = cleanVersion(raw);
  return cleaned && /^\d+\.\d+/.test(cleaned) ? cleaned : undefined;
}

interface CacheEntry {
  profile: ProjectProfile;
  signatures: Map<string, string>;
}

export class ProjectProfileService {
  private readonly maxManifestBytes: number;
  private readonly maxPackages: number;
  private readonly maxSampleFiles: number;
  private readonly maxEntriesPerDirectory: number;
  private readonly maxDirectoriesPerPackage: number;
  private readonly maxCacheEntries: number;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: ProjectProfileServiceOptions = {}) {
    this.maxManifestBytes =
      options.maxManifestBytes ?? DEFAULT_MAX_MANIFEST_BYTES;
    this.maxPackages = options.maxPackages ?? DEFAULT_MAX_PACKAGES;
    this.maxSampleFiles =
      options.maxSampleFilesPerPackage ?? DEFAULT_MAX_SAMPLE_FILES_PER_PACKAGE;
    this.maxEntriesPerDirectory =
      options.maxEntriesPerDirectory ?? DEFAULT_MAX_ENTRIES_PER_DIRECTORY;
    this.maxDirectoriesPerPackage =
      options.maxDirectoriesPerPackage ?? DEFAULT_MAX_DIRECTORIES_PER_PACKAGE;
    this.maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  }

  invalidate(root?: string): void {
    if (root) {
      this.cache.delete(path.resolve(root));
    } else {
      this.cache.clear();
    }
  }

  getProfile(root: string): ProjectProfile {
    const resolvedRoot = path.resolve(root);
    const cached = this.cache.get(resolvedRoot);
    if (cached && this.signaturesUnchanged(resolvedRoot, cached.signatures)) {
      return cached.profile;
    }
    const { profile, signatures } = this.detect(canonicalRoot(resolvedRoot));
    this.cache.set(resolvedRoot, { profile, signatures });
    // Bound cache growth across workspace roots (oldest first).
    while (this.cache.size > this.maxCacheEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    return profile;
  }

  private signaturesUnchanged(
    root: string,
    signatures: Map<string, string>,
  ): boolean {
    for (const [rel, signature] of signatures) {
      if (this.statSignature(path.join(root, rel)) !== signature) {
        return false;
      }
    }
    return true;
  }

  private statSignature(absPath: string): string {
    try {
      const stat = fs.lstatSync(absPath);
      if (stat.isSymbolicLink()) return 'symlink';
      return `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return 'missing';
    }
  }

  private detect(root: string): {
    profile: ProjectProfile;
    signatures: Map<string, string>;
  } {
    const signatures = new Map<string, string>();
    const record = (absPath: string): void => {
      const rel = toPosix(path.relative(root, absPath));
      if (!signatures.has(rel)) {
        signatures.set(rel, this.statSignature(absPath));
      }
    };
    const ctx: ScanContext = {
      root,
      record,
      maxManifestBytes: this.maxManifestBytes,
      maxEntriesPerDirectory: this.maxEntriesPerDirectory,
      truncated: false,
    };

    const ambiguities: string[] = [];
    const packageDirs = this.discoverPackageDirs(root, ctx);
    const packages = packageDirs.map((dir) =>
      this.analyzePackage(dir, ctx, ambiguities),
    );

    const aggregated = new Map<string, DetectedTechnology>();
    for (const pkg of packages) {
      for (const tech of pkg.technologies) {
        const existing = aggregated.get(tech.id);
        if (!existing) {
          aggregated.set(tech.id, {
            ...tech,
            evidence: [...tech.evidence],
          });
        } else {
          // Per-package sources are path-prefixed, so cross-package
          // evidence cannot duplicate; just cap the merged list.
          for (const ev of tech.evidence) {
            if (existing.evidence.length < MAX_EVIDENCE_PER_TECH) {
              existing.evidence.push(ev);
            }
          }
          existing.version ??= tech.version;
        }
      }
    }

    const isMonorepo =
      packages.length > 1 ||
      Boolean(
        (() => {
          const rootPkg = readJsonSafe(
            path.join(root, 'package.json'),
            this.maxManifestBytes,
            ctx,
          );
          return rootPkg && 'workspaces' in rootPkg;
        })(),
      );

    const hasMobileTech = [...aggregated.values()].some(
      (t) => t.category === 'mobile',
    );
    const hasDesktopTech = [...aggregated.keys()].some(
      (id) => id === 'electron' || id === 'tauri',
    );
    const rootPackage = packages[0];
    const profile: ProjectProfile = {
      root,
      projectType: isMonorepo
        ? 'monorepo'
        : hasMobileTech
          ? 'mobile-application'
          : hasDesktopTech
            ? 'desktop-application'
            : rootPackage?.isCli
              ? 'cli-application'
              : rootPackage?.isLibrary
                ? 'library'
                : rootPackage?.technologies.some(
                      (t) => t.category === 'framework',
                    )
                  ? 'web-application'
                  : rootPackage?.technologies.some(
                        (t) => t.category === 'backend',
                      )
                    ? 'api-application'
                    : packages.length > 0
                      ? 'application'
                      : 'unknown',
      isMonorepo,
      packages,
      technologies: [...aggregated.values()].sort(
        (a, b) =>
          a.category.localeCompare(b.category) || a.id.localeCompare(b.id),
      ),
      packageManagers: [
        ...new Set(packages.flatMap((p) => p.packageManagers)),
      ].sort(),
      ambiguities: [...new Set(ambiguities)].sort(),
      truncated: ctx.truncated,
      observedAt: new Date().toISOString(),
    };
    return { profile, signatures };
  }

  private discoverPackageDirs(root: string, ctx: ScanContext): string[] {
    const dirs = new Set<string>();
    const hasManifest = (dir: string): boolean =>
      PACKAGE_MANIFESTS.some((m) => {
        const p = path.join(dir, m);
        ctx.record(p);
        return isFile(p);
      });

    ctx.record(root);
    if (hasManifest(root)) {
      dirs.add(root);
    }

    for (const pattern of this.workspacePatterns(root, ctx)) {
      for (const dir of expandPattern(root, pattern, ctx)) {
        if (dirs.size >= this.maxPackages) {
          ctx.truncated = true;
          break;
        }
        if (hasManifest(dir)) {
          dirs.add(dir);
        }
      }
    }

    if (dirs.size === 0) {
      // No root manifest and no workspace declaration: probe the two
      // conventional locations, one level deep only.
      for (const base of ['apps', 'packages']) {
        const baseAbs = path.join(root, base);
        ctx.record(baseAbs);
        for (const dir of listSubdirs(baseAbs, ctx)) {
          if (hasManifest(dir)) dirs.add(dir);
        }
      }
    }

    // Root package first (when present), remaining packages by path.
    // Partition explicitly rather than encoding this in a comparator,
    // whose argument order is engine-defined.
    const labelled = [...dirs].map((dir) => ({
      dir,
      label: dir === root ? '.' : toPosix(path.relative(root, dir)),
    }));
    const sorted = [
      ...labelled.filter((l) => l.label === '.'),
      ...labelled
        .filter((l) => l.label !== '.')
        .sort((a, b) => a.label.localeCompare(b.label)),
    ].map((l) => l.dir);
    if (sorted.length > this.maxPackages) {
      ctx.truncated = true;
      return sorted.slice(0, this.maxPackages);
    }
    return sorted;
  }

  private workspacePatterns(root: string, ctx: ScanContext): string[] {
    const patterns: string[] = [];
    const rootPkgPath = path.join(root, 'package.json');
    ctx.record(rootPkgPath);
    const rootPkg = readJsonSafe(rootPkgPath, this.maxManifestBytes, ctx);
    const workspaces = rootPkg?.['workspaces'];
    if (Array.isArray(workspaces)) {
      patterns.push(...stringList(workspaces));
    } else if (isRecordValue(workspaces)) {
      patterns.push(...stringList(workspaces['packages']));
    }

    const pnpmPath = path.join(root, 'pnpm-workspace.yaml');
    ctx.record(pnpmPath);
    if (isFile(pnpmPath)) {
      const text = readTextBounded(pnpmPath, this.maxManifestBytes, ctx);
      if (text) {
        try {
          const parsed: unknown = loadYaml(text);
          if (isRecordValue(parsed)) {
            patterns.push(...stringList(parsed['packages']));
          }
        } catch {
          // Fall through to line-based parsing below.
        }
        if (patterns.length === 0) {
          for (const line of text.split(/\r?\n/)) {
            const m = line.match(/^\s*-\s*['"]?([^'"\n]+?)['"]?\s*$/);
            if (m) patterns.push(m[1]);
          }
        }
      }
    }
    return patterns;
  }

  private analyzePackage(
    absDir: string,
    ctx: ScanContext,
    ambiguities: string[],
  ): ProjectPackageProfile {
    const relDir = toPosix(path.relative(ctx.root, absDir)) || '.';
    const technologies = new Map<string, DetectedTechnology>();
    const languages = new Set<string>();
    const addTech = (
      id: string,
      name: string,
      category: TechnologyCategory,
      version: string | undefined,
      source: string,
      detail: string,
    ): void => {
      const existing = technologies.get(id);
      const evidence: DetectionEvidence = { source, detail };
      if (!existing) {
        technologies.set(id, {
          id,
          name,
          category,
          version,
          evidence: [evidence],
        });
      } else {
        existing.version ??= version;
        if (
          existing.evidence.length < MAX_EVIDENCE_PER_TECH &&
          !existing.evidence.some(
            (e) => e.source === evidence.source && e.detail === evidence.detail,
          )
        ) {
          existing.evidence.push(evidence);
        }
      }
    };
    const relSource = (file: string): string =>
      relDir === '.' ? file : `${relDir}/${file}`;

    let name: string | undefined;
    let declaredPackageManager: string | undefined;
    const languageVersions: LanguageVersion[] = [];

    // --- Node ---
    const pkgPath = path.join(absDir, 'package.json');
    ctx.record(pkgPath);
    const pkg = readJsonSafe(pkgPath, this.maxManifestBytes, ctx);
    if (pkg) {
      languages.add('JavaScript');
      if (isStringValue(pkg['name'])) {
        name = pkg['name'].slice(0, 128);
      }
      const deps = new Map<string, unknown>();
      for (const field of [
        'dependencies',
        'devDependencies',
        'peerDependencies',
      ]) {
        const section = pkg[field];
        if (isRecordValue(section)) {
          for (const [k, v] of Object.entries(section)) {
            if (!deps.has(k)) deps.set(k, v);
          }
        }
      }
      if (isStringValue(pkg['packageManager'])) {
        const pm = pkg['packageManager'].split('@')[0];
        if (/^[a-z]+$/.test(pm)) {
          declaredPackageManager = pm;
        }
      }
      // Node runtime version evidence: engines.node preferred, .nvmrc next.
      const engines = pkg['engines'];
      let nodeVersion = isRecordValue(engines)
        ? semverishVersion(engines['node'])
        : undefined;
      if (!nodeVersion) {
        const nvmrcPath = path.join(absDir, '.nvmrc');
        ctx.record(nvmrcPath);
        if (isFile(nvmrcPath)) {
          const nvmrcText = readTextBounded(
            nvmrcPath,
            this.maxManifestBytes,
            ctx,
          );
          nodeVersion = semverishVersion(nvmrcText?.split(/\r?\n/)[0]);
        }
      }
      if (nodeVersion) {
        languageVersions.push({ language: 'Node.js', version: nodeVersion });
      }
      for (const rule of NODE_DEP_RULES) {
        if (!deps.has(rule.dep)) continue;
        const version = cleanVersion(deps.get(rule.dep));
        addTech(
          rule.id,
          rule.name,
          rule.category,
          version,
          relSource('package.json'),
          `dependency "${rule.dep}"${version ? ` (${String(deps.get(rule.dep)).slice(0, 32)})` : ''}`,
        );
      }
      // Scoped family rules: any @radix-ui/* dep.
      for (const dep of deps.keys()) {
        if (dep.startsWith('@radix-ui/')) {
          addTech(
            'radix',
            'Radix UI',
            'ui',
            cleanVersion(deps.get(dep)),
            relSource('package.json'),
            `dependency "${dep}"`,
          );
        }
        if (dep.startsWith('@testing-library/')) {
          addTech(
            'testing-library',
            'Testing Library',
            'test',
            cleanVersion(deps.get(dep)),
            relSource('package.json'),
            `dependency "${dep}"`,
          );
        }
      }
      // Config corroboration.
      for (const [techId, files] of Object.entries(CONFIG_SIGNALS)) {
        for (const file of files) {
          const p = path.join(absDir, file);
          ctx.record(p);
          if (isFile(p)) {
            const rule = NODE_DEP_RULES.find((r) => r.id === techId);
            if (rule) {
              addTech(
                techId,
                rule.name,
                rule.category,
                undefined,
                relSource(file),
                `config ${file}`,
              );
            }
            break;
          }
        }
      }
      // Next.js router evidence (only meaningful with the dep present).
      if (deps.has('next')) {
        const routers: string[] = [];
        for (const [label, dir] of [
          ['app-router', 'app'],
          ['app-router', 'src/app'],
          ['pages-router', 'pages'],
          ['pages-router', 'src/pages'],
        ] as const) {
          const p = path.join(absDir, dir);
          ctx.record(p);
          if (isDir(p)) routers.push(`${label}:${dir}`);
        }
        const kinds = [...new Set(routers.map((r) => r.split(':')[0]))];
        if (kinds.length > 1) {
          ambiguities.push(
            `Next.js in ${relDir} has both app/ and pages/ router directories`,
          );
          addTech(
            'next',
            'Next.js',
            'framework',
            undefined,
            relSource('src/app'),
            `router directories: ${routers.join(', ')} (ambiguous)`,
          );
        } else if (routers[0]) {
          addTech(
            'next',
            'Next.js',
            'framework',
            undefined,
            relSource(routers[0].split(':')[1]),
            `router directory ${routers[0].split(':')[1]} (${kinds[0]})`,
          );
        }
      }
      if (
        deps.has('vite') &&
        !NODE_DEP_RULES.some(
          (r) =>
            r.id !== 'vite' && deps.has(r.dep) && r.category === 'framework',
        )
      ) {
        ambiguities.push(
          `Vite detected in ${relDir} without a framework dependency; treating it as a build tool only`,
        );
      }
    }

    // --- Python ---
    const pyManifests = ['pyproject.toml', 'requirements.txt', 'Pipfile'];
    let pyText = '';
    for (const m of pyManifests) {
      const p = path.join(absDir, m);
      ctx.record(p);
      if (isFile(p)) {
        languages.add('Python');
        pyText += `\n${readTextBounded(p, this.maxManifestBytes, ctx) ?? ''}`;
      }
    }
    if (pyText) {
      const pyRules: Array<readonly [string, string, TechnologyCategory]> = [
        ['django', 'Django', 'backend'],
        ['fastapi', 'FastAPI', 'backend'],
        ['flask', 'Flask', 'backend'],
        ['sqlalchemy', 'SQLAlchemy', 'database'],
        ['pytest', 'pytest', 'test'],
      ];
      for (const [id, nm, cat] of pyRules) {
        const depLine = pyText.match(new RegExp(`\\b${id}\\b[^\\n]*`, 'i'));
        if (depLine) {
          const version = depLine[0].match(/(\d+\.\d+(?:\.\d+)?)/)?.[1];
          addTech(
            id,
            nm,
            cat,
            version,
            relSource('pyproject.toml'),
            `dependency "${id}" declared`,
          );
          languages.add('Python');
        }
      }
      const requiresPython = pyText.match(
        /requires-python\s*=\s*"([^"]+)"/,
      )?.[1];
      const pythonVersion = semverishVersion(requiresPython);
      if (pythonVersion) {
        languageVersions.push({ language: 'Python', version: pythonVersion });
      }
    }

    // --- Rust ---
    const cargoPath = path.join(absDir, 'Cargo.toml');
    ctx.record(cargoPath);
    if (isFile(cargoPath)) {
      languages.add('Rust');
      const text = readTextBounded(cargoPath, this.maxManifestBytes, ctx) ?? '';
      for (const [dep, id, nm] of [
        ['actix-web', 'actix-web', 'Actix Web'],
        ['axum', 'axum', 'Axum'],
        ['rocket', 'rocket', 'Rocket'],
      ] as const) {
        const depMatch = text.match(new RegExp(`^\\s*${dep}\\s*=[^\\n]*`, 'm'));
        if (depMatch) {
          const version = depMatch[0].match(/"(\d+\.\d+(?:\.\d+)?)"/)?.[1];
          addTech(
            id,
            nm,
            'backend',
            version,
            relSource('Cargo.toml'),
            `dependency "${dep}"`,
          );
        }
      }
      const rustVersion = semverishVersion(
        text.match(/^\s*rust-version\s*=\s*"([^"]+)"/m)?.[1],
      );
      if (rustVersion) {
        languageVersions.push({ language: 'Rust', version: rustVersion });
      }
    }

    // --- Go ---
    const goModPath = path.join(absDir, 'go.mod');
    ctx.record(goModPath);
    if (isFile(goModPath)) {
      languages.add('Go');
      const text = readTextBounded(goModPath, this.maxManifestBytes, ctx) ?? '';
      for (const [needle, id, nm] of [
        ['github.com/gin-gonic/gin', 'gin', 'Gin'],
        ['github.com/labstack/echo', 'echo', 'Echo'],
        ['github.com/go-chi/chi', 'chi', 'Chi'],
      ] as const) {
        const idx = text.indexOf(needle);
        if (idx >= 0) {
          const rest = text.slice(idx + needle.length);
          const token = rest.match(/^\s+(\S+)/)?.[1];
          const version = token?.match(/^v(\d+\.\d+(?:\.\d+)?)/)?.[1];
          addTech(
            id,
            nm,
            'backend',
            version,
            relSource('go.mod'),
            `require ${needle}`,
          );
        }
      }
      const goVersion = text.match(/^\s*go\s+(\d+\.\d+(?:\.\d+)?)/m)?.[1];
      if (goVersion) {
        languageVersions.push({ language: 'Go', version: goVersion });
      }
    }

    // --- Java ---
    for (const m of ['pom.xml', 'build.gradle', 'build.gradle.kts']) {
      const p = path.join(absDir, m);
      ctx.record(p);
      if (isFile(p)) {
        languages.add('Java');
        const text = readTextBounded(p, this.maxManifestBytes, ctx) ?? '';
        if (
          text.includes('spring-boot') ||
          text.includes('org.springframework.boot')
        ) {
          addTech(
            'spring-boot',
            'Spring Boot',
            'backend',
            undefined,
            relSource(m),
            'Spring Boot declared',
          );
        }
      }
    }

    // --- Dart / Flutter ---
    const pubspecPath = path.join(absDir, 'pubspec.yaml');
    ctx.record(pubspecPath);
    if (isFile(pubspecPath)) {
      languages.add('Dart');
      const text =
        readTextBounded(pubspecPath, this.maxManifestBytes, ctx) ?? '';
      if (/^\s*flutter\s*:/m.test(text)) {
        addTech(
          'flutter',
          'Flutter',
          'framework',
          undefined,
          relSource('pubspec.yaml'),
          'flutter dependency declared',
        );
      }
    }

    // --- shadcn/ui (components.json, not a dependency) ---
    const componentsPath = path.join(absDir, 'components.json');
    ctx.record(componentsPath);
    if (isFile(componentsPath)) {
      addTech(
        'shadcn',
        'shadcn/ui',
        'ui',
        undefined,
        relSource('components.json'),
        'components.json present',
      );
    }

    // --- Root-level devops signals ---
    if (relDir === '.') {
      for (const f of [
        'Dockerfile',
        'docker-compose.yml',
        'docker-compose.yaml',
      ]) {
        const p = path.join(absDir, f);
        ctx.record(p);
        if (isFile(p)) {
          addTech('docker', 'Docker', 'devops', undefined, f, `${f} present`);
          break;
        }
      }
      const wfDir = path.join(absDir, '.github', 'workflows');
      ctx.record(wfDir);
      if (isDir(wfDir)) {
        addTech(
          'github-actions',
          'GitHub Actions',
          'devops',
          undefined,
          '.github/workflows',
          'workflows directory present',
        );
      }
      for (const [file, id, nm] of [
        ['turbo.json', 'turborepo', 'Turborepo'],
        ['nx.json', 'nx', 'Nx'],
      ] as const) {
        const p = path.join(absDir, file);
        ctx.record(p);
        if (isFile(p)) {
          addTech(id, nm, 'build', undefined, file, `${file} present`);
        }
      }
    }

    // --- Sampled source signals (bounded, symlink-free) ---
    const sampled = this.samplePackageFiles(absDir, ctx);
    for (const lang of sampled.languages) languages.add(lang);
    if (sampled.hasCssModules) {
      addTech(
        'css-modules',
        'CSS Modules',
        'styling',
        undefined,
        relSource('*.module.css'),
        'CSS module files present',
      );
    }

    // Multiple same-package backend frameworks are genuinely ambiguous.
    const backends = [...technologies.values()]
      .filter((t) => t.category === 'backend')
      .map((t) => t.id)
      .sort();
    if (backends.length > 1) {
      ambiguities.push(
        `Package ${relDir} declares multiple backend frameworks: ${backends.join(', ')}`,
      );
    }

    // --- Package managers (lockfiles, then package.json field) ---
    const packageManagers = new Set<string>();
    for (const [file, pm] of LOCKFILES) {
      const p = path.join(absDir, file);
      ctx.record(p);
      if (isFile(p)) packageManagers.add(pm);
    }
    if (declaredPackageManager) {
      packageManagers.add(declaredPackageManager);
    }

    const declaredEntryPoint = Boolean(
      pkg &&
        ('main' in pkg ||
          'module' in pkg ||
          'exports' in pkg ||
          'types' in pkg),
    );
    const hasOwnFrameworkOrBackend = [...technologies.values()].some(
      (t) =>
        t.category === 'framework' ||
        t.category === 'backend' ||
        t.category === 'mobile',
    );
    const declaredBin = Boolean(pkg && 'bin' in pkg);

    return {
      relativePath: relDir,
      name,
      languages: [...languages].sort(),
      technologies: [...technologies.values()].sort(
        (a, b) =>
          a.category.localeCompare(b.category) || a.id.localeCompare(b.id),
      ),
      packageManagers: [...packageManagers].sort(),
      isLibrary: declaredEntryPoint && !hasOwnFrameworkOrBackend,
      isCli: declaredBin && !hasOwnFrameworkOrBackend,
      languageVersions:
        languageVersions.length > 0
          ? [...languageVersions].sort((a, b) =>
              a.language.localeCompare(b.language),
            )
          : undefined,
    };
  }

  private samplePackageFiles(
    absDir: string,
    ctx: ScanContext,
  ): { languages: Set<string>; hasCssModules: boolean } {
    const languages = new Set<string>();
    let hasCssModules = false;
    let seen = 0;
    const stack: Array<{ dir: string; depth: number }> = [
      { dir: absDir, depth: 0 },
    ];
    let dirsVisited = 0;
    while (stack.length > 0) {
      const { dir, depth } = stack.pop()!;
      dirsVisited++;
      if (dirsVisited > this.maxDirectoriesPerPackage) {
        ctx.truncated = true;
        return { languages, hasCssModules };
      }
      // Record every visited directory so entry additions/removals/renames
      // in sampled source trees invalidate the cached profile.
      ctx.record(dir);
      const entries = readEntriesBounded(
        dir,
        ctx.maxEntriesPerDirectory,
        () => {
          ctx.truncated = true;
        },
      );
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (seen >= this.maxSampleFiles) {
          ctx.truncated = true;
          return { languages, hasCssModules };
        }
        if (entry.isSymbolicLink()) continue;
        const name = entry.name;
        if (name.startsWith('.env')) continue;
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(name) || depth >= MAX_SAMPLE_DEPTH) continue;
          const full = path.join(dir, name);
          if (hasBlockedPathSegment(toPosix(path.relative(ctx.root, full))))
            continue;
          stack.push({ dir: full, depth: depth + 1 });
        } else if (entry.isFile()) {
          seen++;
          if (name.endsWith('.module.css')) hasCssModules = true;
          const lang = EXTENSION_LANGUAGES[path.extname(name).toLowerCase()];
          if (lang) languages.add(lang);
        }
      }
    }
    return { languages, hasCssModules };
  }
}

interface ScanContext {
  root: string;
  record: (absPath: string) => void;
  maxManifestBytes: number;
  maxEntriesPerDirectory: number;
  truncated: boolean;
}

/** Canonical workspace root (symlinks resolved) used for all containment. */
function canonicalRoot(root: string): string {
  try {
    return fs.realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

/**
 * Proper relative-path containment check: candidate must be the root itself
 * or strictly beneath it. Never a naive string-prefix comparison.
 */
function isPathWithin(rootReal: string, candidate: string): boolean {
  const rel = path.relative(rootReal, candidate);
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

/**
 * True when any path component from the canonical root down to candidate
 * (inclusive) is a symbolic link. Such candidates are never followed.
 */
function hasSymlinkComponent(rootReal: string, candidate: string): boolean {
  const rel = path.relative(rootReal, candidate);
  // The canonical root itself is never a symlink: canonicalRoot()
  // realpath-resolves existing roots and nonexistent fallbacks have no
  // symlink to follow.
  if (rel === '') return false;
  let current = rootReal;
  for (const segment of rel.split(path.sep)) {
    current = path.join(current, segment);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Split a workspace pattern into segments, rejecting absolute, drive-
 * qualified, UNC, and NUL-containing patterns outright. `..` segments are
 * preserved here and rejected later by the containment check, so traversal
 * attempts are verified against the canonical root rather than trusted joins.
 * Returns null for patterns that must never be expanded.
 */
function patternSegments(pattern: string): string[] | null {
  if (pattern.includes('\0')) return null;
  if (/^[a-zA-Z]:/.test(pattern)) return null;
  if (pattern.startsWith('/') || pattern.startsWith('\\')) return null;
  return pattern.split(/[/\\]+/).filter((s) => s.length > 0);
}

/**
 * Read at most `maxEntries` directory entries incrementally via an open
 * directory handle, flagging truncation instead of materializing an
 * unbounded listing. Entries within the bound are returned in directory
 * order; callers sort the bounded result when determinism matters.
 */
function readEntriesBounded(
  dir: string,
  maxEntries: number,
  onTruncate: () => void,
): fs.Dirent[] {
  let handle: fs.Dir;
  try {
    handle = fs.opendirSync(dir);
  } catch {
    return [];
  }
  const entries: fs.Dirent[] = [];
  try {
    let entry: fs.Dirent | null;
    while ((entry = handle.readSync()) !== null) {
      if (entries.length >= maxEntries) {
        onTruncate();
        break;
      }
      entries.push(entry);
    }
  } catch {
    // Stop at the entries collected so far; detection stays partial-safe.
  } finally {
    handle.closeSync();
  }
  return entries;
}

function isFile(p: string): boolean {
  try {
    const stat = fs.lstatSync(p);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function isDir(p: string): boolean {
  try {
    const stat = fs.lstatSync(p);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function readTextBounded(
  p: string,
  maxBytes: number,
  ctx?: ScanContext,
): string | null {
  try {
    if (!isFile(p)) return null;
    const stat = fs.lstatSync(p);
    if (stat.size > maxBytes) {
      if (ctx) ctx.truncated = true;
      return null;
    }
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function readJsonSafe(
  p: string,
  maxBytes: number,
  ctx?: ScanContext,
): Record<string, unknown> | null {
  const text = readTextBounded(p, maxBytes, ctx);
  if (!text) return null;
  try {
    const result = z
      .record(z.string(), z.unknown())
      .safeParse(JSON.parse(text) as unknown);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function listSubdirs(
  absDir: string,
  ctx: ScanContext,
  maxEntries: number = ctx.maxEntriesPerDirectory,
): string[] {
  const entries = readEntriesBounded(absDir, maxEntries, () => {
    ctx.truncated = true;
  });
  ctx.record(absDir);
  return entries
    .filter(
      (e) =>
        e.isDirectory() &&
        !e.isSymbolicLink() &&
        !IGNORED_DIRS.has(e.name) &&
        !e.name.startsWith('.'),
    )
    .map((e) => path.join(absDir, e.name))
    .sort();
}

/**
 * Expand a simple workspace glob (`apps/*`, `packages/**`, literal) under
 * the canonical root. Every candidate is containment-checked with a proper
 * relative-path test and rejected when any component is a symlink, so a
 * malicious workspace declaration can never steer detection outside the
 * opened workspace. Wildcard levels are additionally bounded.
 */
function expandPattern(
  root: string,
  pattern: string,
  ctx: ScanContext,
): string[] {
  const segments = patternSegments(pattern);
  if (!segments || segments.length === 0) return [];
  let current: string[] = [root];
  for (const segment of segments) {
    const next: string[] = [];
    for (const dir of current) {
      if (segment === '*' || segment === '**') {
        next.push(...listSubdirs(dir, ctx, MAX_EXPANSION_DIRS + 1));
      } else {
        const abs = path.join(dir, segment);
        if (!isPathWithin(root, abs)) continue;
        if (hasSymlinkComponent(root, abs)) continue;
        ctx.record(abs);
        if (isDir(abs)) next.push(abs);
      }
      if (next.length > MAX_EXPANSION_DIRS) {
        ctx.truncated = true;
        return next.slice(0, MAX_EXPANSION_DIRS);
      }
    }
    current = next;
    if (current.length === 0) break;
  }
  return current;
}

/** Technology ids present anywhere in the profile (matcher input). */
export function profileTechnologyIds(profile: ProjectProfile): Set<string> {
  const ids = new Set<string>();
  for (const tech of profile.technologies) ids.add(tech.id);
  for (const lang of profile.packages.flatMap((p) => p.languages)) {
    ids.add(lang.toLowerCase());
  }
  for (const pm of profile.packageManagers) ids.add(pm);
  return ids;
}
