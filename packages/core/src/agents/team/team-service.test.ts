import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTeam, loadTeam, TeamService } from './service.js';
import type { TeamRunRecord } from './types.js';

describe('durable team: task dependencies', () => {
  it('refuses to claim a task until every dependency is completed', () => {
    const team = createTeam({ teamName: 'deps' });
    team.spawnTeammate({ id: 'alice' });
    team.spawnTeammate({ id: 'bob' });

    const design = team.addTask({
      title: 'design',
      description: 'Design the API',
      createdBy: 'lead',
      assignee: 'alice',
    });
    const implement = team.addTask({
      title: 'implement',
      description: 'Implement the API',
      createdBy: 'lead',
      dependsOn: [design.id],
    });

    const blocked = team.listTasks().find((task) => task.id === implement.id);
    expect(blocked?.blockedBy).toEqual([design.id]);
    expect(blocked?.isReady).toBe(false);
    expect(() => team.claimTask(implement.id, 'bob')).toThrow(
      `Task "${implement.id}" is blocked by "${design.id}"`,
    );

    team.completeTask(design.id, 'alice', 'API designed');
    const ready = team.listTasks().find((task) => task.id === implement.id);
    expect(ready?.blockedBy).toEqual([]);
    expect(ready?.isReady).toBe(true);

    const claimed = team.claimTask(implement.id, 'bob');
    expect(claimed.status).toBe('in_progress');
    expect(claimed.assignee).toBe('bob');
    expect(team.getTask(implement.id)?.summary).toBeUndefined();
  });

  it('treats missing dependencies as blockers and records mission log entries', () => {
    const team = createTeam({ teamName: 'missing-dep' });
    const orphan = team.addTask({
      title: 'orphan',
      description: 'Has a missing dependency',
      createdBy: 'lead',
      dependsOn: ['task_9999'],
    });

    expect(team.listTasks()[0]?.blockedBy).toEqual(['task_9999']);
    expect(() => team.claimTask(orphan.id, 'lead')).toThrow(
      'blocked by "task_9999"',
    );

    const completed = team.completeTask(orphan.id, 'lead', 'done anyway');
    expect(completed.status).toBe('completed');
    expect(completed.assignee).toBe('lead');
    expect(team.listMissionLog().map((entry) => entry.kind)).toEqual(['done']);
  });

  it('rejects overlapping active file ownership and releases paths on completion', () => {
    const team = createTeam({ teamName: 'file-ownership' });
    team.spawnTeammate({ id: 'alice' });
    team.spawnTeammate({ id: 'bob' });

    const first = team.addTask({
      title: 'implement module',
      description: 'Own the module tree',
      createdBy: 'lead',
      assignee: 'alice',
      ownedPaths: ['src/module'],
    });
    expect(first.ownedPaths).toEqual(['src/module']);

    expect(() =>
      team.addTask({
        title: 'edit child',
        description: 'Conflicting ownership',
        createdBy: 'lead',
        assignee: 'bob',
        ownedPaths: ['src/module/index.ts'],
      }),
    ).toThrow(/File ownership conflict/);

    expect(() =>
      team.addTask({
        title: 'escape workspace',
        description: 'Invalid ownership path',
        createdBy: 'lead',
        ownedPaths: ['../outside.ts'],
      }),
    ).toThrow(/escapes the workspace/);

    team.completeTask(first.id, 'alice', 'module complete');
    const followUp = team.addTask({
      title: 'edit child after completion',
      description: 'Ownership is released',
      createdBy: 'lead',
      assignee: 'bob',
      ownedPaths: ['src/module/index.ts'],
    });
    expect(followUp.status).toBe('in_progress');
  });

  it('rejects conflicting assignment and repeated completion', () => {
    const team = createTeam({ teamName: 'assignment' });
    team.spawnTeammate({ id: 'alice' });
    const task = team.addTask({
      title: 'work',
      description: 'Single owner',
      createdBy: 'lead',
      assignee: 'alice',
    });
    expect(() => team.claimTask(task.id, 'lead')).toThrow(
      'already assigned to "alice"',
    );
    expect(() => team.completeTask(task.id, 'lead', 'shipped')).toThrow(
      'assigned to "alice"',
    );
    team.completeTask(task.id, 'alice', 'shipped');
    expect(() => team.completeTask(task.id, 'alice', 'again')).toThrow(
      'already completed',
    );
  });

  it('checks ownership conflicts on claimTask and preserves ownership while blocked', () => {
    const team = createTeam({ teamName: 'claim-ownership' });
    team.spawnTeammate({ id: 'alice' });
    team.spawnTeammate({ id: 'bob' });

    const active = team.addTask({
      title: 'own tree',
      description: 'Active work on src/auth',
      createdBy: 'lead',
      assignee: 'alice',
      ownedPaths: ['src/auth'],
    });
    const pendingOverlap = team.addTask({
      title: 'overlapping unclaimed',
      description: 'Touches src/auth/login.ts',
      createdBy: 'lead',
      ownedPaths: ['src/auth/login.ts'],
    });

    expect(() => team.claimTask(pendingOverlap.id, 'bob')).toThrow(
      /File ownership conflict/,
    );

    team.blockTask(active.id, 'alice', 'waiting for review');
    expect(() => team.claimTask(pendingOverlap.id, 'bob')).toThrow(
      /File ownership conflict/,
    );

    team.completeTask(active.id, 'alice', 'done');
    const claimed = team.claimTask(pendingOverlap.id, 'bob');
    expect(claimed.status).toBe('in_progress');
  });

  it('rejects workspace root ownership paths and blocks starting runs on incomplete dependencies', () => {
    const team = createTeam({ teamName: 'deps-and-root' });
    team.spawnTeammate({ id: 'alice', agentName: '   ' });
    expect(team.getMember('alice')?.agentName).toBeUndefined();

    expect(() =>
      team.addTask({
        title: 'root owner',
        description: 'Invalid root path',
        createdBy: 'lead',
        ownedPaths: ['.'],
      }),
    ).toThrow(/cannot target the workspace root/);

    const prerequisite = team.addTask({
      title: 'prereq',
      description: 'Must finish first',
      createdBy: 'lead',
    });
    const downstream = team.addTask({
      title: 'downstream',
      description: 'Blocked by prereq',
      createdBy: 'lead',
      assignee: 'alice',
      dependsOn: [prerequisite.id],
    });
    expect(downstream.status).toBe('pending');
    expect(() =>
      team.startRun({
        agentId: 'alice',
        taskId: downstream.id,
        message: 'run early',
      }),
    ).toThrow();
  });
});

describe('durable team: mailbox', () => {
  it('delivers messages to the recipient and marks them read on request', () => {
    const team = createTeam({ teamName: 'mail' });
    team.spawnTeammate({ id: 'alice' });
    team.spawnTeammate({ id: 'bob' });

    const message = team.sendMessage('lead', 'alice', 'spec', 'Implement X');
    expect(team.readMailbox('bob')).toEqual([]);
    expect(
      team.readMailbox('alice', { markRead: false }).map((mail) => mail.id),
    ).toEqual([message.id]);
    expect(team.getSnapshot().unreadMessages).toBe(1);

    const read = team.readMailbox('alice');
    expect(read).toHaveLength(1);
    expect(read[0]?.readAt).toBeDefined();
    expect(team.readMailbox('alice')).toEqual([]);
    expect(team.readMailbox('alice', { unreadOnly: false })).toHaveLength(1);
  });

  it('limits reads to the most recent messages and broadcasts to teammates only', () => {
    const team = createTeam({ teamName: 'broadcast' });
    team.spawnTeammate({ id: 'alice' });
    team.spawnTeammate({ id: 'bob' });

    for (let index = 1; index <= 3; index++) {
      team.sendMessage('lead', 'alice', 'update', `body ${index}`);
    }
    const lastTwo = team.readMailbox('alice', {
      unreadOnly: false,
      limit: 2,
      markRead: false,
    });
    expect(lastTwo.map((mail) => mail.body)).toEqual(['body 2', 'body 3']);

    const delivered = team.broadcast('lead', 'go', 'start');
    expect(delivered.map((mail) => mail.to)).toEqual(['alice', 'bob']);
    expect(team.readMailbox('lead')).toEqual([]);
    expect(() => team.sendMessage('lead', 'ghost', 'x', 'y')).toThrow(
      'Unknown team member "ghost"',
    );
  });
});

describe('durable team: persistence', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-team-test-'),
    );
  });

  afterEach(async () => {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  it('round-trips tasks, mailbox and mission log byte-for-byte', async () => {
    const fixedNow = new Date('2026-01-02T03:04:05.000Z');
    // Kept pending for the whole persistence check so the run stays active.
    const gate = new Promise<string | void>(() => undefined);
    const team = createTeam({
      teamName: 'persist',
      teamId: 'team_fixed',
      now: () => fixedNow,
      runHandler: () => gate,
      statePath: path.join(tempDir, 'team.json'),
    });
    team.spawnTeammate({ id: 'alice' });
    const first = team.addTask({
      title: 'first',
      description: 'One',
      createdBy: 'lead',
      assignee: 'alice',
    });
    const second = team.addTask({
      title: 'second',
      description: 'Two',
      createdBy: 'lead',
      dependsOn: [first.id],
    });
    team.completeTask(first.id, 'alice', 'first done');
    team.claimTask(second.id, 'alice');
    team.sendMessage('lead', 'alice', 'subject', 'body', second.id);
    team.readMailbox('alice');
    const run = team.startRun({
      agentId: 'alice',
      message: 'work',
      taskId: second.id,
    });
    expect(team.getRun(run.id)?.status).toBe('running');

    const before = team.exportState();
    await team.save();
    const restored = await loadTeam(path.join(tempDir, 'team.json'));
    expect(restored.exportState()).toEqual(before);
    expect(restored.getSnapshot().taskCounts).toEqual({
      pending: 0,
      in_progress: 1,
      blocked: 0,
      completed: 1,
    });
    expect(restored.readMailbox('alice')).toEqual([]);

    const secondPath = path.join(tempDir, 'copy', 'team.json');
    await restored.save(secondPath);
    const originalBytes = await fs.promises.readFile(
      path.join(tempDir, 'team.json'),
      'utf8',
    );
    const copiedBytes = await fs.promises.readFile(secondPath, 'utf8');
    expect(copiedBytes).toBe(originalBytes);
    expect(originalBytes.endsWith('\n')).toBe(true);

    const files = await fs.promises.readdir(tempDir, { recursive: true });
    expect(files.filter((file) => file.endsWith('.tmp'))).toEqual([]);

    // Adding state after reload must not reuse IDs from the saved snapshot.
    const next = restored.addTask({
      title: 'third',
      description: 'Three',
      createdBy: 'lead',
    });
    expect(next.id).toBe('task_0003');
  });

  it('restores into an existing service through load()', async () => {
    const team = createTeam({ teamName: 'reload', teamId: 'team_reload' });
    const task = team.addTask({
      title: 'x',
      description: 'x',
      createdBy: 'lead',
    });
    const target = path.join(tempDir, 'existing.json');
    await team.save(target);

    const other = new TeamService({ teamName: 'other' });
    const loadedState = await other.load(target);
    expect(loadedState.teamId).toBe('team_reload');
    expect(other.getTeamId()).toBe('team_reload');
    expect(other.getTask(task.id)?.title).toBe('x');
  });

  it('canonicalizes persisted ownedPaths and rejects root paths during loadTeam', async () => {
    const validTeam = createTeam({
      teamName: 'canon',
      teamId: 'team_canon',
    });
    validTeam.addTask({
      title: 'owned',
      description: 'Canonicalize on load',
      createdBy: 'lead',
      ownedPaths: ['src/feature'],
    });
    const validPath = path.join(tempDir, 'canon.json');
    await validTeam.save(validPath);

    const rawState = JSON.parse(
      await fs.promises.readFile(validPath, 'utf8'),
    ) as { tasks: Array<{ ownedPaths?: string[] }> };
    rawState.tasks[0].ownedPaths = ['./src\\feature/'];
    await fs.promises.writeFile(validPath, JSON.stringify(rawState));

    const reloaded = await loadTeam(validPath);
    expect(reloaded.getTask('task_0001')?.ownedPaths).toEqual(['src/feature']);

    rawState.tasks[0].ownedPaths = ['.'];
    await fs.promises.writeFile(validPath, JSON.stringify(rawState));
    await expect(loadTeam(validPath)).rejects.toThrow(
      /cannot target the workspace root/,
    );
  });

  it('persists settled runs automatically and rejects load() while runs are active', async () => {
    const statePath = path.join(tempDir, 'live.json');
    let releaseGate!: () => void;
    let executions = 0;
    const team = createTeam({
      teamName: 'live',
      statePath,
      runHandler: async (run) => {
        executions += 1;
        await new Promise<void>((resolve) => {
          releaseGate = resolve;
        });
        return `done:${run.message}`;
      },
    });
    team.spawnTeammate({ id: 'alice' });
    const run = team.startRun({ agentId: 'alice', message: 'work' });
    await team.save();

    await expect(team.load()).rejects.toThrow(/still active/);
    expect(team.recoverActiveRuns()).toEqual([]);

    releaseGate();
    const settled = await team.awaitRun(run.id);
    expect(settled.status).toBe('completed');
    expect(executions).toBe(1);

    const restarted = await loadTeam(statePath, {
      runHandler: async () => {
        executions += 1;
        return 'unexpected';
      },
    });
    expect(restarted.recoverActiveRuns()).toEqual([]);
    expect(executions).toBe(1);
    expect(restarted.getRun(run.id)?.status).toBe('completed');
  });
});

describe('durable team: concurrency limit', () => {
  it('never runs more than maxConcurrentRuns runs at once', async () => {
    const gates: Array<() => void> = [];
    const started: string[] = [];
    let active = 0;
    let peak = 0;
    const team = createTeam({
      teamName: 'concurrency',
      maxConcurrentRuns: 2,
      runHandler: async (run) => {
        started.push(run.id);
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => {
          gates.push(() => resolve());
        });
        active -= 1;
        return `handled ${run.message}`;
      },
    });
    team.spawnTeammate({ id: 'alice' });
    team.spawnTeammate({ id: 'bob' });
    const runs: TeamRunRecord[] = [];
    for (let index = 0; index < 5; index++) {
      runs.push(
        team.startRun({
          agentId: index % 2 === 0 ? 'alice' : 'bob',
          message: `job ${index}`,
        }),
      );
    }

    expect(started).toHaveLength(2);
    expect(team.getSnapshot().activeRuns).toBe(2);
    expect(team.getSnapshot().queuedRuns).toBe(3);

    gates[0]?.();
    await team.awaitRun(runs[0].id);
    expect(started).toHaveLength(3);
    gates[1]?.();
    await team.awaitRun(runs[1].id);
    expect(started).toHaveLength(4);
    gates[2]?.();
    await team.awaitRun(runs[2].id);
    expect(started).toHaveLength(5);
    expect(team.getSnapshot().activeRuns).toBe(2);

    gates.slice(3).forEach((release) => release());
    await team.awaitAllRuns();

    expect(peak).toBe(2);
    expect(started).toHaveLength(5);
    expect(team.listRuns().every((run) => run.status === 'completed')).toBe(
      true,
    );
    expect(team.getRun(runs[0].id)?.result).toBe('handled job 0');
  });

  it('serializes concurrent runs for the same teammate', async () => {
    const gates = new Map<string, () => void>();
    const started: string[] = [];
    const team = createTeam({
      teamName: 'per-agent-serialization',
      maxConcurrentRuns: 2,
      runHandler: async (run) => {
        started.push(run.id);
        await new Promise<void>((resolve) => {
          gates.set(run.id, () => resolve());
        });
      },
    });
    team.spawnTeammate({ id: 'alice' });
    team.spawnTeammate({ id: 'bob' });

    const aliceFirst = team.startRun({
      agentId: 'alice',
      message: 'alice one',
    });
    const aliceSecond = team.startRun({
      agentId: 'alice',
      message: 'alice two',
    });
    const bobFirst = team.startRun({ agentId: 'bob', message: 'bob one' });

    expect(team.getRun(aliceFirst.id)?.status).toBe('running');
    expect(team.getRun(aliceSecond.id)?.status).toBe('queued');
    expect(team.getRun(bobFirst.id)?.status).toBe('running');
    expect(started).toEqual([aliceFirst.id, bobFirst.id]);

    gates.get(aliceFirst.id)?.();
    await team.awaitRun(aliceFirst.id);
    expect(team.getRun(aliceSecond.id)?.status).toBe('running');
    expect(started).toEqual([aliceFirst.id, bobFirst.id, aliceSecond.id]);

    gates.get(bobFirst.id)?.();
    gates.get(aliceSecond.id)?.();
    await team.awaitAllRuns();
    expect(team.listRuns().every((run) => run.status === 'completed')).toBe(
      true,
    );
  });

  it('releases the slot on failure and keeps dispatching the queue', async () => {
    const team = createTeam({
      teamName: 'failure',
      maxConcurrentRuns: 1,
      runHandler: async (run) => {
        if (run.message === 'bad') {
          throw new Error('boom');
        }
        return 'ok';
      },
    });
    team.spawnTeammate({ id: 'alice' });
    const bad = team.startRun({ agentId: 'alice', message: 'bad' });
    const good = team.startRun({ agentId: 'alice', message: 'good' });
    expect(team.getRun(bad.id)?.status).toBe('running');
    expect(team.getRun(good.id)?.status).toBe('queued');

    await team.awaitRun(bad.id);
    expect(team.getRun(bad.id)).toMatchObject({
      status: 'failed',
      error: 'boom',
    });

    await team.awaitRun(good.id);
    expect(team.getRun(good.id)?.status).toBe('completed');
    expect(team.getSnapshot().activeRuns).toBe(0);
  });

  it('cancelling a queued run frees its place without executing it', async () => {
    const executed: string[] = [];
    const gates: Array<() => void> = [];
    const team = createTeam({
      teamName: 'cancel',
      maxConcurrentRuns: 1,
      runHandler: async (run) => {
        executed.push(run.id);
        await new Promise<void>((resolve) => {
          gates.push(() => resolve());
        });
      },
    });
    const first = team.startRun({ agentId: 'lead', message: 'first' });
    const second = team.startRun({ agentId: 'lead', message: 'second' });
    team.cancelRun(second.id, 'no longer needed');

    gates[0]?.();
    await team.awaitRun(first.id);
    expect(executed).toEqual([first.id]);
    expect(team.getRun(second.id)).toMatchObject({
      status: 'cancelled',
      error: 'no longer needed',
    });
  });
});

describe('durable team: cancellation and shutdown', () => {
  it('aborts active work and waits until the handler has actually stopped', async () => {
    let signalSeen = false;
    const team = createTeam({
      teamName: 'active-cancel',
      runHandler: async (_run, signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              signalSeen = true;
              resolve();
            },
            { once: true },
          );
        });
        return 'late result must be discarded';
      },
    });
    team.spawnTeammate({ id: 'alice' });
    const run = team.startRun({ agentId: 'alice', message: 'work' });

    const cancellation = team.cancelRun(run.id, 'superseded');
    expect(signalSeen).toBe(true);
    expect(cancellation.status).toBe('running');

    const settled = await team.awaitRun(run.id);
    expect(settled).toMatchObject({
      status: 'cancelled',
      error: 'superseded',
    });
    expect(settled.result).toBeUndefined();
    expect(team.getSnapshot().activeRuns).toBe(0);
  });

  it('cancels queued teammate work on shutdown and rejects new runs', async () => {
    let releaseFirst!: () => void;
    const started: string[] = [];
    const team = createTeam({
      teamName: 'shutdown-queued',
      maxConcurrentRuns: 1,
      runHandler: async (run) => {
        started.push(run.id);
        if (run.message === 'first') {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
    });
    team.spawnTeammate({ id: 'alice' });
    team.spawnTeammate({ id: 'bob' });
    const first = team.startRun({ agentId: 'alice', message: 'first' });
    const queued = team.startRun({ agentId: 'bob', message: 'queued' });

    expect(team.getRun(queued.id)?.status).toBe('queued');
    team.shutdownTeammate('bob', 'not needed');
    expect(team.getMember('bob')?.status).toBe('stopped');
    expect(team.getRun(queued.id)).toMatchObject({ status: 'cancelled' });
    expect(() =>
      team.startRun({ agentId: 'bob', message: 'must not run' }),
    ).toThrow(/stopped teammate/);

    releaseFirst();
    await team.awaitRun(first.id);
    expect(started).toEqual([first.id]);
    expect(team.getRun(queued.id)?.status).toBe('cancelled');
  });
});
