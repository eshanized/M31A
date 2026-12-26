/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  discoverVerificationRecipe,
  selectRecipeCommand,
} from './recipeDiscovery.js';
import { VERIFICATION_RECIPE_SCHEMA_VERSION } from './types.js';

const tempDirs: string[] = [];

function makeTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-recipe-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('discoverVerificationRecipe', () => {
  it('discovers package.json scripts using detected pnpm lockfile and skips dev/watch', () => {
    const root = makeTempWorkspace();
    fs.writeFileSync(
      path.join(root, 'pnpm-lock.yaml'),
      'lockfileVersion: 9.0\n',
    );
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'demo',
        scripts: {
          dev: 'vite',
          start: 'node server.js',
          test: 'vitest run',
          'test:e2e': 'playwright test',
          typecheck: 'tsc --noEmit',
          lint: 'eslint .',
          build: 'vite build',
          check: 'pnpm run lint && pnpm run test',
        },
      }),
    );

    const recipe = discoverVerificationRecipe(root);
    expect(recipe.schemaVersion).toBe(VERIFICATION_RECIPE_SCHEMA_VERSION);
    expect(recipe.packageManager).toBe('pnpm');
    expect(selectRecipeCommand(recipe, 'test')).toMatchObject({
      command: 'pnpm test',
      framework: 'vitest',
      source: 'package.json#scripts.test',
      provenance: 'manifest',
      confidence: 'high',
    });
    expect(selectRecipeCommand(recipe, 'typecheck')?.command).toBe(
      'pnpm run typecheck',
    );
    expect(selectRecipeCommand(recipe, 'lint')?.command).toBe('pnpm run lint');
    expect(selectRecipeCommand(recipe, 'build')?.command).toBe(
      'pnpm run build',
    );
    expect(selectRecipeCommand(recipe, 'check')?.command).toBe(
      'pnpm run check',
    );
    expect(recipe.commands.some((c) => c.id === 'dev')).toBe(false);
    expect(recipe.commands.some((c) => c.id === 'start')).toBe(false);
  });

  it('infers low-confidence tsc --noEmit when tsconfig.json exists without a typecheck script', () => {
    const root = makeTempWorkspace();
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ scripts: { test: 'jest' } }),
    );
    fs.writeFileSync(path.join(root, 'tsconfig.json'), '{}');

    const recipe = discoverVerificationRecipe(root);
    expect(selectRecipeCommand(recipe, 'typecheck')).toMatchObject({
      command: 'npx tsc --noEmit',
      framework: 'tsc',
      provenance: 'manifest',
      confidence: 'low',
    });
  });

  it('parses pyproject.toml via TOML parser and detects uv lockfile', () => {
    const root = makeTempWorkspace();
    fs.writeFileSync(path.join(root, 'uv.lock'), '');
    fs.writeFileSync(
      path.join(root, 'pyproject.toml'),
      `
[project]
name = "sample"
[tool.pytest.ini_options]
testpaths = ["tests"]
[tool.ruff]
line-length = 100
[tool.mypy]
strict = true
`,
    );

    const recipe = discoverVerificationRecipe(root);
    expect(recipe.packageManager).toBe('uv');
    expect(selectRecipeCommand(recipe, 'test')?.command).toBe('uv run pytest');
    expect(selectRecipeCommand(recipe, 'lint')?.command).toBe(
      'uv run ruff check .',
    );
    expect(selectRecipeCommand(recipe, 'typecheck')?.command).toBe(
      'uv run mypy .',
    );
  });

  it('discovers Cargo.toml and go.mod recipes', () => {
    const cargoRoot = makeTempWorkspace();
    fs.writeFileSync(
      path.join(cargoRoot, 'Cargo.toml'),
      '[package]\nname = "demo"\nversion = "0.1.0"\n',
    );
    const cargoRecipe = discoverVerificationRecipe(cargoRoot);
    expect(selectRecipeCommand(cargoRecipe, 'test')?.command).toBe(
      'cargo test',
    );
    expect(selectRecipeCommand(cargoRecipe, 'check')?.command).toBe(
      'cargo check',
    );
    expect(selectRecipeCommand(cargoRecipe, 'lint')?.command).toBe(
      'cargo clippy --all-targets',
    );

    const goRoot = makeTempWorkspace();
    fs.writeFileSync(path.join(goRoot, 'go.mod'), 'module example.com/demo\n');
    const goRecipe = discoverVerificationRecipe(goRoot);
    expect(selectRecipeCommand(goRecipe, 'test')?.command).toBe(
      'go test ./...',
    );
    expect(selectRecipeCommand(goRecipe, 'lint')?.command).toBe('go vet ./...');
    expect(selectRecipeCommand(goRecipe, 'build')?.command).toBe(
      'go build ./...',
    );
  });

  it('enforces precedence: overrides > .m31a/recipe.json > package.json > M31A.md', () => {
    const root = makeTempWorkspace();
    fs.mkdirSync(path.join(root, '.m31a'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.m31a', 'recipe.json'),
      JSON.stringify({
        schemaVersion: 1,
        commands: [
          {
            id: 'custom-test',
            category: 'test',
            command: 'npx vitest run --reporter=verbose',
          },
          {
            id: 'custom-lint',
            category: 'lint',
            command: 'npx eslint src',
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ scripts: { test: 'jest', lint: 'eslint .' } }),
    );
    fs.writeFileSync(
      path.join(root, 'M31A.md'),
      'Run `cargo test` to check.\n',
    );

    const recipe = discoverVerificationRecipe(root, {
      overrides: [{ category: 'lint', command: 'npm run lint:strict' }],
    });

    expect(selectRecipeCommand(recipe, 'lint')).toMatchObject({
      command: 'npm run lint:strict',
      provenance: 'override',
    });
    expect(selectRecipeCommand(recipe, 'test')).toMatchObject({
      command: 'npx vitest run --reporter=verbose',
      provenance: 'recipe-file',
    });
  });

  it('rejects invalid .m31a/recipe.json categories such as dev', () => {
    const root = makeTempWorkspace();
    fs.mkdirSync(path.join(root, '.m31a'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.m31a', 'recipe.json'),
      JSON.stringify({
        schemaVersion: 1,
        commands: [{ category: 'dev', command: 'vite' }],
      }),
    );

    const recipe = discoverVerificationRecipe(root);
    expect(recipe.commands).toHaveLength(0);
    expect(recipe.ambiguities.some((a) => a.includes('invalid'))).toBe(true);
  });

  it('ignores symlinked manifests escaping the workspace', () => {
    const root = makeTempWorkspace();
    const outside = makeTempWorkspace();
    const outsidePkg = path.join(outside, 'package.json');
    fs.writeFileSync(outsidePkg, JSON.stringify({ scripts: { test: 'evil' } }));
    fs.symlinkSync(outsidePkg, path.join(root, 'package.json'));

    const recipe = discoverVerificationRecipe(root);
    expect(recipe.commands).toHaveLength(0);
  });
});
