import type {
  OpenDialogActionReturn,
  CommandContext,
  SlashCommand,
  SlashCommandActionReturn,
} from './types.js';
import { CommandKind } from './types.js';
import { chatResumeSubCommands } from './chatCommand.js';
import { parseSlashCommand } from '../../utils/commands.js';

export const resumeCommand: SlashCommand = {
  name: 'resume',
  description: 'Browse auto-saved conversations and manage chat checkpoints',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (
    context: CommandContext,
    args: string,
  ): Promise<OpenDialogActionReturn | SlashCommandActionReturn | void> => {
    const trimmed = args.trim();
    if (trimmed) {
      const parsed = parseSlashCommand(`/${trimmed}`, chatResumeSubCommands);
      if (parsed.commandToExecute?.action) {
        return parsed.commandToExecute.action(context, parsed.args);
      }
      const available = chatResumeSubCommands
        .filter((c) => !c.hidden)
        .map((c) => c.name)
        .join(', ');
      return {
        type: 'message',
        messageType: 'error',
        content: `Unknown /resume subcommand "${trimmed.split(/\s+/)[0]}". Available: ${available}.`,
      };
    }
    return {
      type: 'dialog',
      dialog: 'sessionBrowser',
    };
  },
  subCommands: chatResumeSubCommands,
};
