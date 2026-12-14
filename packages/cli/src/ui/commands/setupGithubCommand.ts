import path from 'node:path';
import * as fs from 'node:fs';
import open from 'open';

import type { CommandContext } from '../../ui/commands/types.js';
import {
  getGitRepoRoot,
  isGitHubRepository,
  getGitHubRepoInfo,
} from '../../utils/gitUtils.js';
import {
  CommandKind,
  type SlashCommand,
  type SlashCommandActionReturn,
} from './types.js';
import { debugLogger, getProviderMetadata } from '@m31a/core';
import {
  buildWorkflowTemplates,
  COMMAND_TEMPLATES,
  GITHUB_COMMANDS_PATHS,
  GITHUB_WORKFLOW_PATHS,
} from './setupGithubTemplates.js';

export { GITHUB_WORKFLOW_PATHS, GITHUB_COMMANDS_PATHS };

const GITHUB_SETUP_DOCS_URL =
  'https://m31a.tonmoyinfrastructure.org/docs/tutorials/headless-ci/';

function canOpenBrowser(): boolean {
  if (process.env['VITEST'] || process.env['NODE_ENV'] === 'test') {
    return false;
  }
  if (
    (process.env['SANDBOX'] && process.env['SANDBOX'] !== 'sandbox-exec') ||
    process.env['CI'] ||
    process.env['SSH_TTY'] ||
    process.env['SSH_CONNECTION']
  ) {
    return false;
  }
  if (
    process.platform === 'linux' &&
    !process.env['DISPLAY'] &&
    !process.env['WAYLAND_DISPLAY']
  ) {
    return false;
  }
  return true;
}

// Add M31A specific entries to .gitignore file
export async function updateGitignore(gitRepoRoot: string): Promise<void> {
  const gitignoreEntries = ['.m31a/', 'gha-creds-*.json'];

  const gitignorePath = path.join(gitRepoRoot, '.gitignore');
  try {
    // Check if .gitignore exists and read its content
    let existingContent = '';
    let fileExists = true;
    try {
      existingContent = await fs.promises.readFile(gitignorePath, 'utf8');
    } catch {
      // File doesn't exist
      fileExists = false;
    }

    if (!fileExists) {
      // Create new .gitignore file with the entries
      const contentToWrite = gitignoreEntries.join('\n') + '\n';
      await fs.promises.writeFile(gitignorePath, contentToWrite);
    } else {
      // Check which entries are missing
      const missingEntries = gitignoreEntries.filter(
        (entry) =>
          !existingContent
            .split(/\r?\n/)
            .some((line) => line.split('#')[0].trim() === entry),
      );

      if (missingEntries.length > 0) {
        const prefix =
          existingContent.length > 0 && !existingContent.endsWith('\n')
            ? '\n'
            : '';
        const contentToAdd = `${prefix}\n${missingEntries.join('\n')}\n`;
        await fs.promises.appendFile(gitignorePath, contentToAdd);
      }
    }
  } catch (error) {
    debugLogger.debug('Failed to update .gitignore:', error);
    // Continue without failing the whole command
  }
}

async function createDirectory(dirPath: string): Promise<void> {
  try {
    await fs.promises.mkdir(dirPath, { recursive: true });
  } catch (error) {
    debugLogger.debug(`Failed to create ${dirPath} directory:`, error);
    throw new Error(
      `Unable to create ${dirPath} directory. Do you have file permissions in the current directory?`,
    );
  }
}

async function writeSetupFiles(
  configs: Array<{
    paths: readonly string[];
    templates: Record<string, string>;
    targetDir: string;
  }>,
): Promise<void> {
  const plannedWrites: Array<{ destination: string; content: string }> = [];

  for (const { paths, templates, targetDir } of configs) {
    for (const templatePath of paths) {
      const content = templates[templatePath];
      if (!content) {
        throw new Error(
          `Missing built-in GitHub setup template for ${templatePath}`,
        );
      }
      plannedWrites.push({
        destination: path.resolve(targetDir, path.basename(templatePath)),
        content,
      });
    }
  }

  for (const { targetDir } of configs) {
    await createDirectory(targetDir);
  }

  await Promise.all(
    plannedWrites.map(({ destination, content }) =>
      fs.promises.writeFile(destination, content, {
        encoding: 'utf8',
        mode: 0o644,
      }),
    ),
  );
}

export const setupGithubCommand: SlashCommand = {
  name: 'setup-github',
  description: 'Set up GitHub Actions',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (
    context: CommandContext,
  ): Promise<SlashCommandActionReturn> => {
    const targetDir = context?.services?.agentContext?.config?.getTargetDir?.();

    if (!isGitHubRepository(targetDir)) {
      throw new Error(
        'Unable to determine the GitHub repository. /setup-github must be run from a git repository.',
      );
    }

    // Find the root directory of the repo
    let gitRepoRoot: string;
    try {
      gitRepoRoot = getGitRepoRoot(targetDir);
    } catch (error) {
      debugLogger.debug(`Failed to get git repo root:`, error);
      throw new Error(
        'Unable to determine the GitHub repository. /setup-github must be run from a git repository.',
      );
    }

    const workflowsDir = path.join(gitRepoRoot, '.github', 'workflows');
    const commandsDir = path.join(gitRepoRoot, '.github', 'commands');

    const activeConfig = context?.services?.agentContext?.config;
    const providerId = activeConfig?.getActiveProvider?.() ?? 'nvidia-nim';
    const providerMeta = getProviderMetadata(providerId);
    const apiKeyEnvVar =
      providerMeta?.apiKeyEnvVar ??
      (providerId === 'nvidia-nim'
        ? 'NVIDIA_API_KEY'
        : 'M31A_PROVIDER_API_KEY');
    const providerBaseUrl =
      providerId !== 'nvidia-nim' && !providerMeta
        ? activeConfig?.getProviderConfig?.()?.baseUrl
        : undefined;

    await writeSetupFiles([
      {
        paths: GITHUB_WORKFLOW_PATHS,
        templates: buildWorkflowTemplates(
          apiKeyEnvVar,
          providerId,
          providerBaseUrl,
        ),
        targetDir: workflowsDir,
      },
      {
        paths: GITHUB_COMMANDS_PATHS,
        templates: COMMAND_TEMPLATES,
        targetDir: commandsDir,
      },
    ]);

    // Add entries to .gitignore file
    await updateGitignore(gitRepoRoot);

    let secretsUrl: string | undefined;
    try {
      const repoInfo = getGitHubRepoInfo(targetDir);
      secretsUrl = `https://github.com/${repoInfo.owner}/${repoInfo.repo}/settings/secrets/actions`;
    } catch (error) {
      debugLogger.debug('Failed to resolve GitHub repository info:', error);
    }

    if (canOpenBrowser()) {
      const urlsToOpen = [GITHUB_SETUP_DOCS_URL];
      if (secretsUrl) {
        urlsToOpen.push(secretsUrl);
      }
      for (const url of urlsToOpen) {
        try {
          await open(url);
        } catch (error) {
          debugLogger.debug(`Failed to open browser URL ${url}:`, error);
        }
      }
    }

    const nextSteps = [
      `Set up ${GITHUB_WORKFLOW_PATHS.length} workflows in ${workflowsDir}, ${GITHUB_COMMANDS_PATHS.length} commands in ${commandsDir}, and updated .gitignore.`,
      '',
      'Next steps:',
      secretsUrl
        ? `1. Add your \`${apiKeyEnvVar}\` repository secret at: ${secretsUrl}`
        : `1. Add your \`${apiKeyEnvVar}\` secret in your GitHub repository Actions secrets.`,
      `2. Review the headless CI guide: ${GITHUB_SETUP_DOCS_URL}`,
    ];

    return {
      type: 'message',
      messageType: 'info',
      content: nextSteps.join('\n'),
    };
  },
};
