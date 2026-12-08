/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../config/storage.js');
vi.unmock('../config/projectRegistry.js');
vi.unmock('../config/storageMigration.js');

import { Config } from '../config/config.js';
import { ApprovalMode } from '../policy/types.js';
import { TeamService } from '../agents/team/service.js';
import { TaskStatus } from '../services/trackerTypes.js';
import { ExitPlanModeTool } from '../tools/exit-plan-mode.js';
import {
  SpaceManageTool,
  SpaceQueryTool,
  SpaceValidateTool,
} from '../tools/engineeringSpaceTools.js';

describe('M31A Autonomous Engineering Lifecycle', () => {
  let tempRoot: string;
  let homeDir: string;
  let projectDir: string;
  let config: Config;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-lifecycle-'),
    );
    homeDir = path.join(tempRoot, 'home');
    projectDir = path.join(tempRoot, 'app-repo');
    await fs.promises.mkdir(homeDir, { recursive: true });
    await fs.promises.mkdir(path.join(projectDir, 'src'), { recursive: true });
    await fs.promises.mkdir(path.join(projectDir, 'tests'), {
      recursive: true,
    });
    vi.stubEnv('M31A_HOME', homeDir);

    await fs.promises.writeFile(
      path.join(projectDir, 'package.json'),
      JSON.stringify(
        {
          name: 'app-repo',
          version: '1.0.0',
          scripts: { test: 'vitest run' },
          dependencies: { zod: '^3.0.0' },
          devDependencies: { vitest: '^3.0.0', typescript: '^5.0.0' },
        },
        null,
        2,
      ),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'README.md'),
      '# App Repo\nA sample TypeScript project.\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'src', 'math.ts'),
      'export function add(a: number, b: number) { return a + b; }\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'src', 'independent.ts'),
      'export function greet(name: string) { return `hi ${name}`; }\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'src', 'consumer.ts'),
      "import { add } from './math.js';\nexport const sum = add(1, 2);\n",
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'tests', 'math.test.ts'),
      "import { add } from '../src/math.js';\nconsole.log(add(1, 2));\n",
      'utf8',
    );

    config = new Config({
      sessionId: 'session-lifecycle-1',
      targetDir: projectDir,
      cwd: projectDir,
      debugMode: false,
      model: 'meta/llama-3.1-70b-instruct',
      interactive: false,
    });
    await config.initialize();
  });

  afterEach(async () => {
    await config.dispose();
    vi.unstubAllEnvs();
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  it('performs proportional discovery, baseline specs, research, ADRs, supersession, and consistency checks', async () => {
    const svc = config.getEngineeringService();
    const initRes = await svc.initializeProject({
      depth: 'standard',
      productGoal: 'Provide reliable arithmetic utilities',
    });

    expect(initRes.discovery.languages).toContain('TypeScript');
    expect(initRes.createdDocs).toContain('product/CHARTER.md');
    expect(initRes.createdDocs).toContain('product/PRD.md');
    expect(initRes.createdDocs).toContain('technology/TRD.md');
    expect(initRes.createdDocs).toContain('technology/ARCHITECTURE.md');
    expect(initRes.createdDocs).toContain('technology/SYSTEM_DESIGN.md');

    // Research record requires traceable evidence
    await expect(
      svc.research.recordResearch({
        title: 'Unfounded Claim',
        objective: 'Check nothing',
        scope: 'none',
      }),
    ).rejects.toThrow(/evidence/i);

    const res = await svc.research.recordResearch({
      title: 'Math module coupling',
      objective: 'Verify math.ts callers',
      scope: 'src/',
      filesInspected: ['src/math.ts', 'src/consumer.ts'],
      findings: ['consumer.ts imports add from math.ts'],
      confidence: 'high',
      relatedRequirementIds: ['PRD-001'],
    });
    expect(res.id).toBe('RES-0001');
    expect(fs.existsSync(path.join(svc.paths.spaceDir, res.documentPath))).toBe(
      true,
    );

    // ADRs: create, approve, forbid silent rewrite, supersede
    const adr1 = await svc.governance.createDecision({
      title: 'Use pure TypeScript functions',
      context: 'Math module is small',
      problem: 'Need simple API',
      alternatives: ['Class wrapper', 'Pure functions'],
      decision: 'Export pure functions',
      rationale: 'Tree-shakeable and testable',
      relatedRequirementIds: ['TRD-001'],
    });
    await svc.governance.approveDecision(adr1.id, 'architect@m31a');
    await expect(
      svc.governance.approveDecision(adr1.id, 'other'),
    ).rejects.toThrow(/already accepted/i);

    const superseded = await svc.governance.supersedeDecision(
      adr1.id,
      {
        title: 'Add overflow validation helper',
        context: 'Safe math bounds',
        problem: 'Prevent NaN propagation',
        alternatives: ['Ignore', 'Throw on NaN'],
        decision: 'Validate finite numbers',
        rationale: 'Safer behavior',
      },
      'architect@m31a',
    );
    expect(superseded.superseded.status).toBe('superseded');
    expect(superseded.superseded.supersededById).toBe(
      superseded.replacement.id,
    );

    // Consistency checks detect missing TRD -> Acceptance Criterion mapping
    const findings = await svc.specifications.runConsistencyChecks();
    expect(findings.some((f) => f.id.startsWith('CONS-TRD-'))).toBe(true);
  });

  it('enforces bounded independent plan review (max 3 attempts) and integrates with ExitPlanModeTool', async () => {
    const svc = config.getEngineeringService();
    await svc.initializeProject({ depth: 'lightweight' });

    config.setApprovalMode(ApprovalMode.PLAN);
    const plansDir = config.storage.getPlansDir();
    await fs.promises.mkdir(plansDir, { recursive: true });
    const planPath = path.join(plansDir, 'feature-plan.md');

    // Attempt 1: Trivial non-empty markdown fails review
    await fs.promises.writeFile(planPath, 'Do the work.', 'utf8');
    const exitTool = new ExitPlanModeTool(config, config.getMessageBus());
    const inv1 = exitTool.build({ plan_filename: 'feature-plan.md' });
    const confirm1 = await inv1.shouldConfirmExecute(
      new AbortController().signal,
    );
    expect(confirm1).toBe(false);
    const res1 = await inv1.execute({
      abortSignal: new AbortController().signal,
    });
    expect(res1.returnDisplay).toBe('Error: Invalid plan');
    expect(res1.llmContent).toContain('Attempt 1/3');

    // Attempt 2: Still missing test strategy & requirement traceability
    await fs.promises.writeFile(
      planPath,
      '# Implementation Plan\nLine 1\nLine 2\nLine 3\n',
      'utf8',
    );
    const r2 = await svc.planReview.reviewPlan({ planPath });
    expect(r2.passed).toBe(false);
    expect(r2.halted).toBe(false);
    expect(r2.attempt.attemptNumber).toBe(2);

    // Attempt 3: Still failing -> halts automatic revision at maxAttempts=3
    await fs.promises.writeFile(
      planPath,
      '# Implementation Plan\nStep 1\nStep 2\nStep 3\n',
      'utf8',
    );
    const r3 = await svc.planReview.reviewPlan({ planPath });
    expect(r3.passed).toBe(false);
    expect(r3.halted).toBe(true);
    expect(r3.attempt.status).toBe('halted_max_attempts');

    // Complete plan with requirements & test strategy passes when maxAttempts allows or fresh plan
    const goodPlanPath = path.join(plansDir, 'complete-plan.md');
    await fs.promises.writeFile(
      goodPlanPath,
      [
        '# Complete Implementation Plan',
        '',
        '## Traceability',
        '- Addresses PRD-001 and TRD-001.',
        '',
        '## Verification & Testing',
        '- Run `vitest run` and verify edge cases.',
      ].join('\n'),
      'utf8',
    );
    const invGood = exitTool.build({ plan_filename: 'complete-plan.md' });
    await invGood.shouldConfirmExecute(new AbortController().signal);
    const exitRes = await invGood.execute({
      abortSignal: new AbortController().signal,
    });
    expect(exitRes.llmContent).toContain('Independent Plan Review');
    expect(config.getApprovedPlanPath()).toBe(goodPlanPath);
  });

  it('unifies canonical tasks with TrackerService, TeamService, Impact-aware batching, execution recovery, validation fingerprinting, and gap closure', async () => {
    const svc = config.getEngineeringService();
    await svc.initializeProject({ depth: 'standard' });

    const ms = await svc.delivery.createOrUpdateMilestone({
      title: 'Core Math Milestone',
      objective: 'Deliver and verify math module',
      rationale: 'Foundation milestone',
      requirementIds: ['PRD-001', 'TRD-001'],
      requiresHumanAcceptance: true,
    });

    const wp = await svc.delivery.createWorkPackage({
      title: 'Implement and verify math.ts',
      objective: 'Add and test math operations',
      scope: 'src/math.ts and tests/math.test.ts',
      deliverables: ['src/math.ts', 'tests/math.test.ts'],
      milestoneId: ms.id,
      productRequirementIds: ['PRD-001'],
      technicalRequirementIds: ['TRD-001'],
      ownedComponents: ['math'],
      ownedPaths: ['src/math.ts'],
      acceptanceCriteria: [
        {
          description: 'add(1, 2) outputs 3',
          verificationMethod: 'Run node validation script',
        },
      ],
    });

    const task1 = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Harden math.ts',
      description: 'Update math.ts',
      ownedComponents: ['math'],
      ownedPaths: ['src/math.ts'],
    });
    const taskIndependent = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Update independent.ts',
      description: 'Update independent.ts',
      ownedComponents: ['greeting'],
      ownedPaths: ['src/independent.ts'],
    });
    const taskDependent = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Update consumer.ts',
      description: 'Depends on math.ts via Impact graph',
      ownedComponents: ['consumer'],
      ownedPaths: ['src/consumer.ts'],
    });
    const taskBlocked = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Post-math follow-up',
      description: 'Explicit task dependency on task1',
      dependsOnTaskIds: [task1.id],
      ownedComponents: ['followup'],
      ownedPaths: ['tests/math.test.ts'],
    });

    expect(taskBlocked.status).toBe('pending');

    // Cycle prevention
    await expect(
      svc.tasks.addDependency(task1.id, taskBlocked.id),
    ).rejects.toThrow(/Circular task dependency/i);

    // Impact-aware batching: task1 + taskIndependent run in parallel; taskDependent is serialized due to import edge!
    const batchPlan = await svc.orchestrator.planExecutionBatch();
    const parallelIds = batchPlan.parallelBatch.map((t) => t.id);
    expect(parallelIds).toContain(task1.id);
    expect(parallelIds).toContain(taskIndependent.id);
    expect(parallelIds).not.toContain(taskDependent.id);
    expect(
      batchPlan.serializedTasks.some((s) => s.task.id === taskDependent.id),
    ).toBe(true);

    // TrackerService bridge: closing tracker moves canonical task to needs_review, never verified
    const tracker = config.getTrackerService();
    const mirrored = await svc.tasks.mirrorToTrackerService(task1.id, tracker);
    await tracker.updateTask(mirrored.id, { status: TaskStatus.IN_PROGRESS });
    await svc.tasks.syncFromTrackerService(tracker);
    expect((await svc.tasks.getTask(task1.id))?.status).toBe('in_progress');
    await tracker.updateTask(mirrored.id, { status: TaskStatus.CLOSED });
    await svc.tasks.syncFromTrackerService(tracker);
    expect((await svc.tasks.getTask(task1.id))?.status).toBe('needs_review');

    // Cannot bypass validation to mark task verified
    await expect(
      svc.tasks.transitionTask(task1.id, 'verified'),
    ).rejects.toThrow(/ValidationEvidenceRecord/i);

    // TeamService bridge: bind & complete team task -> moves canonical task to needs_review
    const team = new TeamService({ teamName: 'eng-team' });
    team.spawnTeammate({ id: 'worker-1' });
    const teamTask = await svc.tasks.bindToTeamTask(taskIndependent.id, team, {
      assignee: 'worker-1',
    });
    expect(teamTask.canonicalTaskId).toBe(taskIndependent.id);
    team.completeTask(teamTask.id, 'worker-1', 'Updated greeting');
    await svc.tasks.syncFromTeamService(team);
    expect((await svc.tasks.getTask(taskIndependent.id))?.status).toBe(
      'needs_review',
    );

    // Interrupted execution recovery
    await svc.tasks.transitionTask(taskDependent.id, 'in_progress', {
      assignee: 'exec-agent',
    });
    await svc.tasks.recordExecutionRun(taskDependent.id, {
      runId: 'run_interrupted',
      mode: 'single_agent',
      executorId: 'exec-agent',
      status: 'running',
      startedAt: new Date().toISOString(),
    });
    const rec = await svc.orchestrator.recoverInterruptedRuns();
    expect(rec.recoveredTaskIds).toContain(taskDependent.id);
    expect((await svc.tasks.getTask(taskDependent.id))?.status).toBe('ready');

    // Real command validation + secret redaction + skipped/unavailable distinction + stale fingerprinting
    const valPass = await svc.validation.runCheck({
      checkName: 'math-check',
      command: process.execPath,
      args: ['-e', 'console.log("nvapi-secretkey1234567890 ok")'],
      method: 'unit_test',
      taskId: task1.id,
      workPackageId: wp.id,
      inputPaths: ['src/math.ts', 'tests/math.test.ts'],
    });
    expect(valPass.outcome).toBe('passed');
    expect(valPass.exitCode).toBe(0);
    expect(valPass.outputExcerpt).not.toContain('nvapi-secretkey1234567890');
    expect(valPass.outputExcerpt).toContain('[REDACTED_NVAPI_KEY]');

    const valSkipped = await svc.validation.runCheck({
      checkName: 'skipped-check',
      command: 'echo noop',
      method: 'integration_test',
      skipReason: 'No integration DB in unit env',
    });
    expect(valSkipped.outcome).toBe('skipped');

    const valUnavail = await svc.validation.runCheck({
      checkName: 'missing-bin',
      command: 'm31a_nonexistent_binary_xyz',
      args: [],
      method: 'lint',
    });
    expect(valUnavail.outcome).toBe('unavailable');

    // Mutating a fingerprinted test file invalidates prior passing validation!
    await fs.promises.appendFile(
      path.join(projectDir, 'tests', 'math.test.ts'),
      '// modified test\n',
      'utf8',
    );
    const staleList = await svc.validation.listStaleValidations();
    expect(staleList.some((s) => s.validationId === valPass.id)).toBe(true);

    // Verify fails while validation is stale
    const staleVerify = await svc.validation.verifyTaskWithEvidence(
      task1.id,
      'verifier-agent',
    );
    expect(staleVerify.verified).toBe(false);
    expect(staleVerify.staleValidationIds).toContain(valPass.id);

    // Re-run fresh validation and verify with independent verifier (cannot equal executor)
    await svc.validation.runCheck({
      checkName: 'math-check-fresh',
      command: process.execPath,
      args: ['-e', 'console.log("fresh pass")'],
      method: 'unit_test',
      taskId: task1.id,
      workPackageId: wp.id,
      inputPaths: ['src/math.ts', 'tests/math.test.ts'],
    });
    const freshVerify = await svc.validation.verifyTaskWithEvidence(
      task1.id,
      'independent-verifier',
    );
    expect(freshVerify.verified).toBe(true);
    expect(freshVerify.taskStatus).toBe('verified');

    // Dependent task1 -> taskBlocked automatically became ready!
    expect((await svc.tasks.getTask(taskBlocked.id))?.status).toBe('ready');

    // Human acceptance rejection creates traceable gap-closure Work Package & preserves history
    const rej = await svc.acceptance.recordAcceptance({
      targetKind: 'work_package',
      targetId: wp.id,
      decision: 'changes_requested',
      reviewer: 'product-owner',
      rationale: 'Need negative number test coverage',
      unmetCriteria: ['Add negative number tests in tests/math.test.ts'],
    });
    expect(rej.gapClosureWorkPackages).toHaveLength(1);
    expect(rej.gapClosureWorkPackages[0].isGapClosure).toBe(true);
    expect(rej.gapClosureWorkPackages[0].parentAcceptanceId).toBe(
      rej.acceptance.id,
    );

    const history = await svc.acceptance.listAcceptanceHistory(wp.id);
    expect(history).toHaveLength(1);
    expect(history[0].decision).toBe('changes_requested');

    const msEval = await svc.validation.evaluateMilestoneCompletion(ms.id);
    expect(msEval.readyToComplete).toBe(false);
    expect(msEval.blockers.length).toBeGreaterThan(0);

    // Single-agent execution + failure + retry + Space tools
    const retryableTask = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Retryable single-agent task',
      description: 'Verify single-agent execution & retry',
      ownedPaths: ['tests/math.test.ts'],
    });

    const failedExec = await svc.orchestrator.executeSingleAgentTask(
      retryableTask.id,
      async () => ({ success: false, summary: 'Simulated transient error' }),
      { executorId: 'single-executor' },
    );
    expect(failedExec.task.status).toBe('failed');

    const retried = await svc.orchestrator.retryTask(retryableTask.id);
    expect(retried.status).toBe('ready');
    expect(retried.retryCount).toBe(1);

    const okExec = await svc.orchestrator.executeSingleAgentTask(
      retryableTask.id,
      async () => ({ success: true, summary: 'Single agent completed' }),
      { executorId: 'single-executor' },
    );
    expect(okExec.task.status).toBe('needs_review');

    // SpaceQueryTool, SpaceManageTool, SpaceValidateTool end-to-end
    const queryTool = new SpaceQueryTool(config, config.getMessageBus());
    const qInv = queryTool.build({ action: 'status' });
    const qRes = await qInv.execute({
      abortSignal: new AbortController().signal,
    });
    expect(qRes.returnDisplay).toContain('space_query (status)');

    const manageTool = new SpaceManageTool(config, config.getMessageBus());
    const mInv = manageTool.build({
      action: 'upsert_milestone',
      payload: {
        title: 'Tool Milestone',
        objective: 'Created via SpaceManageTool',
        rationale: 'Verify tool wiring',
      },
    });
    const mRes = await mInv.execute({
      abortSignal: new AbortController().signal,
    });
    expect(mRes.returnDisplay).toContain('space_manage (upsert_milestone)');

    const valTool = new SpaceValidateTool(config, config.getMessageBus());
    const vInv = valTool.build({
      action: 'run_check',
      check_name: 'tool-node-check',
      command: process.execPath,
      args: ['-e', 'console.log("ok")'],
      method: 'unit_test',
      task_id: retryableTask.id,
    });
    const vRes = await vInv.execute({
      abortSignal: new AbortController().signal,
    });
    expect(vRes.returnDisplay).toContain('space_validate (run_check)');
  });
});
