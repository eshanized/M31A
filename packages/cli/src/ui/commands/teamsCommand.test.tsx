import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  getTeamWorktreeGitStatus,
  resolveProjectWorktree,
  teamsCommand,
} from './teamsCommand.js';
import type { TeamExecutionDialogProps } from '../components/TeamExecutionDialog.js';
import { createMockCommandContext } from '../../test-utils/mockCommandContext.js';

function createMockTool() {
  return {
    getTeamState: vi.fn(() => undefined),
    subscribeTeam: vi.fn(() => () => undefined),
    build: vi.fn(() => ({ execute: vi.fn(async () => ({})) })),
  };
}

function createContextWithTool(tool: ReturnType<typeof createMockTool>) {
  return createMockCommandContext({
    services: {
      agentContext: {
        config: {
          getProjectRoot: () => '/project',
        },
        toolRegistry: {
          getTool: () => tool,
        },
      },
    } as never,
  });
}

describe('teamsCommand', () => {
  it('opens the execution graph for the named team via the agent_team tool', async () => {
    const tool = createMockTool();
    const context = createContextWithTool(tool);

    if (!teamsCommand.action) throw new Error('Action not defined');
    const result = await teamsCommand.action(context, 'auth-team');

    expect(result?.type).toBe('custom_dialog');
    expect(tool.getTeamState).toHaveBeenCalledWith('auth-team');
  });

  it('defaults to the default team when no argument is given', async () => {
    const tool = createMockTool();
    const context = createContextWithTool(tool);

    if (!teamsCommand.action) throw new Error('Action not defined');
    await teamsCommand.action(context, '');

    expect(tool.getTeamState).toHaveBeenCalledWith('default');
  });

  it('resolves only worktrees inside the project worktrees directory', () => {
    expect(
      resolveProjectWorktree('/project/.m31a/worktrees/auth-alice', '/project'),
    ).toBe('/project/.m31a/worktrees/auth-alice');
    expect(resolveProjectWorktree('/project', '/project')).toBeUndefined();
    expect(resolveProjectWorktree('/etc/passwd', '/project')).toBeUndefined();
    expect(
      resolveProjectWorktree('/project/.m31a/worktrees/../secret', '/project'),
    ).toBeUndefined();
  });

  it('refuses Git status for worktrees outside the project', async () => {
    await expect(
      getTeamWorktreeGitStatus('/tmp/elsewhere', '/project'),
    ).resolves.toEqual([
      'Refused: worktree is outside the project worktrees directory.',
    ]);
  });

  it('still opens (with no loaded state) when the tool registry is unavailable', async () => {
    const context = createMockCommandContext();

    if (!teamsCommand.action) throw new Error('Action not defined');
    const result = await teamsCommand.action(context, '');

    expect(result?.type).toBe('custom_dialog');
  });

  it('passes teamName and surfaces tool errors for cancel and message actions', async () => {
    const execute = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ error: { message: 'recipient missing' } });
    const tool = createMockTool();
    tool.build.mockReturnValue({ execute });
    const context = createContextWithTool(tool);

    if (!teamsCommand.action) throw new Error('Action not defined');
    const result = await teamsCommand.action(context, 'auth-team');
    if (result?.type !== 'custom_dialog') {
      throw new Error('Expected custom_dialog');
    }

    const props = (result.component as ReactElement<TeamExecutionDialogProps>)
      .props;
    await props.onCancelRun?.('run_0001');
    expect(tool.build).toHaveBeenCalledWith({
      action: 'run_cancel',
      teamName: 'auth-team',
      runId: 'run_0001',
    });

    await expect(
      props.onSendMessage?.('alice', 'Hi', 'Body', 'task_0001'),
    ).rejects.toThrow('recipient missing');
    expect(tool.build).toHaveBeenCalledWith({
      action: 'message_send',
      teamName: 'auth-team',
      to: 'alice',
      subject: 'Hi',
      body: 'Body',
      taskId: 'task_0001',
    });
  });

  it('rejects symlinks inside worktrees that resolve outside the project', () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teams-proj-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teams-out-'));
    try {
      const worktreesRoot = path.join(projectRoot, '.m31a', 'worktrees');
      fs.mkdirSync(worktreesRoot, { recursive: true });
      const escapeLink = path.join(worktreesRoot, 'escape');
      fs.symlinkSync(outsideDir, escapeLink);

      expect(resolveProjectWorktree(escapeLink, projectRoot)).toBeUndefined();
      expect(
        resolveProjectWorktree('.m31a/worktrees/escape', projectRoot),
      ).toBeUndefined();

      const validDir = path.join(worktreesRoot, 'auth-alice');
      fs.mkdirSync(validDir);
      expect(
        resolveProjectWorktree('.m31a/worktrees/auth-alice', projectRoot),
      ).toBe(fs.realpathSync(validDir));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
