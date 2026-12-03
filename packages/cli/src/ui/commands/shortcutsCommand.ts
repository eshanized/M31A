import { CommandKind, type SlashCommand } from './types.js';

export const shortcutsCommand: SlashCommand = {
  name: 'shortcuts',
  altNames: [],
  kind: CommandKind.BUILT_IN,
  description: 'Toggle the shortcuts panel above the input',
  autoExecute: true,
  isSafeConcurrent: true,
  action: (context) => {
    context.ui.toggleShortcutsHelp();
  },
};
