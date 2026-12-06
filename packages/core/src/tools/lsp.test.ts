/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Config } from '../config/config.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import { tmpdir } from '../utils/paths.js';
import { EditTool } from './edit.js';
import { LspTool } from './lsp.js';
import { ToolErrorType } from './tool-error.js';
import { LSP_TOOL_NAME, PLAN_MODE_TOOLS } from './tool-names.js';
import { Kind } from './tools.js';

const FIXTURE_SERVER_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'lsp',
  '__fixtures__',
  'mockLspServer.mjs',
);

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('LspTool integration', () => {
  let tempRoot: string;
  let repoDir: string;
  let outsideDir: string;
  let pidFile: string;
  let config: Config;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-lsp-tool-'));
    tempRoot = await fs.realpath(tempRoot);
    const homeDir = path.join(tempRoot, 'home');
    repoDir = path.join(tempRoot, 'repo');
    outsideDir = path.join(tempRoot, 'outside');
    pidFile = path.join(tempRoot, 'lsp.pid');

    await fs.mkdir(homeDir, { recursive: true });
    vi.stubEnv('M31A_HOME', homeDir);
    await fs.mkdir(path.join(repoDir, 'src'), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    await fs.writeFile(
      path.join(repoDir, 'package.json'),
      '{"name":"lsp-tool-test"}\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'src', 'index.ts'),
      'export function greet(name: string): string {\n  return `hi ${name}`;\n}\n',
    );
    await fs.writeFile(
      path.join(outsideDir, 'secret.ts'),
      'export const secret = 1;\n',
    );

    config = new Config({
      sessionId: 'lsp-tool-test-session',
      targetDir: repoDir,
      debugMode: false,
      cwd: repoDir,
      model: 'test-model',
      trustedFolder: true,
      lsp: {
        usePresets: false,
        servers: {
          mockTs: {
            command: process.execPath,
            args: [FIXTURE_SERVER_PATH, `--pid-file=${pidFile}`],
            extensions: ['.ts'],
            rootMarkers: ['package.json'],
          },
        },
      },
    });
    await config.initialize();
  });

  afterEach(async () => {
    await config.dispose();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('registers lsp in ToolRegistry with Kind.Search and Plan Mode eligibility', () => {
    const tool = config.getToolRegistry().getTool(LSP_TOOL_NAME);
    expect(tool).toBeInstanceOf(LspTool);
    expect(tool?.kind).toBe(Kind.Search);
    expect(PLAN_MODE_TOOLS).toContain(LSP_TOOL_NAME);

    const schema = tool?.getSchema();
    expect(schema?.name).toBe(LSP_TOOL_NAME);
    expect(schema?.parametersJsonSchema).toBeDefined();

    // Server must NOT start eagerly during Config.initialize()
    expect(config.getLspService().getServerStatuses()).toHaveLength(0);
  });

  it('executes all 14 LSP operations through buildAndExecute and disposes cleanly', async () => {
    const tool = config.getToolRegistry().getTool(LSP_TOOL_NAME);
    expect(tool).toBeDefined();
    const signal = new AbortController().signal;

    const ops = [
      {
        operation: 'definition',
        file_path: 'src/index.ts',
        line: 1,
        character: 17,
      },
      {
        operation: 'references',
        file_path: 'src/index.ts',
        line: 1,
        character: 17,
        include_declaration: true,
      },
      { operation: 'hover', file_path: 'src/index.ts', line: 1, character: 17 },
      { operation: 'document_symbols', file_path: 'src/index.ts' },
      { operation: 'workspace_symbols', query: 'greet' },
      {
        operation: 'implementation',
        file_path: 'src/index.ts',
        line: 1,
        character: 17,
      },
      {
        operation: 'type_definition',
        file_path: 'src/index.ts',
        line: 1,
        character: 17,
      },
      {
        operation: 'prepare_call_hierarchy',
        file_path: 'src/index.ts',
        line: 1,
        character: 17,
      },
      {
        operation: 'incoming_calls',
        file_path: 'src/index.ts',
        line: 1,
        character: 17,
      },
      {
        operation: 'outgoing_calls',
        file_path: 'src/index.ts',
        line: 1,
        character: 17,
      },
      { operation: 'diagnostics', file_path: 'src/index.ts' },
      {
        operation: 'completion',
        file_path: 'src/index.ts',
        line: 2,
        character: 10,
      },
      {
        operation: 'code_actions',
        file_path: 'src/index.ts',
        line: 1,
        character: 1,
      },
      {
        operation: 'rename_preview',
        file_path: 'src/index.ts',
        line: 1,
        character: 17,
        new_name: 'hello',
      },
    ];

    for (const args of ops) {
      const res = await tool!.buildAndExecute(args, signal);
      expect(res.error).toBeUndefined();
      expect(String(res.llmContent)).toContain(`Native LSP: ${args.operation}`);
    }

    // M31A EditTool modification is synchronized before next LSP request
    const editTool = new EditTool(config, createMockMessageBus());
    const editRes = await editTool.validateBuildAndExecute(
      {
        file_path: 'src/index.ts',
        instruction: 'Add ERROR_MARKER comment',
        old_string: '  return `hi ${name}`;',
        new_string: '  // ERROR_MARKER\n  return `hi ${name}`;',
      },
      signal,
    );
    expect(editRes.error).toBeUndefined();

    const diagAfterEdit = await tool!.buildAndExecute(
      { operation: 'diagnostics', file_path: 'src/index.ts' },
      signal,
    );
    expect(diagAfterEdit.error).toBeUndefined();
    expect(String(diagAfterEdit.llmContent)).toContain('MOCK001');

    const pid = Number(await fs.readFile(pidFile, 'utf8'));
    expect(isPidAlive(pid)).toBe(true);

    await config.dispose();
    await new Promise((r) => setTimeout(r, 100));
    expect(isPidAlive(pid)).toBe(false);
  });

  it('rejects invalid parameters, workspace escapes, and pre-aborted calls', async () => {
    const tool = new LspTool(config, createMockMessageBus());
    const signal = new AbortController().signal;

    const missingPos = await tool.validateBuildAndExecute(
      { operation: 'definition', file_path: 'src/index.ts' },
      signal,
    );
    expect(missingPos.error?.type).toBe(ToolErrorType.INVALID_TOOL_PARAMS);

    const missingNewName = await tool.validateBuildAndExecute(
      {
        operation: 'rename_preview',
        file_path: 'src/index.ts',
        line: 1,
        character: 17,
      },
      signal,
    );
    expect(missingNewName.error?.type).toBe(ToolErrorType.INVALID_TOOL_PARAMS);

    const outsideRes = await tool.validateBuildAndExecute(
      {
        operation: 'hover',
        file_path: path.join(outsideDir, 'secret.ts'),
        line: 1,
        character: 1,
      },
      signal,
    );
    expect(outsideRes.error?.type).toBe(ToolErrorType.PATH_NOT_IN_WORKSPACE);

    const ac = new AbortController();
    ac.abort();
    const aborted = await tool.validateBuildAndExecute(
      { operation: 'hover', file_path: 'src/index.ts', line: 1, character: 1 },
      ac.signal,
    );
    expect(aborted.error?.type).toBe(ToolErrorType.EXECUTION_FAILED);
  });
});
