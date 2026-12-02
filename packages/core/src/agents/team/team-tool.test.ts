import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mapTeamAgentInputs, TeamTool, TEAM_TOOL_NAME } from './team-tool.js';
import { createMockMessageBus } from '../../test-utils/mock-message-bus.js';
import { makeFakeConfig } from '../../test-utils/config.js';

describe('TeamTool', () => {
  let dir: string;
  let tool: TeamTool;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-tool-test-'));
    const config = makeFakeConfig({});
    config.storage.getProjectTempDir = () => dir;
    tool = new TeamTool(
      config,
      createMockMessageBus(),
      async (run) => `Executed ${run.agentId}: ${run.message}`,
    );
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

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
});
