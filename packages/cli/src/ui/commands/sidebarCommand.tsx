import {
  type SlashCommand,
  type CommandContext,
  type OpenCustomDialogActionReturn,
  CommandKind,
} from './types.js';
import { SidebarConfigDialog } from '../components/SidebarConfigDialog.js';

export const sidebarCommand: SlashCommand = {
  name: 'sidebar',
  altNames: ['footer', 'statusline'],
  description: 'Configure which items appear in the sidebar',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: (context: CommandContext): OpenCustomDialogActionReturn => ({
    type: 'custom_dialog',
    component: <SidebarConfigDialog onClose={context.ui.removeComponent} />,
  }),
};
