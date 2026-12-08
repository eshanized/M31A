/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect } from 'vitest';
import * as crypto from 'node:crypto';
import {
  LanguageProviderRegistry,
  type LanguageProviderContext,
} from './provider.js';
import { JsonManifestProvider } from './jsonManifestProvider.js';
import { TypeScriptLanguageProvider } from './typescriptProvider.js';
import { PythonLanguageProvider } from './pythonProvider.js';

function makeHash(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function makeRegistry(): LanguageProviderRegistry {
  const registry = new LanguageProviderRegistry();
  registry.register(new JsonManifestProvider());
  registry.register(new TypeScriptLanguageProvider());
  registry.register(new PythonLanguageProvider());
  return registry;
}

describe('Language Intelligence Providers', () => {
  it('extracts symbols, imports, re-exports, calls, JSX, and unresolved constructs from TypeScript/TSX', () => {
    const registry = makeRegistry();
    const provider = registry.getProvider('/repo/src/app.tsx');
    expect(provider?.id).toBe('typescript-ast');

    const code = `
import React from 'react';
import { computeScore, type ScoreOptions } from './math.js';
import { Button } from '@ui/button';
export { formatLabel } from './format.js';
export * from './barrel.js';

export interface AppProps {
  title: string;
}

export enum Status {
  Ready = 'ready',
}

export type AppId = string;

export class Controller {
  handle(opts: ScoreOptions): number {
    return computeScore(opts);
  }
}

export const AppView = (props: AppProps) => {
  const ctrl = new Controller();
  ctrl.handle({ weight: 2 });
  return <Button label={props.title} />;
};

export async function loadDynamic(name: string) {
  return import(name);
}

export function dangerousEval(src: string) {
  return eval(src);
}
`;

    const knownFiles = new Set([
      '/repo/src/app.tsx',
      '/repo/src/math.ts',
      '/repo/src/format.ts',
      '/repo/src/barrel.ts',
      '/repo/src/ui/button.tsx',
    ]);

    const ctx: LanguageProviderContext = {
      filePath: '/repo/src/app.tsx',
      workspaceRoot: '/repo',
      relativePath: 'src/app.tsx',
      content: code,
      contentHash: makeHash(code),
      knownFiles,
      workspacePackages: new Map(),
      tsconfigMappings: [
        {
          tsconfigDir: '/repo',
          baseUrl: '.',
          paths: { '@ui/*': ['src/ui/*'] },
        },
      ],
    };

    const facts = provider!.parseFile(ctx);

    const symbolNames = facts.symbols.map(
      (s) => `${s.kind}:${s.qualifiedName}`,
    );
    expect(symbolNames).toContain('interface:AppProps');
    expect(symbolNames).toContain('enum:Status');
    expect(symbolNames).toContain('type:AppId');
    expect(symbolNames).toContain('class:Controller');
    expect(symbolNames).toContain('method:Controller.handle');
    expect(symbolNames).toContain('function:AppView');
    expect(symbolNames).toContain('function:loadDynamic');
    expect(symbolNames).toContain('function:dangerousEval');

    const mathImport = facts.imports.find((i) => i.specifier === './math.js');
    expect(mathImport?.resolvedFilePath).toBe('/repo/src/math.ts');
    expect(mathImport?.resolutionStatus).toBe('statically_resolved');
    expect(mathImport?.importedNames).toContain('computeScore');

    const aliasImport = facts.imports.find((i) => i.specifier === '@ui/button');
    expect(aliasImport?.resolvedFilePath).toBe('/repo/src/ui/button.tsx');
    expect(aliasImport?.resolutionStatus).toBe('statically_resolved');

    const reactImport = facts.imports.find((i) => i.specifier === 'react');
    expect(reactImport?.resolvedFilePath).toBeUndefined();
    expect(reactImport?.resolutionStatus).toBe('unresolved');

    const reExports = facts.exports.filter((e) => e.isReExport);
    expect(reExports).toHaveLength(2);
    expect(reExports[0].resolvedTargetFilePath).toBe('/repo/src/format.ts');
    expect(reExports[1].isNamespaceReExport).toBe(true);
    expect(reExports[1].resolvedTargetFilePath).toBe('/repo/src/barrel.ts');

    expect(facts.calls.some((c) => c.calleeName === 'computeScore')).toBe(true);
    expect(facts.calls.some((c) => c.calleeName === 'Button')).toBe(true);
    expect(facts.calls.some((c) => c.calleeName === 'Controller')).toBe(true);

    const reasons = facts.unresolved.map((u) => u.reason);
    expect(reasons).toContain('external_package');
    expect(reasons).toContain('dynamic_import');
    expect(reasons).toContain('reflection_or_eval');
  });

  it('does not link imports shadowed by local variables but still links outer-scope calls', () => {
    const provider = new TypeScriptLanguageProvider();
    const code = `import { execute } from './commands.js';
export function localShadow(): void {
  const execute = () => undefined;
  execute();
}
export function blockShadow(): void {
  if (true) {
    const execute = () => undefined;
    execute();
  }
  execute();
}`;
    const facts = provider.parseFile({
      filePath: '/repo/src/consumer.ts',
      workspaceRoot: '/repo',
      relativePath: 'src/consumer.ts',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set(['/repo/src/consumer.ts', '/repo/src/commands.ts']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(
      facts.calls.filter((call) => call.calleeName === 'execute'),
    ).toHaveLength(1);
    expect(facts.calls.some((call) => call.isDynamic)).toBe(false);
  });
  it('does not link shadowed namespace roots to imported calls or JSX members', () => {
    const provider = new TypeScriptLanguageProvider();
    const code = `import * as tools from './tools.js';
export function run(tools: { execute(): void; Button: (props: object) => null }) {
  tools.execute();
  return <tools.Button />;
}`;
    const facts = provider.parseFile({
      filePath: '/repo/src/consumer.tsx',
      workspaceRoot: '/repo',
      relativePath: 'src/consumer.tsx',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set(['/repo/src/consumer.tsx', '/repo/src/tools.ts']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(facts.calls.some((call) => call.calleeName === 'execute')).toBe(
      false,
    );
    expect(facts.calls.some((call) => call.calleeName === 'Button')).toBe(
      false,
    );
    expect(facts.references.some((ref) => ref.symbolName === 'execute')).toBe(
      false,
    );
    expect(facts.references.some((ref) => ref.symbolName === 'Button')).toBe(
      false,
    );
  });

  it('does not link a parameter-shadowed import as a call to the imported symbol', () => {
    const provider = new TypeScriptLanguageProvider();
    const code =
      "import { execute } from './commands.js';\nexport function run(execute: () => void): void {\n  execute();\n}";
    const facts = provider.parseFile({
      filePath: '/repo/src/consumer.ts',
      workspaceRoot: '/repo',
      relativePath: 'src/consumer.ts',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set(['/repo/src/consumer.ts', '/repo/src/commands.ts']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(facts.imports[0]?.importedNames).toContain('execute');
    expect(facts.calls.some((call) => call.calleeName === 'execute')).toBe(
      false,
    );
    expect(facts.calls.some((call) => call.isDynamic)).toBe(false);
    expect(facts.references.some((ref) => ref.symbolName === 'execute')).toBe(
      false,
    );
  });

  it('keeps generic type parameters and switch-case lexical bindings out of imported edges', () => {
    const provider = new TypeScriptLanguageProvider();
    const code = `import type { Result } from './types.js';
import { execute } from './commands.js';
type Wrapper<Result> = Result;
export function outside(): void { execute(); }
export function switchScope(): void {
  switch (1) {
    case 1:
      const execute = () => undefined;
      execute();
      break;
  }
  execute();
}`;
    const facts = provider.parseFile({
      filePath: '/repo/src/consumer.ts',
      workspaceRoot: '/repo',
      relativePath: 'src/consumer.ts',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set([
        '/repo/src/consumer.ts',
        '/repo/src/types.ts',
        '/repo/src/commands.ts',
      ]),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(facts.references.some((ref) => ref.symbolName === 'Result')).toBe(
      false,
    );
    expect(
      facts.calls.filter((call) => call.calleeName === 'execute'),
    ).toHaveLength(2);
  });

  it('handles shadowed constructors/JSX, type signatures without bodies, and for-loops without initializers', () => {
    const provider = new TypeScriptLanguageProvider();
    const code = `import { Widget, Box } from './ui.js';
export type Factory = new (Widget: string) => void;
export function render(
  Widget: new () => unknown,
  Box: (props: Record<string, never>) => null,
) {
  for (; false;) {
    break;
  }
  const instance = new Widget();
  return <Box />;
}`;
    const facts = provider.parseFile({
      filePath: '/repo/src/consumer.tsx',
      workspaceRoot: '/repo',
      relativePath: 'src/consumer.tsx',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set(['/repo/src/consumer.tsx', '/repo/src/ui.ts']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(facts.calls.some((call) => call.calleeName === 'Widget')).toBe(
      false,
    );
    expect(facts.calls.some((call) => call.calleeName === 'Box')).toBe(false);
    expect(facts.references.some((ref) => ref.symbolName === 'Widget')).toBe(
      false,
    );
    expect(facts.references.some((ref) => ref.symbolName === 'Box')).toBe(
      false,
    );
  });

  it('retains import aliases and marks local exports declared in any order', () => {
    const provider = new TypeScriptLanguageProvider();
    const code = `
export { original as renamed };
function original(): number { return 1; }
`;
    const facts = provider.parseFile({
      filePath: '/repo/src/exports.ts',
      workspaceRoot: '/repo',
      relativePath: 'src/exports.ts',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set(['/repo/src/exports.ts']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(facts.symbols.find((s) => s.name === 'original')?.exported).toBe(
      true,
    );

    const importCode = `import { renamed as localAlias } from './exports.js';\nlocalAlias();`;
    const importFacts = provider.parseFile({
      filePath: '/repo/src/consumer.ts',
      workspaceRoot: '/repo',
      relativePath: 'src/consumer.ts',
      content: importCode,
      contentHash: makeHash(importCode),
      knownFiles: new Set(['/repo/src/consumer.ts', '/repo/src/exports.ts']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(importFacts.imports[0]?.importedBindings).toEqual([
      { importedName: 'renamed', localName: 'localAlias' },
    ]);
  });

  it('selects separate import/require export conditions and enforces package export boundaries', () => {
    const provider = new TypeScriptLanguageProvider();
    const workspacePackages = new Map([
      [
        '@acme/shared',
        {
          packageName: '@acme/shared',
          packageDir: '/repo/packages/shared',
          manifestPath: '/repo/packages/shared/package.json',
          exportsMap: {
            '.': {
              node: {
                import: './esm/index.js',
                require: './cjs/index.cjs',
              },
              default: './fallback/index.js',
            },
            './public/*': './src/public/*.js',
          },
        },
      ],
    ]);
    const knownFiles = new Set([
      '/repo/packages/app/src/main.ts',
      '/repo/packages/shared/esm/index.js',
      '/repo/packages/shared/cjs/index.cjs',
      '/repo/packages/shared/fallback/index.js',
      '/repo/packages/shared/src/private.js',
    ]);
    const parse = (content: string) =>
      provider.parseFile({
        filePath: '/repo/packages/app/src/main.ts',
        workspaceRoot: '/repo',
        relativePath: 'packages/app/src/main.ts',
        content,
        contentHash: makeHash(content),
        knownFiles,
        workspacePackages,
        tsconfigMappings: [],
      });

    expect(
      parse("import { value } from '@acme/shared';").imports[0]
        ?.resolvedFilePath,
    ).toBe('/repo/packages/shared/esm/index.js');
    expect(
      parse("const value = require('@acme/shared');").imports[0]
        ?.resolvedFilePath,
    ).toBe('/repo/packages/shared/cjs/index.cjs');
    const privateImport = parse(
      "import { value } from '@acme/shared/private';",
    );
    expect(privateImport.imports[0]?.resolvedFilePath).toBeUndefined();
    expect(privateImport.imports[0]?.resolutionStatus).toBe('unresolved');
  });

  it('does not fall back to a generic src/index when an explicit export target is missing', () => {
    const provider = new TypeScriptLanguageProvider();
    const code = "import { value } from '@acme/shared';";
    const facts = provider.parseFile({
      filePath: '/repo/packages/app/src/main.ts',
      workspaceRoot: '/repo',
      relativePath: 'packages/app/src/main.ts',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set([
        '/repo/packages/app/src/main.ts',
        '/repo/packages/shared/src/index.ts',
      ]),
      workspacePackages: new Map([
        [
          '@acme/shared',
          {
            packageName: '@acme/shared',
            packageDir: '/repo/packages/shared',
            manifestPath: '/repo/packages/shared/package.json',
            exportsMap: { '.': './lib/missing.js' },
          },
        ],
      ]),
      tsconfigMappings: [],
    });
    expect(facts.imports[0]?.resolvedFilePath).toBeUndefined();
    expect(facts.imports[0]?.resolutionStatus).toBe('unresolved');
  });

  it('resolves wildcard workspace package export subpaths', () => {
    const provider = new TypeScriptLanguageProvider();
    const code = "import { render } from '@acme/shared/features/card';";
    const facts = provider.parseFile({
      filePath: '/repo/packages/app/src/main.ts',
      workspaceRoot: '/repo',
      relativePath: 'packages/app/src/main.ts',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set([
        '/repo/packages/app/src/main.ts',
        '/repo/packages/shared/src/features/card.ts',
      ]),
      workspacePackages: new Map([
        [
          '@acme/shared',
          {
            packageName: '@acme/shared',
            packageDir: '/repo/packages/shared',
            manifestPath: '/repo/packages/shared/package.json',
            exportsMap: { './features/*': './src/features/*.ts' },
          },
        ],
      ]),
      tsconfigMappings: [],
    });
    expect(facts.imports[0]?.resolvedFilePath).toBe(
      '/repo/packages/shared/src/features/card.ts',
    );
  });

  it('resolves monorepo workspace package imports via JsonManifestProvider', () => {
    const registry = makeRegistry();
    const manifestProvider = registry.getProvider(
      '/repo/packages/core/package.json',
    );
    expect(manifestProvider?.id).toBe('json-manifest');

    const pkgJson = JSON.stringify({
      name: '@m31a/core',
      main: 'dist/index.js',
    });
    const manifestFacts = manifestProvider!.parseFile({
      filePath: '/repo/packages/core/package.json',
      workspaceRoot: '/repo',
      relativePath: 'packages/core/package.json',
      content: pkgJson,
      contentHash: makeHash(pkgJson),
      knownFiles: new Set(['/repo/packages/core/src/index.ts']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(manifestFacts.manifest?.packageName).toBe('@m31a/core');
    expect(manifestFacts.manifest?.mainEntry).toBe('dist/index.js');

    const tsProvider = registry.getProvider('/repo/packages/cli/src/main.ts');
    const cliCode = `import { run } from '@m31a/core';\nrun();\n`;
    const cliFacts = tsProvider!.parseFile({
      filePath: '/repo/packages/cli/src/main.ts',
      workspaceRoot: '/repo',
      relativePath: 'packages/cli/src/main.ts',
      content: cliCode,
      contentHash: makeHash(cliCode),
      knownFiles: new Set([
        '/repo/packages/cli/src/main.ts',
        '/repo/packages/core/src/index.ts',
      ]),
      workspacePackages: new Map([
        [
          '@m31a/core',
          {
            packageName: '@m31a/core',
            packageDir: '/repo/packages/core',
            manifestPath: '/repo/packages/core/package.json',
            mainEntry: 'dist/index.js',
          },
        ],
      ]),
      tsconfigMappings: [],
    });

    const coreImport = cliFacts.imports.find(
      (i) => i.specifier === '@m31a/core',
    );
    expect(coreImport?.resolvedFilePath).toBe(
      '/repo/packages/core/src/index.ts',
    );
    expect(coreImport?.resolutionStatus).toBe('partially_resolved');
  });

  it('discloses unresolved package-based and missing tsconfig extends targets', () => {
    const provider = new JsonManifestProvider();
    const code = JSON.stringify({
      extends: ['@tsconfig/node20/tsconfig.json', './missing.base.json'],
      compilerOptions: {},
    });
    const facts = provider.parseFile({
      filePath: '/repo/tsconfig.json',
      workspaceRoot: '/repo',
      relativePath: 'tsconfig.json',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set(['/repo/tsconfig.json']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(facts.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          specifierOrName: '@tsconfig/node20/tsconfig.json',
          reason: 'external_package',
        }),
        expect.objectContaining({
          specifierOrName: './missing.base.json',
          reason: 'missing_target',
        }),
      ]),
    );
  });
  it('extracts nested conditional package export targets', () => {
    const provider = new JsonManifestProvider();
    const code = JSON.stringify({
      name: '@acme/shared',
      exports: {
        './features/*': {
          node: {
            import: {
              types: './types/features/*.d.ts',
              default: './src/features/*.js',
            },
          },
          default: './src/features/*.js',
        },
      },
    });
    const facts = provider.parseFile({
      filePath: '/repo/packages/shared/package.json',
      workspaceRoot: '/repo',
      relativePath: 'packages/shared/package.json',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set(),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    expect(facts.manifest?.exportsMap).toEqual({
      './features/*': {
        node: {
          import: {
            types: './types/features/*.d.ts',
            default: './src/features/*.js',
          },
        },
        default: './src/features/*.js',
      },
    });
  });

  it('extracts Python symbols, imports, calls, tests, and flags dynamic constructs', () => {
    const registry = makeRegistry();
    const provider = registry.getProvider('/repo/tests/test_calc.py');
    expect(provider?.id).toBe('python-lexical');

    const pyCode = `
import importlib
from .calc import add

class Calculator:
    def multiply(self, a, b):
        return add(a, b)

def test_add():
    calc = Calculator()
    assert calc.multiply(2, 3) == 5

def load_plugin(name):
    return importlib.import_module(name)
`;

    const facts = provider!.parseFile({
      filePath: '/repo/tests/test_calc.py',
      workspaceRoot: '/repo',
      relativePath: 'tests/test_calc.py',
      content: pyCode,
      contentHash: makeHash(pyCode),
      knownFiles: new Set(['/repo/tests/test_calc.py', '/repo/tests/calc.py']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });

    expect(facts.isTestFile).toBe(true);
    expect(facts.symbols.map((s) => s.qualifiedName)).toEqual([
      'Calculator',
      'Calculator.multiply',
      'test_add',
      'load_plugin',
    ]);
    const calcImport = facts.imports.find((i) => i.specifier === '.calc');
    expect(calcImport?.resolvedFilePath).toBe('/repo/tests/calc.py');
    expect(calcImport?.resolutionStatus).toBe('statically_resolved');
    expect(facts.testCases.map((t) => t.name)).toContain('test_add');
    expect(facts.unresolved.some((u) => u.reason === 'dynamic_import')).toBe(
      true,
    );
  });

  it('preserves Python import aliases and resolves relative package submodules', () => {
    const provider = new PythonLanguageProvider();
    const code =
      'from .calculator import add as sum_values\nfrom . import helpers as helper_mod\nfrom pkg import helpers as absolute_helper\nimport external_pkg as ep\n\ndef calculate():\n    return sum_values(1, 2)\n\ndef invoke_helper():\n    return helper_mod.submodule.run()\n\ndef invoke_absolute():\n    return absolute_helper.submodule.run()\n';
    const facts = provider.parseFile({
      filePath: '/repo/pkg/test_calc.py',
      workspaceRoot: '/repo',
      relativePath: 'pkg/test_calc.py',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set([
        '/repo/pkg/test_calc.py',
        '/repo/pkg/__init__.py',
        '/repo/pkg/calculator.py',
        '/repo/pkg/helpers.py',
      ]),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });
    const calculatorImport = facts.imports.find(
      (item) => item.specifier === '.calculator',
    );
    expect(calculatorImport?.importedBindings).toEqual([
      { importedName: 'add', localName: 'sum_values' },
    ]);
    expect(calculatorImport?.resolvedFilePath).toBe('/repo/pkg/calculator.py');
    const helperImport = facts.imports.find(
      (item) => item.specifier === '.helpers',
    );
    expect(helperImport?.importedNames).toEqual(['*']);
    expect(helperImport?.namespaceAlias).toBe('helper_mod');
    expect(helperImport?.resolvedFilePath).toBe('/repo/pkg/helpers.py');
    const absoluteHelperImport = facts.imports.find(
      (item) => item.specifier === 'pkg.helpers',
    );
    expect(absoluteHelperImport?.namespaceAlias).toBe('absolute_helper');
    expect(absoluteHelperImport?.resolvedFilePath).toBe('/repo/pkg/helpers.py');
    expect(
      facts.calls.some(
        (call) =>
          call.calleeName === 'run' && call.qualifier === 'absolute_helper',
      ),
    ).toBe(true);
    const externalImport = facts.imports.find(
      (item) => item.specifier === 'external_pkg',
    );
    expect(externalImport?.importedBindings).toEqual([
      { importedName: '*', localName: 'ep' },
    ]);
    expect(externalImport?.namespaceAlias).toBe('ep');
    expect(
      facts.calls.some(
        (call) => call.calleeName === 'run' && call.qualifier === 'helper_mod',
      ),
    ).toBe(true);
  });

  it('records TypeScript parser diagnostics with source locations', () => {
    const provider = new TypeScriptLanguageProvider();
    const code = 'export const broken: = 1;';
    const facts = provider.parseFile({
      filePath: '/repo/src/broken.ts',
      workspaceRoot: '/repo',
      relativePath: 'src/broken.ts',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set(['/repo/src/broken.ts']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });

    const parseError = facts.unresolved.find(
      (item) => item.reason === 'parse_error',
    );
    expect(parseError).toBeDefined();
    expect(parseError?.specifierOrName.startsWith('TS')).toBe(true);
    expect(parseError?.location?.startLine).toBe(1);
    expect(parseError?.detail).toContain('TypeScript parser diagnostic');
    expect(facts.unsupportedSyntax.length).toBeGreaterThan(0);
  });

  it('does not misclassify regex/member .test(), .eval(), or .require() calls as test files or global eval/require', () => {
    const provider = new TypeScriptLanguageProvider();
    const code = `
export function validateId(id: string, helper: { nested: { test(s: string): boolean; eval(s: string): void; require(s: string): void } }): boolean {
  if (!/^[a-z]+$/.test(id)) return false;
  helper.nested.eval('x');
  helper.nested.require('./dep');
  return helper.nested.test(id);
}
`;
    const facts = provider.parseFile({
      filePath: '/repo/src/validator.ts',
      workspaceRoot: '/repo',
      relativePath: 'src/validator.ts',
      content: code,
      contentHash: makeHash(code),
      knownFiles: new Set(['/repo/src/validator.ts']),
      workspacePackages: new Map(),
      tsconfigMappings: [],
    });

    expect(facts.isTestFile).toBe(false);
    expect(facts.testCases).toEqual([]);
    expect(facts.imports).toEqual([]);
    expect(
      facts.unresolved.some(
        (u) =>
          u.reason === 'reflection_or_eval' || u.reason === 'dynamic_import',
      ),
    ).toBe(false);
  });

  it('discloses unsupported file types transparently', () => {
    const registry = makeRegistry();
    expect(registry.getProvider('/repo/src/main.rs')).toBeUndefined();
    const unsupported = registry.createUnsupportedFacts({
      filePath: '/repo/src/main.rs',
      workspaceRoot: '/repo',
      relativePath: 'src/main.rs',
      contentHash: 'abc',
    });
    expect(unsupported.providerId).toBe('unsupported');
    expect(unsupported.unresolved[0]?.reason).toBe('unsupported_language');
  });
});
