import {
  AGENT_TEAM_TOOL_NAME,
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
                  await tool.build({ action: 'run_cancel', runId }).execute();
                }
              : undefined
          }
          onClose={context.ui.removeComponent}
        />
      ),
    };
  },
};
