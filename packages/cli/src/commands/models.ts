import type { CommandModule, Argv } from 'yargs';
import { initializeOutputListenersAndFlush } from '../m31a.js';
import { defer } from '../deferred.js';
import { listCommand } from './models/list.js';
import { providersCommand } from './models/providers.js';
import { refreshCommand } from './models/refresh.js';

export const modelsCommand: CommandModule = {
  command: 'models [command]',
  describe: 'Manage or list M31A models.',
  builder: (yargs: Argv) =>
    yargs
      .middleware((argv) => {
        initializeOutputListenersAndFlush();
        argv['isCommand'] = true;
      })
      .command(defer(listCommand, 'models'))
      .command(defer(providersCommand, 'models'))
      .command(defer(refreshCommand, 'models'))
      .version(false),
  handler: () => {
    // When no subcommand is provided, yargs invokes the default subcommand ($0)
    // defined in listCommand.
  },
};
