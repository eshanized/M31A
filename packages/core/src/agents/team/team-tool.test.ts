import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentDefinition } from '../types.js';
import {
  mapTeamAgentInputs,
  safeWorktreeName,
  TeamTool,
  TEAM_TOOL_NAME,
} from './team-tool.js';
import { createMockMessageBus } from '../../test-utils/mock-message-bus.js';
import { makeFakeConfig } from '../../test-utils/config.js';

describe('TeamTool', () => {
  let dir: string;
  let config: ReturnType<typeof makeFakeConfig>;
  let tool: TeamTool;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-tool-test-'));
    config = makeFakeConfig({});
    config.storage.getProjectTempDir = () => dir;
    config.getProjectRoot = () => dir;
    tool = new TeamTool(
      config,
      createMockMessageBus(),
      async (run) => `Executed ${run.agentId}: ${run.message}`,
    );
  });

  afterEach(() =>
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    }),
  );

  it('maps task text into the selected specialist input schema', () => {
    expect(
      mapTeamAgentInputs(
        {
          type: 'object',
          properties: { objective: { type: 'string' } },
          required: ['objective'],
        },
        'Investigate the parser',
      ),
    ).toEqual({ objective: 'Investigate the parser' });

    expect(
      mapTeamAgentInputs(
        {
          type: 'object',
          properties: {
            question: { type: 'string' },
            context: { type: 'string' },
          },
          required: ['question', 'context'],
        },
        'Explain the policy engine',
      ),
    ).toEqual({
      question: 'Explain the policy engine',
      context: 'Explain the policy engine',
    });

    expect(() =>
      mapTeamAgentInputs(
        {
          type: 'object',
          properties: { count: { type: 'number' } },
          required: ['count'],
        },
        'Do the task',
      ),
    ).toThrow(/required non-string input/);

    expect(
      mapTeamAgentInputs(
        {
          type: 'object',
          properties: { count: { type: 'number' } },
        },
        'Optional non-string schema',
      ),
    ).toEqual({ prompt: 'Optional non-string schema' });

    expect(
      mapTeamAgentInputs(
        {
          type: 'object',
          properties: {
            count: { type: 'number' },
            brief: { type: 'string' },
          },
        },
        'Pick first string property',
      ),
    ).toEqual({ brief: 'Pick first string property' });
  });

  it('produces distinct bounded worktree names for long or punctuated IDs', () => {
    const teamId = 'team_with_a_very_long_identifier_prefix_1234567890';
    const first = safeWorktreeName(teamId, 'specialist-alpha-worker-1');
    const second = safeWorktreeName(teamId, 'specialist-alpha-worker-2');
    expect(first.length).toBeLessThanOrEqual(60);
    expect(second.length).toBeLessThanOrEqual(60);
    expect(first).not.toBe(second);
  });

  it('exposes the canonical agent_team tool name', () => {
    expect(TeamTool.Name).toBe(TEAM_TOOL_NAME);
    expect(tool.name).toBe('agent_team');
  });

  it('requires agentId for spawn and task operations', () => {
    expect(() => tool.build({ action: 'spawn' })).toThrow(
      /agentId is required/,
    );
    expect(() =>
      tool.build({ action: 'task_claim', taskId: 'task_1' }),
    ).toThrow(/agentId is required/);
  });

  it('supports spawn, task board and mailbox flows end to end', async () => {
    const signal = new AbortController().signal;
    const spawn = await tool
      .build({
        action: 'spawn',
        agentId: 'researcher',
        description: 'research',
      })
      .execute({ abortSignal: signal });
    expect(spawn.error).toBeUndefined();

    const add = await tool
      .build({
        action: 'task_add',
        title: 'Investigate',
        taskDescription: 'Map the codebase',
        agentId: 'researcher',
      })
      .execute({ abortSignal: signal });
    const parsed = JSON.parse(String(add.llmContent)) as { id: string };

    const claim = await tool
      .build({
        action: 'task_claim',
        taskId: parsed.id,
        agentId: 'researcher',
      })
      .execute({ abortSignal: signal });
    expect(claim.error).toBeUndefined();
  });

  it('persists and reloads team state', async () => {
    const signal = new AbortController().signal;
    await tool
      .build({ action: 'spawn', agentId: 'writer' })
      .execute({ abortSignal: signal });
    const saved = await tool
      .build({ action: 'save' })
      .execute({ abortSignal: signal });
    expect(saved.llmContent).toContain('"saved": true');
    const loaded = await tool
      .build({ action: 'load' })
      .execute({ abortSignal: signal });
    expect(loaded.llmContent).toContain('"loaded": true');
  });

  it('supports run_start, run_await, and runs_list via runHandler', async () => {
    const config = makeFakeConfig({});
    config.storage.getProjectTempDir = () => dir;
    const customTool = new TeamTool(
      config,
      createMockMessageBus(),
      async (run) => `Executed ${run.agentId}: ${run.message}`,
    );
    const signal = new AbortController().signal;

    await customTool
      .build({ action: 'spawn', agentId: 'worker' })
      .execute({ abortSignal: signal });
    const started = await customTool
      .build({
        action: 'run_start',
        agentId: 'worker',
        body: 'audit module',
      })
      .execute({ abortSignal: signal });
    const run = JSON.parse(String(started.llmContent)) as { id: string };

    const awaited = await customTool
      .build({ action: 'run_await', runId: run.id })
      .execute({ abortSignal: signal });
    const settled = JSON.parse(String(awaited.llmContent)) as {
      status: string;
      result: string;
    };
    expect(settled.status).toBe('completed');
    expect(settled.result).toBe('Executed worker: audit module');
  });

  it('does not replay settled runs on load after async run completion', async () => {
    const config = makeFakeConfig({});
    config.storage.getProjectTempDir = () => dir;
    let runCount = 0;
    let finishRun!: () => void;
    const asyncTool = new TeamTool(config, createMockMessageBus(), async () => {
      runCount += 1;
      await new Promise<void>((resolve) => {
        finishRun = resolve;
      });
      return 'finished';
    });
    const signal = new AbortController().signal;

    await asyncTool
      .build({ action: 'spawn', agentId: 'worker' })
      .execute({ abortSignal: signal });
    const started = await asyncTool
      .build({ action: 'run_start', agentId: 'worker', body: 'task' })
      .execute({ abortSignal: signal });
    const run = JSON.parse(String(started.llmContent)) as { id: string };

    await expect(
      asyncTool.build({ action: 'load' }).execute({ abortSignal: signal }),
    ).rejects.toThrow(/still active/);

    finishRun();
    await asyncTool
      .build({ action: 'run_await', runId: run.id })
      .execute({ abortSignal: signal });

    const reloaded = await asyncTool
      .build({ action: 'load' })
      .execute({ abortSignal: signal });
    expect(JSON.parse(String(reloaded.llmContent))).toMatchObject({
      loaded: true,
      recoveredRuns: 0,
    });
    expect(runCount).toBe(1);
  });

  it('rejects persisted teammate workspacePath values outside project worktrees', async () => {
    const projectDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'team-tool-project-'),
    );
    const outsideDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'team-tool-outside-'),
    );
    try {
      const config = makeFakeConfig({ targetDir: projectDir });
      config.storage.getProjectTempDir = () => dir;
      const fakeLocalAgent = {
        kind: 'local',
        name: 'generalist',
        description: 'Generalist test agent',
        inputConfig: { inputSchema: {} },
        modelConfig: { model: 'inherit' },
        runConfig: { maxTimeMinutes: 1, maxTurns: 1 },
        promptConfig: { systemPrompt: 'test' },
      } as unknown as AgentDefinition;
      vi.spyOn(config, 'getAgentRegistry').mockReturnValue({
        getDefinition: () => fakeLocalAgent,
      } as unknown as ReturnType<typeof config.getAgentRegistry>);
      const teamTool = new TeamTool(config, createMockMessageBus());
      const signal = new AbortController().signal;

      await teamTool
        .build({ action: 'spawn', agentId: 'worker' })
        .execute({ abortSignal: signal });

      const stateFiles = fs
        .readdirSync(path.join(dir, 'teams'))
        .filter((file) => file.endsWith('.json'));
      const statePath = path.join(dir, 'teams', stateFiles[0]);
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8')) as {
        members: Array<{ id: string; workspacePath?: string }>;
      };
      const worker = raw.members.find((member) => member.id === 'worker');
      if (worker) {
        worker.workspacePath = outsideDir;
      }
      fs.writeFileSync(statePath, JSON.stringify(raw));

      const reloadedTool = new TeamTool(config, createMockMessageBus());
      await reloadedTool
        .build({ action: 'load', teamName: 'default' })
        .execute({ abortSignal: signal });
      const runResult = await reloadedTool
        .build({ action: 'run_start', agentId: 'worker', body: 'inspect' })
        .execute({ abortSignal: signal });
      const started = JSON.parse(String(runResult.llmContent)) as {
        id: string;
      };
      const awaited = await reloadedTool
        .build({ action: 'run_await', runId: started.id })
        .execute({ abortSignal: signal });
      expect(JSON.parse(String(awaited.llmContent))).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('outside project worktrees'),
      });
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects unsafe team names and keeps named teams isolated', async () => {
    const signal = new AbortController().signal;
    expect(() =>
      tool.build({
        action: 'spawn',
        agentId: 'attacker',
        teamName: '../../outside',
      }),
    ).toThrow(/teamName must be/);

    await tool
      .build({ action: 'spawn', agentId: 'alpha-worker', teamName: 'Alpha' })
      .execute({ abortSignal: signal });
    await tool
      .build({ action: 'spawn', agentId: 'beta-worker', teamName: 'Beta' })
      .execute({ abortSignal: signal });

    const alpha = JSON.parse(
      String(
        (
          await tool
            .build({ action: 'status', teamName: 'Alpha' })
            .execute({ abortSignal: signal })
        ).llmContent,
      ),
    ) as { members: Array<{ id: string }> };
    const beta = JSON.parse(
      String(
        (
          await tool
            .build({ action: 'status', teamName: 'Beta' })
            .execute({ abortSignal: signal })
        ).llmContent,
      ),
    ) as { members: Array<{ id: string }> };

    expect(alpha.members.map((member) => member.id)).toContain('alpha-worker');
    expect(alpha.members.map((member) => member.id)).not.toContain(
      'beta-worker',
    );
    expect(beta.members.map((member) => member.id)).toContain('beta-worker');
    expect(fs.readdirSync(path.join(dir, 'teams')).sort()).toEqual([
      'Alpha.json',
      'Beta.json',
    ]);
  });

  it('allows run_cancel to abort active work through the tool', async () => {
    const config = makeFakeConfig({});
    config.storage.getProjectTempDir = () => dir;
    const cancelTool = new TeamTool(
      config,
      createMockMessageBus(),
      async (_run, signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        }),
    );
    const signal = new AbortController().signal;

    await cancelTool
      .build({ action: 'spawn', agentId: 'worker' })
      .execute({ abortSignal: signal });
    const started = await cancelTool
      .build({ action: 'run_start', agentId: 'worker', body: 'work' })
      .execute({ abortSignal: signal });
    const run = JSON.parse(String(started.llmContent)) as { id: string };

    const requested = await cancelTool
      .build({
        action: 'run_cancel',
        runId: run.id,
        reason: 'stop requested',
      })
      .execute({ abortSignal: signal });
    expect(JSON.parse(String(requested.llmContent))).toMatchObject({
      status: 'running',
      error: 'stop requested',
    });

    const settled = await cancelTool
      .build({ action: 'run_await', runId: run.id })
      .execute({ abortSignal: signal });
    expect(JSON.parse(String(settled.llmContent))).toMatchObject({
      status: 'cancelled',
      error: 'stop requested',
    });
  });

  it('allows run_await without a runId to await all runs', async () => {
    const signal = new AbortController().signal;
    const result = await tool
      .build({ action: 'run_await' })
      .execute({ abortSignal: signal });

    expect(JSON.parse(String(result.llmContent))).toEqual([]);
  });
  it('rejects parallel tasks connected by a statically resolved Impact dependency', async () => {
    await fs.promises.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.promises.writeFile(
      path.join(dir, 'src', 'a.ts'),
      'export const a = 1;',
    );
    await fs.promises.writeFile(
      path.join(dir, 'src', 'b.ts'),
      "import { a } from './a.js'; export const b = a;",
    );
    const checkDependency = vi.fn(async () => ({
      relation: 'dependent' as const,
      visitedFiles: 2,
    }));
    config.getImpactService = () =>
      ({
        syncIndex: vi.fn(async () => ({})),
        checkDependency,
      }) as unknown as ReturnType<typeof config.getImpactService>;

    const signal = new AbortController().signal;
    await tool
      .build({ action: 'spawn', agentId: 'alice' })
      .execute({ abortSignal: signal });
    await tool
      .build({ action: 'spawn', agentId: 'bob' })
      .execute({ abortSignal: signal });

    const first = await tool
      .build({
        action: 'task_add',
        title: 'Change A',
        taskDescription: 'Modify the shared module',
        agentId: 'alice',
        ownedPaths: ['src/a.ts'],
      })
      .execute({ abortSignal: signal });
    expect(JSON.parse(String(first.llmContent)).semanticAnalysis.checked).toBe(
      false,
    );

    await expect(
      tool
        .build({
          action: 'task_add',
          title: 'Change B',
          taskDescription: 'Modify its dependent module',
          agentId: 'bob',
          ownedPaths: ['src/b.ts'],
        })
        .execute({ abortSignal: signal }),
    ).rejects.toThrow(/Static dependency conflict/);
    expect(checkDependency).toHaveBeenCalled();
  });

  it('does not treat a bounded no-path Impact result as proof of independence', async () => {
    await fs.promises.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.promises.writeFile(
      path.join(dir, 'src', 'a.ts'),
      'export const a = 1;',
    );
    await fs.promises.writeFile(
      path.join(dir, 'src', 'b.ts'),
      'export const b = 2;',
    );
    const checkDependency = vi.fn(async () => ({
      relation: 'unknown' as const,
      visitedFiles: 2,
      reason: 'Static dependency closure was incomplete.',
    }));
    config.getImpactService = () =>
      ({
        syncIndex: vi.fn(async () => ({})),
        checkDependency,
      }) as unknown as ReturnType<typeof config.getImpactService>;

    const signal = new AbortController().signal;
    await tool
      .build({ action: 'spawn', agentId: 'alice' })
      .execute({ abortSignal: signal });
    await tool
      .build({ action: 'spawn', agentId: 'bob' })
      .execute({ abortSignal: signal });
    await tool
      .build({
        action: 'task_add',
        title: 'Own A',
        taskDescription: 'Work on A',
        agentId: 'alice',
        ownedPaths: ['src/a.ts'],
      })
      .execute({ abortSignal: signal });

    await expect(
      tool
        .build({
          action: 'task_add',
          title: 'Own B',
          taskDescription: 'Work on B',
          agentId: 'bob',
          ownedPaths: ['src/b.ts'],
        })
        .execute({ abortSignal: signal }),
    ).rejects.toThrow(/Cannot verify parallel task independence/);

    const second = await tool
      .build({
        action: 'task_add',
        title: 'Own B',
        taskDescription: 'Work on B',
        agentId: 'bob',
        ownedPaths: ['src/b.ts'],
        allowUnverifiedParallel: true,
      })
      .execute({ abortSignal: signal });
    const result = JSON.parse(String(second.llmContent)) as {
      semanticAnalysis: { checked: boolean; unresolvedPairs: number };
    };

    expect(result.semanticAnalysis).toMatchObject({
      checked: true,
      unresolvedPairs: 1,
    });
    expect(checkDependency).toHaveBeenCalledTimes(4);
  });

  it('allows parallel task assignment when Impact proves the source closures independent', async () => {
    await fs.promises.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.promises.writeFile(
      path.join(dir, 'src', 'a.ts'),
      'export const a = 1;',
    );
    await fs.promises.writeFile(
      path.join(dir, 'src', 'b.ts'),
      'export const b = 2;',
    );
    const checkDependency = vi.fn(async () => ({
      relation: 'independent' as const,
      visitedFiles: 1,
    }));
    config.getImpactService = () =>
      ({
        syncIndex: vi.fn(async () => ({})),
        checkDependency,
      }) as unknown as ReturnType<typeof config.getImpactService>;
    const signal = new AbortController().signal;
    await tool
      .build({ action: 'spawn', agentId: 'alice' })
      .execute({ abortSignal: signal });
    await tool
      .build({ action: 'spawn', agentId: 'bob' })
      .execute({ abortSignal: signal });
    await tool
      .build({
        action: 'task_add',
        title: 'Own A',
        taskDescription: 'Work on A',
        agentId: 'alice',
        ownedPaths: ['src/a.ts'],
      })
      .execute({ abortSignal: signal });
    const second = await tool
      .build({
        action: 'task_add',
        title: 'Own B',
        taskDescription: 'Work on B',
        agentId: 'bob',
        ownedPaths: ['src/b.ts'],
      })
      .execute({ abortSignal: signal });
    expect(
      JSON.parse(String(second.llmContent)).semanticAnalysis,
    ).toMatchObject({ checked: true, unresolvedPairs: 0, truncated: false });
    expect(checkDependency).toHaveBeenCalledTimes(2);
  });

  it('allows dependent tasks via dependsOn, checks semantic conflicts on task_claim, and serializes concurrent task mutations', async () => {
    await fs.promises.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.promises.writeFile(
      path.join(dir, 'src', 'a.ts'),
      'export const a = 1;',
    );
    await fs.promises.writeFile(
      path.join(dir, 'src', 'b.ts'),
      "import { a } from './a.js'; export const b = a;",
    );
    await fs.promises.writeFile(
      path.join(dir, 'src', 'c.ts'),
      "import { a } from './a.js'; export const c = a;",
    );
    let releaseDelay: (() => void) | undefined;
    const checkDependency = vi.fn(async (query: { source: string }) => {
      if (query.source.endsWith('b.ts') && !releaseDelay) {
        await new Promise<void>((resolve) => {
          releaseDelay = resolve;
        });
      }
      return { relation: 'dependent' as const, visitedFiles: 2 };
    });
    config.getImpactService = () =>
      ({
        syncIndex: vi.fn(async () => ({})),
        checkDependency,
      }) as unknown as ReturnType<typeof config.getImpactService>;

    const signal = new AbortController().signal;
    await tool
      .build({ action: 'spawn', agentId: 'alice' })
      .execute({ abortSignal: signal });
    await tool
      .build({ action: 'spawn', agentId: 'bob' })
      .execute({ abortSignal: signal });
    await tool
      .build({ action: 'spawn', agentId: 'carol' })
      .execute({ abortSignal: signal });

    const first = JSON.parse(
      String(
        (
          await tool
            .build({
              action: 'task_add',
              title: 'Change A',
              taskDescription: 'Modify A',
              agentId: 'alice',
              ownedPaths: ['src/a.ts'],
            })
            .execute({ abortSignal: signal })
        ).llmContent,
      ),
    ) as { id: string };

    // Adding a dependent task with dependsOn succeeds and starts pending.
    const dependent = JSON.parse(
      String(
        (
          await tool
            .build({
              action: 'task_add',
              title: 'Dependent B',
              taskDescription: 'Wait for A',
              agentId: 'bob',
              dependsOn: [first.id],
              ownedPaths: ['src/b.ts'],
            })
            .execute({ abortSignal: signal })
        ).llmContent,
      ),
    ) as { id: string; status: string; semanticAnalysis: { checked: boolean } };
    expect(dependent.status).toBe('pending');
    expect(dependent.semanticAnalysis.checked).toBe(false);

    // Unassigned tasks pass task_add as pending, then get checked on task_claim.
    const unassignedC = JSON.parse(
      String(
        (
          await tool
            .build({
              action: 'task_add',
              title: 'Unassigned C',
              taskDescription: 'Modify C',
              ownedPaths: ['src/c.ts'],
            })
            .execute({ abortSignal: signal })
        ).llmContent,
      ),
    ) as { id: string; status: string };
    expect(unassignedC.status).toBe('pending');

    await expect(
      tool
        .build({
          action: 'task_claim',
          taskId: unassignedC.id,
          agentId: 'carol',
        })
        .execute({ abortSignal: signal }),
    ).rejects.toThrow(/Static dependency conflict/);

    // Invalid claim (still blocked by first.id) preserves TeamService error without Impact call.
    await expect(
      tool
        .build({
          action: 'task_claim',
          taskId: dependent.id,
          agentId: 'bob',
        })
        .execute({ abortSignal: signal }),
    ).rejects.toThrow(/is blocked by/);

    // Complete A, claim C for carol, and verify concurrent claim + add serialize cleanly.
    await tool
      .build({
        action: 'task_complete',
        taskId: first.id,
        agentId: 'alice',
        summary: 'done',
      })
      .execute({ abortSignal: signal });

    // Claim C first so C becomes active; then claim B concurrently with another mutation.
    const claimedC = await tool
      .build({
        action: 'task_claim',
        taskId: unassignedC.id,
        agentId: 'carol',
      })
      .execute({ abortSignal: signal });
    expect(
      JSON.parse(String(claimedC.llmContent)).semanticAnalysis.checked,
    ).toBe(false);

    const claimBPending = tool
      .build({
        action: 'task_claim',
        taskId: dependent.id,
        agentId: 'bob',
      })
      .execute({ abortSignal: signal });
    const concurrentAdd = tool
      .build({
        action: 'task_add',
        title: 'Task D',
        taskDescription: 'Parallel D',
        agentId: 'alice',
        ownedPaths: ['src/a.ts'],
      })
      .execute({ abortSignal: signal });

    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseDelay?.();
    await expect(claimBPending).rejects.toThrow(/Static dependency conflict/);
    await expect(concurrentAdd).rejects.toThrow(/Static dependency conflict/);
  });
});

describe('TeamTool task transitions', () => {
  it('exposes explicit task_block and task_unblock actions', async () => {
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'team-tool-transitions-'),
    );
    try {
      const config = makeFakeConfig({});
      config.storage.getProjectTempDir = () => dir;
      const tool = new TeamTool(
        config,
        createMockMessageBus(),
        async () => 'done',
      );
      const signal = new AbortController().signal;
      await tool
        .build({ action: 'spawn', agentId: 'worker' })
        .execute({ abortSignal: signal });
      const added = await tool
        .build({
          action: 'task_add',
          title: 'work',
          taskDescription: 'transition task',
          agentId: 'worker',
        })
        .execute({ abortSignal: signal });
      const task = JSON.parse(String(added.llmContent)) as { id: string };

      const blocked = await tool
        .build({
          action: 'task_block',
          agentId: 'worker',
          taskId: task.id,
          reason: 'waiting',
        })
        .execute({ abortSignal: signal });
      expect(blocked.error).toBeUndefined();

      await expect(
        tool
          .build({
            action: 'task_claim',
            agentId: 'worker',
            taskId: task.id,
          })
          .execute({ abortSignal: signal }),
      ).rejects.toThrow(/unblock it/);

      const unblocked = await tool
        .build({
          action: 'task_unblock',
          agentId: 'worker',
          taskId: task.id,
          reason: 'ready',
        })
        .execute({ abortSignal: signal });
      expect(unblocked.error).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
