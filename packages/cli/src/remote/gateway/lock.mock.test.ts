import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fsHooks = vi.hoisted(() => ({
  onOpenSync: undefined as
    | ((actual: (...a: unknown[]) => number, ...args: unknown[]) => number)
    | undefined,
  onChmodSync: undefined as ((...args: unknown[]) => void) | undefined,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    openSync: (...args: unknown[]) => {
      if (fsHooks.onOpenSync) {
        return fsHooks.onOpenSync(
          actual.openSync as (...a: unknown[]) => number,
          ...args,
        );
      }
      return (actual.openSync as (...a: unknown[]) => number)(...args);
    },
    chmodSync: (...args: unknown[]) => {
      if (fsHooks.onChmodSync) {
        return fsHooks.onChmodSync(...args);
      }
      return (actual.chmodSync as (...a: unknown[]) => void)(...args);
    },
  };
});

import {
  createRemoteLockInfo,
  isProcessAlive,
  remoteLockPath,
  tryAcquireRemoteLock,
} from './lock.js';
import { RemoteStateStore } from '../storage/stateStore.js';

const TEST_ROOT = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir();

describe('remote gateway lock & fs race/permission edge paths', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(TEST_ROOT, 'm31a-lock-mock-'));
    fsHooks.onOpenSync = undefined;
    fsHooks.onChmodSync = undefined;
  });

  afterEach(() => {
    fsHooks.onOpenSync = undefined;
    fsHooks.onChmodSync = undefined;
    vi.restoreAllMocks();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('covers errnoCode non-object/non-string errors and rethrows non-EEXIST lock errors', () => {
    const killSpy = vi.spyOn(process, 'kill');
    killSpy.mockImplementationOnce(() => {
      throw 'primitive-error' as unknown as Error;
    });
    expect(isProcessAlive(4242)).toBe(false);

    killSpy.mockImplementationOnce(() => {
      throw { code: 123 } as unknown as Error;
    });
    expect(isProcessAlive(4242)).toBe(false);

    killSpy.mockImplementationOnce(() => {
      throw { code: 'EPERM' } as unknown as Error;
    });
    expect(isProcessAlive(4242)).toBe(true);

    const lockPath = remoteLockPath(tempDir);
    fsHooks.onOpenSync = () => {
      const err = new Error('permission denied') as Error & { code: string };
      err.code = 'EACCES';
      throw err;
    };
    expect(() =>
      tryAcquireRemoteLock(lockPath, createRemoteLockInfo()),
    ).toThrow(/permission denied/);
  });

  it('covers EEXIST lock contention races (holder found, reclaimed retry, raced holder, and unclaimable race)', () => {
    const lockPath = remoteLockPath(tempDir);
    const holder = createRemoteLockInfo({
      pid: process.pid,
      claimId: 'holder-1',
    });
    const makeEexist = () => {
      const err = new Error('exists') as Error & { code: string };
      err.code = 'EEXIST';
      return err;
    };

    // 1. EEXIST on write, then holder file exists on read
    fsHooks.onOpenSync = () => {
      writeFileSync(lockPath, JSON.stringify(holder));
      throw makeEexist();
    };
    const r1 = tryAcquireRemoteLock(lockPath, createRemoteLockInfo());
    expect(r1).toEqual({ acquired: false, holder });

    // 2. Stale existing lock + EEXIST once -> holder missing -> retry succeeds with reclaimed
    rmSync(lockPath, { force: true });
    const stale = createRemoteLockInfo({ pid: 999999999, claimId: 'stale-1' });
    writeFileSync(lockPath, JSON.stringify(stale));
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === 999999999) {
        const err = new Error('ESRCH') as Error & { code: string };
        err.code = 'ESRCH';
        throw err;
      }
      return true;
    });
    let calls = 0;
    fsHooks.onOpenSync = (actual, ...args) => {
      calls += 1;
      if (calls === 1) {
        throw makeEexist();
      }
      return actual(...args);
    };
    const mine = createRemoteLockInfo({ claimId: 'mine-reclaim' });
    const r2 = tryAcquireRemoteLock(lockPath, mine);
    expect(r2).toEqual({ acquired: true, info: mine, reclaimed: stale });

    // 3. No stale lock + EEXIST once -> holder missing -> retry succeeds without reclaimed
    rmSync(lockPath, { force: true });
    calls = 0;
    const mineFresh = createRemoteLockInfo({ claimId: 'mine-fresh' });
    const r3 = tryAcquireRemoteLock(lockPath, mineFresh);
    expect(r3).toEqual({ acquired: true, info: mineFresh });

    // 4. EEXIST twice, holder appears before second read -> returns { acquired: false, holder: raced }
    rmSync(lockPath, { force: true });
    calls = 0;
    const raced = createRemoteLockInfo({
      pid: process.pid,
      claimId: 'raced-1',
    });
    fsHooks.onOpenSync = () => {
      calls += 1;
      if (calls === 2) {
        writeFileSync(lockPath, JSON.stringify(raced));
      }
      throw makeEexist();
    };
    const r4 = tryAcquireRemoteLock(lockPath, createRemoteLockInfo());
    expect(r4).toEqual({ acquired: false, holder: raced });

    // 5. EEXIST twice with no lock file ever appearing -> throws unclaimable lock error
    rmSync(lockPath, { force: true });
    fsHooks.onOpenSync = () => {
      throw makeEexist();
    };
    expect(() =>
      tryAcquireRemoteLock(lockPath, createRemoteLockInfo()),
    ).toThrow(/Could not claim remote gateway lock/);

    killSpy.mockRestore();
  });

  it('ignores non-POSIX chmodSync failures in RemoteStateStore', () => {
    const store = new RemoteStateStore(join(tempDir, 'state'));
    fsHooks.onChmodSync = () => {
      throw new Error('ENOSYS');
    };
    store.updateConfig((cur) => ({ ...cur, notificationIntervalMs: 1234 }));
    expect(store.getConfig().notificationIntervalMs).toBe(1234);
  });
});
