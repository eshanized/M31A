import { access, cp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import type { CommandModule } from 'yargs';
import { fileURLToPath } from 'node:url';
import { debugLogger } from '@m31a/core';
import { exitCli } from '../utils.js';

interface NewArgs {
  path: string;
  template?: string;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const EXAMPLES_PATHS = [
  join(__dirname, 'examples'),
  join(dirname(process.execPath), 'examples'),
];

async function resolveExamplesDir(): Promise<string | undefined> {
  for (const candidate of EXAMPLES_PATHS) {
    try {
      await readdir(candidate);
      return candidate;
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

async function pathExists(path: string) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function createDirectory(path: string) {
  if (await pathExists(path)) {
    throw new Error(`Path already exists: ${path}`);
  }
  await mkdir(path, { recursive: true });
}

async function copyDirectory(template: string, path: string) {
  await createDirectory(path);

  const examplesDir = await resolveExamplesDir();
  if (!examplesDir) {
    throw new Error('Extension boilerplate templates directory not found.');
  }
  const examplePath = join(examplesDir, template);
  const entries = await readdir(examplePath, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = join(examplePath, entry.name);
    const destPath = join(path, entry.name);
    await cp(srcPath, destPath, { recursive: true });
  }
}

async function handleNew(args: NewArgs) {
  if (args.template) {
    await copyDirectory(args.template, args.path);
    debugLogger.log(
      `Successfully created new extension from template "${args.template}" at ${args.path}.`,
    );
  } else {
    await createDirectory(args.path);
    const extensionName = basename(args.path);
    const manifest = {
      name: extensionName,
      version: '1.0.0',
    };
    await writeFile(
      join(args.path, 'm31a-extension.json'),
      JSON.stringify(manifest, null, 2),
    );
    debugLogger.log(`Successfully created new extension at ${args.path}.`);
  }
  debugLogger.log(
    `You can install this using "m31a extensions link ${args.path}" to test it out.`,
  );
}

async function getBoilerplateChoices() {
  for (const candidate of EXAMPLES_PATHS) {
    try {
      const entries = await readdir(candidate, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      // Try next candidate
    }
  }
  return [];
}

export const newCommand: CommandModule = {
  command: 'new <path> [template]',
  describe: 'Create a new extension from a boilerplate example.',
  builder: async (yargs) => {
    const choices = await getBoilerplateChoices();
    return yargs
      .positional('path', {
        describe: 'The path to create the extension in.',
        type: 'string',
      })
      .positional('template', {
        describe: 'The boilerplate template to use.',
        type: 'string',
        choices,
      });
  },
  handler: async (args) => {
    await handleNew({
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      path: args['path'] as string,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      template: args['template'] as string | undefined,
    });
    await exitCli();
  },
};
