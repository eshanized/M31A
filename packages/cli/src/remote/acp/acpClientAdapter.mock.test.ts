import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnHook = vi.hoisted(() => ({
  mode: 'missing_pipes' as 'missing_pipes' | 'emit_error',
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn(() => {
      if (spawnHook.mode === 'missing_pipes') {
        return new EventEmitter();
      }
      const child = new EventEmitter() as EventEmitter & {
        stdin: PassThrough;
        stdout: PassThrough;
        stderr: PassThrough;
        exitCode: number | null;
        killed: boolean;
        pid: number;
        kill: (sig?: string) => boolean;
      };
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.exitCode = null;
      child.killed = false;
      child.pid = 54321;
      child.kill = () => {
        child.killed = true;
        child.exitCode = 0;
        queueMicrotask(() => child.emit('exit', 0, null));
        return true;
      };
      child.stdin.on('data', (chunk: Buffer | string) => {
        const lines = chunk.toString('utf8').split('\n').filter(Boolean);
        for (const line of lines) {
          const msg = JSON.parse(line) as { id?: number | string };
          if (msg.id !== undefined) {
            child.stdout.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'mock spawn fail' } })}\n`,
            );
          }
        }
      });
      queueMicrotask(() => {
        child.emit('error', new Error('ENOENT mock spawn'));
      });
      return child;
    }),
  };
});

import { AcpClientAdapter } from './acpClientAdapter.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('AcpClientAdapter subprocess spawn error guards', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(TEST_ROOT, 'm31a-acp-mock-'));
  });

  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 25));
    rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('throws when stdio pipes fail to open and logs child process error events', async () => {
    spawnHook.mode = 'missing_pipes';
    const noPipes = new AcpClientAdapter({
      dataDir: tempDir,
      callbacks: {
        onSessionUpdate: () => {},
        onRequestPermission: async () => ({
          outcome: { outcome: 'cancelled' },
        }),
      },
    });
    await expect(noPipes.ensureStarted()).rejects.toThrow(
      /Failed to open stdio pipes/,
    );
    await noPipes.dispose();

    spawnHook.mode = 'emit_error';
    const logs: string[] = [];
    const crashes: string[] = [];
    const errAdapter = new AcpClientAdapter({
      dataDir: tempDir,
      callbacks: {
        onSessionUpdate: () => {},
        onRequestPermission: async () => ({
          outcome: { outcome: 'cancelled' },
        }),
        onLog: (m) => logs.push(m),
        onProcessCrash: (r) => crashes.push(r),
      },
    });

    await expect(errAdapter.ensureStarted()).rejects.toBeDefined();
    expect(logs.some((l) => l.includes('ENOENT mock spawn'))).toBe(true);
    await errAdapter.dispose();
  });
});
