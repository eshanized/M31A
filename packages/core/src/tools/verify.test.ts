/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../config/config.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { PolicyDecision } from '../policy/types.js';
import { ShellExecutionService } from '../services/shellExecutionService.js';
import { SHELL_TOOL_NAME, VERIFY_TOOL_NAME } from './tool-names.js';
import { ToolErrorType } from './tool-error.js';
import { VerifyTool } from './verify.js';

const tempDirs: string[] = [];

function makeWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-verify-tool-'));
  tempDirs.push(dir);
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ scripts: { test: 'vitest run', lint: 'eslint .' } }),
  );
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('VerifyTool', () => {
  const messageBus = {} as MessageBus;

  it('discovers recipes read-only without confirmation when discover_only is true', async () => {
    const root = makeWorkspace();
    const policyCheck = vi.fn();
    const config = {
      getTargetDir: () => root,
      getModel: () => 'default',
      getPolicyEngine: () => ({ check: policyCheck }),
    } as unknown as Config;

    const tool = new VerifyTool(config, messageBus);
    const inv = tool.build({ discover_only: true });
    expect(await inv.shouldConfirmExecute(new AbortController().signal)).toBe(
      false,
    );
    const result = await inv.execute({
      abortSignal: new AbortController().signal,
    });
    expect(result.error).toBeUndefined();
    expect(String(result.llmContent)).toContain('npm test');
    expect(policyCheck).not.toHaveBeenCalled();
  });

  it('evaluates discovered commands using run_shell_command policy semantics and denies when blocked', async () => {
    const root = makeWorkspace();
    const policyCheck = vi.fn().mockResolvedValue({
      decision: PolicyDecision.DENY,
      rule: { denyMessage: 'Blocked in plan mode' },
    });
    const config = {
      getTargetDir: () => root,
      getModel: () => 'default',
      getPolicyEngine: () => ({ check: policyCheck }),
    } as unknown as Config;

    const tool = new VerifyTool(config, messageBus);
    const inv = tool.build({ category: 'test' });
    await expect(
      inv.shouldConfirmExecute(new AbortController().signal),
    ).rejects.toThrow('Blocked in plan mode');

    expect(policyCheck).toHaveBeenCalledWith(
      { name: SHELL_TOOL_NAME, args: { command: 'npm test' } },
      undefined,
      undefined,
      undefined,
    );

    const execResult = await inv.execute({
      abortSignal: new AbortController().signal,
    });
    expect(execResult.error?.type).toBe(ToolErrorType.PERMISSION_DENIED);
  });

  it('requests exec confirmation when run_shell_command policy returns ASK_USER', async () => {
    const root = makeWorkspace();
    const policyCheck = vi.fn().mockResolvedValue({
      decision: PolicyDecision.ASK_USER,
    });
    const config = {
      getTargetDir: () => root,
      getModel: () => 'default',
      getPolicyEngine: () => ({ check: policyCheck }),
    } as unknown as Config;

    const tool = new VerifyTool(config, messageBus);
    const inv = tool.build({ category: 'test' });
    const confirm = await inv.shouldConfirmExecute(
      new AbortController().signal,
    );
    expect(confirm).not.toBe(false);
    if (confirm && confirm.type === 'exec') {
      expect(confirm.command).toBe('npm test');
    }
  });

  it('executes allowed commands via ShellExecutionService and emits verification_meta with mutationEpoch', async () => {
    const root = makeWorkspace();
    const policyCheck = vi.fn().mockResolvedValue({
      decision: PolicyDecision.ALLOW,
    });
    const executeSpy = vi
      .spyOn(ShellExecutionService, 'execute')
      .mockResolvedValue({
        pid: 123,
        result: Promise.resolve({
          output: 'FAIL src/a.test.ts > suite > fails\nAssertionError: boom\n',
          exitCode: 1,
          signal: null,
          error: null,
          aborted: false,
          pid: 123,
          executionMethod: 'child_process',
        }),
      });

    const config = {
      getTargetDir: () => root,
      getModel: () => 'default',
      getPolicyEngine: () => ({ check: policyCheck }),
      getM31aClient: () => ({
        getTaskExecutionController: () => ({
          getActiveTask: () => ({ mutationEpoch: 7 }),
        }),
      }),
    } as unknown as Config;

    const tool = new VerifyTool(config, messageBus);
    expect(tool.name).toBe(VERIFY_TOOL_NAME);
    const inv = tool.build({
      category: 'test',
      targeted: true,
      files: ['src/a.ts'],
    });
    const result = await inv.execute({
      abortSignal: new AbortController().signal,
      shellExecutionConfig: {} as never,
    });

    expect(executeSpy).toHaveBeenCalledWith(
      'npx vitest related --run src/a.ts',
      root,
      expect.any(Function),
      expect.any(AbortSignal),
      false,
      expect.objectContaining({
        discoverLoginShellPath: true,
      }),
    );
    expect(result.error?.type).toBe(ToolErrorType.EXECUTION_FAILED);
    const content = String(result.llmContent);
    expect(content).toContain('<!-- verification_meta: ');
    expect(content).toContain('"mutationEpoch":7');
    expect(content).toContain('"scope":"targeted"');
    expect(content).toContain('"failureCount":1');
  });

  it('still enforces run_shell_command DENY when forcedDecision is ALLOW', async () => {
    const root = makeWorkspace();
    const policyCheck = vi.fn().mockResolvedValue({
      decision: PolicyDecision.DENY,
      rule: { denyMessage: 'Explicit shell deny' },
    });
    const config = {
      getTargetDir: () => root,
      getModel: () => 'default',
      getPolicyEngine: () => ({ check: policyCheck }),
    } as unknown as Config;

    const tool = new VerifyTool(config, messageBus);
    const inv = tool.build({ category: 'test' });
    await expect(
      inv.shouldConfirmExecute(
        new AbortController().signal,
        PolicyDecision.ALLOW,
      ),
    ).rejects.toThrow('Explicit shell deny');
  });

  it('rejects recipe cwd entries that escape the workspace root', async () => {
    const root = makeWorkspace();
    fs.mkdirSync(path.join(root, '.m31a'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.m31a', 'recipe.json'),
      JSON.stringify({
        schemaVersion: 1,
        commands: [
          { category: 'test', command: 'npm test', cwd: '../../outside' },
        ],
      }),
    );
    const config = {
      getTargetDir: () => root,
      getModel: () => 'default',
      getPolicyEngine: () => ({
        check: vi.fn().mockResolvedValue({ decision: PolicyDecision.ALLOW }),
      }),
    } as unknown as Config;

    const tool = new VerifyTool(config, messageBus);
    const inv = tool.build({ category: 'test' });
    await expect(
      inv.shouldConfirmExecute(new AbortController().signal),
    ).rejects.toThrow(/escapes workspace root/i);
  });
});
