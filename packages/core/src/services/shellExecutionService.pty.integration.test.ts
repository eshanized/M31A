import { describe, it, expect } from 'vitest';
import os from 'node:os';
import fsSync from 'node:fs';
import path from 'node:path';
import { ShellExecutionService } from './shellExecutionService.js';
import { getPty } from '../utils/getPty.js';
import { NoopSandboxManager } from './sandboxManager.js';

const PTY_INTEGRATION_ENV_FLAG = 'M31A_PTY_INTEGRATION_TESTS';
const PTY_ITERATIONS = 64;
const PTY_BASELINE_FD_PROBE_COUNT = 4;

const shouldRun =
  process.env[PTY_INTEGRATION_ENV_FLAG] === '1' &&
  (os.platform() === 'darwin' || os.platform() === 'linux');

describe.runIf(shouldRun)(
  'ShellExecutionService PTY fd leak integration',
  () => {
    it('does not leak master or slave fds across rapid PTY executions', async () => {
      const getOpenFdCount = (): number => {
        try {
          return fsSync.readdirSync('/dev/fd').length;
        } catch {
          return 0;
        }
      };

      const getOpenCharDeviceFdCount = (): number => {
        try {
          return fsSync.readdirSync('/dev/fd').filter((entry) => {
            const fd = Number(entry);
            if (!Number.isInteger(fd) || fd < 0) {
              return false;
            }
            try {
              return fsSync.fstatSync(fd).isCharacterDevice();
            } catch {
              return false;
            }
          }).length;
        } catch {
          return 0;
        }
      };

      const baselineSamples: number[] = [];
      const baselineCharDeviceSamples: number[] = [];
      for (let i = 0; i < PTY_BASELINE_FD_PROBE_COUNT; i++) {
        baselineSamples.push(getOpenFdCount());
        baselineCharDeviceSamples.push(getOpenCharDeviceFdCount());
      }
      const baseline = Math.max(...baselineSamples);
      const baselineCharDevices = Math.max(...baselineCharDeviceSamples);

      for (let i = 0; i < PTY_ITERATIONS; i++) {
        const handle = await ShellExecutionService.execute(
          'true',
          process.cwd(),
          () => {},
          new AbortController().signal,
          true,
          {
            sanitizationConfig: {
              enableEnvironmentVariableRedaction: false,
              allowedEnvironmentVariables: [],
              blockedEnvironmentVariables: [],
            },
            sandboxManager: new NoopSandboxManager(),
            sessionId: 'integration',
          },
        );
        await handle.result;
      }

      const finalCount = getOpenFdCount();
      const finalCharDevices = getOpenCharDeviceFdCount();
      expect(finalCount - baseline).toBeLessThan(PTY_ITERATIONS);
      expect(finalCharDevices).toBeLessThanOrEqual(baselineCharDevices);
    }, 120000);
  },
);


describe.runIf(os.platform() === 'darwin' || os.platform() === 'linux')(
  'ShellExecutionService PTY cancellation integration',
  () => {
    it('terminates a real PTY process after its command starts', async () => {
      const ptyInfo = await getPty();
      if (!ptyInfo) {
        return;
      }

      const tempDir = fsSync.mkdtempSync(
        path.join(os.tmpdir(), 'm31a-pty-cancel-'),
      );
      try {
        const marker = path.join(tempDir, 'command-started');
        const script =
          `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started'); setTimeout(() => {}, 60000)`;
        const quote = (value: string) =>
          `'${value.replace(/'/g, `'\\''`)}'`;
        const command = `${quote(process.execPath)} -e ${quote(script)}`;
        const controller = new AbortController();
        const handle = await ShellExecutionService.execute(
          command,
          tempDir,
          () => {},
          controller.signal,
          true,
          {
            sanitizationConfig: {
              enableEnvironmentVariableRedaction: false,
              allowedEnvironmentVariables: [],
              blockedEnvironmentVariables: [],
            },
            sandboxManager: new NoopSandboxManager(),
            sessionId: 'pty-cancellation-integration',
          },
        );

        let started = false;
        const deadline = Date.now() + 5000;
        while (!started && Date.now() < deadline) {
          started = await fsSync.promises
            .access(marker)
            .then(() => true)
            .catch(() => false);
          if (!started) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        }
        expect(started).toBe(true);
        expect(handle.pid).toBeDefined();

        controller.abort();
        const result = await handle.result;
        expect(result.executionMethod).toBe(ptyInfo.name);
        expect(result.aborted).toBe(true);
        expect(result.pid).toBe(handle.pid);
      } finally {
        fsSync.rmSync(tempDir, { recursive: true, force: true });
      }
    }, 15000);
  },
);
