/**
 * Lock-file based singleton discovery for the local M31A hub.
 *
 * A single owner file records the PID and loopback port of the running hub.
 * Readers verify that the recorded PID is still alive, so stale locks left by
 * a crashed process are ignored (and reclaimed by the next writer).
 */
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const DEFAULT_HUB_HOST = '127.0.0.1';
export const DEFAULT_HUB_PORT = 25463;

export interface HubLockInfo {
  /** Unique token used to make release safe against lock replacement races. */
  claimId: string;
  pid: number;
  port: number;
  host: string;
  startedAt: number;
  /** Optional bearer token required by authenticated hub instances. */
  token?: string;
}

export interface HubDiscovery {
  host: string;
  port: number;
  /** WebSocket endpoint clients should dial. */
  endpoint: string;
  /** HTTP endpoint used for health checks and simple queries. */
  httpEndpoint: string;
  info: HubLockInfo;
}

export interface DiscoverOptions {
  dataDir?: string;
  lockPath?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

function errnoCode(error: unknown): string | undefined {
  return isRecord(error) && isString(error['code']) ? error['code'] : undefined;
}

export function isHubLockInfo(value: unknown): value is HubLockInfo {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isString(value['claimId']) &&
    isNumber(value['pid']) &&
    Number.isInteger(value['pid']) &&
    isNumber(value['port']) &&
    Number.isInteger(value['port']) &&
    isString(value['host']) &&
    isNumber(value['startedAt']) &&
    (value['token'] === undefined || isString(value['token']))
  );
}

/** Data root for hub runtime files; overridable for tests and containers. */
export function resolveHubDataDir(base?: string): string {
  if (base) {
    return resolve(base);
  }
  const fromEnv = process.env['M31A_HUB_DATA_DIR'];
  if (fromEnv) {
    return resolve(fromEnv);
  }
  const m31aHome = process.env['M31A_HOME'];
  if (m31aHome) {
    return join(resolve(m31aHome), '.m31a', 'data');
  }
  return join(homedir(), '.m31a', 'data');
}

export function hubLockPath(dataDir: string): string {
  return join(resolve(dataDir), 'locks', 'hub', 'owner.json');
}

/** `kill(pid, 0)` checks existence without delivering a signal. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = errnoCode(error);
    // EPERM means the process exists but is owned by another user.
    return code === 'EPERM';
  }
}

export function createHubLockInfo(
  overrides: Partial<HubLockInfo> = {},
): HubLockInfo {
  return {
    claimId: randomUUID(),
    pid: process.pid,
    port: DEFAULT_HUB_PORT,
    host: DEFAULT_HUB_HOST,
    startedAt: Date.now(),
    ...overrides,
  };
}

export function readHubLock(lockPath: string): HubLockInfo | undefined {
  if (!existsSync(lockPath)) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(lockPath, 'utf8'));
    return isHubLockInfo(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function ensureParent(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
}

/**
 * Atomically claim the lock via exclusive create. Returns false when another
 * live owner already holds it.
 */
export function writeHubLock(lockPath: string, info: HubLockInfo): boolean {
  ensureParent(lockPath);
  try {
    const fd = openSync(lockPath, 'wx', 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

function unlinkHubLock(lockPath: string): void {
  rmSync(lockPath, { force: true });
}

export type AcquireHubLockResult =
  | { acquired: true; info: HubLockInfo; reclaimed?: HubLockInfo }
  | { acquired: false; holder: HubLockInfo };

function tryAcquireReclaimMutex(mutexPath: string): boolean {
  try {
    mkdirSync(mutexPath, { mode: 0o700 });
    return true;
  } catch {
    return false;
  }
}

export function tryAcquireHubLock(
  lockPath: string,
  info: HubLockInfo,
): AcquireHubLockResult {
  const existing = readHubLock(lockPath);
  if (existing && isProcessAlive(existing.pid)) {
    return { acquired: false, holder: existing };
  }
  const mutexPath = `${lockPath}.reclaim`;
  let reclaimed: HubLockInfo | undefined;
  if (existing || existsSync(lockPath)) {
    // Serialize stale-lock reclamation so two racing processes cannot delete
    // a newly claimed lock written by the winner.
    if (tryAcquireReclaimMutex(mutexPath)) {
      try {
        const current = readHubLock(lockPath);
        if (current && isProcessAlive(current.pid)) {
          return { acquired: false, holder: current };
        }
        reclaimed = current;
        if (current || existsSync(lockPath)) {
          unlinkHubLock(lockPath);
        }
        if (writeHubLock(lockPath, info)) {
          return reclaimed
            ? { acquired: true, info, reclaimed }
            : { acquired: true, info };
        }
      } finally {
        rmSync(mutexPath, { recursive: true, force: true });
      }
    }
  }
  if (writeHubLock(lockPath, info)) {
    return existing
      ? { acquired: true, info, reclaimed: existing }
      : { acquired: true, info };
  }
  const holder = readHubLock(lockPath);
  if (!holder) {
    // Extremely narrow window: file vanished between write and read. Retry
    // once so callers never receive a nonsensical result.
    if (writeHubLock(lockPath, info)) {
      return {
        acquired: true,
        info,
        ...(existing ? { reclaimed: existing } : {}),
      };
    }
    const raced = readHubLock(lockPath);
    if (!raced) {
      throw new Error(`could not claim hub lock at ${lockPath}`);
    }
    return { acquired: false, holder: raced };
  }
  return { acquired: false, holder };
}

/** Release only if we still own the file (never delete a replacement lock). */
export function releaseHubLock(lockPath: string, claimId: string): boolean {
  const current = readHubLock(lockPath);
  if (!current || current.claimId !== claimId) {
    return false;
  }
  unlinkHubLock(lockPath);
  return true;
}

export function clearStaleHubLock(lockPath: string): boolean {
  const info = readHubLock(lockPath);
  if (!info || isProcessAlive(info.pid)) {
    return false;
  }
  unlinkHubLock(lockPath);
  return true;
}

/** Discover a live hub. Stale or malformed locks are reported as not running. */
export function discoverHub(
  options: DiscoverOptions = {},
): HubDiscovery | undefined {
  const lockPath =
    options.lockPath ?? hubLockPath(resolveHubDataDir(options.dataDir));
  const info = readHubLock(lockPath);
  if (!info || !isProcessAlive(info.pid)) {
    return undefined;
  }
  return {
    host: info.host,
    port: info.port,
    endpoint: `ws://${info.host}:${info.port}`,
    httpEndpoint: `http://${info.host}:${info.port}`,
    info,
  };
}
