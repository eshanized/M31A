/**
 * @fileoverview Public surface of the durable agent-team subsystem.
 *
 * Additive to `invoke_agent`: this module does not replace or modify the
 * existing local/remote subagent support. It provides a persistent task
 * board, mailbox and mission log that callers can drive with their own
 * `runHandler` (for example an invoke_agent-backed handler).
 */

export {
  createTeam,
  loadTeam,
  TeamService,
  type AddTaskInput,
  type AppendMissionLogInput,
  type ListRunsOptions,
  type ListTasksOptions,
  type ReadMailboxOptions,
  type SpawnTeammateInput,
  type StartRunInput,
  type TeamServiceOptions,
} from './service.js';
export {
  canonicalJson,
  deserializeTeamState,
  loadTeamState,
  parseTeamState,
  saveTeamState,
  serializeTeamState,
} from './store.js';
export {
  TEAM_STATE_VERSION,
  type MissionLogEntry,
  type MissionLogKind,
  type TeamCounters,
  type TeamEvent,
  type TeamMailboxMessage,
  type TeamMember,
  type TeamMemberStatus,
  type TeamRole,
  type TeamRunHandler,
  type TeamRunRecord,
  type TeamRunStatus,
  type TeamSnapshot,
  type TeamState,
  type TeamTask,
  type TeamTaskListItem,
  type TeamTaskStatus,
} from './types.js';
