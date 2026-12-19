/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 *
 * Regression tests for the #159 audit hardening:
 * task-scoped verification integrity, dependency lifecycle reconciliation,
 * non-relaxable verification/human-acceptance gates, verifier provenance,
 * milestone dependency integrity, bounded validation process termination,
 * and complete (never truncated) fingerprints.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../config/storage.js');
vi.unmock('../config/projectRegistry.js');
vi.unmock('../config/storageMigration.js');

import { Config } from '../config/config.js';
import {
  SpaceManageTool,
  SpaceValidateTool,
  type SpaceValidateParams,
} from '../tools/engineeringSpaceTools.js';
import type { EngineeringLifecycleService } from './service.js';

const SESSION_ID = 'session-issue159-1';

describe('#159 engineering hardening', () => {
  let tempRoot: string;
  let homeDir: string;
  let projectDir: string;
  let config: Config;
  let svc: EngineeringLifecycleService;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-issue159-'),
    );
    homeDir = path.join(tempRoot, 'home');
    projectDir = path.join(tempRoot, 'app-repo');
    await fs.promises.mkdir(homeDir, { recursive: true });
    await fs.promises.mkdir(path.join(projectDir, 'src'), {
      recursive: true,
    });
    await fs.promises.mkdir(path.join(projectDir, 'tests'), {
      recursive: true,
    });
    vi.stubEnv('M31A_HOME', homeDir);
    await fs.promises.writeFile(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ name: 'app-repo', version: '1.0.0' }, null, 2),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'src', 'math.ts'),
      'export function add(a: number, b: number) { return a + b; }\n',
      'utf8',
    );

    config = new Config({
      sessionId: SESSION_ID,
      targetDir: projectDir,
      cwd: projectDir,
      debugMode: false,
      model: 'meta/llama-3.1-70b-instruct',
      interactive: false,
    });
    await config.initialize();
    svc = config.getEngineeringService();
    await svc.initializeProject({ depth: 'lightweight' });
  });

  afterEach(async () => {
    await config.dispose();
    vi.unstubAllEnvs();
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  async function makeWorkPackage(
    requiresHumanAcceptance = false,
    criteriaCount = 1,
  ) {
    const ms = await svc.delivery.createOrUpdateMilestone({
      title: 'MS',
      objective: 'O',
      rationale: 'R',
      requirementIds: ['PRD-001'],
      requiresHumanAcceptance,
    });
    const wp = await svc.delivery.createWorkPackage({
      title: 'WP',
      objective: 'O',
      scope: 'S',
      deliverables: ['src/math.ts'],
      milestoneId: ms.id,
      productRequirementIds: ['PRD-001'],
      ownedPaths: ['src/math.ts'],
      acceptanceCriteria: Array.from({ length: criteriaCount }, (_, i) => ({
        description: `Criterion ${i + 1}`,
        verificationMethod: 'unit',
      })),
    });
    return { ms, wp };
  }

  async function makeTaskInReview(
    workPackageId: string,
    title: string,
    assignee = 'exec-1',
  ) {
    const task = await svc.tasks.createTask({
      workPackageId,
      title,
      description: 'D',
      ownedPaths: ['src/math.ts'],
    });
    await svc.tasks.transitionTask(task.id, 'in_progress', { assignee });
    await svc.tasks.transitionTask(task.id, 'needs_review');
    return task;
  }

  async function passCheck(taskId: string, verifierId?: string) {
    return svc.validation.runCheck({
      checkName: 'issue159-check',
      command: process.execPath,
      args: ['-e', 'console.log("ok")'],
      method: 'unit_test',
      taskId,
      verifierId,
    });
  }

  it('F2: evidence for Task A cannot verify Task B or the whole Work Package', async () => {
    const { wp } = await makeWorkPackage(false, 2);
    const taskA = await makeTaskInReview(wp.id, 'A', 'exec-a');
    const taskB = await makeTaskInReview(wp.id, 'B', 'exec-b');

    await passCheck(taskA.id);

    const resB = await svc.validation.verifyTaskWithEvidence(
      taskB.id,
      'independent-verifier',
    );
    expect(resB.verified).toBe(false);
    expect((await svc.tasks.getTask(taskB.id))?.status).toBe('needs_review');
    let state = await svc.runtimeStore.load();
    expect(state.workPackages[wp.id]?.status).not.toBe('verified');
    expect(
      state.workPackages[wp.id]?.acceptanceCriteria.every(
        (c) => c.status === 'unverified',
      ),
    ).toBe(true);

    await passCheck(taskB.id);
    const resB2 = await svc.validation.verifyTaskWithEvidence(
      taskB.id,
      'independent-verifier',
    );
    expect(resB2.verified).toBe(true);
    // WP still not verified: Task A remains unverified.
    state = await svc.runtimeStore.load();
    expect(state.workPackages[wp.id]?.status).not.toBe('verified');

    const resA = await svc.validation.verifyTaskWithEvidence(
      taskA.id,
      'independent-verifier',
    );
    expect(resA.verified).toBe(true);
    state = await svc.runtimeStore.load();
    expect(state.workPackages[wp.id]?.status).toBe('verified');
    expect(
      state.workPackages[wp.id]?.acceptanceCriteria.every(
        (c) => c.status === 'verified',
      ),
    ).toBe(true);
  });

  it('F3: addDependency reconciles readiness and rejects active/terminal tasks', async () => {
    const { wp } = await makeWorkPackage();
    const unfinished = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Unfinished',
      description: 'D',
      ownedPaths: ['src/math.ts'],
    });
    const target = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Target',
      description: 'D',
      ownedPaths: ['src/math.ts'],
    });
    const downstream = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Downstream',
      description: 'D',
      dependsOnTaskIds: [target.id],
      ownedPaths: ['src/math.ts'],
    });
    expect(downstream.status).toBe('pending');

    // ready -> pending when acquiring an unfinished prerequisite.
    const demoted = await svc.tasks.addDependency(target.id, unfinished.id);
    expect(demoted.status).toBe('pending');
    expect((await svc.tasks.getTask(downstream.id))?.status).toBe('pending');

    // pending -> ready when all prerequisites (including the new one) are satisfied.
    const verifiedDep = await makeTaskInReview(wp.id, 'VerifiedDep', 'exec-v');
    await passCheck(verifiedDep.id);
    await svc.validation.verifyTaskWithEvidence(
      verifiedDep.id,
      'independent-verifier',
    );
    await svc.runtimeStore.update((d) => {
      const u = d.tasks[unfinished.id];
      if (u) u.status = 'verified';
    });
    const promoted = await svc.tasks.addDependency(target.id, verifiedDep.id);
    expect(promoted.status).toBe('ready');

    // Active tasks cannot acquire prerequisites.
    const other = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Other',
      description: 'D',
      ownedPaths: ['src/math.ts'],
    });
    await svc.tasks.transitionTask(target.id, 'in_progress', {
      assignee: 'exec-1',
    });
    await expect(svc.tasks.addDependency(target.id, other.id)).rejects.toThrow(
      /Cannot add a dependency/,
    );

    // Verified tasks cannot acquire prerequisites.
    await expect(
      svc.tasks.addDependency(verifiedDep.id, other.id),
    ).rejects.toThrow(/Cannot add a dependency/);
  });

  it('F4: direct verified transitions enforce freshness; tool cannot relax human acceptance', async () => {
    const { wp } = await makeWorkPackage(true);
    const task = await makeTaskInReview(wp.id, 'Guarded', 'exec-1');
    const rec = await passCheck(task.id);

    // Mutate fingerprinted input so the evidence goes stale.
    await fs.promises.appendFile(
      path.join(projectDir, 'src', 'math.ts'),
      '// stale mutation\n',
      'utf8',
    );
    await expect(
      svc.tasks.transitionTask(task.id, 'verified', {
        validationIds: [rec.id],
      }),
    ).rejects.toThrow(/stale/);

    const manageTool = new SpaceManageTool(config, config.getMessageBus());
    const staleInv = manageTool.build({
      action: 'transition_task',
      payload: { taskId: task.id, targetStatus: 'verified' },
    });
    const staleRes = await staleInv.execute({
      abortSignal: new AbortController().signal,
    });
    expect(staleRes.llmContent).toContain('"verified": false');
    expect((await svc.tasks.getTask(task.id))?.status).toBe('needs_review');

    // Fresh evidence verifies through the tool's authoritative path.
    await passCheck(task.id);
    const freshInv = manageTool.build({
      action: 'transition_task',
      payload: { taskId: task.id, targetStatus: 'verified' },
    });
    const freshRes = await freshInv.execute({
      abortSignal: new AbortController().signal,
    });
    expect(freshRes.llmContent).toContain('"verified": true');
    expect((await svc.tasks.getTask(task.id))?.status).toBe('verified');

    // Human acceptance cannot be relaxed by tool parameters. Use a fresh
    // milestone/WP so no stale evidence from the freshness scenario above
    // interferes with recording acceptance.
    const fresh = await makeWorkPackage(true);
    const task2 = await makeTaskInReview(
      fresh.wp.id,
      'AcceptanceGuard',
      'exec-2',
    );
    await passCheck(task2.id);
    const verifyRes = await svc.validation.verifyTaskWithEvidence(
      task2.id,
      'independent-verifier-2',
    );
    expect(verifyRes.verified).toBe(true);

    const completeInv = manageTool.build({
      action: 'transition_task',
      payload: {
        taskId: task2.id,
        targetStatus: 'completed',
        requireHumanAcceptance: false,
      },
    });
    await expect(
      completeInv.execute({ abortSignal: new AbortController().signal }),
    ).rejects.toThrow(/requires explicit human acceptance/);

    await expect(
      svc.tasks.transitionTask(task2.id, 'completed', {
        requireHumanAcceptance: false,
      }),
    ).rejects.toThrow(/requires explicit human acceptance/);

    await svc.acceptance.recordAcceptance({
      targetKind: 'task',
      targetId: task2.id,
      decision: 'accepted',
      reviewer: 'product-owner',
      rationale: 'Accepted',
    });
    const okInv = manageTool.build({
      action: 'transition_task',
      payload: { taskId: task2.id, targetStatus: 'completed' },
    });
    await okInv.execute({ abortSignal: new AbortController().signal });
    expect((await svc.tasks.getTask(task2.id))?.status).toBe('completed');
  });

  it('F5: executor-produced evidence cannot satisfy independent verification; tool verifier_id is ignored', async () => {
    const { wp } = await makeWorkPackage();
    const task = await makeTaskInReview(wp.id, 'Provenance', 'exec-1');

    // Executor runs a passing check, then tries verification under a
    // different claimed identity: provenance must reject the evidence.
    await passCheck(task.id, 'exec-1');
    const res = await svc.validation.verifyTaskWithEvidence(
      task.id,
      'someone-else',
    );
    expect(res.verified).toBe(false);
    expect(res.reason).toMatch(/executor/);
    await expect(
      svc.tasks.transitionTask(task.id, 'verified', {
        verifierId: 'someone-else',
      }),
    ).rejects.toThrow(/executor/);

    // The model-facing tool derives identity from trusted session context;
    // a forged verifier_id parameter has no effect.
    const valTool = new SpaceValidateTool(config, config.getMessageBus());
    const inv = valTool.build({
      action: 'run_check',
      check_name: 'forged-check',
      command: process.execPath,
      args: ['-e', 'console.log("ok")'],
      method: 'unit_test',
      task_id: task.id,
      verifier_id: 'forged-verifier',
    } as unknown as SpaceValidateParams);
    const toolRes = await inv.execute({
      abortSignal: new AbortController().signal,
    });
    const record = JSON.parse(String(toolRes.llmContent)) as {
      environment: { verifierId: string };
    };
    expect(record.environment.verifierId).toBe(SESSION_ID);
  });

  it('F6: milestone update cycles are rejected and completed milestones are reconciled', async () => {
    const msA = await svc.delivery.createOrUpdateMilestone({
      title: 'A',
      objective: 'O',
      rationale: 'R',
    });
    const msB = await svc.delivery.createOrUpdateMilestone({
      title: 'B',
      objective: 'O',
      rationale: 'R',
      dependsOnMilestoneIds: [msA.id],
    });
    await expect(
      svc.delivery.createOrUpdateMilestone({
        id: msA.id,
        title: 'A',
        objective: 'O',
        rationale: 'R',
        dependsOnMilestoneIds: [msB.id],
      }),
    ).rejects.toThrow(/Circular milestone dependency/);

    const msBase = await svc.delivery.createOrUpdateMilestone({
      title: 'Base',
      objective: 'O',
      rationale: 'R',
    });
    const msDone = await svc.delivery.createOrUpdateMilestone({
      title: 'Done',
      objective: 'O',
      rationale: 'R',
    });
    await svc.runtimeStore.update((d) => {
      const m = d.milestones[msDone.id];
      if (m) m.status = 'completed';
    });
    const updated = await svc.delivery.createOrUpdateMilestone({
      id: msDone.id,
      title: 'Done',
      objective: 'O',
      rationale: 'R',
      dependsOnMilestoneIds: [msBase.id],
    });
    expect(updated.status).not.toBe('completed');
    expect(updated.status).toBe('active');
  });

  it('F7: aborting validation terminates the process tree within a bounded time', async () => {
    const started = Date.now();
    const controller = new AbortController();
    const pending = svc.validation.runCheck({
      checkName: 'abort-check',
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 30000)'],
      method: 'system_test',
      timeoutMs: 60_000,
      abortSignal: controller.signal,
    });
    setTimeout(() => controller.abort(), 100);
    const aborted = await pending;
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(aborted.outcome).toBe('cancelled');

    // A child ignoring SIGTERM is escalated to SIGKILL, bounded.
    const started2 = Date.now();
    const stubborn = await svc.validation.runCheck({
      checkName: 'sigterm-ignoring-check',
      command: process.execPath,
      args: [
        '-e',
        "process.on('SIGTERM', () => {}); setTimeout(() => {}, 30000)",
      ],
      method: 'system_test',
      timeoutMs: 100,
    });
    expect(stubborn.outcome).toBe('inconclusive');
    expect(Date.now() - started2).toBeLessThan(10_000);

    // Descendants spawned by the validation command are killed too.
    const marker = path.join(projectDir, 'grandchild-marker.txt');
    const grandchildCode =
      "const { spawn } = require('node:child_process');" +
      "spawn(process.execPath, ['-e', \"setTimeout(() => { require('node:fs').writeFileSync(process.argv[1], 'alive'); }, 800);\", process.argv[1]], { stdio: 'ignore' });" +
      'setTimeout(() => {}, 30000);';
    await svc.validation.runCheck({
      checkName: 'descendant-check',
      command: process.execPath,
      args: ['-e', grandchildCode, marker],
      method: 'system_test',
      timeoutMs: 200,
    });
    await new Promise((r) => setTimeout(r, 1500));
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('F8: fingerprints cover more than 500 files and incomplete legacy fingerprints are stale', async () => {
    const lotDir = path.join(projectDir, 'src', 'lot');
    await fs.promises.mkdir(lotDir, { recursive: true });
    for (let i = 0; i < 505; i++) {
      await fs.promises.writeFile(
        path.join(lotDir, `f${String(i).padStart(3, '0')}.ts`),
        `export const v${i} = ${i};\n`,
        'utf8',
      );
    }

    const rec = await svc.validation.runCheck({
      checkName: 'big-fingerprint-check',
      command: process.execPath,
      args: ['-e', 'console.log("ok")'],
      method: 'unit_test',
      inputPaths: ['src/lot'],
    });
    expect(rec.fingerprint.truncated).toBe(false);
    expect(rec.fingerprint.inputFiles.length).toBeGreaterThan(500);
    expect((await svc.validation.checkValidationStaleness(rec)).stale).toBe(
      false,
    );

    // Legacy/incomplete fingerprints are never fresh, even with equal digest.
    const legacy = {
      ...rec,
      fingerprint: { ...rec.fingerprint, truncated: true },
    };
    expect((await svc.validation.checkValidationStaleness(legacy)).stale).toBe(
      true,
    );

    // Editing a file beyond the historical 500-file cap invalidates evidence.
    const lastFile = path.join(lotDir, 'f504.ts');
    await fs.promises.appendFile(
      lastFile,
      'export const changed = true;\n',
      'utf8',
    );
    const stale = await svc.validation.checkValidationStaleness(rec);
    expect(stale.stale).toBe(true);
    expect(stale.changedFiles).toContain('src/lot/f504.ts');
  });
});
