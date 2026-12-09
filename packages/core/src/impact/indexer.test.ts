/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from '../utils/paths.js';
import { WorkspaceContext } from '../utils/workspaceContext.js';
import { ImpactIndexer } from './indexer.js';
import { makeFileNodeId } from './graph.js';

describe('ImpactIndexer & SemanticDependencyGraph', () => {
  let tempRoot: string;
  let repoDir: string;
  let extraRootDir: string;
  let indexFile: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-impact-indexer-'));
    tempRoot = await fs.realpath(tempRoot);
    repoDir = path.join(tempRoot, 'repo');
    extraRootDir = path.join(tempRoot, 'extra-root');
    indexFile = path.join(tempRoot, 'cache', 'impact-index.json');
    await fs.mkdir(path.join(repoDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(extraRootDir, 'shared'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('builds graph with cycles, barrel re-exports, duplicate symbols, and missing references', async () => {
    await fs.writeFile(
      path.join(repoDir, 'src/impl.ts'),
      `
export function calculate(x: number): number {
  return x * 2;
}
export function render(): string {
  return 'impl';
}
`,
    );
    await fs.writeFile(
      path.join(repoDir, 'src/barrel.ts'),
      `export { calculate } from './impl.js';\n`,
    );
    await fs.writeFile(
      path.join(repoDir, 'src/cycleA.ts'),
      `
import { pingB } from './cycleB.js';
export function pingA(n: number): number {
  return n > 0 ? pingB(n - 1) : 0;
}
`,
    );
    await fs.writeFile(
      path.join(repoDir, 'src/cycleB.ts'),
      `
import { pingA } from './cycleA.js';
export function pingB(n: number): number {
  return n > 0 ? pingA(n - 1) : 1;
}
`,
    );
    await fs.writeFile(
      path.join(repoDir, 'src/consumer.ts'),
      `
import { calculate } from './barrel.js';
import { missingHelper } from './missing.js';
export function render(): string {
  return String(calculate(3)) + String(missingHelper ?? '');
}
`,
    );

    const workspaceContext = new WorkspaceContext(repoDir);
    const indexer = new ImpactIndexer({
      workspaceContext,
      indexFilePath: indexFile,
    });

    const stats = await indexer.ensureIndexed();
    expect(stats.indexedFiles).toBe(5);
    expect(stats.parsedFiles).toBe(5);

    const graph = indexer.getGraph();
    // Duplicate symbol `render` exists in both impl.ts and consumer.ts
    const renderSymbols = graph.findSymbolsByName('render');
    expect(renderSymbols).toHaveLength(2);

    // Barrel resolution: consumer.ts calls calculate -> impl.ts#calculate
    const calcSymbols = graph.findSymbolsByName('calculate');
    expect(calcSymbols).toHaveLength(1);
    const incomingToCalc = graph.getIncomingEdges(calcSymbols[0].id);
    expect(
      incomingToCalc.some(
        (e) =>
          e.kind === 'calls' &&
          e.evidence.sourceFile.endsWith('src/consumer.ts'),
      ),
    ).toBe(true);

    // Cycle edges exist without infinite loops
    const pingASyms = graph.findSymbolsByName('pingA');
    const pingBSyms = graph.findSymbolsByName('pingB');
    expect(
      graph
        .getOutgoingEdges(pingASyms[0].id)
        .some((e) => e.to === pingBSyms[0].id && e.kind === 'calls'),
    ).toBe(true);
    expect(
      graph
        .getOutgoingEdges(pingBSyms[0].id)
        .some((e) => e.to === pingASyms[0].id && e.kind === 'calls'),
    ).toBe(true);

    // Missing reference is recorded transparently
    const unresolved = graph.getAllUnresolved();
    expect(
      unresolved.some(
        (u) =>
          u.reason === 'missing_target' && u.specifierOrName === './missing.js',
      ),
    ).toBe(true);

    indexer.dispose();
  });

  it('resolves aliased imports and local re-exports without inventing missing exports', async () => {
    await fs.writeFile(
      path.join(repoDir, 'src/exports.ts'),
      `export { original as renamed };
function original(): number { return 1; }
function hidden(): number { return 0; }
`,
    );
    await fs.writeFile(
      path.join(repoDir, 'src/consumer.ts'),
      `import { renamed as localAlias, hidden } from './exports.js';
export function run(): number { return localAlias(); }
`,
    );

    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
    });
    await indexer.ensureIndexed();
    const graph = indexer.getGraph();
    const original = graph.findSymbolsByName('original')[0];
    const run = graph.findSymbolsByName('run')[0];
    expect(original).toBeDefined();
    expect(run).toBeDefined();
    expect(
      graph
        .getOutgoingEdges(run.id)
        .some((edge) => edge.kind === 'calls' && edge.to === original.id),
    ).toBe(true);
    expect(
      graph
        .getAllUnresolved()
        .some(
          (item) =>
            item.reason === 'missing_target' &&
            item.specifierOrName === 'hidden from ./exports.js',
        ),
    ).toBe(true);
    indexer.dispose();
  });

  it('performs incremental updates, handles deletions/renames, and persists across restarts', async () => {
    const aPath = path.join(repoDir, 'src/a.ts');
    const bPath = path.join(repoDir, 'src/b.ts');
    await fs.writeFile(aPath, 'export function greet() { return "hi"; }\n');
    await fs.writeFile(
      bPath,
      'import { greet } from "./a.js";\nexport const out = greet();\n',
    );

    const workspaceContext = new WorkspaceContext(repoDir);
    const indexer1 = new ImpactIndexer({
      workspaceContext,
      indexFilePath: indexFile,
    });
    const first = await indexer1.ensureIndexed();
    expect(first.parsedFiles).toBe(2);
    expect(first.reusedCachedFiles).toBe(0);

    // Second run with no changes reuses cache
    const second = await indexer1.ensureIndexed();
    expect(second.parsedFiles).toBe(0);
    expect(second.reusedCachedFiles).toBe(2);
    indexer1.dispose();

    // New indexer instance loads persisted cache from disk
    const indexer2 = new ImpactIndexer({
      workspaceContext,
      indexFilePath: indexFile,
    });
    const third = await indexer2.ensureIndexed();
    expect(third.parsedFiles).toBe(0);
    expect(third.reusedCachedFiles).toBe(2);

    // Modify only a.ts
    await new Promise((r) => setTimeout(r, 20));
    await fs.writeFile(aPath, 'export function greet() { return "hello"; }\n');
    const fourth = await indexer2.ensureIndexed();
    expect(fourth.parsedFiles).toBe(1);
    expect(fourth.reusedCachedFiles).toBe(1);

    // Rename a.ts -> a_renamed.ts
    const renamedPath = path.join(repoDir, 'src/a_renamed.ts');
    await fs.rename(aPath, renamedPath);
    const fifth = await indexer2.ensureIndexed();
    expect(fifth.removedFiles).toBe(1);
    expect(fifth.renamedFiles).toBe(1);
    expect(
      indexer2
        .getGraph()
        .getFileNode(makeFileNodeId(aPath).replace('file:', '')),
    ).toBeUndefined();
    expect(indexer2.getGraph().getFileNode(renamedPath)).toBeDefined();

    // Delete b.ts via incremental patch
    await fs.rm(bPath);
    const sixth = await indexer2.updateFiles([], [bPath]);
    expect(sixth.removedFiles).toBe(1);
    expect(indexer2.getGraph().getFileNode(bPath)).toBeUndefined();

    indexer2.dispose();
  });

  it('applies ignore, exclusion, and symlink rules to incremental updates', async () => {
    const mainPath = path.join(repoDir, 'src/main.ts');
    const ignoredPath = path.join(repoDir, 'src/ignored.ts');
    const excludedPath = path.join(repoDir, 'src/generated.gen.ts');
    const outsidePath = path.join(extraRootDir, 'shared/outside.ts');
    const escapePath = path.join(repoDir, 'src/escape.ts');
    await fs.writeFile(path.join(repoDir, '.m31aignore'), 'src/ignored.ts\n');
    await fs.writeFile(mainPath, 'export const main = 1;\n');
    await fs.writeFile(ignoredPath, 'export const ignored = 1;\n');
    await fs.writeFile(excludedPath, 'export const generated = 1;\n');
    await fs.writeFile(outsidePath, 'export const outside = 1;\n');
    await fs.symlink(outsidePath, escapePath);

    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
      settings: { excludePatterns: ['**/*.gen.ts'] },
    });
    await indexer.ensureIndexed();
    const stats = await indexer.updateFiles(
      [ignoredPath, excludedPath, escapePath],
      [],
    );

    expect(indexer.getGraph().getFileNode(ignoredPath)).toBeUndefined();
    expect(indexer.getGraph().getFileNode(excludedPath)).toBeUndefined();
    expect(indexer.getGraph().getFileNode(escapePath)).toBeUndefined();
    expect(indexer.getGraph().getFileNode(mainPath)).toBeDefined();
    expect(stats.skippedIgnored).toBe(2);
    expect(stats.skippedSymlinkEscapes).toBe(1);
    indexer.dispose();
  });

  it('removes unreadable files and reparses dependents', async () => {
    const aPath = path.join(repoDir, 'src/a.ts');
    const bPath = path.join(repoDir, 'src/b.ts');
    await fs.writeFile(aPath, 'export function greet() { return "hi"; }');
    await fs.writeFile(
      bPath,
      'import { greet } from "./a.js"; export const out = greet();',
    );

    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
      settings: { maxFileSizeBytes: 128 },
    });
    await indexer.ensureIndexed();
    expect(indexer.getGraph().getSymbolsInFile(aPath)).toHaveLength(1);

    await fs.writeFile(aPath, 'x'.repeat(129));
    const stats = await indexer.updateFiles([aPath]);

    expect(stats.skippedBinaryOrOversized).toBe(1);
    expect(stats.removedFiles).toBe(1);
    expect(indexer.getGraph().getFileNode(aPath)).toBeUndefined();
    expect(indexer.getGraph().findSymbolsByName('greet')).toHaveLength(0);
    const hasMissingTarget = indexer
      .getGraph()
      .getAllUnresolved()
      .some(
        (item) =>
          item.sourceFile === bPath.replace(/\\/g, '/') &&
          item.reason === 'missing_target' &&
          item.specifierOrName === './a.js',
      );
    expect(hasMissingTarget).toBe(true);

    indexer.dispose();
  });

  it('inherits tsconfig baseUrl and path aliases from a workspace-relative extends chain', async () => {
    await fs.writeFile(
      path.join(repoDir, 'tsconfig.base.json'),
      JSON.stringify({
        compilerOptions: {
          baseUrl: '.',
          paths: { '@shared/*': ['src/shared/*'] },
        },
      }),
    );
    await fs.writeFile(
      path.join(repoDir, 'tsconfig.json'),
      JSON.stringify({
        extends: './tsconfig.base.json',
        compilerOptions: { strict: true },
      }),
    );
    await fs.mkdir(path.join(repoDir, 'src/shared'), { recursive: true });
    await fs.writeFile(
      path.join(repoDir, 'src/shared/value.ts'),
      'export const inherited = 1;\n',
    );
    const mainPath = path.join(repoDir, 'src/main.ts');
    await fs.writeFile(
      mainPath,
      'import { inherited } from "@shared/value"; export const result = inherited;\n',
    );

    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
    });
    await indexer.ensureIndexed();
    const importFact = indexer.getGraph().getFileFacts(mainPath)?.imports[0];
    expect(importFact?.resolvedFilePath?.endsWith('/src/shared/value.ts')).toBe(
      true,
    );
    indexer.dispose();
  });
  it('invalidates cached resolution when tsconfig.json changes and supports multi-root workspaces', async () => {
    await fs.writeFile(
      path.join(repoDir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: {} } }),
    );
    await fs.writeFile(
      path.join(repoDir, 'src/target.ts'),
      'export const val = 42;\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'src/main.ts'),
      'import { val } from "@alias/target";\nexport const x = val;\n',
    );
    await fs.writeFile(
      path.join(extraRootDir, 'shared/util.ts'),
      'export function utilFn() { return 1; }\n',
    );

    const workspaceContext = new WorkspaceContext(repoDir, [extraRootDir]);
    const indexer = new ImpactIndexer({
      workspaceContext,
      indexFilePath: indexFile,
    });

    const initial = await indexer.ensureIndexed();
    expect(initial.indexedFiles).toBe(4);
    // Before tsconfig alias is added, @alias/target is external_package
    expect(
      indexer
        .getGraph()
        .getAllUnresolved()
        .some((u) => u.specifierOrName === '@alias/target'),
    ).toBe(true);

    // Update tsconfig.json to add @alias/* mapping -> must invalidate configFingerprint & re-parse main.ts!
    await new Promise((r) => setTimeout(r, 20));
    await fs.writeFile(
      path.join(repoDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          baseUrl: '.',
          paths: { '@alias/*': ['src/*'] },
        },
      }),
    );

    const afterTsConfig = await indexer.ensureIndexed();
    expect(afterTsConfig.rebuiltFromScratch).toBe(true);
    expect(afterTsConfig.configFingerprint).not.toBe(initial.configFingerprint);

    const mainNodeId = makeFileNodeId(path.join(repoDir, 'src/main.ts'));
    const outgoing = indexer.getGraph().getOutgoingEdges(mainNodeId);
    expect(
      outgoing.some(
        (e) =>
          e.kind === 'imports' &&
          e.to === makeFileNodeId(path.join(repoDir, 'src/target.ts')),
      ),
    ).toBe(true);

    indexer.dispose();
  });

  it('recovers from corrupted index file and handles concurrent calls & cancellation safely', async () => {
    await fs.writeFile(
      path.join(repoDir, 'src/one.ts'),
      'export const one = 1;\n',
    );
    await fs.mkdir(path.dirname(indexFile), { recursive: true });
    await fs.writeFile(indexFile, '{corrupt json', 'utf8');

    const workspaceContext = new WorkspaceContext(repoDir);
    const indexer = new ImpactIndexer({
      workspaceContext,
      indexFilePath: indexFile,
    });

    const stats = await indexer.ensureIndexed();
    expect(stats.rebuiltFromScratch).toBe(true);
    expect(stats.recoveryNote).toContain('Malformed JSON');
    expect(stats.indexedFiles).toBe(1);

    // Concurrent calls should both resolve cleanly without throwing
    const [r1, r2] = await Promise.all([
      indexer.ensureIndexed(),
      indexer.ensureIndexed(),
    ]);
    expect(r1.indexedFiles).toBe(1);
    expect(r2.indexedFiles).toBe(1);

    // Pre-aborted signal fails without wiping existing graph
    const ac = new AbortController();
    ac.abort();
    await expect(indexer.ensureIndexed({ signal: ac.signal })).rejects.toThrow(
      'aborted',
    );
    expect(indexer.getGraph().getAllFileFacts()).toHaveLength(1);

    indexer.dispose();
  });

  it('detects same-size content changes when mtime is preserved', async () => {
    const sourcePath = path.join(repoDir, 'src/value.ts');
    await fs.writeFile(sourcePath, 'export const alpha = 1;\n');
    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
    });
    await indexer.ensureIndexed();
    const originalStat = await fs.stat(sourcePath);
    await fs.writeFile(sourcePath, 'export const bravo = 1;\n');
    await fs.utimes(sourcePath, originalStat.atime, originalStat.mtime);
    const stats = await indexer.ensureIndexed();
    expect(stats.parsedFiles).toBe(1);
    expect(indexer.getGraph().findSymbolsByName('alpha')).toHaveLength(0);
    expect(indexer.getGraph().findSymbolsByName('bravo')).toHaveLength(1);
    indexer.dispose();
  });

  it('re-resolves imports when a new higher-priority candidate is added', async () => {
    await fs.mkdir(path.join(repoDir, 'src/deep'), { recursive: true });
    const indexPath = path.join(repoDir, 'src/deep/index.ts');
    const consumerPath = path.join(repoDir, 'src/consumer.ts');
    const preferredPath = path.join(repoDir, 'src/deep.ts');
    await fs.writeFile(
      indexPath,
      'export function selected() { return "index"; }\n',
    );
    await fs.writeFile(
      consumerPath,
      'import { selected } from "./deep"; export const result = selected();\n',
    );
    const indexer = new ImpactIndexer({
      workspaceContext: new WorkspaceContext(repoDir),
      indexFilePath: indexFile,
    });
    await indexer.ensureIndexed();
    expect(
      indexer.getGraph().getFileFacts(consumerPath)?.imports[0]
        ?.resolvedFilePath,
    ).toBe(indexPath.replace(/\\/g, '/'));
    await fs.writeFile(
      preferredPath,
      'export function selected() { return "file"; }\n',
    );
    await indexer.ensureIndexed();
    expect(
      indexer.getGraph().getFileFacts(consumerPath)?.imports[0]
        ?.resolvedFilePath,
    ).toBe(preferredPath.replace(/\\/g, '/'));
    indexer.dispose();
  });
});
