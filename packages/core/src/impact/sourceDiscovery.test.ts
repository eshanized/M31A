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
import { createImpactSettings } from './config.js';
import { ImpactSourceDiscovery } from './sourceDiscovery.js';

describe('ImpactSourceDiscovery', () => {
  let tempRoot: string;
  let workspaceA: string;
  let workspaceB: string;
  let outsideDir: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-impact-discovery-'));
    tempRoot = await fs.realpath(tempRoot);
    workspaceA = path.join(tempRoot, 'workspace-a');
    workspaceB = path.join(tempRoot, 'workspace-b');
    outsideDir = path.join(tempRoot, 'outside');
    await fs.mkdir(workspaceA, { recursive: true });
    await fs.mkdir(workspaceB, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('discovers files across multiple workspace roots and skips ignored directories', async () => {
    await fs.mkdir(path.join(workspaceA, '.git'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceA, '.gitignore'),
      'ignored_dir/\n*.log\n',
    );
    await fs.writeFile(path.join(workspaceA, '.m31aignore'), 'secret.ts\n');
    await fs.mkdir(path.join(workspaceA, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceA, 'src/index.ts'),
      'export const a = 1;\n',
    );
    await fs.writeFile(path.join(workspaceA, 'secret.ts'), 'secret');
    await fs.writeFile(path.join(workspaceA, 'debug.log'), 'log');
    await fs.mkdir(path.join(workspaceA, 'ignored_dir'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceA, 'ignored_dir/skip.ts'),
      'export const x = 1;',
    );
    await fs.mkdir(path.join(workspaceA, 'node_modules/pkg'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(workspaceA, 'node_modules/pkg/index.js'),
      'module.exports = {};',
    );
    await fs.mkdir(path.join(workspaceA, 'dist'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceA, 'dist/index.js'),
      'export const a = 1;',
    );

    await fs.mkdir(path.join(workspaceB, 'lib'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceB, 'lib/helper.ts'),
      'export const b = 2;\n',
    );

    const context = new WorkspaceContext(workspaceA, [workspaceB]);
    const discovery = new ImpactSourceDiscovery(createImpactSettings());
    const result = await discovery.discover(context);

    const rels = result.files.map((f) => f.relativePath);
    expect(rels).toContain('src/index.ts');
    expect(rels).toContain('lib/helper.ts');
    expect(rels).not.toContain('secret.ts');
    expect(rels).not.toContain('debug.log');
    expect(rels).not.toContain('ignored_dir/skip.ts');
    expect(rels).not.toContain('node_modules/pkg/index.js');
    expect(rels).not.toContain('dist/index.js');
  });

  it('rejects symlinks that escape the workspace root', async () => {
    await fs.mkdir(path.join(workspaceA, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceA, 'src/ok.ts'),
      'export const ok = true;\n',
    );
    const outsideSecret = path.join(outsideDir, 'outside.ts');
    await fs.writeFile(outsideSecret, 'export const leaked = true;\n');

    await fs.symlink(
      outsideSecret,
      path.join(workspaceA, 'src/escape-link.ts'),
    );

    const context = new WorkspaceContext(workspaceA);
    const discovery = new ImpactSourceDiscovery(createImpactSettings());
    const result = await discovery.discover(context);

    const rels = result.files.map((f) => f.relativePath);
    expect(rels).toEqual(['src/ok.ts']);
    expect(result.skipped.symlinkEscapes).toBeGreaterThanOrEqual(1);
  });

  it('respects custom excludePatterns, maxFileSizeBytes, and binary rejection', async () => {
    await fs.mkdir(path.join(workspaceA, 'src'), { recursive: true });
    await fs.writeFile(path.join(workspaceA, 'src/main.ts'), 'export {};\n');
    await fs.writeFile(
      path.join(workspaceA, 'src/generated.gen.ts'),
      'export {};\n',
    );
    await fs.writeFile(path.join(workspaceA, 'src/huge.ts'), 'x'.repeat(2048));
    await fs.writeFile(
      path.join(workspaceA, 'src/binary.dat'),
      Buffer.from([0x00, 0x01, 0x02, 0xff]),
    );

    const context = new WorkspaceContext(workspaceA);
    const discovery = new ImpactSourceDiscovery(
      createImpactSettings({
        excludePatterns: ['**/*.gen.ts'],
        maxFileSizeBytes: 512,
      }),
    );

    const result = await discovery.discover(context);
    const rels = result.files.map((f) => f.relativePath);
    expect(rels).toContain('src/main.ts');
    expect(rels).not.toContain('src/generated.gen.ts');

    const huge = await discovery.readSourceText(
      path.join(workspaceA, 'src/huge.ts'),
    );
    expect(huge).toEqual({ ok: false, reason: 'too_large' });

    const bin = await discovery.readSourceText(
      path.join(workspaceA, 'src/binary.dat'),
    );
    expect(bin).toEqual({ ok: false, reason: 'binary' });
  });

  it('supports cancellation via AbortSignal', async () => {
    await fs.writeFile(path.join(workspaceA, 'a.ts'), 'export const a = 1;');
    const context = new WorkspaceContext(workspaceA);
    const discovery = new ImpactSourceDiscovery(createImpactSettings());
    const controller = new AbortController();
    controller.abort();

    await expect(
      discovery.discover(context, controller.signal),
    ).rejects.toThrow('aborted');
  });

  it('respects customExcludes from user configuration', async () => {
    await fs.mkdir(path.join(workspaceA, 'src'), { recursive: true });
    await fs.mkdir(path.join(workspaceA, 'generated'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceA, 'src/main.ts'),
      'export const a = 1;\n',
    );
    await fs.writeFile(
      path.join(workspaceA, 'generated/auto.ts'),
      'export const b = 2;\n',
    );
    await fs.writeFile(
      path.join(workspaceA, 'src/manual.gen.ts'),
      'export const c = 3;\n',
    );

    const context = new WorkspaceContext(workspaceA);
    const discovery = new ImpactSourceDiscovery(
      createImpactSettings({
        customExcludes: ['**/generated/**', '**/*.gen.ts'],
      }),
    );

    const result = await discovery.discover(context);
    const rels = result.files.map((f) => f.relativePath);

    expect(rels).toContain('src/main.ts');
    expect(rels).not.toContain('generated/auto.ts');
    expect(rels).not.toContain('src/manual.gen.ts');
  });
});
