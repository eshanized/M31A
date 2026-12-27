import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { TeamState } from '@m31a/core';
import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import {
  applyTeamEvent,
  buildTeamTimeline,
  TeamExecutionDialog,
} from './TeamExecutionDialog.js';

const state: TeamState = {
  version: 1,
  teamId: 'team_test',
  teamName: 'test',
  leadId: 'lead',
  maxConcurrentRuns: 2,
  members: [{ id: 'lead', role: 'lead', status: 'idle' }],
  tasks: [
    {
      id: 'task_0001',
      title: 'Implementation',
      description: 'Fix issue',
      status: 'completed',
      createdBy: 'lead',
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-20T11:00:00.000Z',
      dependsOn: [],
      ownedPaths: ['src/module'],
    },
  ],
  mailbox: [
    {
      id: 'msg_0001',
      teamId: 'team_test',
      from: 'lead',
      to: 'alice',
      subject: 'Status',
      body: 'Update',
      sentAt: '2026-12-20T09:30:00.000Z',
    },
  ],
  missionLog: [
    {
      id: 'log_0001',
      ts: '2026-12-20T10:30:00.000Z',
      teamId: 'team_test',
      agentId: 'alice',
      taskId: 'task_0001',
      kind: 'done',
      summary: 'Implemented',
      evidence: ['test output'],
    },
  ],
  runs: [
    {
      id: 'run_0001',
      agentId: 'alice',
      taskId: 'task_0001',
      status: 'completed',
      message: 'Fix it',
      priority: 0,
      createdAt: '2026-12-20T10:05:00.000Z',
      startedAt: '2026-12-20T10:06:00.000Z',
      endedAt: '2026-12-20T10:20:00.000Z',
      result: 'Done',
    },
  ],
  counters: { task: 1, message: 1, log: 1, run: 1 },
};

describe('buildTeamTimeline', () => {
  it('orders persisted events consistently and labels mission logs as reports', () => {
    const timeline = buildTeamTimeline(state);
    expect(timeline.map((entry) => entry.ts)).toEqual(
      [...timeline.map((entry) => entry.ts)].sort(),
    );
    expect(
      timeline.some(
        (entry) =>
          entry.label === 'report alice: Implemented [1 evidence item(s)]',
      ),
    ).toBe(true);
  });

  it('returns no timeline entries for an unloaded team', () => {
    expect(buildTeamTimeline(undefined)).toEqual([]);
  });

  it('orders out-of-order persisted entries by timestamp after reload', () => {
    const shuffled: TeamState = {
      ...state,
      tasks: [...state.tasks].reverse(),
      mailbox: [...state.mailbox].reverse(),
      missionLog: [...state.missionLog].reverse(),
      runs: [...state.runs].reverse(),
    };
    const timeline = buildTeamTimeline(shuffled);
    expect(timeline[0]?.label).toContain('message lead -> alice');
    expect(timeline.map((entry) => entry.ts)).toEqual(
      [...timeline.map((entry) => entry.ts)].sort(),
    );
  });

  it('deduplicates live run_started and mission_log events against persisted state', () => {
    const timeline = buildTeamTimeline(state, [
      {
        type: 'run_started',
        run: state.runs[0]!,
      },
      {
        type: 'mission_log',
        entry: state.missionLog[0]!,
      },
    ]);
    expect(
      timeline.filter((entry) =>
        entry.label.startsWith('run started run_0001'),
      ),
    ).toHaveLength(1);
    expect(
      timeline.filter((entry) => entry.label.startsWith('report alice:')),
    ).toHaveLength(1);
  });

  it('preserves distinct events that share identical timestamps and labels', () => {
    const sameTsState: TeamState = {
      ...state,
      mailbox: [state.mailbox[0]!, { ...state.mailbox[0]!, id: 'msg_0002' }],
    };
    const timeline = buildTeamTimeline(sameTsState);
    expect(
      timeline.filter((entry) =>
        entry.label.startsWith('message lead -> alice: Status'),
      ),
    ).toHaveLength(2);
  });
});

describe('applyTeamEvent', () => {
  it('applies task and run updates without mutating the previous snapshot', () => {
    const running = applyTeamEvent(state, {
      type: 'run_started',
      run: {
        ...state.runs[0]!,
        status: 'running',
        startedAt: '2026-12-20T10:06:00.000Z',
      },
    });
    expect(running.runs[0]?.status).toBe('running');
    expect(state.runs[0]?.status).toBe('completed');

    const cancelled = applyTeamEvent(running, {
      type: 'run_cancelled',
      run: { ...running.runs[0]!, status: 'cancelled', error: 'superseded' },
    });
    expect(cancelled.runs[0]).toMatchObject({
      status: 'cancelled',
      error: 'superseded',
    });
  });

  it('appends new tasks delivered as live events', () => {
    const next = applyTeamEvent(state, {
      type: 'task_created',
      task: {
        id: 'task_0002',
        title: 'Follow-up',
        description: 'Next step',
        status: 'pending',
        createdBy: 'lead',
        createdAt: '2026-12-20T12:00:00.000Z',
        updatedAt: '2026-12-20T12:00:00.000Z',
        dependsOn: ['task_0001'],
      },
    });
    expect(next.tasks.map((task) => task.id)).toEqual([
      'task_0001',
      'task_0002',
    ]);
    expect(state.tasks).toHaveLength(1);
  });
});

describe('TeamExecutionDialog interactions', () => {
  const renderState: TeamState = {
    ...state,
    members: [
      { id: 'lead', role: 'lead', status: 'idle' },
      {
        id: 'alice',
        role: 'teammate',
        status: 'running',
        workspacePath: '/project/.m31a/worktrees/auth-alice',
      },
    ],
    tasks: state.tasks.map((task) => ({
      ...task,
      status: 'in_progress' as const,
      assignee: 'alice',
      ownedPaths: undefined,
    })),
  };

  it('shows worktree Git status for the selected task assignee', async () => {
    const getWorktreeStatus = vi.fn(async () => ['## main', ' M src/auth.ts']);
    const { lastFrame, stdin, unmount } = await renderWithProviders(
      <TeamExecutionDialog
        teamState={renderState}
        onClose={vi.fn()}
        getWorktreeStatus={getWorktreeStatus}
      />,
      { width: 140 },
    );

    await waitFor(() => {
      expect(lastFrame()).toContain('Semantic coordination:');
    });

    await act(async () => {
      stdin.write('g');
    });

    await waitFor(() => {
      expect(lastFrame()).toContain('Worktree Git');
      expect(lastFrame()).toContain('M src/auth.ts');
    });
    expect(getWorktreeStatus).toHaveBeenCalledWith(
      '/project/.m31a/worktrees/auth-alice',
    );
    unmount();
  });

  it('sends a message to the selected task assignee', async () => {
    const onSendMessage = vi.fn(async () => undefined);
    const { lastFrame, stdin, unmount } = await renderWithProviders(
      <TeamExecutionDialog
        teamState={renderState}
        onClose={vi.fn()}
        onSendMessage={onSendMessage}
      />,
      { width: 140 },
    );

    await act(async () => {
      stdin.write('m');
    });
    await act(async () => {
      stdin.write('please update');
    });
    await act(async () => {
      stdin.write('\r');
    });

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith(
        'alice',
        'Update on Implementation',
        'please update',
        'task_0001',
      );
    });
    await waitFor(() => {
      expect(lastFrame()).toContain('Message sent to alice.');
    });
    unmount();
  });

  it('cancels the active run on x and surfaces synchronous errors', async () => {
    const activeRunState: TeamState = {
      ...renderState,
      runs: [
        {
          ...state.runs[0]!,
          id: 'run_active',
          status: 'running',
          endedAt: undefined,
        },
      ],
    };
    const onCancelRun = vi.fn(() => {
      throw new Error('cancel denied');
    });
    const { lastFrame, stdin, unmount } = await renderWithProviders(
      <TeamExecutionDialog
        teamState={activeRunState}
        onClose={vi.fn()}
        onCancelRun={onCancelRun}
      />,
      { width: 140 },
    );

    await act(async () => {
      stdin.write('x');
    });

    await waitFor(() => {
      expect(onCancelRun).toHaveBeenCalledWith('run_active');
      expect(lastFrame()).toContain(
        'Failed to cancel run run_active: cancel denied',
      );
    });
    unmount();
  });

  it('surfaces synchronous errors when sending a message fails', async () => {
    const onSendMessage = vi.fn(() => {
      throw new Error('mailbox locked');
    });
    const { lastFrame, stdin, unmount } = await renderWithProviders(
      <TeamExecutionDialog
        teamState={renderState}
        onClose={vi.fn()}
        onSendMessage={onSendMessage}
      />,
      { width: 140 },
    );

    await act(async () => {
      stdin.write('m');
    });
    await act(async () => {
      stdin.write('hello');
    });
    await act(async () => {
      stdin.write('\r');
    });

    await waitFor(() => {
      expect(lastFrame()).toContain(
        'Failed to send message to alice: mailbox locked',
      );
    });
    unmount();
  });
});
