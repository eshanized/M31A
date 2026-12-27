import { describe, expect, it, vi } from 'vitest';
import {
  getTeamWorktreeGitStatus,
  resolveProjectWorktree,
  teamsCommand,
} from './teamsCommand.js';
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
});
