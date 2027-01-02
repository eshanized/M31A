/**
 * @fileoverview Service API for durable agent teams.
 *
 * The team is an in-memory task board plus mailbox and mission log that can be
 * written to (and reloaded from) a single JSON file. It is intentionally
 * independent from the existing invoke_agent / A2A subagent support: a caller
 * supplies a `runHandler` to execute delegated work, so this module never
 * imports a runtime, tool registry or Cline package.
 */

import { randomUUID } from 'node:crypto';
import {
  loadTeamState,
  normalizeOwnedPaths,
  parseTeamState,
  saveTeamState,
} from './store.js';
import {
  TEAM_STATE_VERSION,
  type MissionLogEntry,
  type MissionLogKind,
  type TeamEvent,
  type TeamMailboxMessage,
  type TeamMember,
  type TeamRunHandler,
  type TeamRunRecord,
  type TeamRunStatus,
  type TeamSnapshot,
  type TeamState,
  type TeamTask,
  type TeamTaskListItem,
  type TeamTaskStatus,
} from './types.js';

export interface TeamServiceOptions {
  teamName?: string;
  /** Explicit ID for deterministic tests; generated when omitted. */
  teamId?: string;
  /** ID of the coordinating member. Defaults to `lead`. */
  leadId?: string;
  /** Maximum number of simultaneously running teammate runs. Defaults to 2. */
  maxConcurrentRuns?: number;
  /** Default path used by `save()` / `load()` when no argument is given. */
  statePath?: string;
  /** Executes the work of a queued run. Without one, runs complete instantly. */
  runHandler?: TeamRunHandler;
  onEvent?: (event: TeamEvent) => void;
  /** Injectable clock for deterministic timestamps. */
  now?: () => Date;
}

export interface SpawnTeammateInput {
  id: string;
  description?: string;
  agentName?: string;
}

export interface AddTaskInput {
  title: string;
  description: string;
  createdBy: string;
  assignee?: string;
  dependsOn?: string[];
  ownedPaths?: string[];
}

export interface AppendMissionLogInput {
  agentId: string;
  kind: MissionLogKind;
  summary: string;
  taskId?: string;
  evidence?: string[];
  nextAction?: string;
}

export interface ReadMailboxOptions {
  unreadOnly?: boolean;
  markRead?: boolean;
  /** Return only the last N matching messages. */
  limit?: number;
}

export interface StartRunInput {
  agentId: string;
  message: string;
  taskId?: string;
  priority?: number;
}

export interface ListTasksOptions {
  status?: TeamTaskStatus;
  assignee?: string;
}

export interface ListRunsOptions {
  status?: TeamRunStatus;
  agentId?: string;
}

const ID_PREFIXES: Record<'task' | 'message' | 'log' | 'run', string> = {
  task: 'task_',
  message: 'msg_',
  log: 'log_',
  run: 'run_',
};
const ID_WIDTHS: Record<'task' | 'message' | 'log' | 'run', number> = {
  task: 4,
  message: 5,
  log: 6,
  run: 5,
};
type CounterKind = keyof typeof ID_PREFIXES;

function trimDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === '-') start++;
  while (end > start && value[end - 1] === '-') end--;
  return value.slice(start, end);
}

function sanitizeName(name: string): string {
  const cleaned = trimDashes(
    name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
  ).slice(0, 40);
  return cleaned || 'team';
}

function copyMember(member: TeamMember): TeamMember {
  return { ...member };
}

function copyTask(task: TeamTask): TeamTask {
  return {
    ...task,
    dependsOn: [...task.dependsOn],
    ownedPaths:
      task.ownedPaths === undefined ? undefined : [...task.ownedPaths],
  };
}

function pathsOverlap(left: string, right: string): boolean {
  const normalizedLeft =
    process.platform === 'win32' ? left.toLowerCase() : left;
  const normalizedRight =
    process.platform === 'win32' ? right.toLowerCase() : right;
  return (
    normalizedLeft === normalizedRight ||
    normalizedLeft.startsWith(`${normalizedRight}/`) ||
    normalizedRight.startsWith(`${normalizedLeft}/`)
  );
}

function copyMessage(message: TeamMailboxMessage): TeamMailboxMessage {
  return { ...message };
}

function copyEntry(entry: MissionLogEntry): MissionLogEntry {
  return {
    ...entry,
    evidence: entry.evidence === undefined ? undefined : [...entry.evidence],
  };
}

function copyRun(run: TeamRunRecord): TeamRunRecord {
  return { ...run };
}

function isTerminal(status: TeamRunStatus): boolean {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  );
}

export class TeamService {
  private teamId: string;
  private teamName: string;
  private leadId: string;
  private maxConcurrentRuns: number;
  private readonly statePath: string | undefined;
  private readonly runHandler: TeamRunHandler | undefined;
  private readonly onEvent: ((event: TeamEvent) => void) | undefined;
  private readonly subscribers = new Set<(event: TeamEvent) => void>();
  private readonly now: () => Date;

  private readonly members = new Map<string, TeamMember>();
  private readonly tasks = new Map<string, TeamTask>();
  private readonly mailbox: TeamMailboxMessage[] = [];
  private readonly missionLog: MissionLogEntry[] = [];
  private readonly runs = new Map<string, TeamRunRecord>();
  private readonly queue: string[] = [];
  private readonly activeRuns = new Map<string, Promise<void>>();
  private readonly activeAbortControllers = new Map<string, AbortController>();
  /** A teammate owns one worktree, so runs for that teammate must be serialized. */
  private readonly activeAgentIds = new Set<string>();
  private readonly waiters = new Map<string, Array<() => void>>();
  private saveQueue: Promise<void> = Promise.resolve();
  private counters: Record<CounterKind, number> = {
    task: 0,
    message: 0,
    log: 0,
    run: 0,
  };

  constructor(options: TeamServiceOptions = {}) {
    this.teamName = options.teamName ?? 'team';
    this.teamId =
      options.teamId ??
      `team_${sanitizeName(this.teamName)}_${randomUUID().slice(0, 8)}`;
    this.leadId = options.leadId ?? 'lead';
    const maxConcurrentRuns = options.maxConcurrentRuns ?? 2;
    if (!Number.isSafeInteger(maxConcurrentRuns) || maxConcurrentRuns < 1) {
      throw new Error('maxConcurrentRuns must be a finite positive integer');
    }
    this.maxConcurrentRuns = maxConcurrentRuns;
    this.statePath = options.statePath;
    this.runHandler = options.runHandler;
    this.onEvent = options.onEvent;
    this.now = options.now ?? (() => new Date());
    this.members.set(this.leadId, {
      id: this.leadId,
      role: 'lead',
      status: 'idle',
    });
  }

  // -- Members -------------------------------------------------------------

  getTeamId(): string {
    return this.teamId;
  }

  getTeamName(): string {
    return this.teamName;
  }

  getLeadId(): string {
    return this.leadId;
  }

  getMember(agentId: string): TeamMember | undefined {
    const member = this.members.get(agentId);
    return member === undefined ? undefined : copyMember(member);
  }

  getMemberRole(agentId: string): TeamMember['role'] | undefined {
    return this.members.get(agentId)?.role;
  }

  /** Attach the dedicated workspace created for a teammate's work. */
  setMemberWorkspace(agentId: string, workspacePath: string): TeamMember {
    const member = this.requireMember(agentId);
    if (member.role !== 'teammate') {
      throw new Error(`"${agentId}" is not a teammate`);
    }
    if (!workspacePath.trim()) {
      throw new Error('A teammate workspace path must not be empty');
    }
    if (member.workspacePath && member.workspacePath !== workspacePath) {
      throw new Error(
        `Teammate "${agentId}" already owns a different workspace`,
      );
    }
    member.workspacePath = workspacePath;
    return copyMember(member);
  }

  listMembers(): TeamMember[] {
    return [...this.members.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(copyMember);
  }

  spawnTeammate(input: SpawnTeammateInput): TeamMember {
    if (input.id === this.leadId) {
      throw new Error(`"${input.id}" is the lead agent, not a teammate`);
    }
    if (this.members.has(input.id)) {
      throw new Error(`Team member "${input.id}" already exists`);
    }
    const member: TeamMember = {
      id: input.id,
      role: 'teammate',
      description: input.description,
      agentName: input.agentName?.trim() || undefined,
      status: 'idle',
    };
    this.members.set(member.id, member);
    this.emit({ type: 'member_spawned', member: copyMember(member) });
    return copyMember(member);
  }

  shutdownTeammate(agentId: string, reason?: string): void {
    const member = this.requireMember(agentId);
    if (member.role !== 'teammate') {
      throw new Error(`"${agentId}" is not a teammate`);
    }
    const hasActiveRun = [...this.runs.values()].some(
      (run) => run.agentId === agentId && run.status === 'running',
    );
    if (hasActiveRun) {
      throw new Error(
        `Cannot shut down "${agentId}" while it has an active run`,
      );
    }
    const unfinishedTask = [...this.tasks.values()].find(
      (task) => task.assignee === agentId && task.status !== 'completed',
    );
    if (unfinishedTask) {
      throw new Error(
        `Cannot shut down "${agentId}" while unfinished task "${unfinishedTask.id}" remains assigned; complete it first`,
      );
    }
    member.status = 'stopped';
    const queuedRunIds = [...this.runs.values()]
      .filter((run) => run.agentId === agentId && run.status === 'queued')
      .map((run) => run.id);
    for (const runId of queuedRunIds) {
      this.cancelRun(runId, reason ?? 'Teammate shut down');
    }
    this.emit({ type: 'member_shutdown', agentId, reason });
    void this.persistStateBestEffort();
  }

  // -- Task board ----------------------------------------------------------

  addTask(input: AddTaskInput): TeamTask {
    const creator = this.requireMember(input.createdBy);
    if (creator.status === 'stopped') {
      throw new Error(
        `Cannot create a task for stopped member "${input.createdBy}"`,
      );
    }
    if (input.assignee !== undefined) {
      const assignee = this.requireMember(input.assignee);
      if (assignee.status === 'stopped') {
        throw new Error(
          `Cannot assign a task to stopped teammate "${input.assignee}"`,
        );
      }
    }
    const dependsOn = [...new Set(input.dependsOn ?? [])];
    const ownedPaths = normalizeOwnedPaths(input.ownedPaths);
    const hasUnresolvedDeps = dependsOn.some((depId) => {
      const dep = this.tasks.get(depId);
      return !dep || dep.status !== 'completed';
    });
    const startsInProgress = input.assignee !== undefined && !hasUnresolvedDeps;
    if (startsInProgress) {
      this.assertOwnershipAvailable(ownedPaths);
    }
    const id = this.nextId('task');
    if (dependsOn.includes(id)) {
      throw new Error(`Task "${id}" cannot depend on itself`);
    }
    const now = this.timestamp();
    const task: TeamTask = {
      id,
      title: input.title,
      description: input.description,
      status: startsInProgress ? 'in_progress' : 'pending',
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
      assignee: input.assignee,
      dependsOn,
      ownedPaths,
    };
    this.assertNoDependencyCycles(task);
    this.tasks.set(task.id, task);
    this.emit({ type: 'task_created', task: copyTask(task) });
    return copyTask(task);
  }

  getTask(taskId: string): TeamTask | undefined {
    const task = this.tasks.get(taskId);
    return task === undefined ? undefined : copyTask(task);
  }

  requireTask(taskId: string): TeamTask {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new Error(`Task "${taskId}" was not found`);
    }
    return task;
  }

  listTasks(options: ListTasksOptions = {}): TeamTaskListItem[] {
    return [...this.tasks.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((task) => {
        const blockedBy = this.getUnresolvedDependencies(task);
        return {
          ...copyTask(task),
          blockedBy,
          isReady:
            task.status === 'pending' &&
            task.assignee === undefined &&
            blockedBy.length === 0,
        };
      })
      .filter((task) => {
        if (options.status !== undefined && task.status !== options.status) {
          return false;
        }
        if (
          options.assignee !== undefined &&
          task.assignee !== options.assignee
        ) {
          return false;
        }
        return true;
      });
  }

  claimTask(taskId: string, agentId: string): TeamTask {
    const member = this.requireMember(agentId);
    if (member.status === 'stopped') {
      throw new Error(`Cannot claim a task for stopped teammate "${agentId}"`);
    }
    const task = this.requireTask(taskId);
    if (task.status === 'blocked') {
      throw new Error(
        `Task "${taskId}" is blocked; unblock it before claiming`,
      );
    }
    if (task.status === 'completed') {
      throw new Error(`Task "${taskId}" is already completed`);
    }
    if (task.assignee !== undefined && task.assignee !== agentId) {
      throw new Error(
        `Task "${taskId}" is already assigned to "${task.assignee}"`,
      );
    }
    const blockedBy = this.getUnresolvedDependencies(task);
    if (blockedBy.length > 0) {
      throw new Error(`Task "${taskId}" is blocked by "${blockedBy[0]}"`);
    }
    this.assertOwnershipAvailable(task.ownedPaths, taskId);
    task.status = 'in_progress';
    task.assignee = agentId;
    task.updatedAt = this.timestamp();
    this.emit({ type: 'task_updated', task: copyTask(task) });
    this.appendMissionLog({
      agentId,
      taskId,
      kind: 'progress',
      summary: `Claimed task "${task.title}"`,
    });
    return copyTask(task);
  }

  /**
   * Task transition policy:
   * - pending/in_progress -> blocked (task owner or lead);
   * - blocked -> pending/in_progress through unblockTask after dependencies clear;
   * - completed is terminal and cannot be blocked or reopened;
   * - unassigned tasks are controlled by the lead, while assigned tasks are
   *   controlled by their assignee or the lead.
   */
  blockTask(taskId: string, agentId: string, reason: string): TeamTask {
    const member = this.requireMember(agentId);
    if (member.status === 'stopped') {
      throw new Error(`Cannot block a task for stopped teammate "${agentId}"`);
    }
    const task = this.requireTask(taskId);
    if (task.status === 'completed') {
      throw new Error(`Task "${taskId}" is already completed`);
    }
    if (task.status === 'blocked') {
      throw new Error(`Task "${taskId}" is already blocked`);
    }
    if (
      task.assignee !== undefined &&
      task.assignee !== agentId &&
      agentId !== this.leadId
    ) {
      throw new Error(
        `Task "${taskId}" is assigned to "${task.assignee}", not "${agentId}"`,
      );
    }
    if (task.assignee === undefined && agentId !== this.leadId) {
      throw new Error('Only the team lead can block an unassigned task');
    }
    task.status = 'blocked';
    task.summary = reason;
    task.updatedAt = this.timestamp();
    this.emit({ type: 'task_updated', task: copyTask(task) });
    this.appendMissionLog({
      agentId,
      taskId,
      kind: 'blocked',
      summary: reason,
    });
    return copyTask(task);
  }

  unblockTask(
    taskId: string,
    agentId: string,
    reason = 'Blocker resolved',
  ): TeamTask {
    const member = this.requireMember(agentId);
    if (member.status === 'stopped') {
      throw new Error(
        `Cannot unblock a task for stopped teammate "${agentId}"`,
      );
    }
    const task = this.requireTask(taskId);
    if (task.status !== 'blocked') {
      throw new Error(`Task "${taskId}" is not blocked`);
    }
    if (
      task.assignee !== undefined &&
      task.assignee !== agentId &&
      agentId !== this.leadId
    ) {
      throw new Error(
        `Task "${taskId}" is assigned to "${task.assignee}", not "${agentId}"`,
      );
    }
    if (task.assignee === undefined && agentId !== this.leadId) {
      throw new Error('Only the team lead can unblock an unassigned task');
    }
    const blockedBy = this.getUnresolvedDependencies(task);
    if (blockedBy.length > 0) {
      throw new Error(`Task "${taskId}" is still blocked by "${blockedBy[0]}"`);
    }
    task.status = task.assignee === undefined ? 'pending' : 'in_progress';
    task.summary = reason;
    task.updatedAt = this.timestamp();
    this.emit({ type: 'task_updated', task: copyTask(task) });
    this.appendMissionLog({
      agentId,
      taskId,
      kind: 'progress',
      summary: `Unblocked task "${task.title}": ${reason}`,
    });
    return copyTask(task);
  }

  completeTask(taskId: string, agentId: string, summary: string): TeamTask {
    const member = this.requireMember(agentId);
    if (member.status === 'stopped') {
      throw new Error(
        `Cannot complete a task for stopped teammate "${agentId}"`,
      );
    }
    const task = this.requireTask(taskId);
    if (task.status === 'blocked') {
      throw new Error(
        `Task "${taskId}" is blocked; unblock it before completing`,
      );
    }
    if (task.status === 'completed') {
      throw new Error(`Task "${taskId}" is already completed`);
    }
    if (task.assignee !== undefined && task.assignee !== agentId) {
      throw new Error(
        `Task "${taskId}" is assigned to "${task.assignee}", not "${agentId}"`,
      );
    }
    if (task.assignee === undefined && agentId !== this.leadId) {
      throw new Error('Only the team lead can complete an unassigned task');
    }
    const blockedBy = this.getUnresolvedDependencies(task);
    if (blockedBy.length > 0 && agentId !== this.leadId) {
      throw new Error(
        `Task "${taskId}" is blocked by "${blockedBy[0]}"; only the team lead can override unresolved dependencies`,
      );
    }
    task.status = 'completed';
    task.assignee = task.assignee ?? agentId;
    task.summary = summary;
    task.updatedAt = this.timestamp();
    this.emit({ type: 'task_updated', task: copyTask(task) });
    this.appendMissionLog({
      agentId,
      taskId,
      kind: 'done',
      summary,
    });
    return copyTask(task);
  }

  // -- Mailbox -------------------------------------------------------------

  sendMessage(
    from: string,
    to: string,
    subject: string,
    body: string,
    taskId?: string,
  ): TeamMailboxMessage {
    this.requireMember(from);
    this.requireMember(to);
    const message: TeamMailboxMessage = {
      id: this.nextId('message'),
      teamId: this.teamId,
      from,
      to,
      subject,
      body,
      taskId,
      sentAt: this.timestamp(),
    };
    this.mailbox.push(message);
    this.emit({ type: 'message_sent', message: copyMessage(message) });
    return copyMessage(message);
  }

  /** Send to every teammate except the sender (the lead is not a recipient). */
  broadcast(
    from: string,
    subject: string,
    body: string,
    options: { taskId?: string } = {},
  ): TeamMailboxMessage[] {
    this.requireMember(from);
    const recipients = [...this.members.values()]
      .filter((member) => member.role === 'teammate' && member.id !== from)
      .map((member) => member.id)
      .sort((left, right) => left.localeCompare(right));
    return recipients.map((id) =>
      this.sendMessage(from, id, subject, body, options.taskId),
    );
  }

  readMailbox(
    agentId: string,
    options: ReadMailboxOptions = {},
  ): TeamMailboxMessage[] {
    this.requireMember(agentId);
    const unreadOnly = options.unreadOnly ?? true;
    const markRead = options.markRead ?? true;
    const limit = options.limit;
    const matches = this.mailbox.filter(
      (message) =>
        message.to === agentId && (!unreadOnly || message.readAt === undefined),
    );
    const selected =
      limit !== undefined && limit > 0
        ? matches.slice(Math.max(0, matches.length - limit))
        : matches;
    if (markRead) {
      const now = this.timestamp();
      for (const message of selected) {
        if (message.readAt === undefined) {
          message.readAt = now;
        }
      }
    }
    return selected.map(copyMessage);
  }

  // -- Mission log ---------------------------------------------------------

  appendMissionLog(input: AppendMissionLogInput): MissionLogEntry {
    this.requireMember(input.agentId);
    const entry: MissionLogEntry = {
      id: this.nextId('log'),
      ts: this.timestamp(),
      teamId: this.teamId,
      agentId: input.agentId,
      taskId: input.taskId,
      kind: input.kind,
      summary: input.summary,
      evidence: input.evidence === undefined ? undefined : [...input.evidence],
      nextAction: input.nextAction,
    };
    this.missionLog.push(entry);
    this.emit({ type: 'mission_log', entry: copyEntry(entry) });
    return copyEntry(entry);
  }

  listMissionLog(limit?: number): MissionLogEntry[] {
    const entries =
      limit !== undefined && limit > 0
        ? this.missionLog.slice(Math.max(0, this.missionLog.length - limit))
        : this.missionLog;
    return entries.map(copyEntry);
  }

  // -- Bounded run dispatch ------------------------------------------------

  startRun(input: StartRunInput): TeamRunRecord {
    const member = this.requireMember(input.agentId);
    if (member.status === 'stopped') {
      throw new Error(
        `Cannot start a run for stopped teammate "${input.agentId}"`,
      );
    }
    const priority = input.priority ?? 0;
    if (!Number.isSafeInteger(priority)) {
      throw new Error('Run priority must be a finite integer');
    }
    if (input.taskId !== undefined) {
      const task = this.requireTask(input.taskId);
      if (task.status !== 'in_progress' || task.assignee !== input.agentId) {
        throw new Error(
          `Task "${input.taskId}" must be claimed by ` +
            `"${input.agentId}" before starting a run`,
        );
      }
      const blockedBy = this.getUnresolvedDependencies(task);
      if (blockedBy.length > 0) {
        throw new Error(
          `Task "${input.taskId}" is blocked by "${blockedBy[0]}"`,
        );
      }
      this.assertOwnershipAvailable(task.ownedPaths, input.taskId);
    }
    const run: TeamRunRecord = {
      id: this.nextId('run'),
      agentId: input.agentId,
      taskId: input.taskId,
      status: 'queued',
      message: input.message,
      priority,
      createdAt: this.timestamp(),
    };
    this.runs.set(run.id, run);
    this.queue.push(run.id);
    this.emit({ type: 'run_queued', run: copyRun(run) });
    this.dispatch();
    return copyRun(run);
  }

  getRun(runId: string): TeamRunRecord | undefined {
    const run = this.runs.get(runId);
    return run === undefined ? undefined : copyRun(run);
  }

  listRuns(options: ListRunsOptions = {}): TeamRunRecord[] {
    return [...this.runs.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .filter((run) => {
        if (options.status !== undefined && run.status !== options.status) {
          return false;
        }
        if (options.agentId !== undefined && run.agentId !== options.agentId) {
          return false;
        }
        return true;
      })
      .map(copyRun);
  }

  /** Start as many queued runs as the concurrency limit allows. */
  dispatch(): void {
    while (
      this.activeRuns.size < this.maxConcurrentRuns &&
      this.queue.length > 0
    ) {
      const index = this.selectNextRunIndex();
      if (index < 0) {
        return;
      }
      const [runId] = this.queue.splice(index, 1);
      const run = runId === undefined ? undefined : this.runs.get(runId);
      if (!run || run.status !== 'queued') {
        continue;
      }
      this.executeRun(run);
    }
  }

  /** Alias kept for API discoverability. */
  dispatchRuns(): void {
    this.dispatch();
  }

  cancelRun(runId: string, reason?: string): TeamRunRecord {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error(`Run "${runId}" was not found`);
    }
    if (isTerminal(run.status)) {
      return copyRun(run);
    }

    if (run.status === 'running') {
      const controller = this.activeAbortControllers.get(runId);
      if (!controller) {
        throw new Error(`Run "${runId}" has no active cancellation controller`);
      }
      if (reason !== undefined) {
        run.error = reason;
      }
      controller.abort();
      // Keep the run active until its handler actually stops. This prevents
      // waiters and the dispatcher from treating still-running work as done.
      void this.persistStateBestEffort();
      return copyRun(run);
    }

    const index = this.queue.indexOf(runId);
    if (index >= 0) {
      this.queue.splice(index, 1);
    }
    this.markRunCancelled(run, reason);
    void this.persistStateBestEffort();
    this.notifyWaiters(runId);
    return copyRun(run);
  }

  /**
   * Re-queue runs that were interrupted by a restart. Reloading itself is a
   * faithful data restore; callers decide when to resume execution.
   */
  recoverActiveRuns(): TeamRunRecord[] {
    const recovered: TeamRunRecord[] = [];
    const active = [...this.runs.values()]
      .filter(
        (run) =>
          (run.status === 'queued' || run.status === 'running') &&
          !this.activeRuns.has(run.id),
      )
      .sort((left, right) => left.id.localeCompare(right.id));
    for (const run of active) {
      run.status = 'queued';
      run.startedAt = undefined;
      run.endedAt = undefined;
      run.result = undefined;
      run.error = undefined;
      if (!this.queue.includes(run.id)) {
        this.queue.push(run.id);
      }
      recovered.push(copyRun(run));
    }
    this.dispatch();
    return recovered;
  }

  async awaitRun(runId: string): Promise<TeamRunRecord> {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error(`Run "${runId}" was not found`);
    }
    if (!isTerminal(run.status)) {
      await new Promise<void>((resolve) => {
        const pending = this.waiters.get(runId) ?? [];
        pending.push(resolve);
        this.waiters.set(runId, pending);
      });
    }
    await this.saveQueue.catch(() => undefined);
    const settled = this.runs.get(runId) ?? run;
    return copyRun(settled);
  }

  async awaitAllRuns(): Promise<TeamRunRecord[]> {
    await Promise.all(
      this.listRuns()
        .filter((run) => !isTerminal(run.status))
        .map((run) => this.awaitRun(run.id)),
    );
    return this.listRuns();
  }

  // -- Observability -------------------------------------------------------

  subscribe(listener: (event: TeamEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  getSnapshot(): TeamSnapshot {
    const taskCounts: Record<TeamTaskStatus, number> = {
      pending: 0,
      in_progress: 0,
      blocked: 0,
      completed: 0,
    };
    for (const task of this.tasks.values()) {
      taskCounts[task.status] += 1;
    }
    const runCounts: Record<TeamRunStatus, number> = {
      queued: 0,
      running: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
    };
    for (const run of this.runs.values()) {
      runCounts[run.status] += 1;
    }
    return {
      teamId: this.teamId,
      teamName: this.teamName,
      leadId: this.leadId,
      memberCount: this.members.size,
      teammateCount: [...this.members.values()].filter(
        (member) => member.role === 'teammate',
      ).length,
      taskCounts,
      unreadMessages: this.mailbox.filter(
        (message) => message.readAt === undefined,
      ).length,
      missionLogEntries: this.missionLog.length,
      runCounts,
      activeRuns: runCounts.running,
      queuedRuns: runCounts.queued,
      maxConcurrentRuns: this.maxConcurrentRuns,
    };
  }

  // -- Persistence ---------------------------------------------------------

  exportState(): TeamState {
    return parseTeamState({
      version: TEAM_STATE_VERSION,
      teamId: this.teamId,
      teamName: this.teamName,
      leadId: this.leadId,
      maxConcurrentRuns: this.maxConcurrentRuns,
      members: this.listMembers(),
      tasks: [...this.tasks.values()].sort((left, right) =>
        left.id.localeCompare(right.id),
      ),
      mailbox: this.mailbox.map(copyMessage),
      missionLog: this.missionLog.map(copyEntry),
      runs: [...this.runs.values()].sort((left, right) =>
        left.id.localeCompare(right.id),
      ),
      counters: { ...this.counters },
    });
  }

  hydrateState(state: TeamState): void {
    if (this.activeRuns.size > 0) {
      throw new Error(
        `Cannot load team state while ${this.activeRuns.size} run(s) are still active`,
      );
    }
    const parsed = parseTeamState(state);
    for (const runId of this.waiters.keys()) {
      this.notifyWaiters(runId);
    }
    this.activeAgentIds.clear();
    this.teamId = parsed.teamId;
    this.teamName = parsed.teamName;
    this.leadId = parsed.leadId;
    this.maxConcurrentRuns = parsed.maxConcurrentRuns;

    this.members.clear();
    for (const member of parsed.members) {
      const restoredMember = copyMember(member);
      // No process survives a state reload. Active runs are explicitly
      // recovered and will transition their members back to running.
      if (restoredMember.status === 'running') {
        restoredMember.status = 'idle';
      }
      this.members.set(restoredMember.id, restoredMember);
    }
    this.tasks.clear();
    for (const task of parsed.tasks) {
      this.tasks.set(task.id, copyTask(task));
    }
    this.mailbox.length = 0;
    this.mailbox.push(...parsed.mailbox.map(copyMessage));
    this.missionLog.length = 0;
    this.missionLog.push(...parsed.missionLog.map(copyEntry));
    this.runs.clear();
    for (const run of parsed.runs) {
      this.runs.set(run.id, copyRun(run));
    }
    for (const member of this.members.values()) {
      this.refreshMemberStatus(member.id);
    }
    this.queue.length = 0;
    this.queue.push(
      ...parsed.runs
        .filter((run) => run.status === 'queued')
        .sort((left, right) => right.priority - left.priority)
        .map((run) => run.id),
    );
    this.counters = { ...parsed.counters };
  }

  async save(filePath?: string): Promise<void> {
    const resolvedPath = this.resolvePath(filePath);
    const snapshot = this.exportState();
    await this.enqueueSave(resolvedPath, snapshot);
  }

  async load(filePath?: string): Promise<TeamState> {
    if (this.activeRuns.size > 0) {
      throw new Error(
        `Cannot load team state while ${this.activeRuns.size} run(s) are still active`,
      );
    }
    await this.saveQueue.catch(() => undefined);
    const state = await loadTeamState(this.resolvePath(filePath));
    this.hydrateState(state);
    return this.exportState();
  }

  private enqueueSave(targetPath: string, snapshot: TeamState): Promise<void> {
    const write = this.saveQueue
      .catch(() => undefined)
      .then(() => saveTeamState(targetPath, snapshot));
    this.saveQueue = write.catch(() => undefined);
    return write;
  }

  private async persistStateBestEffort(): Promise<void> {
    if (!this.statePath) {
      return;
    }
    const snapshot = this.exportState();
    await this.enqueueSave(this.statePath, snapshot).catch(() => undefined);
  }

  private resolvePath(filePath?: string): string {
    const resolved = filePath ?? this.statePath;
    if (!resolved) {
      throw new Error('No team state path was configured for save/load');
    }
    return resolved;
  }

  // -- Internals -----------------------------------------------------------

  private timestamp(): string {
    return this.now().toISOString();
  }

  private nextId(kind: CounterKind): string {
    this.counters[kind] += 1;
    return `${ID_PREFIXES[kind]}${String(this.counters[kind]).padStart(
      ID_WIDTHS[kind],
      '0',
    )}`;
  }

  private requireMember(agentId: string): TeamMember {
    const member = this.members.get(agentId);
    if (!member) {
      throw new Error(`Unknown team member "${agentId}"`);
    }
    return member;
  }

  private assertOwnershipAvailable(
    ownedPaths?: string[],
    ignoredTaskId?: string,
  ): void {
    if (!ownedPaths || ownedPaths.length === 0) return;
    for (const task of this.tasks.values()) {
      if (
        task.id === ignoredTaskId ||
        (task.status !== 'in_progress' && task.status !== 'blocked')
      ) {
        continue;
      }
      for (const requested of ownedPaths) {
        for (const claimed of task.ownedPaths ?? []) {
          if (pathsOverlap(requested, claimed)) {
            throw new Error(
              `File ownership conflict: "${requested}" overlaps "${claimed}" ` +
                `owned by active task "${task.id}". ` +
                'Add a dependency or assign non-overlapping paths.',
            );
          }
        }
      }
    }
  }

  private assertNoDependencyCycles(candidate: TeamTask): void {
    const tasks = new Map(this.tasks);
    tasks.set(candidate.id, candidate);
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
        throw new Error(
          `Task dependency cycle detected: ${cycle.join(' -> ')}`,
        );
      }
      const task = tasks.get(taskId);
      if (!task) {
        return;
      }
      visiting.add(taskId);
      path.push(taskId);
      for (const dependencyId of task.dependsOn) {
        if (tasks.has(dependencyId)) {
          visit(dependencyId);
        }
      }
      path.pop();
      visiting.delete(taskId);
      visited.add(taskId);
    };

    for (const taskId of tasks.keys()) {
      visit(taskId);
    }
  }

  private getUnresolvedDependencies(task: TeamTask): string[] {
    return task.dependsOn.filter((id) => {
      const dependency = this.tasks.get(id);
      return !dependency || dependency.status !== 'completed';
    });
  }

  private emit(event: TeamEvent): void {
    if (this.onEvent) {
      try {
        this.onEvent(event);
      } catch {
        // Observability callbacks must never break team state transitions.
      }
    }
    for (const listener of [...this.subscribers]) {
      try {
        listener(event);
      } catch {
        // UI observers must never break team state transitions.
      }
    }
  }

  private selectNextRunIndex(): number {
    let selected = -1;
    let bestPriority = Number.NEGATIVE_INFINITY;
    let bestId = '';
    for (let index = 0; index < this.queue.length; index++) {
      const id = this.queue[index];
      const run = id === undefined ? undefined : this.runs.get(id);
      const member = run ? this.members.get(run.agentId) : undefined;
      if (
        !run ||
        run.status !== 'queued' ||
        !member ||
        member.status === 'stopped' ||
        this.activeAgentIds.has(run.agentId)
      ) {
        continue;
      }
      if (
        run.priority > bestPriority ||
        (run.priority === bestPriority && run.id < bestId)
      ) {
        bestPriority = run.priority;
        bestId = run.id;
        selected = index;
      }
    }
    return selected;
  }

  private executeRun(run: TeamRunRecord): void {
    // Reserve the slot before invoking event callbacks or injected handlers.
    // Both are synchronous re-entrancy boundaries and may call startRun().
    this.activeRuns.set(run.id, Promise.resolve());
    const controller = new AbortController();
    this.activeAbortControllers.set(run.id, controller);
    this.activeAgentIds.add(run.agentId);
    const member = this.members.get(run.agentId);
    if (member && member.status !== 'stopped') {
      member.status = 'running';
    }
    run.status = 'running';
    run.startedAt = this.timestamp();
    this.refreshMemberStatus(run.agentId);
    this.emit({ type: 'run_started', run: copyRun(run) });
    void this.persistStateBestEffort();

    // Invoke the handler synchronously so a dispatch immediately occupies
    // its concurrency slot, even before the first promise microtask runs.
    let work: Promise<string | void> | string | void;
    try {
      if (run.taskId !== undefined) {
        const task = this.requireTask(run.taskId);
        if (task.status !== 'in_progress' || task.assignee !== run.agentId) {
          throw new Error(
            `Task "${run.taskId}" must be claimed by ` +
              `"${run.agentId}" before executing a run`,
          );
        }
        const blockedBy = this.getUnresolvedDependencies(task);
        if (blockedBy.length > 0) {
          throw new Error(
            `Task "${run.taskId}" is blocked by "${blockedBy[0]}"`,
          );
        }
        this.assertOwnershipAvailable(task.ownedPaths, run.taskId);
      }
      work = controller.signal.aborted
        ? undefined
        : this.runHandler?.(copyRun(run), controller.signal);
    } catch (error) {
      work = Promise.reject(error);
    }
    const promise = Promise.resolve(work)
      .then(
        async (result) => {
          if (run.status !== 'running') {
            return;
          }
          if (controller.signal.aborted) {
            this.markRunCancelled(run);
            await this.persistStateBestEffort();
            return;
          }
          if (typeof result === 'string' && result.length > 0) {
            run.result = result;
          }
          run.status = 'completed';
          run.endedAt = this.timestamp();
          this.refreshMemberStatus(run.agentId);
          this.emit({ type: 'run_completed', run: copyRun(run) });
          await this.persistStateBestEffort();
        },
        async (error: unknown) => {
          if (run.status !== 'running') {
            return;
          }
          if (controller.signal.aborted) {
            this.markRunCancelled(run);
            await this.persistStateBestEffort();
            return;
          }
          run.status = 'failed';
          run.error = error instanceof Error ? error.message : String(error);
          run.endedAt = this.timestamp();
          this.refreshMemberStatus(run.agentId);
          this.emit({ type: 'run_failed', run: copyRun(run) });
          await this.persistStateBestEffort();
        },
      )
      .finally(() => {
        this.activeAbortControllers.delete(run.id);
        this.activeRuns.delete(run.id);
        this.activeAgentIds.delete(run.agentId);
        this.refreshMemberStatus(run.agentId);
        void this.persistStateBestEffort();
        this.notifyWaiters(run.id);
        this.dispatch();
      });
    this.activeRuns.set(run.id, promise);
  }

  private markRunCancelled(run: TeamRunRecord, reason?: string): void {
    run.status = 'cancelled';
    run.error = reason ?? run.error ?? 'Run cancelled';
    run.endedAt = this.timestamp();
    this.refreshMemberStatus(run.agentId);
    this.emit({ type: 'run_cancelled', run: copyRun(run) });
  }

  private refreshMemberStatus(agentId: string): void {
    const member = this.members.get(agentId);
    if (!member || member.status === 'stopped') {
      return;
    }
    const hasRunningRun = [...this.runs.values()].some(
      (run) => run.agentId === agentId && run.status === 'running',
    );
    member.status = hasRunningRun ? 'running' : 'idle';
  }

  private notifyWaiters(runId: string): void {
    const pending = this.waiters.get(runId);
    this.waiters.delete(runId);
    for (const resolve of pending ?? []) {
      resolve();
    }
  }
}

export function createTeam(options: TeamServiceOptions = {}): TeamService {
  return new TeamService(options);
}

/** Create a team service pre-hydrated from a persisted snapshot. */
export async function loadTeam(
  filePath: string,
  options: Omit<TeamServiceOptions, 'statePath'> = {},
): Promise<TeamService> {
  const state = await loadTeamState(filePath);
  const team = createTeam({
    ...options,
    statePath: filePath,
    teamId: options.teamId ?? state.teamId,
  });
  team.hydrateState(state);
  return team;
}
