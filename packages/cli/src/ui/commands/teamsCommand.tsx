import fs from 'node:fs';
import path from 'node:path';
import {
  AGENT_TEAM_TOOL_NAME,
  spawnAsync,
  type TeamEvent,
  type TeamState,
} from '@m31a/core';
import {
  type SlashCommand,
  type CommandContext,
  type OpenCustomDialogActionReturn,
  CommandKind,
} from './types.js';
import { TeamExecutionDialog } from '../components/TeamExecutionDialog.js';

/**
 * Minimal structural view of the registered agent_team tool. The CLI only
 * needs read-only state/events plus run cancellation; mutations go through
 * the tool's own invocation/validation path.
 */
interface TeamToolLike {
  getTeamState: (teamName?: string) => TeamState | undefined;
  subscribeTeam: (
    teamName: string,
    listener: (event: TeamEvent) => void,
  ) => (() => void) | undefined;
  build: (params: Record<string, unknown>) => {
    execute: (options?: { abortSignal?: AbortSignal }) => Promise<unknown>;
  };
}

function hasTeamToolShape(value: unknown): value is TeamToolLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getTeamState' in value &&
    typeof value.getTeamState === 'function' &&
    'subscribeTeam' in value &&
    typeof value.subscribeTeam === 'function' &&
    'build' in value &&
    typeof value.build === 'function'
  );
}

function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    Boolean(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function assertToolSucceeded(result: unknown, fallbackMessage: string): void {
  if (
    typeof result === 'object' &&
    result !== null &&
    'error' in result &&
    result.error !== undefined &&
    result.error !== null
  ) {
    const err = result.error;
    const msg =
      typeof err === 'object' &&
      'message' in err &&
      typeof err.message === 'string'
        ? err.message
        : fallbackMessage;
    throw new Error(msg);
  }
}

/**
 * Resolves a teammate workspace only when it stays inside the project's
 * worktrees directory, mirroring the guard used by the team run handler.
 */
export function resolveProjectWorktree(
  workspacePath: string,
  projectRoot: string,
): string | undefined {
  const worktreesRoot = path.resolve(projectRoot, '.m31a', 'worktrees');
  const resolved = path.resolve(projectRoot, workspacePath);
  if (!isInsideRoot(worktreesRoot, resolved)) {
    return undefined;
  }
  if (fs.existsSync(worktreesRoot) && fs.existsSync(resolved)) {
    try {
      const realRoot = fs.realpathSync(worktreesRoot);
      const realResolved = fs.realpathSync(resolved);
      if (!isInsideRoot(realRoot, realResolved)) {
        return undefined;
      }
      return realResolved;
    } catch {
      return undefined;
    }
  }
  return resolved;
}

/** Read-only Git status/diff summary for a teammate worktree. */
export async function getTeamWorktreeGitStatus(
  workspacePath: string,
  projectRoot: string,
): Promise<string[]> {
  const resolved = resolveProjectWorktree(workspacePath, projectRoot);
  if (!resolved) {
    return ['Refused: worktree is outside the project worktrees directory.'];
  }
  try {
    const [status, diffStat, stagedStat] = await Promise.all([
      spawnAsync('git', ['status', '--porcelain=v1', '--branch'], {
        cwd: resolved,
      }),
      spawnAsync('git', ['diff', '--stat'], { cwd: resolved }),
      spawnAsync('git', ['diff', '--cached', '--stat'], { cwd: resolved }),
    ]);
    const lines: string[] = ['Status:'];
    const statusLines = status.stdout.trim().split('\n').filter(Boolean);
    lines.push(...(statusLines.length ? statusLines : ['clean']));
    if (diffStat.stdout.trim()) {
      lines.push('Unstaged (diff --stat):', diffStat.stdout.trim());
    }
    if (stagedStat.stdout.trim()) {
      lines.push('Staged (diff --cached --stat):', stagedStat.stdout.trim());
    }
    return lines;
  } catch (error) {
    return [
      `Failed to read Git status: ${error instanceof Error ? error.message : 'unknown error'}`,
    ];
  }
}

export const teamsCommand: SlashCommand = {
  name: 'teams',
  altNames: ['team'],
  description: 'Open the live agent-team execution graph',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: (
    context: CommandContext,
    args: string,
  ): OpenCustomDialogActionReturn => {
    const teamName = args.trim() || 'default';
    const toolRegistry = context.services.agentContext?.toolRegistry;
    const candidate = toolRegistry?.getTool(AGENT_TEAM_TOOL_NAME);
    const tool: TeamToolLike | undefined = hasTeamToolShape(candidate)
      ? candidate
      : undefined;
    const state = tool?.getTeamState(teamName);
    const projectRoot =
      context.services.agentContext?.config.getProjectRoot() ?? process.cwd();

    return {
      type: 'custom_dialog',
      component: (
        <TeamExecutionDialog
          teamState={state}
          subscribe={
            tool
              ? (listener) => tool.subscribeTeam(teamName, listener)
              : undefined
          }
          onCancelRun={
            tool
              ? async (runId) => {
                  const result = await tool
                    .build({ action: 'run_cancel', teamName, runId })
                    .execute();
                  assertToolSucceeded(result, `Failed to cancel run ${runId}.`);
                }
              : undefined
          }
          onSendMessage={
            tool
              ? async (to, subject, body, taskId) => {
                  const result = await tool
                    .build({
                      action: 'message_send',
                      teamName,
                      to,
                      subject,
                      body,
                      taskId,
                    })
                    .execute();
                  assertToolSucceeded(
                    result,
                    `Failed to send message to ${to}.`,
                  );
                }
              : undefined
          }
          getWorktreeStatus={(workspacePath) =>
            getTeamWorktreeGitStatus(workspacePath, projectRoot)
          }
          onClose={context.ui.removeComponent}
        />
      ),
    };
  },
};
