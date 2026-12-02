/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Config } from '../config/config.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import { tmpdir } from '../utils/paths.js';
import { ImpactAnalysisTool } from './impact-analysis.js';
import { ToolErrorType } from './tool-error.js';
import { IMPACT_ANALYSIS_TOOL_NAME } from './tool-names.js';

describe('ImpactAnalysisTool', () => {
  let tempRoot: string;
  let repoDir: string;
  let outsideDir: string;
  let config: Config;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(tmpdir(), 'm31a-impact-tool-'));
    tempRoot = await fs.realpath(tempRoot);
    const homeDir = path.join(tempRoot, 'home');
    repoDir = path.join(tempRoot, 'repo');
    outsideDir = path.join(tempRoot, 'outside');
    await fs.mkdir(homeDir, { recursive: true });
    vi.stubEnv('M31A_HOME', homeDir);
    await fs.mkdir(path.join(repoDir, 'src'), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    await fs.writeFile(
      path.join(repoDir, 'src/core.ts'),
      'export function formatId(id: string): string { return id.trim(); }\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'src/consumer.ts'),
      'import { formatId } from "./core.js";\nexport function run(x: string) { return formatId(x); }\n',
    );
    await fs.writeFile(
      path.join(repoDir, 'src/consumer.test.ts'),
      'import { describe, it, expect } from "vitest";\nimport { run } from "./consumer.js";\ndescribe("run", () => { it("works", () => { expect(run(" a ")).toBe("a"); }); });\n',
    );
    await fs.writeFile(
      path.join(outsideDir, 'secret.ts'),
      'export const secret = 1;\n',
    );

    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
    });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    config = new Config({
      sessionId: 'test-session',
      targetDir: repoDir,
      debugMode: false,
      cwd: repoDir,
      model: 'test-model',
    });
    await config.initialize();
  });

  afterEach(async () => {
    await config.dispose();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('registers impact_analysis in ToolRegistry and executes symbol/file/explain/diff/status modes without IDE', async () => {
    const tool = config.getToolRegistry().getTool(IMPACT_ANALYSIS_TOOL_NAME);
    expect(tool).toBeInstanceOf(ImpactAnalysisTool);

    const abortSignal = new AbortController().signal;

    const symbolResult = await tool!.buildAndExecute(
      { mode: 'symbol', target: 'formatId' },
      abortSignal,
    );
    expect(symbolResult.error).toBeUndefined();
    expect(String(symbolResult.llmContent)).toContain('src/consumer.ts');
    expect(String(symbolResult.llmContent)).toContain('src/consumer.test.ts');

    const fileResult = await tool!.buildAndExecute(
      { mode: 'file', file_path: 'src/core.ts' },
      abortSignal,
    );
    expect(fileResult.error).toBeUndefined();
    expect(String(fileResult.llmContent)).toContain('src/consumer.ts');

    const explainResult = await tool!.buildAndExecute(
      {
        mode: 'explain',
        target: 'src/consumer.ts',
        explain_target: 'src/core.ts',
      },
      abortSignal,
    );
    expect(explainResult.error).toBeUndefined();
    expect(String(explainResult.llmContent)).toContain('Dependency Chains');

    // Modify core.ts and verify diff mode
    await fs.writeFile(
      path.join(repoDir, 'src/core.ts'),
      'export function formatId(id: string): string { return id.trim().toLowerCase(); }\n',
    );
    const diffResult = await tool!.buildAndExecute(
      { mode: 'diff' },
      abortSignal,
    );
    expect(diffResult.error).toBeUndefined();
    expect(String(diffResult.llmContent)).toContain('formatId');
    expect(String(diffResult.llmContent)).toContain('src/consumer.ts');

    const statusResult = await tool!.buildAndExecute(
      { mode: 'status' },
      abortSignal,
    );
    expect(statusResult.error).toBeUndefined();
    expect(String(statusResult.llmContent)).toContain('Index Coverage');
  });

  it('builds index coverage on a first status call when refresh is omitted', async () => {
    const tool = config.getToolRegistry().getTool(IMPACT_ANALYSIS_TOOL_NAME);
    const result = await tool!.buildAndExecute(
      { mode: 'status' },
      new AbortController().signal,
    );
    expect(result.error).toBeUndefined();
    const content = String(result.llmContent);
    expect(content).toContain('"indexedFiles": 3');
    expect(content).not.toContain('1970-01-01T00:00:00.000Z');
  });

  it('enforces parameter validation and workspace path boundaries', async () => {
    const tool = new ImpactAnalysisTool(config, createMockMessageBus());
    const abortSignal = new AbortController().signal;

    // Invalid params
    const badRes = await tool.validateBuildAndExecute(
      { mode: 'symbol' },
      abortSignal,
    );
    expect(badRes.error?.type).toBe(ToolErrorType.INVALID_TOOL_PARAMS);

    // Path outside workspace must be denied
    const outsideRes = await tool.validateBuildAndExecute(
      { mode: 'file', file_path: path.join(outsideDir, 'secret.ts') },
      abortSignal,
    );
    expect(outsideRes.error?.type).toBe(ToolErrorType.PATH_NOT_IN_WORKSPACE);

    // Pre-aborted execution fails cleanly
    const ac = new AbortController();
    ac.abort();
    const abortedRes = await tool.validateBuildAndExecute(
      { mode: 'file', file_path: 'src/core.ts' },
      ac.signal,
    );
    expect(abortedRes.error?.type).toBe(ToolErrorType.EXECUTION_FAILED);
  });
});
