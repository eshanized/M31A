import type { CommandModule } from 'yargs';
import { loadSettings } from '../../config/settings.js';
import { loadCliConfig, type CliArgs } from '../../config/config.js';
import { exitCli } from '../utils.js';
import { selectAdvertisedSkills } from '@m31a/core';
import chalk from 'chalk';

export async function handleList(args: { all?: boolean }) {
  const workspaceDir = process.cwd();
  const settings = loadSettings(workspaceDir);

  const config = await loadCliConfig(
    settings.merged,
    'skills-list-session',
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    {
      debug: false,
    } as Partial<CliArgs> as CliArgs,
    { cwd: workspaceDir },
  );

  // Initialize to trigger extension loading and skill discovery
  await config.initialize();

  const skillManager = config.getSkillManager();
  // Built-in skills are shown by default, grouped separately from
  // user/workspace skills (#192). `--all` is kept for compatibility.
  void args.all;
  const skills = [...skillManager.getAllSkills()];

  // Mark tagged skills the project profile would advertise (#192).
  const profile = config.getProjectProfile?.();
  const matchedNames = profile
    ? new Set(
        selectAdvertisedSkills(skills, profile)
          .filter((s) => s.applicability?.length)
          .map((s) => s.name),
      )
    : new Set<string>();

  // Sort skills: non-built-in first, then alphabetically by name
  skills.sort((a, b) => {
    if (a.isBuiltin === b.isBuiltin) {
      return a.name.localeCompare(b.name);
    }
    return a.isBuiltin ? 1 : -1;
  });

  if (skills.length === 0) {
    process.stdout.write('No skills discovered.\n');
    return;
  }

  process.stdout.write(chalk.bold('Discovered Agent Skills:') + '\n\n');

  const writeGroup = (title: string, group: typeof skills): void => {
    if (group.length === 0) return;
    process.stdout.write(chalk.bold(title) + '\n\n');
    for (const skill of group) {
      const status = skill.disabled
        ? chalk.red('[Disabled]')
        : chalk.green('[Enabled]');

      const builtinSuffix = skill.isBuiltin ? chalk.gray(' [Built-in]') : '';
      const matchedSuffix = matchedNames.has(skill.name)
        ? chalk.cyan(' [Matches project]')
        : '';

      process.stdout.write(
        `${chalk.bold(skill.name)} ${status}${builtinSuffix}${matchedSuffix}\n`,
      );
      process.stdout.write(`  Description: ${skill.description}\n`);
      process.stdout.write(`  Location:    ${skill.location}\n\n`);
    }
  };

  writeGroup(
    'User / Workspace Skills:',
    skills.filter((s) => !s.isBuiltin),
  );
  writeGroup(
    'Built-in Skills:',
    skills.filter((s) => s.isBuiltin),
  );
}

export const listCommand: CommandModule = {
  command: 'list [--all]',
  describe: 'Lists discovered agent skills.',
  builder: (yargs) =>
    yargs.option('all', {
      type: 'boolean',
      description:
        'Show all skills, including built-in ones (built-in skills are shown by default).',
      default: false,
    }),
  handler: async (argv) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    await handleList({ all: argv['all'] as boolean });
    await exitCli();
  },
};
