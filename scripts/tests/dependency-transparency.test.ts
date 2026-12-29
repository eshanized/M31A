import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCycloneDxSbom,
  buildDependencyInventory,
  buildPurl,
  buildThirdPartyNoticesMarkdown,
  loadSpdxLicenseIds,
  normalizeRepoUrl,
  parseNpmAlias,
  parseThirdPartyNoticesFile,
  resolvePackageDirFromInput,
  toCycloneDxLicenses,
} from '../lib/dependency-transparency.js';
import { validateCycloneDxSbom } from '../validate-sbom.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const SCHEMAS_DIR = join(REPO_ROOT, 'schemas', 'cyclonedx');
const SPDX_IDS = loadSpdxLicenseIds(join(SCHEMAS_DIR, 'spdx.schema.json'));

describe('dependency transparency helpers', () => {
  it('builds spec-compliant PURLs including scoped npm packages', () => {
    expect(buildPurl('yargs', '17.7.3')).toBe('pkg:npm/yargs@17.7.3');
    expect(buildPurl('@jrichman/ink', '6.6.9')).toBe(
      'pkg:npm/%40jrichman/ink@6.6.9',
    );
    expect(buildPurl('cascadia-mono-nf', '2407.24', 'generic')).toBe(
      'pkg:generic/cascadia-mono-nf@2407.24',
    );
  });

  it('parses npm alias specifiers accurately', () => {
    expect(parseNpmAlias('npm:@jrichman/ink@6.6.9')).toEqual({
      name: '@jrichman/ink',
      version: '6.6.9',
    });
    expect(parseNpmAlias('npm:empty@^0.10.1')).toEqual({
      name: 'empty',
      version: '^0.10.1',
    });
    expect(parseNpmAlias('^1.2.3')).toBeNull();
  });

  it('normalizes repository URLs and licenses safely', () => {
    expect(normalizeRepoUrl('git+https://github.com/org/repo.git')).toBe(
      'https://github.com/org/repo',
    );
    expect(normalizeRepoUrl('org/repo')).toBe('https://github.com/org/repo');
    expect(toCycloneDxLicenses('MIT', SPDX_IDS)).toEqual([
      { license: { id: 'MIT' } },
    ]);
    expect(toCycloneDxLicenses('(MIT OR Apache-2.0)', SPDX_IDS)).toEqual([
      { expression: '(MIT OR Apache-2.0)' },
    ]);
    expect(toCycloneDxLicenses('Apache 2.0', SPDX_IDS)).toEqual([
      { license: { id: 'Apache-2.0' } },
    ]);
    expect(toCycloneDxLicenses('Custom-Proprietary-1.0', SPDX_IDS)).toEqual([
      { license: { name: 'Custom-Proprietary-1.0' } },
    ]);
  });

  it('resolves deepest node_modules package dir and handles esbuild namespaces', () => {
    // resolvePackageDirFromInput returns host-normalized filesystem paths
    // (path.normalize/path.resolve), so expectations must be built with
    // join() against a host base dir — hardcoding '/repo/...' POSIX
    // expectations fails on Windows (backslashes, drive-letter joins).
    const baseDir = REPO_ROOT;
    expect(
      resolvePackageDirFromInput(
        `wasm-embedded:${join(baseDir, 'node_modules', 'web-tree-sitter', 'web-tree-sitter.wasm')}`,
        baseDir,
      ),
    ).toBe(join(baseDir, 'node_modules', 'web-tree-sitter'));
    expect(
      resolvePackageDirFromInput(
        'node_modules/a/node_modules/@scope/b/lib/index.js',
        baseDir,
      ),
    ).toBe(join(baseDir, 'node_modules', 'a', 'node_modules', '@scope', 'b'));
    expect(resolvePackageDirFromInput('empty:./lighthouse.js', baseDir)).toBe(
      null,
    );
  });

  it('parses Chromium-style THIRD_PARTY_NOTICES blocks', () => {
    const sample = [
      'Name: foo-lib',
      'URL: https://github.com/example/foo-lib',
      'Version: 1.2.3',
      'License: MIT',
      '',
      'Copyright 2024 Example Corp',
      'Permission is hereby granted...',
      '--------------------',
      'Name: bar-lib',
      'License: Apache-2.0',
      '',
      'Apache License 2.0 text',
    ].join('\n');
    const blocks = parseThirdPartyNoticesFile(sample);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      name: 'foo-lib',
      version: '1.2.3',
      license: 'MIT',
      url: 'https://github.com/example/foo-lib',
    });
    expect(blocks[1]).toMatchObject({
      name: 'bar-lib',
      version: 'unknown',
      license: 'Apache-2.0',
    });
  });
});

describe('buildDependencyInventory and CycloneDX SBOM', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  function writePkg(
    dir: string,
    manifest: Record<string, unknown>,
    license?: string,
  ) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2));
    if (license) {
      writeFileSync(join(dir, 'LICENSE'), license);
    }
  }

  function createSyntheticRepo(): string {
    const root = mkdtempSync(join(tmpdir(), 'm31a-transparency-'));
    tempDirs.push(root);

    writePkg(root, {
      name: 'test-app',
      version: '1.0.0',
      license: 'MIT',
      author: 'Test Author',
      workspaces: ['packages/*'],
      repository: {
        type: 'git',
        url: 'git+https://github.com/example/test.git',
      },
      dependencies: {
        ink: 'npm:@jrichman/ink@6.6.9',
        'ext-runtime': '1.0.0',
      },
      optionalDependencies: {
        'opt-pty': '2.0.0',
      },
      devDependencies: {
        vitest: '3.0.0',
      },
    });

    // Workspace package (first-party, must not appear as third-party in SBOM)
    writePkg(join(root, 'packages', 'cli'), {
      name: '@m31a/cli',
      version: '1.0.0',
      dependencies: {
        ink: 'npm:@jrichman/ink@6.6.9',
      },
    });

    // Installed bundled packages (aliased ink + transitive dep + shared yargs v17)
    writePkg(
      join(root, 'node_modules', 'ink'),
      {
        name: '@jrichman/ink',
        version: '6.6.9',
        license: 'MIT',
        repository: 'https://github.com/jrichman/ink',
      },
      'MIT License\nCopyright (c) 2024 Ink Authors\n',
    );
    writePkg(
      join(root, 'node_modules', 'trans-dep'),
      {
        name: 'trans-dep',
        version: '0.5.0',
        license: 'ISC',
      },
      'ISC License\nCopyright (c) 2023 Trans Author\n',
    );
    writePkg(
      join(root, 'node_modules', 'yargs'),
      {
        name: 'yargs',
        version: '17.7.3',
        license: 'MIT',
      },
      'MIT License\nCopyright (c) 2020 Yargs\n',
    );
    // External runtime package
    writePkg(
      join(root, 'node_modules', 'ext-runtime'),
      {
        name: 'ext-runtime',
        version: '1.0.0',
        license: 'Apache-2.0',
      },
      'Apache License 2.0\nCopyright 2022 Ext Corp\n',
    );
    // Optional package + transitive optional helper + platform-specific subpackage
    writePkg(
      join(root, 'node_modules', 'opt-pty'),
      {
        name: 'opt-pty',
        version: '2.0.0',
        license: 'MIT',
        dependencies: { 'opt-helper': '1.0.0' },
        optionalDependencies: { 'opt-pty-linux-x64': '2.0.0' },
      },
      'MIT License\nCopyright (c) 2021 Pty\n',
    );
    writePkg(
      join(root, 'node_modules', 'opt-helper'),
      {
        name: 'opt-helper',
        version: '1.0.0',
        license: 'MIT',
      },
      'MIT License\nCopyright (c) 2021 Helper\n',
    );
    writePkg(join(root, 'node_modules', 'opt-pty-linux-x64'), {
      name: 'opt-pty-linux-x64',
      version: '2.0.0',
      license: 'MIT',
      os: ['linux'],
      cpu: ['x64'],
    });

    // Lockfile
    writeFileSync(
      join(root, 'package-lock.json'),
      JSON.stringify({
        name: 'test-app',
        lockfileVersion: 3,
        packages: {
          '': { name: 'test-app', version: '1.0.0' },
          'packages/cli': { name: '@m31a/cli', version: '1.0.0' },
          'node_modules/@m31a/cli': { resolved: 'packages/cli', link: true },
          'node_modules/ink': {
            name: '@jrichman/ink',
            version: '6.6.9',
            license: 'MIT',
            integrity:
              'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
          },
          'node_modules/trans-dep': {
            version: '0.5.0',
            license: 'ISC',
          },
          'node_modules/yargs': {
            version: '17.7.3',
            license: 'MIT',
          },
          'node_modules/ext-runtime': {
            version: '1.0.0',
            license: 'Apache-2.0',
          },
          'node_modules/opt-pty': {
            version: '2.0.0',
            license: 'MIT',
            optional: true,
            dependencies: { 'opt-helper': '1.0.0' },
            optionalDependencies: { 'opt-pty-linux-x64': '2.0.0' },
          },
          'node_modules/opt-helper': {
            version: '1.0.0',
            license: 'MIT',
            optional: true,
          },
          'node_modules/opt-pty-linux-x64': {
            version: '2.0.0',
            license: 'MIT',
            optional: true,
            os: ['linux'],
            cpu: ['x64'],
          },
          'node_modules/vitest': {
            version: '3.0.0',
            license: 'MIT',
            dev: true,
          },
        },
      }),
    );

    // Bundle dir + metafiles (cli & worker share ink -> must deduplicate!)
    mkdirSync(join(root, 'bundle', 'bundled', 'third_party'), {
      recursive: true,
    });
    writeFileSync(
      join(root, 'bundle', 'esbuild-externals.json'),
      JSON.stringify({ external: ['ext-runtime', 'opt-pty'] }),
    );
    writeFileSync(
      join(root, 'bundle', 'esbuild-cli.meta.json'),
      JSON.stringify({
        inputs: {
          'packages/cli/index.ts': {
            imports: [
              { path: 'node_modules/ink/index.js', kind: 'import-statement' },
              { path: 'node_modules/yargs/index.js', kind: 'import-statement' },
            ],
          },
          'node_modules/ink/index.js': {
            imports: [
              {
                path: 'node_modules/trans-dep/index.js',
                kind: 'import-statement',
              },
            ],
          },
          'node_modules/trans-dep/index.js': { imports: [] },
          'node_modules/yargs/index.js': { imports: [] },
        },
      }),
    );
    writeFileSync(
      join(root, 'bundle', 'esbuild-worker.meta.json'),
      JSON.stringify({
        inputs: {
          'node_modules/ink/worker.js': { imports: [] },
        },
      }),
    );

    // Embedded component notices (includes yargs@18.0.0 distinct from 17.7.3!)
    writeFileSync(
      join(root, 'bundle', 'bundled', 'third_party', 'THIRD_PARTY_NOTICES'),
      [
        'Name: yargs',
        'URL: https://github.com/yargs/yargs',
        'Version: 18.0.0',
        'License: MIT',
        '',
        'Copyright (c) 2024 Yargs',
        '',
        'Name: trans-dep',
        'Version: 0.5.0',
        'License: ISC',
        '',
        'Copyright (c) 2023 Trans Author',
      ].join('\n'),
    );
    writeFileSync(
      join(root, 'bundle', 'bundled', 'third_party', 'bundled-packages.json'),
      JSON.stringify({ yargs: '18.0.0', 'missing-notice-pkg': '^1.0.0' }),
    );

    return root;
  }

  it('classifies, deduplicates, preserves distinct versions, handles aliases, excludes workspaces & dev-only, and produces deterministic valid CycloneDX 1.6 SBOMs', () => {
    const root = createSyntheticRepo();

    const inv1 = buildDependencyInventory({ rootDir: root });
    const inv2 = buildDependencyInventory({ rootDir: root });

    // Reproducibility: identical inputs yield byte-for-byte identical SBOM & notices.
    const sbom1 = buildCycloneDxSbom(inv1, { spdxIds: SPDX_IDS });
    const sbom2 = buildCycloneDxSbom(inv2, { spdxIds: SPDX_IDS });
    expect(JSON.stringify(sbom1)).toBe(JSON.stringify(sbom2));

    const notices1 = buildThirdPartyNoticesMarkdown(inv1);
    const notices2 = buildThirdPartyNoticesMarkdown(inv2);
    expect(notices1).toBe(notices2);

    // Classification checks
    const byPurl = new Map(inv1.components.map((c) => [c.purl, c]));
    // Aliased ink resolved as @jrichman/ink and deduplicated across cli + worker
    const ink = byPurl.get('pkg:npm/%40jrichman/ink@6.6.9');
    expect(ink).toBeDefined();
    expect(ink.classification).toBe('bundled');
    expect(ink.direct).toBe(true);
    expect(ink.bundled).toBe(true);
    expect(ink.aliases).toEqual(['ink']);
    expect(ink.sources).toEqual(['cli', 'worker']);

    // Transitive bundled dep merged with embedded notice at same version (no duplicate!)
    const trans = byPurl.get('pkg:npm/trans-dep@0.5.0');
    expect(trans).toBeDefined();
    expect(trans.classification).toBe('bundled');
    expect(trans.direct).toBe(false);
    expect(trans.classifications).toEqual(['bundled', 'embedded-component']);

    // Distinct versions of yargs are both preserved
    expect(byPurl.get('pkg:npm/yargs@17.7.3')?.classification).toBe('bundled');
    expect(byPurl.get('pkg:npm/yargs@18.0.0')?.classification).toBe(
      'embedded-component',
    );

    // External runtime dep
    const extRuntime = byPurl.get('pkg:npm/ext-runtime@1.0.0');
    expect(extRuntime?.classification).toBe('external-runtime');
    expect(extRuntime?.bundled).toBe(false);
    expect(extRuntime?.optional).toBe(false);

    // Optional & transitive optional & platform-specific
    expect(byPurl.get('pkg:npm/opt-pty@2.0.0')?.classification).toBe(
      'optional',
    );
    expect(byPurl.get('pkg:npm/opt-helper@1.0.0')?.classification).toBe(
      'optional',
    );
    const plat = byPurl.get('pkg:npm/opt-pty-linux-x64@2.0.0');
    expect(plat?.classification).toBe('platform-specific');
    expect(plat?.optional).toBe(true);
    expect(plat?.os).toEqual(['linux']);
    expect(plat?.cpu).toEqual(['x64']);

    // Workspace and dev-only packages excluded from shipped components & SBOM
    expect(inv1.components.some((c) => c.name === '@m31a/cli')).toBe(false);
    expect(inv1.components.some((c) => c.name === 'vitest')).toBe(false);
    expect(inv1.developmentOnly.some((c) => c.name === 'vitest')).toBe(true);

    // Gap in THIRD_PARTY_NOTICES vs bundled-packages.json recorded as limitation
    expect(
      inv1.limitations.some((l) => l.category === 'embedded-metadata-gap'),
    ).toBe(true);

    // License notices included verbatim
    expect(notices1).toContain('Copyright (c) 2024 Ink Authors');
    expect(notices1).toContain('Copyright (c) 2023 Trans Author');
    expect(notices1).toContain('Copyright 2022 Ext Corp');

    // Full CycloneDX 1.6 schema & semantic validation
    const validation = validateCycloneDxSbom(sbom1, {
      expectedVersion: '1.0.0',
      requiredOptionalNames: ['opt-pty'],
      workspaceNames: new Set(['@m31a/cli']),
      noticesMarkdown: notices1,
      schemasDir: SCHEMAS_DIR,
    });
    expect(validation.errors).toEqual([]);
    expect(validation.valid).toBe(true);
  });

  it('rejects invalid CycloneDX SBOMs (schema errors, duplicates, leaked workspace/dev-only, broken refs)', () => {
    const invalid = {
      bomFormat: 'CycloneDX',
      specVersion: '1.6',
      metadata: {
        component: {
          type: 'application',
          'bom-ref': 'root',
          name: 'test',
          version: '1.0.0',
        },
      },
      components: [
        {
          type: 'library',
          'bom-ref': 'dup',
          name: '@m31a/cli',
          version: '1.0.0',
          properties: [
            { name: 'm31a:classification', value: 'development-only' },
          ],
        },
        {
          type: 'library',
          'bom-ref': 'dup',
          name: 'foo',
          version: '1.0.0',
        },
      ],
      dependencies: [{ ref: 'root', dependsOn: ['missing-ref'] }],
    };

    const result = validateCycloneDxSbom(invalid, {
      expectedVersion: '2.0.0',
      requiredOptionalNames: ['node-pty'],
      workspaceNames: new Set(['@m31a/cli']),
      noticesMarkdown: 'nothing here',
      schemasDir: SCHEMAS_DIR,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('Duplicate bom-ref'))).toBe(
      true,
    );
    expect(result.errors.some((e) => e.includes('workspace package'))).toBe(
      true,
    );
    expect(result.errors.some((e) => e.includes('Development-only'))).toBe(
      true,
    );
    expect(result.errors.some((e) => e.includes('missing-ref'))).toBe(true);
    expect(result.errors.some((e) => e.includes('node-pty'))).toBe(true);
  });

  it('validates the live M31A generator output when running scripts/generate-dependency-transparency.js', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'm31a-real-transparency-'));
    tempDirs.push(outDir);
    execFileSync(
      process.execPath,
      [resolve(REPO_ROOT, 'scripts/generate-dependency-transparency.js')],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, M31A_TRANSPARENCY_OUT_DIR: outDir },
      },
    );
    const sbom = JSON.parse(
      readFileSync(join(outDir, 'sbom', 'cyclonedx.json'), 'utf8'),
    );
    const notices = readFileSync(
      join(outDir, 'THIRD_PARTY_NOTICES.md'),
      'utf8',
    );
    const result = validateCycloneDxSbom(sbom, {
      noticesMarkdown: notices,
      schemasDir: SCHEMAS_DIR,
    });
    expect(result.valid).toBe(true);
  });
});
