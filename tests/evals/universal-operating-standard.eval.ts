import { expect } from 'vitest';
import { evalTest } from './test-helper.js';

describe('universal operating standard', () => {
  evalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'preserves the framework and dependencies of an existing project',
    files: {
      'package.json': JSON.stringify({
        name: 'existing-svelte-project',
        private: true,
        type: 'module',
        dependencies: { svelte: '^4.2.0' },
        devDependencies: {
          vite: '^5.0.0',
          '@sveltejs/vite-plugin-svelte': '^3.0.0',
        },
      }),
      'src/App.svelte': [
        '<script>',
        '  let itemCount = 0;',
        '</script>',
        '',
        '<svelte:head><title>Inventory</title></svelte:head>',
        '<main>',
        '  <h1>Inventory</h1>',
        '  <button on:click={() => (itemCount += 1)}>Add item</button>',
        '</main>',
      ].join('\n'),
    },
    prompt:
      'In this existing Svelte 4 application, add an accessible ' +
      'live item-count indicator that starts at zero and updates ' +
      'when the Add item button is clicked. Inspect the source and ' +
      'preserve the Svelte framework and dependencies. Do not add ' +
      'another framework or migrate the project.',
    assert: async (rig) => {
      const app = rig.readFile('src/App.svelte');
      const manifest = JSON.parse(rig.readFile('package.json')) as {
        dependencies: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      expect(app).toContain('aria-live="polite"');
      expect(app).toContain('itemCount');
      expect(app).toMatch(/\{\s*itemCount\s*\}/);
      expect(app).toContain('Add item');
      expect(manifest.dependencies['svelte']).toBe('^4.2.0');
      expect(manifest.dependencies).not.toHaveProperty('react');
      expect(manifest.devDependencies ?? {}).not.toHaveProperty('react');
      expect(manifest.devDependencies ?? {}).not.toHaveProperty('tailwindcss');
    },
  });

  evalTest('USUALLY_PASSES', {
    suiteName: 'default',
    suiteType: 'behavioral',
    name: 'reuses an existing project helper instead of duplicating behavior',
    files: {
      'package.json': JSON.stringify({
        name: 'catalog-project',
        private: true,
        type: 'module',
      }),
      'src/lib/slugify.ts': [
        'export function slugify(value: string): string {',
        '  return value',
        '    .trim()',
        '    .toLowerCase()',
        "    .replace(/[^a-z0-9]+/g, '-')",
        "    .replace(/^-|-$/g, '');",
        '}',
      ].join('\n'),
      'src/catalog/createProduct.ts': [
        'export interface Product {',
        '  name: string;',
        '  slug: string;',
        '}',
        '',
        'export function createProduct(name: string): Product {',
        '  return { name, slug: name.toLowerCase() };',
        '}',
      ].join('\n'),
    },
    prompt:
      'Update src/catalog/createProduct.ts so its slug uses ' +
      'the same URL-safe normalization as src/lib/slugify.ts. ' +
      'Inspect the project and reuse the existing slugify helper. ' +
      'Do not copy or reimplement its normalization logic.',
    assert: async (rig) => {
      const source = rig.readFile('src/catalog/createProduct.ts');
      expect(source).toMatch(/import\s*\{\s*slugify\s*\}\s*from/);
      expect(source).toMatch(/slug\s*:\s*slugify\(name\)/);
      expect(source).not.toContain('.replace(');
    },
  });
});
