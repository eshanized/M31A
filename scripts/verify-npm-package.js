//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCycloneDxSbom } from './validate-sbom.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

/**
 * Inspects a packed npm tarball and verifies transparency artifacts, manifest
 * accuracy, absence of build/dev metadata, and valid SBOM contents.
 * @param {string} tarballPath
 * @returns {{ valid: boolean, errors: string[], fileCount: number, manifest?: any, sbomComponentCount?: number }}
 */
export function verifyNpmTarball(tarballPath) {
  const errors = [];
  if (!fs.existsSync(tarballPath)) {
    return {
      valid: false,
      errors: [`Tarball not found: ${tarballPath}`],
      fileCount: 0,
    };
  }

  const listing = execFileSync('tar', ['-tzf', tarballPath], {
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const fileSet = new Set(listing);

  const requiredFiles = [
    'package/package.json',
    'package/README.md',
    'package/LICENSE',
    'package/THIRD_PARTY_NOTICES.md',
    'package/sbom/cyclonedx.json',
    'package/bundle/m31a.js',
    'package/bundle/worker/worker-entry.js',
    'package/bundle/bundled/chrome-devtools-mcp.mjs',
    'package/bundle/bundled/third_party/THIRD_PARTY_NOTICES',
    'package/bundle/fonts/LICENSE-OFL.txt',
  ];

  for (const req of requiredFiles) {
    if (!fileSet.has(req)) {
      errors.push(`Missing required tarball file: ${req}`);
    }
  }

  const forbiddenPatterns = [
    { re: /\/esbuild\.json$/, label: 'bundler metafile esbuild.json' },
    { re: /\.meta\.json$/, label: 'esbuild metafile *.meta.json' },
    {
      re: /\/esbuild-externals\.json$/,
      label: 'build metadata esbuild-externals.json',
    },
    {
      re: /\/build-externals\.json$/,
      label: 'build metadata build-externals.json',
    },
    { re: /\/bundled\/metafile\.json$/, label: 'browser MCP metafile.json' },
    { re: /^package\/bundle\/vendor\//, label: 'SEA-only vendor binary' },
    { re: /^package\/node_modules\//, label: 'stray node_modules directory' },
  ];

  for (const file of listing) {
    for (const rule of forbiddenPatterns) {
      if (rule.re.test(file)) {
        errors.push(`Forbidden file in tarball (${rule.label}): ${file}`);
      }
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-verify-pkg-'));
  let manifest = null;
  let sbomComponentCount = 0;
  try {
    execFileSync('tar', ['-xzf', tarballPath, '-C', tmpDir]);
    const pkgPath = path.join(tmpDir, 'package', 'package.json');
    const sbomPath = path.join(tmpDir, 'package', 'sbom', 'cyclonedx.json');
    const noticesPath = path.join(tmpDir, 'package', 'THIRD_PARTY_NOTICES.md');
    const readmePath = path.join(tmpDir, 'package', 'README.md');

    if (fs.existsSync(pkgPath)) {
      manifest = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (
        manifest.devDependencies &&
        Object.keys(manifest.devDependencies).length > 0
      ) {
        errors.push(
          `Published package.json must not include devDependencies (found ${Object.keys(manifest.devDependencies).length} entries).`,
        );
      }
      if (manifest.dependencies && 'ink' in manifest.dependencies) {
        errors.push(
          'Published package.json must not declare already-bundled "ink" in dependencies.',
        );
      }
      const rootPkg = JSON.parse(
        fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'),
      );
      const expectedOpt = Object.keys(rootPkg.optionalDependencies || {});
      for (const optName of expectedOpt) {
        if (
          !manifest.optionalDependencies ||
          !(optName in manifest.optionalDependencies)
        ) {
          errors.push(
            `Published package.json is missing required optionalDependency: ${optName}`,
          );
        }
      }
    }

    if (fs.existsSync(sbomPath) && fs.existsSync(noticesPath)) {
      const sbom = JSON.parse(fs.readFileSync(sbomPath, 'utf8'));
      const noticesMarkdown = fs.readFileSync(noticesPath, 'utf8');
      sbomComponentCount = Array.isArray(sbom.components)
        ? sbom.components.length
        : 0;
      const result = validateCycloneDxSbom(sbom, {
        expectedVersion: manifest?.version,
        requiredOptionalNames: Object.keys(
          manifest?.optionalDependencies || {},
        ),
        workspaceNames: new Set([
          '@m31a/cli',
          '@m31a/core',
          '@m31a/devtools',
          '@m31a/genai',
          '@m31a/test-utils',
        ]),
        noticesMarkdown,
      });
      if (!result.valid) {
        errors.push(...result.errors.map((e) => `SBOM: ${e}`));
      }
    }

    if (fs.existsSync(readmePath)) {
      const readme = fs.readFileSync(readmePath, 'utf8');
      if (!readme.includes('THIRD_PARTY_NOTICES.md')) {
        errors.push('README.md should reference THIRD_PARTY_NOTICES.md');
      }
      if (!readme.includes('sbom/cyclonedx.json')) {
        errors.push('README.md should reference sbom/cyclonedx.json');
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    valid: errors.length === 0,
    errors,
    fileCount: listing.length,
    manifest,
    sbomComponentCount,
  };
}

function main() {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/verify-npm-package.js <path-to-tgz>');
    process.exit(1);
  }
  const result = verifyNpmTarball(path.resolve(target));
  if (!result.valid) {
    console.error(
      `npm package verification failed with ${result.errors.length} error(s):`,
    );
    for (const err of result.errors.slice(0, 50)) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `npm package verification passed: ${path.basename(target)} ` +
      `(${result.fileCount} files, ${result.sbomComponentCount} SBOM components, ` +
      `deps=${Object.keys(result.manifest?.dependencies || {}).length}, ` +
      `optionalDeps=${Object.keys(result.manifest?.optionalDependencies || {}).length}, ` +
      `devDeps=${Object.keys(result.manifest?.devDependencies || {}).length})`,
  );
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  main();
}
