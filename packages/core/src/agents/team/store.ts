/**
 * @fileoverview Deterministic JSON persistence for durable agent teams.
 *
 * State is written as canonical JSON (recursively sorted object keys) through
 * a per-save temp file plus `rename`, so readers never observe a partial write
 * and identical states always produce identical bytes.
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import * as path from 'node:path';
import {
  TEAM_STATE_VERSION,
  type MissionLogEntry,
  type MissionLogKind,
  type TeamCounters,
  type TeamMailboxMessage,
  type TeamMember,
  type TeamMemberStatus,
  type TeamRole,
  type TeamRunRecord,
  type TeamRunStatus,
  type TeamState,
  type TeamTask,
  type TeamTaskStatus,
} from './types.js';

const MISSION_LOG_KINDS: readonly MissionLogKind[] = [
  'progress',
  'blocked',
  'done',
  'error',
  'info',
];
const TASK_STATUSES: readonly TeamTaskStatus[] = [
  'pending',
  'in_progress',
  'blocked',
  'completed',
];
const RUN_STATUSES: readonly TeamRunStatus[] = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
];
const MEMBER_ROLES: readonly TeamRole[] = ['lead', 'teammate'];
const MEMBER_STATUSES: readonly TeamMemberStatus[] = [
  'idle',
  'running',
  'stopped',
];

function fail(message: string): never {
  throw new Error(`Invalid team state: ${message}`);
}

/**
 * Normalizes and validates workspace-relative file ownership paths so active
 * task conflicts and overlap checks operate on canonical paths.
 */
export function normalizeOwnedPaths(paths?: string[]): string[] | undefined {
  if (paths === undefined) return undefined;
  const normalized = paths.map((raw) => {
    const value = raw.trim().replace(/\\/g, '/');
    if (!value || value.startsWith('/') || /^[a-zA-Z]:/.test(value)) {
      throw new Error(
        `Owned paths must be non-empty workspace-relative paths: "${raw}"`,
      );
    }
    const parts = value.split('/').filter((part) => part && part !== '.');
    if (parts.includes('..')) {
      throw new Error(`Owned path escapes the workspace: "${raw}"`);
    }
    if (parts.length === 0) {
      throw new Error(`Owned path cannot target the workspace root: "${raw}"`);
    }
    return parts.join('/');
  });
  return [...new Set(normalized)].sort();
}

function asObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${field} must be an object`);
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    result[key] = entry;
  }
  return result;
}

function asArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) {
    fail(`${field} must be an array`);
  }
  return value;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    fail(`${field} must be a string`);
  }
  return value;
}

function asOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return asString(value, field);
}

function asInteger(value: unknown, field: string, min: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    fail(`${field} must be an integer >= ${min}`);
  }
  return value;
}

function asSafeInteger(
  value: unknown,
  field: string,
  min: number,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min
  ) {
    fail(`${field} must be a safe integer >= ${min}`);
  }
  return value;
}

function asStringArray(value: unknown, field: string): string[] {
  return asArray(value, field).map((item, index) =>
    asString(item, `${field}[${index}]`),
  );
}

function asEnum<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
): T {
  const text = asString(value, field);
  const found = allowed.find((candidate) => candidate === text);
  if (found === undefined) {
    fail(`${field} has unknown value "${text}"`);
  }
  return found;
}

function ensureUniqueIds(ids: string[], field: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      fail(`${field} contains duplicate id "${id}"`);
    }
    seen.add(id);
  }
}

/** Highest numeric suffix seen for a given ID prefix (e.g. `task_0007`). */
function maxSuffix(ids: string[], prefix: string): number {
  let max = 0;
  for (const id of ids) {
    if (!id.startsWith(prefix)) {
      continue;
    }
    const suffix = Number(id.slice(prefix.length));
    if (Number.isInteger(suffix) && suffix > max) {
      max = suffix;
    }
  }
  return max;
}

function parseMember(value: unknown, field: string): TeamMember {
  const raw = asObject(value, field);
  const rawAgentName = asOptionalString(raw['agentName'], `${field}.agentName`);
  return {
    id: asString(raw['id'], `${field}.id`),
    role: asEnum(raw['role'], `${field}.role`, MEMBER_ROLES),
    description: asOptionalString(raw['description'], `${field}.description`),
    agentName: rawAgentName?.trim() || undefined,
    workspacePath: asOptionalString(
      raw['workspacePath'],
      `${field}.workspacePath`,
    ),
    status: asEnum(raw['status'], `${field}.status`, MEMBER_STATUSES),
  };
}

function parseTask(value: unknown, field: string): TeamTask {
  const raw = asObject(value, field);
  const canonicalTaskId = asOptionalString(
    raw['canonicalTaskId'],
    `${field}.canonicalTaskId`,
  );
  const workPackageId = asOptionalString(
    raw['workPackageId'],
    `${field}.workPackageId`,
  );
  return {
    id: asString(raw['id'], `${field}.id`),
    title: asString(raw['title'], `${field}.title`),
    description: asString(raw['description'], `${field}.description`),
    status: asEnum(raw['status'], `${field}.status`, TASK_STATUSES),
    createdBy: asString(raw['createdBy'], `${field}.createdBy`),
    createdAt: asString(raw['createdAt'], `${field}.createdAt`),
    updatedAt: asString(raw['updatedAt'], `${field}.updatedAt`),
    assignee: asOptionalString(raw['assignee'], `${field}.assignee`),
    dependsOn: asStringArray(raw['dependsOn'], `${field}.dependsOn`),
    ownedPaths:
      raw['ownedPaths'] === undefined
        ? undefined
        : normalizeOwnedPaths(
            asStringArray(raw['ownedPaths'], `${field}.ownedPaths`),
          ),
    summary: asOptionalString(raw['summary'], `${field}.summary`),
    ...(canonicalTaskId !== undefined ? { canonicalTaskId } : {}),
    ...(workPackageId !== undefined ? { workPackageId } : {}),
  };
}

function parseMessage(value: unknown, field: string): TeamMailboxMessage {
  const raw = asObject(value, field);
  return {
    id: asString(raw['id'], `${field}.id`),
    teamId: asString(raw['teamId'], `${field}.teamId`),
    from: asString(raw['from'], `${field}.from`),
    to: asString(raw['to'], `${field}.to`),
    subject: asString(raw['subject'], `${field}.subject`),
    body: asString(raw['body'], `${field}.body`),
    taskId: asOptionalString(raw['taskId'], `${field}.taskId`),
    sentAt: asString(raw['sentAt'], `${field}.sentAt`),
    readAt: asOptionalString(raw['readAt'], `${field}.readAt`),
  };
}

function parseLogEntry(value: unknown, field: string): MissionLogEntry {
  const raw = asObject(value, field);
  const evidence = raw['evidence'];
  return {
    id: asString(raw['id'], `${field}.id`),
    ts: asString(raw['ts'], `${field}.ts`),
    teamId: asString(raw['teamId'], `${field}.teamId`),
    agentId: asString(raw['agentId'], `${field}.agentId`),
    taskId: asOptionalString(raw['taskId'], `${field}.taskId`),
    kind: asEnum(raw['kind'], `${field}.kind`, MISSION_LOG_KINDS),
    summary: asString(raw['summary'], `${field}.summary`),
    evidence:
      evidence === undefined
        ? undefined
        : asStringArray(evidence, `${field}.evidence`),
    nextAction: asOptionalString(raw['nextAction'], `${field}.nextAction`),
  };
}

function parseRun(value: unknown, field: string): TeamRunRecord {
  const raw = asObject(value, field);
  return {
    id: asString(raw['id'], `${field}.id`),
    agentId: asString(raw['agentId'], `${field}.agentId`),
    taskId: asOptionalString(raw['taskId'], `${field}.taskId`),
    status: asEnum(raw['status'], `${field}.status`, RUN_STATUSES),
    message: asString(raw['message'], `${field}.message`),
    priority: asSafeInteger(
      raw['priority'],
      `${field}.priority`,
      Number.MIN_SAFE_INTEGER,
    ),
    createdAt: asString(raw['createdAt'], `${field}.createdAt`),
    startedAt: asOptionalString(raw['startedAt'], `${field}.startedAt`),
    endedAt: asOptionalString(raw['endedAt'], `${field}.endedAt`),
    result: asOptionalString(raw['result'], `${field}.result`),
    error: asOptionalString(raw['error'], `${field}.error`),
  };
}

function validateTaskDependencyGraph(tasks: TeamTask[]): void {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const path: string[] = [];

  const visit = (taskId: string): void => {
    if (visited.has(taskId)) {
      return;
    }
    if (visiting.has(taskId)) {
      const cycleStart = path.indexOf(taskId);
      const cycle = [...path.slice(cycleStart), taskId];
      fail(`task dependency cycle detected: ${cycle.join(' -> ')}`);
    }
    const task = byId.get(taskId);
    if (!task) {
      return;
    }
    visiting.add(taskId);
    path.push(taskId);
    for (const dependencyId of task.dependsOn) {
      if (byId.has(dependencyId)) {
        visit(dependencyId);
      }
    }
    path.pop();
    visiting.delete(taskId);
    visited.add(taskId);
  };

  for (const task of tasks) {
    visit(task.id);
  }
}

/**
 * Validate and normalize an untrusted state value into a `TeamState`.
 *
 * Arrays are put in a stable order and counters are raised to at least the
 * highest existing ID suffix, so reloading never reuses an ID.
 */
export function parseTeamState(value: unknown): TeamState {
  const raw = asObject(value, 'state');
  if (raw['version'] !== TEAM_STATE_VERSION) {
    fail(`unsupported version ${String(raw['version'])}`);
  }

  const teamId = asString(raw['teamId'], 'teamId');
  const teamName = asString(raw['teamName'], 'teamName');
  const leadId = asString(raw['leadId'], 'leadId');
  if (teamId.length === 0 || teamName.length === 0 || leadId.length === 0) {
    fail('teamId, teamName and leadId must not be empty');
  }

  const members = asArray(raw['members'], 'members').map((member, index) =>
    parseMember(member, `members[${index}]`),
  );
  ensureUniqueIds(
    members.map((member) => member.id),
    'members',
  );
  const lead = members.find((member) => member.id === leadId);
  if (!lead || lead.role !== 'lead') {
    fail(`leadId "${leadId}" must refer to a member with role "lead"`);
  }

  const tasks = asArray(raw['tasks'], 'tasks')
    .map((task, index) => parseTask(task, `tasks[${index}]`))
    .sort((left, right) => left.id.localeCompare(right.id));
  ensureUniqueIds(
    tasks.map((task) => task.id),
    'tasks',
  );
  validateTaskDependencyGraph(tasks);

  const mailbox = asArray(raw['mailbox'], 'mailbox').map((message, index) =>
    parseMessage(message, `mailbox[${index}]`),
  );
  ensureUniqueIds(
    mailbox.map((message) => message.id),
    'mailbox',
  );

  const missionLog = asArray(raw['missionLog'], 'missionLog').map(
    (entry, index) => parseLogEntry(entry, `missionLog[${index}]`),
  );
  ensureUniqueIds(
    missionLog.map((entry) => entry.id),
    'missionLog',
  );

  const runs = asArray(raw['runs'], 'runs')
    .map((run, index) => parseRun(run, `runs[${index}]`))
    .sort((left, right) => left.id.localeCompare(right.id));
  ensureUniqueIds(
    runs.map((run) => run.id),
    'runs',
  );

  const countersRaw = asObject(raw['counters'], 'counters');
  const parsedCounters: TeamCounters = {
    task: asInteger(countersRaw['task'], 'counters.task', 0),
    message: asInteger(countersRaw['message'], 'counters.message', 0),
    log: asInteger(countersRaw['log'], 'counters.log', 0),
    run: asInteger(countersRaw['run'], 'counters.run', 0),
  };
  const counters: TeamCounters = {
    task: Math.max(
      parsedCounters.task,
      maxSuffix(
        tasks.map((task) => task.id),
        'task_',
      ),
    ),
    message: Math.max(
      parsedCounters.message,
      maxSuffix(
        mailbox.map((message) => message.id),
        'msg_',
      ),
    ),
    log: Math.max(
      parsedCounters.log,
      maxSuffix(
        missionLog.map((entry) => entry.id),
        'log_',
      ),
    ),
    run: Math.max(
      parsedCounters.run,
      maxSuffix(
        runs.map((run) => run.id),
        'run_',
      ),
    ),
  };

  return {
    version: TEAM_STATE_VERSION,
    teamId,
    teamName,
    leadId,
    maxConcurrentRuns: asSafeInteger(
      raw['maxConcurrentRuns'],
      'maxConcurrentRuns',
      1,
    ),
    members: members.sort((left, right) => left.id.localeCompare(right.id)),
    tasks,
    mailbox,
    missionLog,
    runs,
    counters,
  };
}

/** Recursively sort object keys so serialization is independent of insertion order. */
function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )) {
      if (entry !== undefined) {
        sorted[key] = canonicalValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

export function serializeTeamState(state: TeamState): string {
  return `${canonicalJson(parseTeamState(state))}\n`;
}

export function deserializeTeamState(text: string): TeamState {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch (error) {
    fail(
      `invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  return parseTeamState(raw);
}

/**
 * Atomically persist a team snapshot. The temp file lives next to the target
 * so `rename` stays on the same filesystem, and is removed if a step fails.
 */
export async function saveTeamState(
  filePath: string,
  state: TeamState,
): Promise<void> {
  const target = path.resolve(filePath);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const tmpPath = `${target}.${randomUUID()}.tmp`;
  const content = serializeTeamState(state);

  let handle: FileHandle | undefined;
  try {
    handle = await fs.promises.open(tmpPath, 'wx', 0o600);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fs.promises.rename(tmpPath, target);
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => undefined);
    }
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function loadTeamState(filePath: string): Promise<TeamState> {
  const text = await fs.promises.readFile(path.resolve(filePath), 'utf8');
  return deserializeTeamState(text);
}
