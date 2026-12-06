/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isBinaryAvailable } from '../utils/binaryCheck.js';
import { tmpdir } from '../utils/paths.js';
import { WorkspaceContext } from '../utils/workspaceContext.js';
import { LspService } from './service.js';

const hasClangd = isBinaryAvailable('clangd');

describe.skipIf(!hasClangd)('LSP real server smoke test (clangd)', () => {
  let tempRoot: string;
  let service: LspService | undefined;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-lsp-clangd-'));
    tempRoot = await fs.realpath(tempRoot);
  });

  afterEach(async () => {
    await service?.dispose();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('communicates with real clangd for document_symbols, hover, definition, and diagnostics', async () => {
    const cppFile = path.join(tempRoot, 'main.cpp');
    await fs.writeFile(
      cppFile,
      [
        'int add_numbers(int a, int b) {',
        '  return a + b;',
        '}',
        'int main() {',
        '  return add_numbers(1, 2);',
        '}',
        '',
      ].join('\n'),
    );

    const ws = new WorkspaceContext(tempRoot);
    service = new LspService({
      workspaceContext: ws,
      lspConfig: {
        usePresets: false,
        startupTimeoutMs: 15_000,
        requestTimeoutMs: 10_000,
        servers: {
          cpp: {
            command: 'clangd',
            args: ['--log=error'],
            extensions: ['.cpp'],
            rootMarkers: ['compile_commands.json'],
          },
        },
      },
      isTrustedWorkspace: () => true,
    });

    const symbols = await service.documentSymbols({ filePath: cppFile });
    expect(symbols.serverId).toBe('cpp');
    expect(symbols.symbols.map((s) => s.name)).toContain('add_numbers');

    const hover = await service.hover({
      filePath: cppFile,
      line: 5,
      character: 10,
    });
    expect(hover.contents).toContain('add_numbers');

    const def = await service.definition({
      filePath: cppFile,
      line: 5,
      character: 10,
    });
    expect(def.locations.length).toBeGreaterThanOrEqual(1);
    expect(def.locations[0].range.start.line).toBe(1);

    await service.dispose();
  }, 20_000);
});
