import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRemoteLockInfo,
  discoverRemoteGateway,
  isProcessAlive,
  isRemoteLockInfo,
  readRemoteLock,
  releaseRemoteLock,
  remoteLockPath,
  resolveRemoteDataDir,
  tryAcquireRemoteLock,
} from './lock.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('remote gateway lock', () => {
  let tempDir: string;
  const origEnv = process.env['M31A_REMOTE_DATA_DIR'];

  beforeEach(() => {
    tempDir = mkdtempSync(join(TEST_ROOT, 'm31a-lock-'));
  });

  afterEach(() => {
    if (origEnv === undefined) {
      delete process.env['M31A_REMOTE_DATA_DIR'];
    } else {
      process.env['M31A_REMOTE_DATA_DIR'] = origEnv;
    }
    vi.restoreAllMocks();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('covers dataDir resolution, lock validation, process liveness, and lock lifecycle', () => {
    process.env['M31A_REMOTE_DATA_DIR'] = tempDir;
    expect(resolveRemoteDataDir()).toBe(resolve(tempDir));
    delete process.env['M31A_REMOTE_DATA_DIR'];
    expect(resolveRemoteDataDir()).toContain('.m31a');

    expect(isRemoteLockInfo(null)).toBe(false);
    expect(isRemoteLockInfo({ claimId: 'a', pid: 1.5 })).toBe(false);
    expect(
      isRemoteLockInfo({
        claimId: 'a',
        pid: 1,
        host: '127.0.0.1',
        port: 1,
        startedAt: 1,
      }),
    ).toBe(true);

    expect(isProcessAlive(-1)).toBe(false);
    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(process.pid)).toBe(true);

    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      const err = new Error('EPERM') as NodeJS.ErrnoException;
      err.code = 'EPERM';
      throw err;
    });
    expect(isProcessAlive(999999)).toBe(true);
    killSpy.mockImplementation(() => {
      throw new Error('ESRCH');
    });
    expect(isProcessAlive(999999)).toBe(false);
    killSpy.mockRestore();

    const lockFile = remoteLockPath(tempDir);
    expect(readRemoteLock(lockFile)).toBeUndefined();

    mkdirSync(join(tempDir), { recursive: true });
    writeFileSync(lockFile, '{corrupt');
    expect(readRemoteLock(lockFile)).toBeUndefined();

    const info1 = createRemoteLockInfo({ port: 1234 });
    const acq1 = tryAcquireRemoteLock(lockFile, info1);
    expect(acq1.acquired).toBe(true);
    expect(discoverRemoteGateway({ dataDir: tempDir })?.port).toBe(1234);

    // Live holder blocks acquisition
    const info2 = createRemoteLockInfo({ port: 5678 });
    const acq2 = tryAcquireRemoteLock(lockFile, info2);
    expect(acq2.acquired).toBe(false);

    // Mismatched claimId cannot release or update
    expect(releaseRemoteLock(lockFile, 'wrong-claim')).toBe(false);
    expect(releaseRemoteLock(lockFile, info1.claimId)).toBe(true);
    expect(releaseRemoteLock(lockFile, info1.claimId)).toBe(false);

    // Concurrent acquisitions on same lock path allow exactly one owner
    const claims = Array.from({ length: 6 }, (_, i) =>
      tryAcquireRemoteLock(lockFile, createRemoteLockInfo({ port: 5000 + i })),
    );
    const winners = claims.filter((c) => c.acquired);
    expect(winners).toHaveLength(1);
    if (winners[0]?.acquired) {
      expect(releaseRemoteLock(lockFile, winners[0].info.claimId)).toBe(true);
    }

    // Reclaim dead-PID lock
    const deadInfo = createRemoteLockInfo({ pid: 99999999, port: 4444 });
    writeFileSync(lockFile, JSON.stringify(deadInfo));
    const acq3 = tryAcquireRemoteLock(lockFile, info2);
    expect(acq3.acquired).toBe(true);
    if (acq3.acquired) {
      expect(acq3.reclaimed?.pid).toBe(99999999);
    }
    releaseRemoteLock(lockFile, info2.claimId);
  });
});
