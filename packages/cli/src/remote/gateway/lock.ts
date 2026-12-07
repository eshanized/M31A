import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from '@m31a/core';
import { DEFAULT_REMOTE_HOST, DEFAULT_REMOTE_PORT } from '../types/index.js';

export interface RemoteLockInfo {
  claimId: string;
  pid: number;
  host: string;
  port: number;
  startedAt: number;
}

export interface RemoteDiscovery {
  host: string;
  port: number;
  httpEndpoint: string;
  info: RemoteLockInfo;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function errnoCode(error: unknown): string | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const code = error['code'];
  return typeof code === 'string' ? code : undefined;
}

export function isRemoteLockInfo(value: unknown): value is RemoteLockInfo {
  if (!isRecord(value)) {
    return false;
  }
  const claimId = value['claimId'];
  const pid = value['pid'];
  const host = value['host'];
  const port = value['port'];
  const startedAt = value['startedAt'];
  return (
    typeof claimId === 'string' &&
    typeof pid === 'number' &&
    Number.isInteger(pid) &&
    typeof host === 'string' &&
    typeof port === 'number' &&
    Number.isInteger(port) &&
    typeof startedAt === 'number'
  );
}

/** Resolves the data directory for M31A Remote Gateway state and locks. */
export function resolveRemoteDataDir(base?: string): string {
  if (base) {
    return resolve(base);
  }
  const fromEnv = process.env['M31A_REMOTE_DATA_DIR'];
  if (fromEnv) {
    return resolve(fromEnv);
  }
  return join(homedir(), '.m31a', 'remote');
}

export function remoteLockPath(dataDir: string): string {
  return join(resolve(dataDir), 'gateway.lock.json');
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return errnoCode(error) === 'EPERM';
  }
}

export function createRemoteLockInfo(
  overrides: Partial<RemoteLockInfo> = {},
): RemoteLockInfo {
  return {
    claimId: randomUUID(),
    pid: process.pid,
    host: DEFAULT_REMOTE_HOST,
    port: DEFAULT_REMOTE_PORT,
    startedAt: Date.now(),
    ...overrides,
  };
}

export function readRemoteLock(lockPath: string): RemoteLockInfo | undefined {
  if (!existsSync(lockPath)) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(lockPath, 'utf8'));
    return isRemoteLockInfo(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function writeLockExclusive(lockPath: string, info: RemoteLockInfo): boolean {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  try {
    const fd = openSync(lockPath, 'wx', 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (error: unknown) {
    if (errnoCode(error) === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

export type AcquireRemoteLockResult =
  | { acquired: true; info: RemoteLockInfo; reclaimed?: RemoteLockInfo }
  | { acquired: false; holder: RemoteLockInfo };

const RECLAIM_MUTEX_STALE_MS = 5000;

function tryEnterReclaimMutex(reclaimDir: string): boolean {
  mkdirSync(dirname(reclaimDir), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(reclaimDir, { mode: 0o700 });
    return true;
  } catch (error: unknown) {
    if (errnoCode(error) !== 'EEXIST') {
      throw error;
    }
    try {
      const stats = statSync(reclaimDir);
      if (Date.now() - stats.mtimeMs > RECLAIM_MUTEX_STALE_MS) {
        rmSync(reclaimDir, { recursive: true, force: true });
        mkdirSync(reclaimDir, { mode: 0o700 });
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }
}

export function tryAcquireRemoteLock(
  lockPath: string,
  info: RemoteLockInfo,
): AcquireRemoteLockResult {
  const existing = readRemoteLock(lockPath);
  if (existing && isProcessAlive(existing.pid)) {
    return { acquired: false, holder: existing };
  }

  if (existing || existsSync(lockPath)) {
    const reclaimDir = `${lockPath}.reclaim`;
    if (tryEnterReclaimMutex(reclaimDir)) {
      try {
        const current = readRemoteLock(lockPath);
        if (current && isProcessAlive(current.pid)) {
          return { acquired: false, holder: current };
        }
        if (current || existsSync(lockPath)) {
          rmSync(lockPath, { force: true });
        }
        const reclaimedInfo = current ?? existing;
        if (writeLockExclusive(lockPath, info)) {
          return reclaimedInfo
            ? { acquired: true, info, reclaimed: reclaimedInfo }
            : { acquired: true, info };
        }
        const holder = readRemoteLock(lockPath);
        if (holder) {
          return { acquired: false, holder };
        }
        if (writeLockExclusive(lockPath, info)) {
          return {
            acquired: true,
            info,
            ...(reclaimedInfo ? { reclaimed: reclaimedInfo } : {}),
          };
        }
        const raced = readRemoteLock(lockPath);
        if (!raced) {
          throw new Error(`Could not claim remote gateway lock at ${lockPath}`);
        }
        return { acquired: false, holder: raced };
      } finally {
        rmSync(reclaimDir, { recursive: true, force: true });
      }
    }
    // Another process is currently reclaiming the stale lock; re-check holder.
    const holderAfterWait = readRemoteLock(lockPath);
    if (holderAfterWait && isProcessAlive(holderAfterWait.pid)) {
      return { acquired: false, holder: holderAfterWait };
    }
  }

  if (writeLockExclusive(lockPath, info)) {
    return existing
      ? { acquired: true, info, reclaimed: existing }
      : { acquired: true, info };
  }
  const holder = readRemoteLock(lockPath);
  if (!holder) {
    if (writeLockExclusive(lockPath, info)) {
      return {
        acquired: true,
        info,
        ...(existing ? { reclaimed: existing } : {}),
      };
    }
    const raced = readRemoteLock(lockPath);
    if (!raced) {
      throw new Error(`Could not claim remote gateway lock at ${lockPath}`);
    }
    return { acquired: false, holder: raced };
  }
  return { acquired: false, holder };
}

export function updateRemoteLock(
  lockPath: string,
  claimId: string,
  patch: Partial<Pick<RemoteLockInfo, 'host' | 'port'>>,
): RemoteLockInfo | undefined {
  const current = readRemoteLock(lockPath);
  if (!current || current.claimId !== claimId) {
    return undefined;
  }
  const next: RemoteLockInfo = {
    ...current,
    ...patch,
  };
  const tempPath = `${lockPath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  // Verify ownership right before atomic rename so we never clobber another owner.
  const verify = readRemoteLock(lockPath);
  if (!verify || verify.claimId !== claimId) {
    rmSync(tempPath, { force: true });
    return undefined;
  }
  renameSync(tempPath, lockPath);
  try {
    chmodSync(lockPath, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod semantics
  }
  return next;
}

export function releaseRemoteLock(lockPath: string, claimId: string): boolean {
  const current = readRemoteLock(lockPath);
  if (!current || current.claimId !== claimId) {
    return false;
  }
  rmSync(lockPath, { force: true });
  return true;
}

export function discoverRemoteGateway(
  options: {
    dataDir?: string;
    lockPath?: string;
  } = {},
): RemoteDiscovery | undefined {
  const lockPath =
    options.lockPath ?? remoteLockPath(resolveRemoteDataDir(options.dataDir));
  const info = readRemoteLock(lockPath);
  if (!info || !isProcessAlive(info.pid) || info.port <= 0) {
    return undefined;
  }
  return {
    host: info.host,
    port: info.port,
    httpEndpoint: `http://${info.host}:${info.port}`,
    info,
  };
}
