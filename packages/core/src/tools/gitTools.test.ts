import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GitDiffTool, GitStatusTool } from './gitTools.js';
import { createMockMessageBus } from '../test-utils/mock-message-bus.js';
import { makeFakeConfig } from '../test-utils/config.js';

describe('GitTools (git_status, git_diff)', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm31a-git-tools-'));
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
    });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    await fs.writeFile(path.join(repoDir, 'a.txt'), 'hello\n', 'utf8');
    execFileSync('git', ['add', 'a.txt'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
  });

  afterEach(async () => {
    await fs.rm(repoDir, { recursive: true, force: true });
  });

  it('reports modified files via git_status and diff hunks via git_diff', async () => {
    const config = makeFakeConfig({ targetDir: repoDir });
    const bus = createMockMessageBus();
    const statusTool = new GitStatusTool(config, bus);
    const diffTool = new GitDiffTool(config, bus);
    const abortSignal = new AbortController().signal;

    const cleanRes = await statusTool.build({}).execute({ abortSignal });
    expect(cleanRes.error).toBeUndefined();

    await fs.writeFile(path.join(repoDir, 'a.txt'), 'hello\nworld\n', 'utf8');

    const dirtyRes = await statusTool.build({}).execute({ abortSignal });
    expect(dirtyRes.llmContent).toContain('a.txt');

    const diffRes = await diffTool.build({}).execute({ abortSignal });
    expect(diffRes.llmContent).toContain('+world');

    const statRes = await diffTool
      .build({ stat: true })
      .execute({ abortSignal });
    expect(statRes.llmContent).toContain('a.txt');
  });

  it('omits sensitive files such as .env from unfiltered, directory-scoped, and --stat git_diff', async () => {
    await fs.writeFile(path.join(repoDir, '.env'), 'API_KEY=initial\n', 'utf8');
    execFileSync('git', ['add', '.env'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'track env'], { cwd: repoDir });

    await fs.writeFile(
      path.join(repoDir, '.env'),
      'API_KEY=super-secret-value\n',
      'utf8',
    );
    await fs.writeFile(path.join(repoDir, 'a.txt'), 'hello\nvisible\n', 'utf8');

    const config = makeFakeConfig({ targetDir: repoDir });
    const bus = createMockMessageBus();
    const diffTool = new GitDiffTool(config, bus);
    const abortSignal = new AbortController().signal;

    const unfiltered = await diffTool.build({}).execute({ abortSignal });
    expect(unfiltered.llmContent).toContain('+visible');
    expect(unfiltered.llmContent).not.toContain('super-secret-value');
    expect(unfiltered.llmContent).toContain('1 sensitive file omitted');

    const dirScoped = await diffTool
      .build({ path: '.' })
      .execute({ abortSignal });
    expect(dirScoped.llmContent).toContain('+visible');
    expect(dirScoped.llmContent).not.toContain('super-secret-value');
    expect(dirScoped.llmContent).not.toContain('.env');
    expect(dirScoped.llmContent).toContain('1 sensitive file omitted');

    const statRes = await diffTool
      .build({ stat: true })
      .execute({ abortSignal });
    expect(statRes.llmContent).toContain('a.txt');
    expect(statRes.llmContent).not.toContain('.env');
    expect(statRes.llmContent).toContain('1 sensitive file omitted');
  });
});
