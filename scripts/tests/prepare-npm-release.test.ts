import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_PATH = resolve(import.meta.dirname, '../prepare-npm-release.js');

describe('prepare-npm-release', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const dir of tempRoots.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeFixtureRoot(options?: {
    withTransparency?: boolean;
    externalRuntimePackages?: Array<{
      name: string;
      version: string;
      purl: string;
    }>;
  }): string {
    const withTransparency = options?.withTransparency ?? true;
    const root = mkdtempSync(join(tmpdir(), 'm31a-prepare-npm-'));
    tempRoots.push(root);
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'm31a',
        version: '0.0.0-test',
        license: 'MIT',
        type: 'module',
        dependencies: {
          ink: 'npm:@jrichman/ink@6.6.9',
          'some-external-lib': '1.2.3',
        },
        devDependencies: {
          vitest: '3.2.7',
          typescript: '5.9.3',
        },
        optionalDependencies: {
          'node-pty': '1.0.0',
          'm31a-devtools': '0.0.0',
        },
      }),
    );
    mkdirSync(join(root, 'bundle', 'bundled'), { recursive: true });
    mkdirSync(join(root, 'bundle', 'vendor', 'lightpanda'), {
      recursive: true,
    });
    writeFileSync(join(root, 'bundle', 'm31a.js'), '// stub bundle\n');
    writeFileSync(join(root, 'bundle', 'esbuild.json'), '{}');
    writeFileSync(join(root, 'bundle', 'esbuild-cli.meta.json'), '{}');
    writeFileSync(join(root, 'bundle', 'esbuild-worker.meta.json'), '{}');
    writeFileSync(join(root, 'bundle', 'esbuild-externals.json'), '{}');
    writeFileSync(join(root, 'bundle', 'bundled', 'metafile.json'), '{}');
    writeFileSync(
      join(root, 'bundle', 'bundled', 'build-externals.json'),
      '{}',
    );
    writeFileSync(
      join(root, 'bundle', 'vendor', 'lightpanda', 'lightpanda-linux-x64'),
      'binary',
    );
    writeFileSync(join(root, 'README.md'), '# fixture\n');
    writeFileSync(join(root, 'LICENSE'), 'MIT\n');

    if (withTransparency) {
      mkdirSync(join(root, 'dist', 'transparency', 'sbom'), {
        recursive: true,
      });
      writeFileSync(
        join(root, 'dist', 'transparency', 'THIRD_PARTY_NOTICES.md'),
        '# Notices\n',
      );
      writeFileSync(
        join(root, 'dist', 'transparency', 'sbom', 'cyclonedx.json'),
        JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.6' }),
      );
      writeFileSync(
        join(root, 'dist', 'transparency', 'dependency-inventory.json'),
        JSON.stringify({
          externalRuntimePackages: options?.externalRuntimePackages ?? [],
        }),
      );
    }

    return root;
  }

  it('publishes only external runtime and optional dependencies and includes transparency artifacts', () => {
    const root = makeFixtureRoot({
      externalRuntimePackages: [
        {
          name: 'some-external-lib',
          version: '1.2.3',
          purl: 'pkg:npm/some-external-lib@1.2.3',
        },
      ],
    });
    const result = spawnSync(process.execPath, [SCRIPT_PATH], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);

    const outDir = join(root, 'dist', 'npm-release', 'm31a');
    const manifest = JSON.parse(
      readFileSync(join(outDir, 'package.json'), 'utf8'),
    ) as {
      files?: string[];
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };

    // Bundled `ink` must not be listed; genuinely external runtime dep stays.
    expect(manifest.dependencies).toEqual({
      'some-external-lib': '1.2.3',
    });
    // devDependencies must never leak into published package metadata.
    expect(manifest.devDependencies).toBeUndefined();
    // Internal devtools package stays excluded from the publish manifest.
    expect(manifest.optionalDependencies).toEqual({ 'node-pty': '1.0.0' });
    expect(manifest.files).toEqual([
      'bundle/',
      'README.md',
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
      'sbom/',
    ]);

    // Transparency artifacts must be shipped at package root.
    expect(existsSync(join(outDir, 'THIRD_PARTY_NOTICES.md'))).toBe(true);
    expect(existsSync(join(outDir, 'sbom', 'cyclonedx.json'))).toBe(true);

    // Build metadata and SEA-only vendor binaries must be stripped.
    expect(existsSync(join(outDir, 'bundle', 'esbuild.json'))).toBe(false);
    expect(existsSync(join(outDir, 'bundle', 'esbuild-cli.meta.json'))).toBe(
      false,
    );
    expect(existsSync(join(outDir, 'bundle', 'esbuild-worker.meta.json'))).toBe(
      false,
    );
    expect(existsSync(join(outDir, 'bundle', 'esbuild-externals.json'))).toBe(
      false,
    );
    expect(existsSync(join(outDir, 'bundle', 'bundled', 'metafile.json'))).toBe(
      false,
    );
    expect(
      existsSync(join(outDir, 'bundle', 'bundled', 'build-externals.json')),
    ).toBe(false);
    expect(existsSync(join(outDir, 'bundle', 'vendor'))).toBe(false);
  });

  it('fails closed when transparency artifacts are missing', () => {
    const root = makeFixtureRoot({ withTransparency: false });
    const result = spawnSync(process.execPath, [SCRIPT_PATH], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('THIRD_PARTY_NOTICES.md');
  });

  it('rewrites assets SVG logo links for npm README rendering', () => {
    const root = makeFixtureRoot();
    writeFileSync(
      join(root, 'README.md'),
      [
        '<p align="center">',
        '  <img src="./assets/M31A_logo_light.svg#gh-light-mode-only" alt="M31A logo" width="360" />',
        '  <img src="./assets/M31A_logo.svg#gh-dark-mode-only" alt="M31A logo" width="360" />',
        '  <img src="./assets/contributor-upoma-light.svg#gh-light-mode-only" width="64" height="64" alt="Upoma" />',
        '  <img src="./assets/contributor-upoma.svg#gh-dark-mode-only" width="64" height="64" alt="Upoma" /><br />',
        '</p>',
      ].join('\n'),
    );

    const result = spawnSync(process.execPath, [SCRIPT_PATH], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);

    const readme = readFileSync(
      join(root, 'dist', 'npm-release', 'm31a', 'README.md'),
      'utf8',
    );
    expect(readme).toContain(
      'src="https://raw.githubusercontent.com/eshanized/M31A/master/assets/M31A_logo_light.svg"',
    );
    expect(readme).toContain(
      'src="https://raw.githubusercontent.com/eshanized/M31A/master/assets/contributor-upoma-light.svg"',
    );
    expect(readme).toContain('<br />');
    expect(readme).not.toContain('#gh-light-mode-only');
    expect(readme).not.toContain('#gh-dark-mode-only');
    expect(readme).not.toContain('M31A_logo.svg');
    expect(readme).not.toContain('contributor-upoma.svg');
  });
});
