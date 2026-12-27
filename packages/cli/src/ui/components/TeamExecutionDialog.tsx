import { useEffect, useMemo, useState } from 'react';
import { Box, Text, useStdout } from 'ink';
import type { TeamEvent, TeamState, TeamTask } from '@m31a/core';
import { useKeypress } from '../hooks/useKeypress.js';
import { Icon } from '../icons/Icon.js';
import { theme } from '../semantic-colors.js';

export interface TeamExecutionDialogProps {
  teamState?: TeamState;
  subscribe?: (
    listener: (event: TeamEvent) => void,
  ) => (() => void) | undefined;
  onClose: () => void;
  /** Cancels a run through the existing agent_team tool path. */
  onCancelRun?: (runId: string) => void | Promise<void>;
  /** Sends a mailbox message through the existing agent_team tool path. */
  onSendMessage?: (
    to: string,
    subject: string,
    body: string,
    taskId?: string,
  ) => void | Promise<void>;
  /** Returns read-only `git status`/`diff --stat` lines for a worktree. */
  getWorktreeStatus?: (workspacePath: string) => Promise<string[]>;
}

type TaskFilter = 'all' | 'active' | 'blocked' | 'completed';
const FILTERS: readonly TaskFilter[] = [
  'all',
  'active',
  'blocked',
  'completed',
];

function teamEventLabel(event: TeamEvent): string {
  switch (event.type) {
    case 'member_spawned':
      return `member spawned ${event.member.id}`;
    case 'member_shutdown':
      return `member stopped ${event.agentId}`;
    case 'task_created':
      return `task created ${event.task.id} ${event.task.title}`;
    case 'task_updated':
      return `task updated ${event.task.id} ${event.task.status}`;
    case 'message_sent':
      return `message ${event.message.from} -> ${event.message.to}: ${event.message.subject}`;
    case 'mission_log':
      return `report ${event.entry.agentId}: ${event.entry.summary}`;
    case 'run_queued':
      return `run queued ${event.run.id} ${event.run.agentId}`;
    case 'run_started':
      return `run started ${event.run.id} ${event.run.agentId}`;
    case 'run_completed':
      return `run completed ${event.run.id}`;
    case 'run_failed':
      return `run failed ${event.run.id}: ${event.run.error ?? 'unknown error'}`;
    case 'run_cancelled':
      return `run cancelled ${event.run.id}: ${event.run.error ?? ''}`;
    default: {
      const exhaustive: never = event;
      return exhaustive;
    }
  }
}

function teamEventTimestamp(event: TeamEvent): string {
  switch (event.type) {
    case 'task_created':
      return event.task.createdAt;
    case 'task_updated':
      return event.task.updatedAt;
    case 'message_sent':
      return event.message.sentAt;
    case 'mission_log':
      return event.entry.ts;
    case 'run_queued':
      return event.run.createdAt;
    case 'run_started':
      return event.run.startedAt ?? event.run.createdAt;
    case 'run_completed':
    case 'run_failed':
    case 'run_cancelled':
      return event.run.endedAt ?? event.run.startedAt ?? event.run.createdAt;
    default:
      return '';
  }
}

export interface TeamTimelineEntry {
  ts: string;
  label: string;
}

/**
 * Builds a consistently ordered timeline from persisted state plus any live
 * events. Persisted records and live events share stable per-entity keys so
 * already-applied live events do not duplicate persisted entries while distinct
 * events with matching timestamps and labels are preserved. Ordering is by
 * timestamp with stable insertion order as the tie-breaker.
 */
export function buildTeamTimeline(
  state: TeamState | undefined,
  events: TeamEvent[] = [],
): TeamTimelineEntry[] {
  if (!state) return [];
  const entries: TeamTimelineEntry[] = [];
  const seen = new Set<string>();
  const push = (key: string, ts: string, label: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ ts, label });
  };

  for (const task of state.tasks) {
    push(
      `task:${task.id}:created`,
      task.createdAt,
      `task created ${task.id} ${task.title}`,
    );
  }
  for (const message of state.mailbox) {
    push(
      `msg:${message.id}`,
      message.sentAt,
      `message ${message.from} -> ${message.to}: ${message.subject}`,
    );
  }
  for (const log of state.missionLog) {
    push(
      `log:${log.id}`,
      log.ts,
      `report ${log.agentId}: ${log.summary}${log.evidence?.length ? ` [${log.evidence.length} evidence item(s)]` : ''}`,
    );
  }
  for (const run of state.runs) {
    if (run.createdAt) {
      push(
        `run:${run.id}:queued`,
        run.createdAt,
        `run queued ${run.id} ${run.agentId}`,
      );
    }
    if (run.startedAt) {
      push(
        `run:${run.id}:started`,
        run.startedAt,
        `run started ${run.id} ${run.agentId}`,
      );
    }
    if (run.endedAt) {
      push(
        `run:${run.id}:ended`,
        run.endedAt,
        `run ${run.status} ${run.id}${run.error ? `: ${run.error}` : ''}`,
      );
    }
  }
  for (const event of events) {
    let key: string;
    switch (event.type) {
      case 'member_spawned':
        key = `member:${event.member.id}:spawned`;
        break;
      case 'member_shutdown':
        key = `member:${event.agentId}:stopped`;
        break;
      case 'task_created':
        key = `task:${event.task.id}:created`;
        break;
      case 'task_updated':
        key = `task:${event.task.id}:updated:${event.task.updatedAt}:${event.task.status}`;
        break;
      case 'message_sent':
        key = `msg:${event.message.id}`;
        break;
      case 'mission_log':
        key = `log:${event.entry.id}`;
        break;
      case 'run_queued':
        key = `run:${event.run.id}:queued`;
        break;
      case 'run_started':
        key = `run:${event.run.id}:started`;
        break;
      case 'run_completed':
      case 'run_failed':
      case 'run_cancelled':
        key = `run:${event.run.id}:ended`;
        break;
      default: {
        const exhaustive: never = event;
        key = exhaustive;
      }
    }
    push(key, teamEventTimestamp(event), teamEventLabel(event));
  }
  return entries.sort((a, b) => a.ts.localeCompare(b.ts));
}

/** Applies a live TeamEvent to a snapshot without mutating the input. */
export function applyTeamEvent(state: TeamState, event: TeamEvent): TeamState {
  switch (event.type) {
    case 'member_spawned':
      return {
        ...state,
        members: state.members.some((m) => m.id === event.member.id)
          ? state.members.map((m) =>
              m.id === event.member.id ? event.member : m,
            )
          : [...state.members, event.member],
      };
    case 'member_shutdown':
      return {
        ...state,
        members: state.members.map((m) =>
          m.id === event.agentId ? { ...m, status: 'stopped' as const } : m,
        ),
      };
    case 'task_created':
    case 'task_updated':
      return {
        ...state,
        tasks: state.tasks.some((t) => t.id === event.task.id)
          ? state.tasks.map((t) => (t.id === event.task.id ? event.task : t))
          : [...state.tasks, event.task],
      };
    case 'message_sent':
      return state.mailbox.some((m) => m.id === event.message.id)
        ? state
        : { ...state, mailbox: [...state.mailbox, event.message] };
    case 'mission_log':
      return state.missionLog.some((l) => l.id === event.entry.id)
        ? state
        : { ...state, missionLog: [...state.missionLog, event.entry] };
    case 'run_queued':
    case 'run_started':
    case 'run_completed':
    case 'run_failed':
    case 'run_cancelled':
      return {
        ...state,
        runs: state.runs.some((r) => r.id === event.run.id)
          ? state.runs.map((r) => (r.id === event.run.id ? event.run : r))
          : [...state.runs, event.run],
      };
    default: {
      const exhaustive: never = event;
      return exhaustive;
    }
  }
}

function unresolvedDependencies(
  state: TeamState,
  task: TeamTask,
): Array<{ id: string; reason: string }> {
  return task.dependsOn.flatMap((id) => {
    const dep = state.tasks.find((candidate) => candidate.id === id);
    if (!dep) return [{ id, reason: 'missing' }];
    if (dep.status !== 'completed') return [{ id, reason: dep.status }];
    return [];
  });
}

function matchesFilter(task: TeamTask, filter: TaskFilter): boolean {
  switch (filter) {
    case 'active':
      return task.status === 'in_progress';
    case 'blocked':
      return task.status === 'blocked';
    case 'completed':
      return task.status === 'completed';
    default:
      return true;
  }
}

export const TeamExecutionDialog = ({
  teamState,
  subscribe,
  onClose,
  onCancelRun,
  onSendMessage,
  getWorktreeStatus,
}: TeamExecutionDialogProps) => {
  const { stdout } = useStdout();
  const columns = stdout?.columns ?? 80;
  const narrow = columns < 80;

  const [liveState, setLiveState] = useState<TeamState | undefined>(teamState);
  const [liveEvents, setLiveEvents] = useState<TeamEvent[]>([]);
  const [showTimeline, setShowTimeline] = useState(false);
  const [filterIndex, setFilterIndex] = useState(0);
  const [collapseCompleted, setCollapseCompleted] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [showGit, setShowGit] = useState(false);
  const [gitLines, setGitLines] = useState<string[] | undefined>(undefined);
  const [gitForPath, setGitForPath] = useState<string | undefined>(undefined);
  const [gitLoading, setGitLoading] = useState(false);
  const [composing, setComposing] = useState(false);
  const [messageDraft, setMessageDraft] = useState('');

  useEffect(() => {
    setLiveState(teamState);
  }, [teamState]);

  useEffect(
    () =>
      subscribe?.((event) => {
        setLiveEvents((current) => [...current.slice(-199), event]);
        setLiveState((current) =>
          current ? applyTeamEvent(current, event) : current,
        );
      }),
    [subscribe],
  );

  const filter = FILTERS[filterIndex] ?? 'all';

  const visibleTasks = useMemo(() => {
    if (!liveState) return [];
    return liveState.tasks.filter(
      (task) =>
        matchesFilter(task, filter) &&
        !(
          collapseCompleted &&
          task.status === 'completed' &&
          filter !== 'completed'
        ),
    );
  }, [liveState, filter, collapseCompleted]);

  const clampedSelectedIndex = Math.min(
    selectedIndex,
    Math.max(0, visibleTasks.length - 1),
  );
  const selectedTask = visibleTasks[clampedSelectedIndex];

  useEffect(() => {
    setSelectedIndex((value) =>
      Math.min(value, Math.max(0, visibleTasks.length - 1)),
    );
  }, [visibleTasks.length]);

  const selectedWorkspace = selectedTask?.assignee
    ? liveState?.members.find((m) => m.id === selectedTask.assignee)
        ?.workspacePath
    : undefined;

  useEffect(() => {
    if (!showGit || !selectedWorkspace || !getWorktreeStatus) {
      return;
    }
    let cancelled = false;
    setGitLoading(true);
    getWorktreeStatus(selectedWorkspace)
      .then((lines) => {
        if (!cancelled) {
          setGitLines(lines);
          setGitForPath(selectedWorkspace);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGitLines(['Failed to read worktree Git status.']);
          setGitForPath(selectedWorkspace);
        }
      })
      .finally(() => {
        if (!cancelled) setGitLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showGit, selectedWorkspace, getWorktreeStatus]);

  useKeypress(
    (key) => {
      if (composing) {
        if (key.name === 'escape') {
          setComposing(false);
          setMessageDraft('');
        } else if (key.name === 'return' || key.name === 'enter') {
          const body = messageDraft.trim();
          const to = selectedTask?.assignee ?? liveState?.leadId;
          if (body && to && onSendMessage) {
            const subject = `Update on ${selectedTask?.title ?? 'task'}`;
            setNotice(`Sending message to ${to} via agent_team…`);
            void Promise.resolve()
              .then(() => onSendMessage(to, subject, body, selectedTask?.id))
              .then(() => setNotice(`Message sent to ${to}.`))
              .catch((error: unknown) => {
                const detail =
                  error instanceof Error ? `: ${error.message}` : '.';
                setNotice(`Failed to send message to ${to}${detail}`);
              });
          }
          setComposing(false);
          setMessageDraft('');
        } else if (key.name === 'backspace' || key.name === 'delete') {
          setMessageDraft((draft) => draft.slice(0, -1));
        } else if (key.insertable && key.sequence && !key.ctrl && !key.cmd) {
          setMessageDraft((draft) => `${draft}${key.sequence}`.slice(0, 500));
        }
        return;
      }
      if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
        onClose();
        return;
      }
      if (key.name === 't') {
        setShowTimeline((value) => !value);
      } else if (key.name === 'f') {
        setFilterIndex((value) => (value + 1) % FILTERS.length);
        setSelectedIndex(0);
      } else if (key.name === 'c') {
        setCollapseCompleted((value) => !value);
      } else if (key.name === 'g') {
        setShowGit((value) => !value);
      } else if (key.name === 'm') {
        if (onSendMessage && selectedTask && liveState) {
          setComposing(true);
          setMessageDraft('');
          setNotice(undefined);
        } else if (!onSendMessage) {
          setNotice('Message sending is unavailable in this host.');
        }
      } else if (key.name === 'down' || key.name === 'j') {
        setSelectedIndex((value) =>
          Math.min(value + 1, Math.max(0, visibleTasks.length - 1)),
        );
      } else if (key.name === 'up' || key.name === 'k') {
        setSelectedIndex((value) => Math.max(0, value - 1));
      } else if (key.name === 'x' && onCancelRun && selectedTask && liveState) {
        const activeRun = liveState.runs.find(
          (run) =>
            run.taskId === selectedTask.id &&
            (run.status === 'queued' || run.status === 'running'),
        );
        if (activeRun) {
          setNotice(`Cancelling run ${activeRun.id} via agent_team…`);
          void Promise.resolve()
            .then(() => onCancelRun(activeRun.id))
            .catch((error: unknown) => {
              const detail =
                error instanceof Error ? `: ${error.message}` : '.';
              setNotice(`Failed to cancel run ${activeRun.id}${detail}`);
            });
        } else {
          setNotice('No queued or running run for the selected task.');
        }
      }
    },
    { isActive: true, priority: true },
  );

  const timeline = useMemo(
    () => buildTeamTimeline(liveState, liveEvents),
    [liveState, liveEvents],
  );

  if (!liveState) {
    return (
      <Box flexDirection="column">
        <Text bold color={theme.text.primary}>
          Agent Team Execution Graph
        </Text>
        <Text>
          No durable team state is loaded. Teams appear after agent_team is
          used.
        </Text>
        <Text dimColor>Press Escape to close.</Text>
      </Box>
    );
  }

  const memberById = new Map(liveState.members.map((m) => [m.id, m]));
  const taskRuns = selectedTask
    ? liveState.runs.filter((run) => run.taskId === selectedTask.id)
    : [];
  const taskLogs = selectedTask
    ? liveState.missionLog.filter((log) => log.taskId === selectedTask.id)
    : [];
  const blocked = selectedTask
    ? unresolvedDependencies(liveState, selectedTask)
    : [];
  const activeWithoutOwnedPaths = liveState.tasks
    .filter(
      (task) =>
        (task.status === 'in_progress' || task.status === 'blocked') &&
        !task.ownedPaths?.length,
    )
    .map((task) => task.id);
  const gitSection = showGit ? (
    <Box flexDirection="column">
      <Box marginTop={1}>
        <Text bold>Worktree Git</Text>
      </Box>
      {!selectedWorkspace && (
        <Text dimColor>No worktree for the selected task&apos;s assignee.</Text>
      )}
      {selectedWorkspace && !getWorktreeStatus && (
        <Text dimColor>Git status is unavailable in this host.</Text>
      )}
      {selectedWorkspace && getWorktreeStatus && (
        <>
          <Text dimColor>{selectedWorkspace}</Text>
          {gitLoading && gitForPath !== selectedWorkspace ? (
            <Text dimColor>Loading Git status…</Text>
          ) : (
            (gitForPath === selectedWorkspace ? gitLines : undefined)
              ?.slice(0, 20)
              .map((line, index) => <Text key={index}>{line}</Text>)
          )}
        </>
      )}
    </Box>
  ) : null;

  const taskList = (
    <Box flexDirection="column">
      <Text bold>Members</Text>
      {liveState.members.map((member) => (
        <Text key={member.id}>
          • {member.id} [{member.status}]
          {member.workspacePath ? ` @ ${member.workspacePath}` : ''}
        </Text>
      ))}
      <Box marginTop={1}>
        <Text bold>
          Tasks / Dependencies ({visibleTasks.length}/{liveState.tasks.length}{' '}
          shown, filter: {filter}
          {collapseCompleted ? ', completed collapsed' : ''})
        </Text>
      </Box>
      {visibleTasks.map((task, index) => {
        const unresolved = unresolvedDependencies(liveState, task);
        const isSelected = index === clampedSelectedIndex;
        return (
          <Text key={task.id}>
            <Icon
              name={isSelected ? 'forward' : 'bullet'}
              decorative
              trailingSpace
            />
            {task.id} [{task.status}] {task.title}
            {task.assignee ? ` -> ${task.assignee}` : ''}
            {unresolved.length
              ? ` | blocked by: ${unresolved.map((d) => `${d.id} (${d.reason})`).join(', ')}`
              : ''}
            {task.ownedPaths?.length
              ? ` | owns: ${task.ownedPaths.join(', ')}`
              : ''}
          </Text>
        );
      })}
      {!visibleTasks.length && <Text dimColor>No tasks match.</Text>}
    </Box>
  );

  const detailPane = selectedTask ? (
    <Box flexDirection="column">
      <Text bold>Task details — {selectedTask.id}</Text>
      <Text>{selectedTask.description}</Text>
      <Text>
        Status: {selectedTask.status}
        {selectedTask.assignee
          ? ` · assignee: ${selectedTask.assignee}`
          : ' · unassigned'}
      </Text>
      {selectedTask.assignee &&
        memberById.get(selectedTask.assignee)?.workspacePath && (
          <Text>
            Worktree: {memberById.get(selectedTask.assignee)?.workspacePath}
          </Text>
        )}
      <Text>
        Dependencies:{' '}
        {selectedTask.dependsOn.length
          ? selectedTask.dependsOn.join(', ')
          : ' none'}
      </Text>
      {blocked.length > 0 && (
        <Text color={theme.status.error}>
          Blocked by: {blocked.map((d) => `${d.id} (${d.reason})`).join(', ')}
        </Text>
      )}
      <Text>
        Owned paths:{' '}
        {selectedTask.ownedPaths?.length
          ? selectedTask.ownedPaths.join(', ')
          : 'none declared — semantic independence for parallel work is unverified'}
      </Text>
      {(selectedTask.status === 'in_progress' ||
        selectedTask.status === 'blocked') &&
        activeWithoutOwnedPaths.length > 0 && (
          <Text color={theme.status.warning}>
            Semantic coordination: parallel independence is unverified for
            active task(s) without ownedPaths:{' '}
            {activeWithoutOwnedPaths.join(', ')}. agent_team blocks assignment
            unless unverified parallel work is explicitly allowed.
          </Text>
        )}
      {gitSection}
      {selectedTask.summary && (
        <Text>Agent report (unverified): {selectedTask.summary}</Text>
      )}
      <Box marginTop={1}>
        <Text bold>Runs for this task</Text>
      </Box>
      {taskRuns.map((run) => (
        <Text key={run.id}>
          • {run.id} [{run.status}] {run.agentId}
          {run.result ? ` | result: ${run.result}` : ''}
          {run.error ? ` | error: ${run.error}` : ''}
        </Text>
      ))}
      {!taskRuns.length && <Text dimColor>None</Text>}
      <Box marginTop={1}>
        <Text bold>Agent reports (unverified)</Text>
      </Box>
      {taskLogs.map((log) => (
        <Text key={log.id}>
          • [{log.kind}] {log.agentId}: {log.summary}
          {log.evidence?.length
            ? ` [evidence: ${log.evidence.join('; ')}]`
            : ''}
          {log.nextAction ? ` → next: ${log.nextAction}` : ''}
        </Text>
      ))}
      {!taskLogs.length && <Text dimColor>None</Text>}
    </Box>
  ) : (
    <Text dimColor>Select a task to inspect it.</Text>
  );

  const runsPane = (
    <Box flexDirection="column">
      <Text bold>All runs</Text>
      {liveState.runs.map((run) => (
        <Text key={run.id}>
          • {run.id} [{run.status}] {run.agentId}
          {run.taskId ? ` task=${run.taskId}` : ''}
          {run.error ? ` | ${run.error}` : ''}
        </Text>
      ))}
      {!liveState.runs.length && <Text dimColor>None</Text>}
    </Box>
  );

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold color={theme.text.primary}>
        Agent Team Execution Graph — {liveState.teamName}
      </Text>
      <Text dimColor>
        ↑/↓ select · f filter · c collapse completed · t timeline · g worktree
        Git · m message assignee · x cancel selected run · Escape close
      </Text>
      {notice && <Text>{notice}</Text>}
      {composing && (
        <Text>
          Message to {selectedTask?.assignee ?? liveState.leadId}:{' '}
          {messageDraft}▌ (Enter send · Esc cancel)
        </Text>
      )}
      <Box flexDirection={narrow ? 'column' : 'row'} marginTop={1}>
        <Box flexDirection="column" width={narrow ? undefined : '55%'}>
          {taskList}
          <Box marginTop={1}>{runsPane}</Box>
        </Box>
        <Box flexDirection="column" width={narrow ? undefined : '45%'}>
          {detailPane}
        </Box>
      </Box>
      {showTimeline && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>Timeline</Text>
          {timeline.slice(-30).map((entry, index) => (
            <Text key={`${entry.ts}-${index}`}>
              {entry.ts} {entry.label}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  );
};
