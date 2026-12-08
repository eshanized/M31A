/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import type { ImpactService } from '../impact/service.js';
import type { ImpactReport } from '../impact/types.js';
import { hasBlockedPathSegment } from '../utils/paths.js';
import type { DiscoveryDepth, SpaceDocumentType } from './types.js';

export interface DiscoveredPackageInfo {
  name: string;
  relativePath: string;
  version?: string;
  scripts: Record<string, string>;
  dependencies: string[];
  devDependencies: string[];
}

export interface ProjectDiscoveryReport {
  projectRoot: string;
  projectName: string;
  depth: DiscoveryDepth;
  projectType: string;
  languages: string[];
  frameworks: string[];
  manifests: string[];
  packages: DiscoveredPackageInfo[];
  existingDocs: string[];
  testSignals: {
    hasTests: boolean;
    testCommands: string[];
    testFileCountEstimate: number;
  };
  architectureSummary: {
    topLevelDirs: string[];
    moduleCount: number;
    indexedFileCount?: number;
    impactAvailable: boolean;
    impactNotes: string[];
  };
  applicableConditionalDocs: SpaceDocumentType[];
  openQuestions: string[];
  observedAt: string;
}

const KNOWN_MANIFESTS = [
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'requirements.txt',
  'Cargo.toml',
  'go.mod',
  'Makefile',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
];

const KNOWN_DOC_FILES = [
  'README.md',
  'M31A.md',
  'ROADMAP.md',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'ARCHITECTURE.md',
];

const PackageJsonSchema = z.object({
  name: z.string().optional(),
  version: z.string().optional(),
  scripts: z.record(z.string(), z.string()).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});
type ParsedPackageJson = z.infer<typeof PackageJsonSchema>;

function readPackageJsonSafe(filePath: string): ParsedPackageJson | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    const res = PackageJsonSchema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

function collectSampleFiles(
  rootDir: string,
  maxFiles: number,
): { files: string[]; testFileCount: number; extensions: Set<string> } {
  const files: string[] = [];
  const extensions = new Set<string>();
  let testFileCount = 0;

  const queue: string[] = [rootDir];
  while (queue.length > 0 && files.length < maxFiles) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      if (
        entry.name === '.git' ||
        entry.name === 'node_modules' ||
        entry.name === 'dist' ||
        entry.name === 'bundle' ||
        entry.name === '.m31a' ||
        entry.name === 'coverage'
      ) {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      if (hasBlockedPathSegment(relPath)) continue;

      if (entry.isDirectory()) {
        queue.push(fullPath);
      } else if (entry.isFile()) {
        files.push(relPath);
        const ext = path.extname(entry.name).toLowerCase();
        if (ext) extensions.add(ext);
        if (
          /\.(test|spec)\.[jt]sx?$/.test(entry.name) ||
          /^test_.*\.py$/.test(entry.name) ||
          /_test\.(py|go)$/.test(entry.name)
        ) {
          testFileCount++;
        }
      }
    }
  }

  return { files, testFileCount, extensions };
}

export class EngineeringDiscoveryService {
  constructor(
    readonly projectRoot: string,
    private readonly impactService?: ImpactService,
  ) {}

  async discover(
    depth: DiscoveryDepth = 'standard',
  ): Promise<ProjectDiscoveryReport> {
    const topEntries = fs.existsSync(this.projectRoot)
      ? fs.readdirSync(this.projectRoot, { withFileTypes: true })
      : [];

    const topLevelDirs = topEntries
      .filter(
        (e) =>
          e.isDirectory() &&
          !e.name.startsWith('.') &&
          e.name !== 'node_modules' &&
          e.name !== 'dist' &&
          e.name !== 'bundle',
      )
      .map((e) => e.name)
      .sort();

    const manifests = KNOWN_MANIFESTS.filter((m) =>
      fs.existsSync(path.join(this.projectRoot, m)),
    );
    const existingDocs = KNOWN_DOC_FILES.filter((d) =>
      fs.existsSync(path.join(this.projectRoot, d)),
    );
    if (fs.existsSync(path.join(this.projectRoot, 'docs'))) {
      existingDocs.push('docs/');
    }

    const packages: DiscoveredPackageInfo[] = [];
    const rootPkgPath = path.join(this.projectRoot, 'package.json');
    const rootPkg = readPackageJsonSafe(rootPkgPath);
    let projectName = path.basename(this.projectRoot);
    const testCommands: string[] = [];

    if (rootPkg) {
      if (rootPkg.name) {
        projectName = rootPkg.name;
      }
      const scripts = rootPkg.scripts ?? {};
      const deps = Object.keys(rootPkg.dependencies ?? {});
      const devDeps = Object.keys(rootPkg.devDependencies ?? {});
      packages.push({
        name: projectName,
        relativePath: 'package.json',
        version: rootPkg.version,
        scripts,
        dependencies: deps,
        devDependencies: devDeps,
      });
      for (const [scriptName] of Object.entries(scripts)) {
        if (
          scriptName === 'test' ||
          scriptName === 'test:ci' ||
          scriptName === 'typecheck' ||
          scriptName === 'lint'
        ) {
          testCommands.push(`npm run ${scriptName}`);
        }
      }
    }

    // Discover monorepo sub-packages under packages/
    const packagesDir = path.join(this.projectRoot, 'packages');
    if (fs.existsSync(packagesDir)) {
      const subDirs = fs.readdirSync(packagesDir, { withFileTypes: true });
      for (const sub of subDirs) {
        if (!sub.isDirectory()) continue;
        const subPkgPath = path.join(packagesDir, sub.name, 'package.json');
        const subPkg = readPackageJsonSafe(subPkgPath);
        if (!subPkg) continue;
        packages.push({
          name: subPkg.name ?? sub.name,
          relativePath: `packages/${sub.name}/package.json`,
          version: subPkg.version,
          scripts: subPkg.scripts ?? {},
          dependencies: Object.keys(subPkg.dependencies ?? {}),
          devDependencies: Object.keys(subPkg.devDependencies ?? {}),
        });
      }
    }

    const sampleLimit =
      depth === 'lightweight' ? 400 : depth === 'standard' ? 2000 : 8000;
    const sample = collectSampleFiles(this.projectRoot, sampleLimit);

    const languages = new Set<string>();
    const frameworks = new Set<string>();
    if (
      sample.extensions.has('.ts') ||
      sample.extensions.has('.tsx') ||
      manifests.includes('tsconfig.json')
    ) {
      languages.add('TypeScript');
    }
    if (sample.extensions.has('.js') || sample.extensions.has('.mjs')) {
      languages.add('JavaScript');
    }
    if (
      sample.extensions.has('.py') ||
      manifests.includes('pyproject.toml') ||
      manifests.includes('requirements.txt')
    ) {
      languages.add('Python');
    }
    if (sample.extensions.has('.go') || manifests.includes('go.mod')) {
      languages.add('Go');
    }
    if (sample.extensions.has('.rs') || manifests.includes('Cargo.toml')) {
      languages.add('Rust');
    }

    const allDeps = new Set(
      packages.flatMap((p) => [...p.dependencies, ...p.devDependencies]),
    );
    if (allDeps.has('react')) frameworks.add('React');
    if (allDeps.has('ink')) frameworks.add('Ink');
    if (allDeps.has('express')) frameworks.add('Express');
    if (allDeps.has('vitest')) frameworks.add('Vitest');
    if (allDeps.has('zod')) frameworks.add('Zod');
    if (allDeps.has('yargs')) frameworks.add('Yargs');

    let impactReport: ImpactReport | null = null;
    const impactNotes: string[] = [];
    if (this.impactService && depth !== 'lightweight') {
      try {
        await this.impactService.syncIndex();
        impactReport = await this.impactService.getStatus();
      } catch (error) {
        impactNotes.push(
          `Impact index unavailable during discovery: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } else if (depth === 'lightweight') {
      impactNotes.push('Skipped full Impact index sync for lightweight depth.');
    }

    const projectType =
      packages.length > 1
        ? 'TypeScript/Node.js Monorepo'
        : manifests.includes('package.json')
          ? 'Node.js Application/Library'
          : manifests.includes('pyproject.toml') ||
              manifests.includes('requirements.txt')
            ? 'Python Project'
            : manifests.includes('Cargo.toml')
              ? 'Rust Project'
              : manifests.includes('go.mod')
                ? 'Go Project'
                : 'Software Repository';

    const applicableConditionalDocs: SpaceDocumentType[] = [];
    if (
      allDeps.has('express') ||
      allDeps.has('@modelcontextprotocol/sdk') ||
      allDeps.has('@agentclientprotocol/sdk') ||
      allDeps.has('yargs')
    ) {
      applicableConditionalDocs.push('API_CONTRACTS', 'INTEGRATION_SPEC');
    }
    if (
      fs.existsSync(path.join(this.projectRoot, 'SECURITY.md')) ||
      allDeps.has('proper-lockfile') ||
      sample.files.some((f) => f.includes('policy') || f.includes('auth'))
    ) {
      applicableConditionalDocs.push('SECURITY_MODEL');
    }
    if (
      manifests.includes('Dockerfile') ||
      fs.existsSync(path.join(this.projectRoot, 'packaging'))
    ) {
      applicableConditionalDocs.push('DEPLOYMENT_GUIDE', 'RELEASE_STRATEGY');
    }
    if (
      sample.files.some((f) => f.includes('schema') || f.includes('migration'))
    ) {
      applicableConditionalDocs.push('DATA_MODEL');
    }
    if (packages.length > 1 || allDeps.has('vitest')) {
      applicableConditionalDocs.push('FEATURE_CATALOG');
    }

    const openQuestions: string[] = [];
    if (testCommands.length === 0 && sample.testFileCount === 0) {
      openQuestions.push(
        'No automated test scripts or test files were detected; confirm intended verification strategy.',
      );
    }
    if (existingDocs.length === 0) {
      openQuestions.push(
        'No top-level README or product documentation was found; confirm primary target users and product goals.',
      );
    }

    return {
      projectRoot: this.projectRoot,
      projectName,
      depth,
      projectType,
      languages: [...languages].sort(),
      frameworks: [...frameworks].sort(),
      manifests,
      packages,
      existingDocs,
      testSignals: {
        hasTests: sample.testFileCount > 0 || testCommands.length > 0,
        testCommands,
        testFileCountEstimate: sample.testFileCount,
      },
      architectureSummary: {
        topLevelDirs,
        moduleCount: packages.length || topLevelDirs.length,
        indexedFileCount: impactReport?.analysisCoverage.indexedFiles,
        impactAvailable: impactReport !== null,
        impactNotes,
      },
      applicableConditionalDocs: [...new Set(applicableConditionalDocs)].sort(),
      openQuestions,
      observedAt: new Date().toISOString(),
    };
  }
}
