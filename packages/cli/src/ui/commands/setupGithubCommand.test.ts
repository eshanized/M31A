import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import toml from '@iarna/toml';

import { vi, describe, expect, it, afterEach, beforeEach } from 'vitest';
import * as gitUtils from '../../utils/gitUtils.js';
import {
  setupGithubCommand,
  updateGitignore,
  GITHUB_WORKFLOW_PATHS,
  GITHUB_COMMANDS_PATHS,
} from './setupGithubCommand.js';
import type { CommandContext } from './types.js';
import { debugLogger, type MessageActionReturn } from '@m31a/core';

vi.mock('../../utils/gitUtils.js', () => ({
  isGitHubRepository: vi.fn(),
  getGitRepoRoot: vi.fn(),
  getLatestGitHubRelease: vi.fn(),
  getGitHubRepoInfo: vi.fn(),
}));

describe('setupGithubCommand', () => {
  let scratchDir = '';

  beforeEach(async () => {
    vi.resetAllMocks();
    scratchDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'setup-github-command-'),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (scratchDir) await fs.rm(scratchDir, { recursive: true, force: true });
  });

  it('writes all workflows and commands, updates gitignore, and returns setup instructions', async () => {
    const workflows = GITHUB_WORKFLOW_PATHS.map((p) => path.basename(p));
    const commands = GITHUB_COMMANDS_PATHS.map((p) => path.basename(p));

    vi.mocked(gitUtils.isGitHubRepository).mockReturnValueOnce(true);
    vi.mocked(gitUtils.getGitRepoRoot).mockReturnValueOnce(scratchDir);
    vi.mocked(gitUtils.getGitHubRepoInfo).mockReturnValueOnce({
      owner: 'fake',
      repo: 'repo',
    });

    const result = (await setupGithubCommand.action?.(
      {} as CommandContext,
      '',
    )) as MessageActionReturn;

    expect(result.type).toBe('message');
    expect(result.messageType).toBe('info');
    expect(result.content).toContain(
      'https://github.com/fake/repo/settings/secrets/actions',
    );
    expect(result.content).toContain('NVIDIA_API_KEY');
    expect(result.content).toContain(
      'https://m31a.tonmoyinfrastructure.org/docs/tutorials/headless-ci/',
    );

    for (const workflow of workflows) {
      const workflowFile = path.join(
        scratchDir,
        '.github',
        'workflows',
        workflow,
      );
      const contents = await fs.readFile(workflowFile, 'utf8');
      expect(contents.length).toBeGreaterThan(0);
      expect(contents).toContain('jobs:');
    }

    for (const commandFile of commands) {
      const fullPath = path.join(
        scratchDir,
        '.github',
        'commands',
        commandFile,
      );
      const contents = await fs.readFile(fullPath, 'utf8');
      const parsed = toml.parse(contents) as {
        description?: string;
        prompt?: string;
      };
      expect(typeof parsed.description).toBe('string');
      expect(typeof parsed.prompt).toBe('string');
      expect(parsed.prompt).toContain('{{args}}');
    }

    const gitignorePath = path.join(scratchDir, '.gitignore');
    const gitignoreContent = await fs.readFile(gitignorePath, 'utf8');
    expect(gitignoreContent).toContain('.m31a/');
    expect(gitignoreContent).toContain('gha-creds-*.json');
  });

  it('passes agentContext targetDir to gitUtils helpers', async () => {
    vi.mocked(gitUtils.isGitHubRepository).mockReturnValueOnce(true);
    vi.mocked(gitUtils.getGitRepoRoot).mockReturnValueOnce(scratchDir);
    vi.mocked(gitUtils.getGitHubRepoInfo).mockReturnValueOnce({
      owner: 'fake',
      repo: 'repo',
    });

    const context = {
      services: {
        agentContext: {
          config: {
            getTargetDir: () => scratchDir,
          },
        },
      },
    } as unknown as CommandContext;

    await setupGithubCommand.action?.(context, '');

    expect(gitUtils.isGitHubRepository).toHaveBeenCalledWith(scratchDir);
    expect(gitUtils.getGitRepoRoot).toHaveBeenCalledWith(scratchDir);
    expect(gitUtils.getGitHubRepoInfo).toHaveBeenCalledWith(scratchDir);
  });

  it('succeeds even when getGitHubRepoInfo cannot resolve origin', async () => {
    vi.mocked(gitUtils.isGitHubRepository).mockReturnValueOnce(true);
    vi.mocked(gitUtils.getGitRepoRoot).mockReturnValueOnce(scratchDir);
    vi.mocked(gitUtils.getGitHubRepoInfo).mockImplementationOnce(() => {
      throw new Error('No origin remote');
    });

    const result = (await setupGithubCommand.action?.(
      {} as CommandContext,
      '',
    )) as MessageActionReturn;

    expect(result.type).toBe('message');
    expect(result.messageType).toBe('info');
    expect(result.content).toContain('NVIDIA_API_KEY');
    expect(result.content).not.toContain('undefined');
  });

  it('throws an error when not in a GitHub repository', async () => {
    vi.mocked(gitUtils.isGitHubRepository).mockReturnValueOnce(false);

    await expect(
      setupGithubCommand.action?.({} as CommandContext, ''),
    ).rejects.toThrow(
      /Unable to determine the GitHub repository\. \/setup-github must be run from a git repository\./,
    );
  });

  it('throws an error when git repo root cannot be resolved', async () => {
    vi.mocked(gitUtils.isGitHubRepository).mockReturnValueOnce(true);
    vi.mocked(gitUtils.getGitRepoRoot).mockImplementationOnce(() => {
      throw new Error('git failed');
    });

    await expect(
      setupGithubCommand.action?.({} as CommandContext, ''),
    ).rejects.toThrow(
      /Unable to determine the GitHub repository\. \/setup-github must be run from a git repository\./,
    );
  });
});

describe('updateGitignore', () => {
  let scratchDir = '';

  beforeEach(async () => {
    scratchDir = await fs.mkdtemp(path.join(os.tmpdir(), 'update-gitignore-'));
  });

  afterEach(async () => {
    if (scratchDir) await fs.rm(scratchDir, { recursive: true, force: true });
  });

  it('creates a new .gitignore file when none exists', async () => {
    await updateGitignore(scratchDir);

    const gitignorePath = path.join(scratchDir, '.gitignore');
    const content = await fs.readFile(gitignorePath, 'utf8');

    expect(content).toBe('.m31a/\ngha-creds-*.json\n');
  });

  it('appends entries to existing .gitignore file', async () => {
    const gitignorePath = path.join(scratchDir, '.gitignore');
    const existingContent = '# Existing content\nnode_modules/\n';
    await fs.writeFile(gitignorePath, existingContent);

    await updateGitignore(scratchDir);

    const content = await fs.readFile(gitignorePath, 'utf8');

    expect(content).toBe(
      '# Existing content\nnode_modules/\n\n.m31a/\ngha-creds-*.json\n',
    );
  });

  it('appends cleanly when existing .gitignore lacks trailing newline', async () => {
    const gitignorePath = path.join(scratchDir, '.gitignore');
    await fs.writeFile(gitignorePath, 'node_modules/');

    await updateGitignore(scratchDir);

    const content = await fs.readFile(gitignorePath, 'utf8');

    expect(content).toBe('node_modules/\n\n.m31a/\ngha-creds-*.json\n');
  });

  it('does not add duplicate entries', async () => {
    const gitignorePath = path.join(scratchDir, '.gitignore');
    const existingContent = '.m31a/\nsome-other-file\ngha-creds-*.json\n';
    await fs.writeFile(gitignorePath, existingContent);

    await updateGitignore(scratchDir);

    const content = await fs.readFile(gitignorePath, 'utf8');

    expect(content).toBe(existingContent);
  });

  it('adds only missing entries when some already exist', async () => {
    const gitignorePath = path.join(scratchDir, '.gitignore');
    const existingContent = '.m31a/\nsome-other-file\n';
    await fs.writeFile(gitignorePath, existingContent);

    await updateGitignore(scratchDir);

    const content = await fs.readFile(gitignorePath, 'utf8');

    // Should add only the missing gha-creds-*.json entry
    expect(content).toBe('.m31a/\nsome-other-file\n\ngha-creds-*.json\n');
    expect(content).toContain('gha-creds-*.json');
    // Should not duplicate .m31a/ entry
    expect((content.match(/\.m31a\//g) || []).length).toBe(1);
  });

  it('does not get confused by entries in comments or as substrings', async () => {
    const gitignorePath = path.join(scratchDir, '.gitignore');
    const existingContent = [
      '# This is a comment mentioning .m31a/ folder',
      'my-app.m31a/config',
      '# Another comment with gha-creds-*.json pattern',
      'some-other-gha-creds-file.json',
      '',
    ].join('\n');
    await fs.writeFile(gitignorePath, existingContent);

    await updateGitignore(scratchDir);

    const content = await fs.readFile(gitignorePath, 'utf8');

    // Should add both entries since they don't actually exist as gitignore rules
    expect(content).toContain('.m31a/');
    expect(content).toContain('gha-creds-*.json');

    // Verify the entries were added (not just mentioned in comments)
    const lines = content
      .split('\n')
      .map((line) => line.split('#')[0].trim())
      .filter((line) => line);
    expect(lines).toContain('.m31a/');
    expect(lines).toContain('gha-creds-*.json');
    expect(lines).toContain('my-app.m31a/config');
    expect(lines).toContain('some-other-gha-creds-file.json');
  });

  it('handles file system errors gracefully', async () => {
    // Try to update gitignore in a non-existent directory
    const nonExistentDir = path.join(scratchDir, 'non-existent');

    // This should not throw an error
    await expect(updateGitignore(nonExistentDir)).resolves.toBeUndefined();
  });

  it('handles permission errors gracefully', async () => {
    const consoleSpy = vi
      .spyOn(debugLogger, 'debug')
      .mockImplementation(() => {});

    const fsModule = await import('node:fs');
    const writeFileSpy = vi
      .spyOn(fsModule.promises, 'writeFile')
      .mockRejectedValue(new Error('Permission denied'));

    await expect(updateGitignore(scratchDir)).resolves.toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith(
      'Failed to update .gitignore:',
      expect.any(Error),
    );

    writeFileSpy.mockRestore();
    consoleSpy.mockRestore();
  });
});
