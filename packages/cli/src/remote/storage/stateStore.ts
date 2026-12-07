import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  DEFAULT_APPROVAL_TIMEOUT_MS,
  DEFAULT_MAX_CONCURRENT_TASKS,
  DEFAULT_NOTIFICATION_INTERVAL_MS,
  DEFAULT_REMOTE_HOST,
  DEFAULT_REMOTE_PORT,
  IdempotencyRecordSchema,
  RemoteAuthStateSchema,
  RemoteGatewayConfigSchema,
  RemoteSessionRecordSchema,
  RemoteTaskRecordSchema,
  type IdempotencyRecord,
  type PairedUserRecord,
  type PairingChallengeRecord,
  type RemoteAuthState,
  type RemoteGatewayConfig,
  type RemoteSessionRecord,
  type RemoteTaskRecord,
  type RemoteWorkspace,
} from '../types/index.js';
import { resolveRemoteDataDir } from '../gateway/lock.js';

const MAX_TASK_RECORDS = 500;
const MAX_IDEMPOTENCY_RECORDS = 1000;
const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_IDEMPOTENCY_CLAIM_TIMEOUT_MS = 120 * 1000;

export type ClaimIdempotencyResult =
  | { outcome: 'claimed'; claimToken: string }
  | { outcome: 'completed'; record: IdempotencyRecord }
  | { outcome: 'in_progress'; record: IdempotencyRecord }
  | { outcome: 'conflict'; reason: string };

const SessionsFileSchema = z.object({
  version: z.literal(1),
  sessions: z.array(RemoteSessionRecordSchema).default([]),
});

const TasksFileSchema = z.object({
  version: z.literal(1),
  tasks: z.array(RemoteTaskRecordSchema).default([]),
});

const IdempotencyFileSchema = z.object({
  version: z.literal(1),
  records: z.array(IdempotencyRecordSchema).default([]),
});

function defaultGatewayConfig(): RemoteGatewayConfig {
  return {
    version: 1,
    host: DEFAULT_REMOTE_HOST,
    port: DEFAULT_REMOTE_PORT,
    approvalTimeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
    maxConcurrentTasks: DEFAULT_MAX_CONCURRENT_TASKS,
    notificationIntervalMs: DEFAULT_NOTIFICATION_INTERVAL_MS,
    notificationsEnabled: true,
    workspaces: [],
  };
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(tempPath, filePath);
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms/filesystems without POSIX chmod semantics
  }
}

function readJsonValidated<T>(
  filePath: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  fallback: () => T,
): T {
  if (!existsSync(filePath)) {
    return fallback();
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : fallback();
  } catch {
    return fallback();
  }
}

/**
 * Atomic file-backed persistence store for M31A Remote Gateway state.
 * Stores config, pairing/authorization state, session mappings, tasks, and
 * idempotency records with restrictive 0600/0700 filesystem permissions.
 */
export class RemoteStateStore {
  readonly dataDir: string;
  readonly configPath: string;
  readonly authPath: string;
  readonly sessionsPath: string;
  readonly tasksPath: string;
  readonly idempotencyPath: string;
  private readonly activeIdempotencyClaims = new Set<string>();

  constructor(dataDir?: string) {
    this.dataDir = resolve(resolveRemoteDataDir(dataDir));
    this.configPath = join(this.dataDir, 'config.json');
    this.authPath = join(this.dataDir, 'auth.json');
    this.sessionsPath = join(this.dataDir, 'sessions.json');
    this.tasksPath = join(this.dataDir, 'tasks.json');
    this.idempotencyPath = join(this.dataDir, 'idempotency.json');
  }

  // --- Config & Workspaces ---

  getConfig(): RemoteGatewayConfig {
    return readJsonValidated<RemoteGatewayConfig>(
      this.configPath,
      RemoteGatewayConfigSchema,
      defaultGatewayConfig,
    );
  }

  saveConfig(config: RemoteGatewayConfig): RemoteGatewayConfig {
    const validated = RemoteGatewayConfigSchema.parse(config);
    writeJsonAtomic(this.configPath, validated);
    return validated;
  }

  updateConfig(
    updater: (current: RemoteGatewayConfig) => RemoteGatewayConfig,
  ): RemoteGatewayConfig {
    const next = updater(this.getConfig());
    return this.saveConfig(next);
  }

  upsertWorkspace(workspace: RemoteWorkspace): RemoteGatewayConfig {
    return this.updateConfig((cfg) => {
      const filtered = cfg.workspaces.filter(
        (ws) => ws.id.toLowerCase() !== workspace.id.toLowerCase(),
      );
      return {
        ...cfg,
        workspaces: [...filtered, workspace],
      };
    });
  }

  removeWorkspace(workspaceId: string): {
    removed: boolean;
    config: RemoteGatewayConfig;
  } {
    const current = this.getConfig();
    const key = workspaceId.trim().toLowerCase();
    const nextWorkspaces = current.workspaces.filter(
      (ws) => ws.id.toLowerCase() !== key,
    );
    if (nextWorkspaces.length === current.workspaces.length) {
      return { removed: false, config: current };
    }
    const saved = this.saveConfig({ ...current, workspaces: nextWorkspaces });
    return { removed: true, config: saved };
  }

  // --- Pairing & Authorization ---

  getAuthState(): RemoteAuthState {
    return readJsonValidated<RemoteAuthState>(
      this.authPath,
      RemoteAuthStateSchema,
      () => ({
        version: 1,
        pairedUsers: [],
      }),
    );
  }

  private saveAuthState(state: RemoteAuthState): RemoteAuthState {
    const validated = RemoteAuthStateSchema.parse(state);
    writeJsonAtomic(this.authPath, validated);
    return validated;
  }

  setPendingPairing(challenge: PairingChallengeRecord): void {
    const state = this.getAuthState();
    this.saveAuthState({
      ...state,
      pendingPairing: challenge,
    });
  }

  consumePendingPairing(now = Date.now()): void {
    const state = this.getAuthState();
    if (!state.pendingPairing) {
      return;
    }
    this.saveAuthState({
      ...state,
      pendingPairing: {
        ...state.pendingPairing,
        consumedAt: now,
      },
    });
  }

  clearPendingPairing(): void {
    const state = this.getAuthState();
    const { pendingPairing: _removed, ...rest } = state;
    this.saveAuthState(rest);
  }

  listPairedUsers(): PairedUserRecord[] {
    return this.getAuthState().pairedUsers;
  }

  getPairedUser(telegramUserId: number): PairedUserRecord | undefined {
    return this.getAuthState().pairedUsers.find(
      (user) => user.telegramUserId === telegramUserId,
    );
  }

  isPairedUser(telegramUserId: number): boolean {
    return Boolean(this.getPairedUser(telegramUserId));
  }

  upsertPairedUser(user: PairedUserRecord): PairedUserRecord {
    const state = this.getAuthState();
    const remaining = state.pairedUsers.filter(
      (u) => u.telegramUserId !== user.telegramUserId,
    );
    this.saveAuthState({
      ...state,
      pairedUsers: [...remaining, user],
    });
    return user;
  }

  revokePairedUser(telegramUserId: number): boolean {
    const state = this.getAuthState();
    const next = state.pairedUsers.filter(
      (u) => u.telegramUserId !== telegramUserId,
    );
    if (next.length === state.pairedUsers.length) {
      return false;
    }
    this.saveAuthState({ ...state, pairedUsers: next });
    return true;
  }

  revokeAllPairedUsers(): number {
    const state = this.getAuthState();
    const count = state.pairedUsers.length;
    this.saveAuthState({
      version: 1,
      pairedUsers: [],
    });
    return count;
  }

  // --- Remote Sessions ---

  listSessions(filter?: {
    telegramUserId?: number;
    workspaceId?: string;
  }): RemoteSessionRecord[] {
    const data = readJsonValidated<z.infer<typeof SessionsFileSchema>>(
      this.sessionsPath,
      SessionsFileSchema,
      () => ({
        version: 1,
        sessions: [],
      }),
    );
    return data.sessions
      .filter((s) => {
        if (
          filter?.telegramUserId !== undefined &&
          s.telegramUserId !== filter.telegramUserId
        ) {
          return false;
        }
        if (
          filter?.workspaceId !== undefined &&
          s.workspaceId.toLowerCase() !== filter.workspaceId.toLowerCase()
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  getSession(sessionId: string): RemoteSessionRecord | undefined {
    return this.listSessions().find((s) => s.sessionId === sessionId);
  }

  upsertSession(record: RemoteSessionRecord): RemoteSessionRecord {
    const validated = RemoteSessionRecordSchema.parse(record);
    const data = readJsonValidated<z.infer<typeof SessionsFileSchema>>(
      this.sessionsPath,
      SessionsFileSchema,
      () => ({
        version: 1,
        sessions: [],
      }),
    );
    const next = data.sessions.filter(
      (s) => s.sessionId !== validated.sessionId,
    );
    next.push(validated);
    writeJsonAtomic(this.sessionsPath, {
      version: 1,
      sessions: next,
    });
    return validated;
  }

  // --- Tasks ---

  listTasks(filter?: {
    telegramUserId?: number;
    sessionId?: string;
    workspaceId?: string;
    limit?: number;
  }): RemoteTaskRecord[] {
    const data = readJsonValidated<z.infer<typeof TasksFileSchema>>(
      this.tasksPath,
      TasksFileSchema,
      () => ({
        version: 1,
        tasks: [],
      }),
    );
    const filtered = data.tasks
      .filter((t) => {
        if (
          filter?.telegramUserId !== undefined &&
          t.telegramUserId !== filter.telegramUserId
        ) {
          return false;
        }
        if (
          filter?.sessionId !== undefined &&
          t.sessionId !== filter.sessionId
        ) {
          return false;
        }
        if (
          filter?.workspaceId !== undefined &&
          t.workspaceId.toLowerCase() !== filter.workspaceId.toLowerCase()
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    return filter?.limit ? filtered.slice(0, filter.limit) : filtered;
  }

  getTask(taskId: string): RemoteTaskRecord | undefined {
    return this.listTasks().find((t) => t.taskId === taskId);
  }

  findTaskByIdempotencyKey(
    idempotencyKey: string,
    telegramUserId?: number,
  ): RemoteTaskRecord | undefined {
    return this.listTasks(
      telegramUserId !== undefined ? { telegramUserId } : undefined,
    ).find((t) => t.idempotencyKey === idempotencyKey);
  }

  upsertTask(task: RemoteTaskRecord): RemoteTaskRecord {
    const validated = RemoteTaskRecordSchema.parse(task);
    const data = readJsonValidated<z.infer<typeof TasksFileSchema>>(
      this.tasksPath,
      TasksFileSchema,
      () => ({
        version: 1,
        tasks: [],
      }),
    );
    const next = data.tasks.filter((t) => t.taskId !== validated.taskId);
    next.push(validated);
    next.sort((a, b) => b.createdAt - a.createdAt);
    const bounded = next.slice(0, MAX_TASK_RECORDS);
    writeJsonAtomic(this.tasksPath, {
      version: 1,
      tasks: bounded,
    });
    return validated;
  }

  /**
   * Marks any tasks left in active/pending states from a previous gateway crash
   * as `interrupted` so incomplete tasks are never silently replayed on startup.
   */
  markInFlightTasksInterrupted(now = Date.now()): RemoteTaskRecord[] {
    const data = readJsonValidated<z.infer<typeof TasksFileSchema>>(
      this.tasksPath,
      TasksFileSchema,
      () => ({
        version: 1,
        tasks: [],
      }),
    );
    const interrupted: RemoteTaskRecord[] = [];
    const activeStatuses = new Set([
      'accepted',
      'queued',
      'running',
      'waiting_approval',
    ]);
    const updatedTasks = data.tasks.map((task) => {
      if (!activeStatuses.has(task.status)) {
        return task;
      }
      const nextTask: RemoteTaskRecord = {
        ...task,
        status: 'interrupted',
        completedAt: now,
        lastActivityAt: now,
        lastActivity: 'Interrupted due to gateway restart',
        error:
          task.error ??
          'Task was interrupted when the M31A Remote Gateway stopped or restarted.',
      };
      interrupted.push(nextTask);
      return nextTask;
    });

    if (interrupted.length > 0) {
      writeJsonAtomic(this.tasksPath, {
        version: 1,
        tasks: updatedTasks,
      });

      // Clear stale currentTaskId references on sessions
      const sessionsData = readJsonValidated<
        z.infer<typeof SessionsFileSchema>
      >(this.sessionsPath, SessionsFileSchema, () => ({
        version: 1,
        sessions: [],
      }));
      const interruptedIds = new Set(interrupted.map((t) => t.taskId));
      let sessionsChanged = false;
      const updatedSessions = sessionsData.sessions.map((session) => {
        if (
          session.currentTaskId &&
          interruptedIds.has(session.currentTaskId)
        ) {
          sessionsChanged = true;
          const { currentTaskId: _dropped, ...rest } = session;
          return rest;
        }
        return session;
      });
      if (sessionsChanged) {
        writeJsonAtomic(this.sessionsPath, {
          version: 1,
          sessions: updatedSessions,
        });
      }
    }

    return interrupted;
  }

  // --- Idempotency ---

  getIdempotencyRecord(
    key: string,
    now = Date.now(),
  ): IdempotencyRecord | undefined {
    const data = readJsonValidated<z.infer<typeof IdempotencyFileSchema>>(
      this.idempotencyPath,
      IdempotencyFileSchema,
      () => ({ version: 1, records: [] }),
    );
    return data.records.find(
      (r) => r.key === key && r.expiresAt > now && r.status !== 'in_progress',
    );
  }

  claimIdempotencyRecord(params: {
    key: string;
    method: string;
    path: string;
    telegramUserId?: number;
    requestHash?: string;
    gatewayClaimId?: string;
    claimTimeoutMs?: number;
    ttlMs?: number;
    now?: number;
  }): ClaimIdempotencyResult {
    const now = params.now ?? Date.now();
    const ttlMs = params.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    const claimTimeoutMs =
      params.claimTimeoutMs ?? DEFAULT_IDEMPOTENCY_CLAIM_TIMEOUT_MS;

    const data = readJsonValidated<z.infer<typeof IdempotencyFileSchema>>(
      this.idempotencyPath,
      IdempotencyFileSchema,
      () => ({ version: 1, records: [] }),
    );
    const active = data.records.filter((r) => r.expiresAt > now);
    const existing = active.find((r) => r.key === params.key);

    if (existing) {
      if (
        existing.telegramUserId !== undefined &&
        params.telegramUserId !== undefined &&
        existing.telegramUserId !== params.telegramUserId
      ) {
        return {
          outcome: 'conflict',
          reason: 'Idempotency key belongs to another user.',
        };
      }
      if (
        existing.requestHash &&
        params.requestHash &&
        existing.requestHash !== params.requestHash
      ) {
        return {
          outcome: 'conflict',
          reason:
            'Idempotency key was already used with different request parameters.',
        };
      }
      if (existing.status !== 'in_progress') {
        return { outcome: 'completed', record: existing };
      }

      const isActiveInThisProcess = Boolean(
        existing.claimToken &&
          this.activeIdempotencyClaims.has(existing.claimToken),
      );
      const lastUpdate = existing.updatedAt ?? existing.createdAt;
      const sameGatewayProcess =
        Boolean(params.gatewayClaimId) &&
        existing.gatewayClaimId === params.gatewayClaimId;
      const isAbandoned =
        !isActiveInThisProcess &&
        ((Boolean(existing.gatewayClaimId) &&
          Boolean(params.gatewayClaimId) &&
          !sameGatewayProcess) ||
          now - lastUpdate > claimTimeoutMs);

      if (!isAbandoned) {
        return { outcome: 'in_progress', record: existing };
      }
    }

    const claimToken = randomUUID();
    this.activeIdempotencyClaims.add(claimToken);

    const entry: IdempotencyRecord = {
      key: params.key,
      method: params.method,
      path: params.path,
      status: 'in_progress',
      ...(params.telegramUserId !== undefined
        ? { telegramUserId: params.telegramUserId }
        : {}),
      ...(params.requestHash ? { requestHash: params.requestHash } : {}),
      claimToken,
      ...(params.gatewayClaimId
        ? { gatewayClaimId: params.gatewayClaimId }
        : {}),
      statusCode: 409,
      body: { ok: false, status: 'in_progress' },
      createdAt: now,
      updatedAt: now,
      expiresAt: now + ttlMs,
    };

    const next = active
      .filter((r) => r.key !== params.key)
      .slice(-(MAX_IDEMPOTENCY_RECORDS - 1));
    next.push(entry);
    writeJsonAtomic(this.idempotencyPath, {
      version: 1,
      records: next,
    });
    return { outcome: 'claimed', claimToken };
  }

  completeIdempotencyRecord(
    record: Omit<IdempotencyRecord, 'createdAt' | 'expiresAt' | 'status'> & {
      status?: 'completed';
      ttlMs?: number;
      now?: number;
    },
  ): IdempotencyRecord {
    if (record.claimToken) {
      this.activeIdempotencyClaims.delete(record.claimToken);
    }
    const now = record.now ?? Date.now();
    const ttlMs = record.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    const data = readJsonValidated<z.infer<typeof IdempotencyFileSchema>>(
      this.idempotencyPath,
      IdempotencyFileSchema,
      () => ({ version: 1, records: [] }),
    );
    const existing = data.records.find((r) => r.key === record.key);
    const entry: IdempotencyRecord = {
      key: record.key,
      method: record.method,
      path: record.path,
      status: 'completed',
      ...(record.telegramUserId !== undefined
        ? { telegramUserId: record.telegramUserId }
        : existing?.telegramUserId !== undefined
          ? { telegramUserId: existing.telegramUserId }
          : {}),
      ...(record.requestHash
        ? { requestHash: record.requestHash }
        : existing?.requestHash
          ? { requestHash: existing.requestHash }
          : {}),
      ...(record.claimToken ? { claimToken: record.claimToken } : {}),
      ...(record.gatewayClaimId
        ? { gatewayClaimId: record.gatewayClaimId }
        : {}),
      statusCode: record.statusCode,
      body: record.body,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt: now + ttlMs,
    };
    const active = data.records
      .filter((r) => r.expiresAt > now && r.key !== entry.key)
      .slice(-(MAX_IDEMPOTENCY_RECORDS - 1));
    active.push(entry);
    writeJsonAtomic(this.idempotencyPath, {
      version: 1,
      records: active,
    });
    return entry;
  }

  releaseIdempotencyClaim(
    key: string,
    claimToken: string,
    now = Date.now(),
  ): boolean {
    this.activeIdempotencyClaims.delete(claimToken);
    const data = readJsonValidated<z.infer<typeof IdempotencyFileSchema>>(
      this.idempotencyPath,
      IdempotencyFileSchema,
      () => ({ version: 1, records: [] }),
    );
    const target = data.records.find(
      (r) =>
        r.key === key &&
        r.status === 'in_progress' &&
        r.claimToken === claimToken,
    );
    if (!target) {
      return false;
    }
    const remaining = data.records.filter(
      (r) => r.expiresAt > now && r.key !== key,
    );
    writeJsonAtomic(this.idempotencyPath, {
      version: 1,
      records: remaining,
    });
    return true;
  }

  clearAbandonedIdempotencyClaims(
    currentGatewayClaimId?: string,
    now = Date.now(),
  ): number {
    const data = readJsonValidated<z.infer<typeof IdempotencyFileSchema>>(
      this.idempotencyPath,
      IdempotencyFileSchema,
      () => ({ version: 1, records: [] }),
    );
    const kept = data.records.filter((r) => {
      if (r.expiresAt <= now) {
        return false;
      }
      if (r.status !== 'in_progress') {
        return true;
      }
      if (r.claimToken && this.activeIdempotencyClaims.has(r.claimToken)) {
        return true;
      }
      if (currentGatewayClaimId && r.gatewayClaimId === currentGatewayClaimId) {
        return true;
      }
      return false;
    });
    const removed = data.records.length - kept.length;
    if (removed > 0) {
      writeJsonAtomic(this.idempotencyPath, {
        version: 1,
        records: kept,
      });
    }
    return removed;
  }

  saveIdempotencyRecord(
    record: Omit<IdempotencyRecord, 'createdAt' | 'expiresAt' | 'status'> & {
      status?: 'completed';
      ttlMs?: number;
      now?: number;
    },
  ): IdempotencyRecord {
    return this.completeIdempotencyRecord(record);
  }
}
