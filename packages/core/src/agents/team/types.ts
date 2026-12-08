/**
 * @fileoverview Durable agent-team data model.
 *
 * This module is deliberately self-contained: it has no dependency on Cline
 * packages, on the M31A config/tool graph, or on the existing `invoke_agent`
 * subagent support. Every timestamp is an ISO-8601 string so a team snapshot
 * can be serialized deterministically and replayed after a process restart.
 */

/** Current on-disk schema version. Bump only with an explicit migration. */
export const TEAM_STATE_VERSION = 1;

export type TeamRole = 'lead' | 'teammate';

export type TeamMemberStatus = 'idle' | 'running' | 'stopped';

export interface TeamMember {
  id: string;
  role: TeamRole;
  /** Human-readable role prompt / description. */
  description?: string;
  /** Registered local agent definition used to execute this teammate's runs. */
  agentName?: string;
  /** Dedicated Git worktree used by this teammate's runs. */
  workspacePath?: string;
  status: TeamMemberStatus;
}

export type TeamTaskStatus =
  | 'pending'
  | 'in_progress'
  | 'blocked'
  | 'completed';

export interface TeamTask {
  id: string;
  title: string;
  description: string;
  status: TeamTaskStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  assignee?: string;
  /** IDs of tasks that must be `completed` before this task can be claimed. */
  dependsOn: string[];
  /**
   * Workspace-relative files/directories exclusively owned while this task runs.
   */
  ownedPaths?: string[];
  summary?: string;
  /** Optional link to canonical engineering task ID in M31A runtime store. */
  canonicalTaskId?: string;
  /** Optional link to Work Package ID in `.m31a/.space/`. */
  workPackageId?: string;
}

/** A task decorated with dependency state for display on the task board. */
export interface TeamTaskListItem extends TeamTask {
  /** Dependency IDs that are missing or not yet completed. */
  blockedBy: string[];
  /** True when the task is unassigned, pending and has no blockers. */
  isReady: boolean;
}

export interface TeamMailboxMessage {
  id: string;
  teamId: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  taskId?: string;
  sentAt: string;
  readAt?: string;
}

export type MissionLogKind = 'progress' | 'blocked' | 'done' | 'error' | 'info';

export interface MissionLogEntry {
  id: string;
  ts: string;
  teamId: string;
  agentId: string;
  taskId?: string;
  kind: MissionLogKind;
  summary: string;
  evidence?: string[];
  nextAction?: string;
}

export type TeamRunStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface TeamRunRecord {
  id: string;
  agentId: string;
  taskId?: string;
  status: TeamRunStatus;
  message: string;
  /** Higher priority runs are dispatched first; ties break by ID. */
  priority: number;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  result?: string;
  error?: string;
}

/** Monotonic ID counters kept in state so IDs never collide after a reload. */
export interface TeamCounters {
  task: number;
  message: number;
  log: number;
  run: number;
}

/** The complete serializable state of one durable team. */
export interface TeamState {
  version: typeof TEAM_STATE_VERSION;
  teamId: string;
  teamName: string;
  leadId: string;
  maxConcurrentRuns: number;
  members: TeamMember[];
  tasks: TeamTask[];
  mailbox: TeamMailboxMessage[];
  missionLog: MissionLogEntry[];
  runs: TeamRunRecord[];
  counters: TeamCounters;
}

/** Compact overview of a team, suitable for tools and status lines. */
export interface TeamSnapshot {
  teamId: string;
  teamName: string;
  leadId: string;
  memberCount: number;
  teammateCount: number;
  taskCounts: Record<TeamTaskStatus, number>;
  unreadMessages: number;
  missionLogEntries: number;
  runCounts: Record<TeamRunStatus, number>;
  activeRuns: number;
  queuedRuns: number;
  maxConcurrentRuns: number;
}

/** Observability events emitted by the team service. */
export type TeamEvent =
  | { type: 'member_spawned'; member: TeamMember }
  | { type: 'member_shutdown'; agentId: string; reason?: string }
  | { type: 'task_created'; task: TeamTask }
  | { type: 'task_updated'; task: TeamTask }
  | { type: 'message_sent'; message: TeamMailboxMessage }
  | { type: 'mission_log'; entry: MissionLogEntry }
  | { type: 'run_queued'; run: TeamRunRecord }
  | { type: 'run_started'; run: TeamRunRecord }
  | { type: 'run_completed'; run: TeamRunRecord }
  | { type: 'run_failed'; run: TeamRunRecord }
  | { type: 'run_cancelled'; run: TeamRunRecord };

/**
 * Executes the work described by a queued run. Injection keeps the team
 * subsystem independent of any agent runtime; returning a string stores a
 * short result summary, rejecting marks the run as failed.
 */
export type TeamRunHandler = (
  run: TeamRunRecord,
  signal: AbortSignal,
) => Promise<string | void> | string | void;
