import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ShellExecutionService } from './shellExecutionService.js';
import { NoopSandboxManager } from './sandboxManager.js';

const supported = os.platform() !== 'win32';
const baseConfig = () => ({
  sanitizationConfig: {
    enableEnvironmentVariableRedaction: false,
    allowedEnvironmentVariables: [],
    blockedEnvironmentVariables: [],
  },
  sandboxManager: new NoopSandboxManager(),
});

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

describe.skipIf(!supported)(
  'ShellExecutionService real child cancellation',
  () => {
    let tempDir: string | undefined;

    afterEach(async () => {
      if (tempDir) {
        await fs.rm(tempDir, { recursive: true, force: true });
        tempDir = undefined;
      }
    });

    it('does not execute a command cancelled during sandbox preparation', async () => {
      tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'm31a-cancel-startup-'),
      );
      const marker = path.join(tempDir, 'command-started');
      const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started')`;
      const command = `${shellQuote(process.execPath)} -e ${shellQuote(script)}`;
      const controller = new AbortController();
      const manager = new NoopSandboxManager();
      let announcePreparation!: () => void;
      let releasePreparation!: () => void;
      const preparationStarted = new Promise<void>((resolve) => {
        announcePreparation = resolve;
      });
      const preparationGate = new Promise<void>((resolve) => {
        releasePreparation = resolve;
      });
      manager.prepareCommand = async (request) => {
        announcePreparation();
        await preparationGate;
        return {
          program: request.command,
          args: request.args,
          env: request.env,
          cwd: request.cwd,
        };
      };

      const execution = ShellExecutionService.execute(
        command,
        tempDir,
        () => {},
        controller.signal,
        false,
        { ...baseConfig(), sandboxManager: manager },
      );

      await preparationStarted;
      controller.abort();
      releasePreparation();
      const handle = await execution;
      const result = await handle.result;

      expect(result.aborted).toBe(true);
      expect(handle.pid).toBeUndefined();
      await expect(fs.access(marker)).rejects.toThrow();
    }, 15000);

    it('terminates a real running child process when its signal is aborted', async () => {
      tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'm31a-cancel-running-'),
      );
      const marker = path.join(tempDir, 'command-started');
      const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started'); setTimeout(() => {}, 60000)`;
      const command = `${shellQuote(process.execPath)} -e ${shellQuote(script)}`;
      const controller = new AbortController();

      const handle = await ShellExecutionService.execute(
        command,
        tempDir,
        () => {},
        controller.signal,
        false,
        baseConfig(),
      );

      let started = false;
      const deadline = Date.now() + 5000;
      while (!started && Date.now() < deadline) {
        started = await fs
          .access(marker)
          .then(() => true)
          .catch(() => false);
        if (!started) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
      expect(started).toBe(true);

      controller.abort();
      const result = await handle.result;
      expect(result.aborted).toBe(true);
      expect(result.pid).toBe(handle.pid);
    }, 15000);
  },
);
