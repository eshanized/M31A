import {
  type CommandContext,
  type SlashCommand,
  CommandKind,
} from './types.js';
import { MessageType, type HistoryItemToolsList } from '../types.js';

async function listTools(
  context: CommandContext,
  showDescriptions: boolean,
): Promise<void> {
  const toolRegistry = context.services.agentContext?.toolRegistry;
  if (!toolRegistry) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: 'Could not retrieve tool registry.',
    });
    return;
  }

  const tools = toolRegistry.getAllTools();
  // Filter out MCP tools by checking for the absence of a serverName property
  const m31aTools = tools.filter((tool) => !('serverName' in tool));

  const toolsListItem: HistoryItemToolsList = {
    type: MessageType.TOOLS_LIST,
    tools: m31aTools.map((tool) => ({
      name: tool.name,
      displayName: tool.displayName,
      description: tool.description,
    })),
    showDescriptions,
  };

  context.ui.addItem(toolsListItem);
}

const listSubCommand: SlashCommand = {
  name: 'list',
  description: 'List available M31A tools.',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context: CommandContext): Promise<void> =>
    listTools(context, false),
};

const descSubCommand: SlashCommand = {
  name: 'desc',
  altNames: ['descriptions'],
  description: 'List available M31A tools with descriptions.',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context: CommandContext): Promise<void> =>
    listTools(context, true),
};

export const toolsCommand: SlashCommand = {
  name: 'tools',
  description:
    'List available M31A tools. Use /tools desc to include descriptions.',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  subCommands: [listSubCommand, descSubCommand],
  action: async (context: CommandContext, args?: string): Promise<void> => {
    const subCommand = args?.trim() ?? '';

    if (
      subCommand &&
      subCommand !== 'list' &&
      subCommand !== 'desc' &&
      subCommand !== 'descriptions'
    ) {
      context.ui.addItem({
        type: MessageType.ERROR,
        text: `Unknown /tools subcommand "${subCommand}". Usage: /tools [list|desc]`,
      });
      return;
    }

    // Keep backward compatibility for typed arguments while exposing subcommands in TUI.
    const useShowDescriptions =
      subCommand === 'desc' || subCommand === 'descriptions';

    await listTools(context, useShowDescriptions);
  },
};
