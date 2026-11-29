import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  createHubLockInfo,
  discoverHub,
  hubLockPath,
  isProcessAlive,
  readHubLock,
  releaseHubLock,
  resolveHubDataDir,
  tryAcquireHubLock,
} from './lock.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('hub lock-file discovery', () => {
  let dataDir: string;
  let lockPath: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(TEST_ROOT, 'm31a-hub-lock-'));
    lockPath = hubLockPath(dataDir);
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('derives a stable lock path inside the data dir', () => {
    expect(resolveHubDataDir(dataDir)).toBe(dataDir);
    expect(lockPath).toBe(join(dataDir, 'locks', 'hub', 'owner.json'));
  });

  it('acquires once, reports the live holder, and releases by claim id', () => {
    expect(discoverHub({ lockPath })).toBeUndefined();

    const info = createHubLockInfo({ port: 30001 });
    const first = tryAcquireHubLock(lockPath, info);
    expect(first.acquired).toBe(true);

    const discovery = discoverHub({ lockPath });
    expect(discovery?.port).toBe(30001);
    expect(discovery?.endpoint).toBe('ws://127.0.0.1:30001');
    expect(discovery?.httpEndpoint).toBe('http://127.0.0.1:30001');

    const second = tryAcquireHubLock(
      lockPath,
      createHubLockInfo({ port: 30002 }),
    );
    expect(second.acquired).toBe(false);
    if (!second.acquired) {
      expect(second.holder.claimId).toBe(info.claimId);
    }

    expect(releaseHubLock(lockPath, 'wrong-claim')).toBe(false);
    expect(readHubLock(lockPath)?.claimId).toBe(info.claimId);
    expect(releaseHubLock(lockPath, info.claimId)).toBe(true);
    expect(readHubLock(lockPath)).toBeUndefined();
  });

  it('reclaims a stale lock whose owner process is gone', () => {
    const stale = createHubLockInfo({ pid: 2_147_483_647, port: 40001 });
    expect(isProcessAlive(stale.pid)).toBe(false);
    const written = tryAcquireHubLock(lockPath, stale);
    expect(written.acquired).toBe(true);
    expect(discoverHub({ lockPath })).toBeUndefined();

    const fresh = createHubLockInfo({ port: 40002 });
    const reclaimed = tryAcquireHubLock(lockPath, fresh);
    expect(reclaimed.acquired).toBe(true);
    if (reclaimed.acquired) {
      expect(reclaimed.reclaimed?.claimId).toBe(stale.claimId);
    }
    expect(discoverHub({ lockPath })?.port).toBe(40002);
  });

  it('ignores a malformed lock file', () => {
    mkdirSync(dirname(lockPath), { recursive: true });
    writeFileSync(lockPath, '{ not json', 'utf8');
    expect(readHubLock(lockPath)).toBeUndefined();
    expect(discoverHub({ lockPath })).toBeUndefined();
    const acquired = tryAcquireHubLock(lockPath, createHubLockInfo());
    expect(acquired.acquired).toBe(true);
  });
});
