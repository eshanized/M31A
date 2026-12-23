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

  function makeFixtureRoot(): string {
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
          'simple-git': '4.0.2',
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
    mkdirSync(join(root, 'bundle'), { recursive: true });
    writeFileSync(join(root, 'bundle', 'm31a.js'), '// stub bundle\n');
    writeFileSync(join(root, 'bundle', 'esbuild.json'), '{}');
    writeFileSync(join(root, 'README.md'), '# fixture\n');
    writeFileSync(join(root, 'LICENSE'), 'MIT\n');
    return root;
  }

  it('includes runtime dependencies in the publish manifest', () => {
    const root = makeFixtureRoot();
    const result = spawnSync(process.execPath, [SCRIPT_PATH], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);

    const manifestPath = join(
      root,
      'dist',
      'npm-release',
      'm31a',
      'package.json',
    );
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    expect(manifest.dependencies).toEqual({
      ink: 'npm:@jrichman/ink@6.6.9',
      'simple-git': '4.0.2',
    });
    expect(manifest.devDependencies).toEqual({
      vitest: '3.2.7',
      typescript: '5.9.3',
    });
    // Internal devtools package stays excluded from the publish manifest.
    expect(manifest.optionalDependencies).toEqual({ 'node-pty': '1.0.0' });
    // Bundler metadata must not ship in the package.
    expect(
      existsSync(
        join(root, 'dist', 'npm-release', 'm31a', 'bundle', 'esbuild.json'),
      ),
    ).toBe(false);
  });

  it('rewrites assets SVG logo links for npm README rendering', () => {
    const root = makeFixtureRoot();
    writeFileSync(
      join(root, 'README.md'),
      [
        '<p align="center">',
        '  <img src="./assets/M31A_logo_light.svg#gh-light-mode-only" alt="M31A logo" width="360" />',
        '  <img src="./assets/M31A_logo.svg#gh-dark-mode-only" alt="M31A logo" width="360" />',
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
    expect(readme).not.toContain('#gh-light-mode-only');
    expect(readme).not.toContain('#gh-dark-mode-only');
    expect(readme).not.toContain('M31A_logo.svg');
  });
});
