/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../config/storage.js');
vi.unmock('../config/projectRegistry.js');
vi.unmock('../config/storageMigration.js');

import { Config } from '../config/config.js';
import { Storage } from '../config/storage.js';
import { TeamService } from '../agents/team/service.js';
import type { ImpactService } from '../impact/service.js';
import { SpaceQueryTool } from '../tools/engineeringSpaceTools.js';
import {
  EngineeringLifecycleService,
  inspectGitignoreForSpace,
  normalizeSpaceRelativePath,
} from './index.js';
import * as semanticConflicts from '../agents/team/semanticConflicts.js';

describe('Engineering Workspace Edge & Branch 100% Coverage', () => {
  let tempRoot: string;
  let homeDir: string;
  let projectDir: string;
  let config: Config;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-eng-edges-'),
    );
    homeDir = path.join(tempRoot, 'home');
    projectDir = path.join(tempRoot, 'repo');
    await fs.promises.mkdir(homeDir, { recursive: true });
    await fs.promises.mkdir(path.join(projectDir, 'src'), { recursive: true });
    await fs.promises.mkdir(path.join(projectDir, 'packages', 'ignored-file'), {
      recursive: true,
    });
    await fs.promises.rm(path.join(projectDir, 'packages', 'ignored-file'), {
      recursive: true,
    });
    await fs.promises.writeFile(
      path.join(projectDir, 'packages', 'not-a-dir.txt'),
      'x',
      'utf8',
    );
    await fs.promises.mkdir(path.join(projectDir, 'packages', 'no-pkg'), {
      recursive: true,
    });
    await fs.promises.writeFile(
      path.join(projectDir, 'package.json'),
      JSON.stringify({
        name: 'edge-repo',
        dependencies: { ink: '^6.0.0', '@modelcontextprotocol/sdk': '^1.0.0' },
        devDependencies: { zod: '^3.0.0' },
      }),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'src', 'a.ts'),
      'export const a = 1;\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(projectDir, 'src', 'b.ts'),
      'export const b = 2;\n',
      'utf8',
    );

    vi.stubEnv('M31A_HOME', homeDir);
    config = new Config({
      sessionId: 'edge-sess',
      targetDir: projectDir,
      cwd: projectDir,
      debugMode: false,
      model: 'meta/llama-3.1-70b-instruct',
      interactive: false,
    });
    await config.initialize();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await config.dispose();
    vi.unstubAllEnvs();
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  it('covers discovery.ts, specifications.ts, research.ts, governance.ts, paths.ts, workspace.ts, and service.ts remaining branches', async () => {
    // paths.ts: node_modules blocked segment + gitignore with !/.m31a/ & .m31a/* without !.m31a/.space/
    expect(() => normalizeSpaceRelativePath('node_modules/a.md')).toThrow(
      /Blocked path segment/,
    );
    const giDir = path.join(tempRoot, 'gi-partial');
    await fs.promises.mkdir(giDir, { recursive: true });
    await fs.promises.writeFile(
      path.join(giDir, '.gitignore'),
      '!/.m31a/\n.m31a/*\n',
      'utf8',
    );
    expect(inspectGitignoreForSpace(giDir).spaceDirIgnored).toBe(true);

    // discovery.ts: missing projectRoot, invalid JSON package.json, symlinks/git/unreadable dir in sample
    const missingStorage = new Storage(path.join(tempRoot, 'does-not-exist'));
    await missingStorage.initialize();
    const missingEng = new EngineeringLifecycleService({
      storage: missingStorage,
    });
    const missingDisc = await missingEng.discovery.discover('lightweight');
    expect(missingDisc.architectureSummary.topLevelDirs).toEqual([]);

    const badPkgDir = path.join(tempRoot, 'bad-pkg');
    await fs.promises.mkdir(path.join(badPkgDir, '.git'), { recursive: true });
    await fs.promises.symlink(
      path.join(projectDir, 'src', 'a.ts'),
      path.join(badPkgDir, 'sym.ts'),
    );
    await fs.promises.writeFile(
      path.join(badPkgDir, 'package.json'),
      '{bad json',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(badPkgDir, 'test_sample.py'),
      'def test_ok(): pass\n',
      'utf8',
    );
    const badPkgStorage = new Storage(badPkgDir);
    await badPkgStorage.initialize();
    const badPkgDisc = await new EngineeringLifecycleService({
      storage: badPkgStorage,
    }).discovery.discover('standard');
    expect(badPkgDisc.testSignals.testFileCountEstimate).toBe(1);

    // discovery with file cap maxFiles truncation via comprehensive / lightweight & Ink/MCP detection
    const svc = config.getEngineeringService();
    const initDefault = await svc.initializeProject();
    expect(initDefault.discovery.frameworks).toContain('Ink');
    expect(initDefault.discovery.applicableConditionalDocs).toContain(
      'API_CONTRACTS',
    );

    // SpaceQueryTool discover without depth
    const qTool = new SpaceQueryTool(config, config.getMessageBus());
    const qRes = await qTool
      .build({ action: 'discover' })
      .execute({ abortSignal: new AbortController().signal });
    expect(qRes.returnDisplay).toContain('discover');

    // Specifications with confirmedRequirements + includeConditionalDocs: false + missing files
    const customProj = path.join(tempRoot, 'custom-spec');
    await fs.promises.mkdir(customProj, { recursive: true });
    const customStorage = new Storage(customProj);
    await customStorage.initialize();
    const customSvc = new EngineeringLifecycleService({
      storage: customStorage,
    });
    await customSvc.initializeProject({
      depth: 'standard',
      productGoal: 'Confirmed goal',
      includeConditionalDocs: false,
      confirmedRequirements: [
        {
          id: 'PRD-CONF-1',
          kind: 'product',
          title: 'Confirmed P1',
          statement: 'User confirmed',
          classification: 'user_confirmed',
        },
        {
          id: 'TRD-CONF-1',
          kind: 'technical',
          title: 'Confirmed T1',
          statement: 'Tech confirmed',
          classification: 'user_confirmed',
          parentRequirementIds: ['PRD-CONF-1'],
        },
      ],
    });

    // specifications.ts: overwrite existing doc + runConsistencyChecks on TRD with AC + missing ARCHITECTURE.md
    await customSvc.specifications.upsertSpecification({
      relativePath: 'product/PRD.md',
      docId: 'DOC-PRD',
      title: 'PRD',
      type: 'PRD',
      category: 'product',
      body: '# PRD\n\nMentions PRD-CONF-1\n',
      allowOverwrite: true,
    });
    await fs.promises.rm(
      path.join(customSvc.paths.spaceDir, 'technology', 'ARCHITECTURE.md'),
    );
    await customSvc.runtimeStore.update((d) => {
      const trd = d.requirements['TRD-CONF-1'];
      if (trd) trd.acceptanceCriteriaIds = ['AC-1'];
    });
    const cleanChecks = await customSvc.specifications.runConsistencyChecks();
    expect(cleanChecks.some((c) => c.id.startsWith('CONS-TRD-'))).toBe(false);

    // Unstructured .md file inside .space/ handled in governance.detectStaleSpecifications + workspace forceUserAuthored
    await fs.promises.writeFile(
      path.join(svc.paths.spaceDir, 'product', 'RAW.md'),
      '# Raw user doc',
      'utf8',
    );
    expect(await svc.governance.detectStaleSpecifications()).toBeDefined();
    await svc.workspace.writeDocument(
      'product/RAW.md',
      {
        docId: 'DOC-RAW',
        title: 'Raw',
        type: 'CUSTOM',
        category: 'product',
        version: 1,
        status: 'draft',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        relatedDocs: [],
      },
      '# Structured now\n',
      { allowOverwrite: true, forceUserAuthored: true },
    );

    // Research: evidence-only & updating existing research record
    const r1 = await svc.research.recordResearch({
      title: 'Evidence only',
      objective: 'O',
      scope: 'S',
      evidence: [
        {
          source: 'external',
          kind: 'external',
          reference: 'RFC-1',
          summary: 'Summary',
        },
      ],
    });
    const r1Updated = await svc.research.recordResearch({
      id: r1.id,
      title: 'Evidence updated',
      objective: 'O2',
      scope: 'S2',
      evidence: [
        {
          source: 'external',
          kind: 'external',
          reference: 'RFC-2',
          summary: 'Summary 2',
        },
      ],
    });
    expect(r1Updated.createdAt).toBe(r1.createdAt);
  });

  it('covers delivery.ts, planReview.ts, taskLifecycle.ts, orchestrator.ts, validation.ts, and acceptance.ts remaining branches', async () => {
    // Initialize real git repo so validation.ts getGitState() executes git rev-parse HEAD & status
    execFileSync('git', ['init'], { cwd: projectDir });
    execFileSync('git', ['config', 'user.email', 'test@m31a.local'], {
      cwd: projectDir,
    });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: projectDir });
    execFileSync('git', ['add', '.'], { cwd: projectDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: projectDir });

    const svc = config.getEngineeringService();
    await svc.initializeProject({ depth: 'lightweight' });

    // Delivery: update existing milestone + create WP with explicit AC ID, decisions, research, constraints, completionConditions
    const ms1 = await svc.delivery.createOrUpdateMilestone({
      id: 'MS-EDGE',
      title: 'MS Edge',
      objective: 'O',
      rationale: 'R',
      requirementIds: ['PRD-001', 'TRD-001'],
      risks: ['R1'],
      requiresHumanAcceptance: true,
    });
    await svc.delivery.createOrUpdateMilestone({
      id: ms1.id,
      title: 'MS Edge Updated',
      objective: 'O2',
      rationale: 'R2',
      requirementIds: ['PRD-001', 'TRD-001'],
      risks: ['R1'],
      requiresHumanAcceptance: true,
    });
    const wp = await svc.delivery.createWorkPackage({
      id: 'WP-EDGE',
      title: 'WP Edge',
      objective: 'O',
      scope: 'S',
      deliverables: ['src/a.ts'],
      milestoneId: ms1.id,
      productRequirementIds: ['PRD-001'],
      technicalRequirementIds: ['TRD-001'],
      decisionIds: ['ADR-0001'],
      researchIds: ['RES-0001'],
      constraints: ['No external deps'],
      completionConditions: ['All verified'],
      ownedComponents: ['compA'],
      ownedPaths: ['src/a.ts'],
      acceptanceCriteria: [
        {
          id: 'CUSTOM-AC-1',
          description: 'Custom AC',
          requirementIds: ['PRD-001'],
          verificationMethod: 'unit_test',
        },
      ],
    });
    // Update same WP to hit existing WP branch
    await svc.delivery.createWorkPackage({
      id: wp.id,
      title: 'WP Edge v2',
      objective: 'O',
      scope: 'S',
      deliverables: ['src/a.ts'],
      milestoneId: ms1.id,
      productRequirementIds: ['PRD-001'],
      ownedComponents: ['compA'],
      ownedPaths: ['src/a.ts'],
      acceptanceCriteria: [
        {
          id: 'CUSTOM-AC-1',
          description: 'Custom AC',
          verificationMethod: 'unit_test',
        },
      ],
    });

    // PlanReview: sensitive domain without safeguards (PR-SEC-*) + ADR superseded without supersededById
    const adrNoRep = await svc.governance.createDecision({
      id: 'ADR-0099-NOREP',
      title: 'Sup without id',
      context: 'C',
      problem: 'P',
      alternatives: [],
      decision: 'D',
      rationale: 'R',
    });
    await svc.runtimeStore.update((d) => {
      d.decisions[adrNoRep.id].status = 'superseded';
    });
    const secPlan = path.join(projectDir, 'sec-plan.md');
    await fs.promises.writeFile(
      secPlan,
      `# Token Plan\n\nUses PRD-001 and ${adrNoRep.id} on src/a.ts.\n## Testing\n- vitest run\n`,
      'utf8',
    );
    const secRev = await svc.planReview.reviewPlan({ planPath: secPlan });
    expect(secRev.attempt.findings.some((f) => f.category === 'security')).toBe(
      true,
    );

    // TaskLifecycle: diamond DAG visited check + TeamService in_progress/completed from ready/unknown canonicalTaskId
    const tRoot = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Root',
      description: 'D',
      ownedComponents: ['c1'],
      ownedPaths: ['src/a.ts'],
    });
    const tLeft = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Left',
      description: 'D',
      dependsOnTaskIds: [tRoot.id],
      ownedComponents: ['c2'],
      ownedPaths: ['src/b.ts'],
    });
    const tRight = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Right',
      description: 'D',
      dependsOnTaskIds: [tRoot.id],
      ownedComponents: ['c3'],
      ownedPaths: ['src/b.ts'],
    });
    const tDiamond = await svc.tasks.createTask({
      workPackageId: wp.id,
      title: 'Diamond',
      description: 'D',
      dependsOnTaskIds: [tLeft.id, tRight.id],
      ownedComponents: ['c4'],
      ownedPaths: ['src/b.ts'],
    });
    expect(tDiamond.status).toBe('pending');

    const team = new TeamService({ teamName: 'edge-team' });
    team.spawnTeammate({ id: 'w1' });
    team.spawnTeammate({ id: 'w2' });
    team.addTask({
      title: 'No canonical',
      description: 'D',
      createdBy: 'lead',
    });
    team.addTask({
      title: 'Unknown canonical',
      description: 'D',
      createdBy: 'lead',
      canonicalTaskId: 'TASK-UNKNOWN',
    });
    const btRoot = await svc.tasks.bindToTeamTask(tRoot.id, team);
    await svc.tasks.bindToTeamTask(tLeft.id, team);
    team.claimTask(btRoot.id, 'w1');
    await svc.tasks.syncFromTeamService(team);
    expect((await svc.tasks.getTask(tRoot.id))?.status).toBe('in_progress');
    team.completeTask(btRoot.id, 'w1', 'done');
    // Force tRoot back to 'ready' via runtimeStore to test ready->in_progress->needs_review in syncFromTeamService
    await svc.runtimeStore.update((d) => {
      d.tasks[tRoot.id].status = 'ready';
    });
    await svc.tasks.syncFromTeamService(team);
    expect((await svc.tasks.getTask(tRoot.id))?.status).toBe('needs_review');

    // Validation: large stdout/stderr truncation, unavailable, inconclusive, skipped in verifyTaskWithEvidence, git dirty & clean
    const largeVal = await svc.validation.runCheck({
      checkName: 'large-out',
      command: process.execPath,
      args: [
        '-e',
        'console.log("x".repeat(20000)); console.error("y".repeat(20000));',
      ],
      method: 'unit_test',
      taskId: tRoot.id,
      workPackageId: wp.id,
      milestoneId: ms1.id,
      inputPaths: ['src'],
    });
    expect(largeVal.outcome).toBe('passed');
    expect(largeVal.outputExcerpt.length).toBeLessThanOrEqual(8000);

    // Unavailable check blocks verifyTaskWithEvidence
    await svc.validation.runCheck({
      checkName: 'unavail-check',
      command: 'nonexistent_m31a_bin_1234',
      args: [],
      method: 'lint',
      taskId: tRoot.id,
      workPackageId: wp.id,
    });
    const unavailVerify = await svc.validation.verifyTaskWithEvidence(
      tRoot.id,
      'verifier-x',
    );
    expect(unavailVerify.verified).toBe(false);

    // Milestone completion branches: unmet dep, empty MS, rejected WP, partially_completed, risks with failed check
    const msEmpty = await svc.delivery.createOrUpdateMilestone({
      title: 'Empty MS',
      objective: 'O',
      rationale: 'R',
      dependsOnMilestoneIds: [ms1.id],
    });
    const emptyEval = await svc.validation.evaluateMilestoneCompletion(
      msEmpty.id,
    );
    expect(emptyEval.status).toBe('blocked');
    expect(emptyEval.blockers.length).toBeGreaterThanOrEqual(2);

    // MS1 has failed/unavail check + risk + rejected WP
    await svc.acceptance.recordAcceptance({
      targetKind: 'work_package',
      targetId: wp.id,
      decision: 'rejected',
      reviewer: 'owner',
      rationale: 'Rejected WP',
      createGapClosure: false,
    });
    await svc.runtimeStore.update((d) => {
      d.tasks[tRoot.id].status = 'verified';
      d.tasks[tLeft.id].status = 'verified';
      d.tasks[tRight.id].status = 'verified';
      d.tasks[tDiamond.id].status = 'verified';
    });
    const ms1Eval = await svc.validation.evaluateMilestoneCompletion(ms1.id);
    expect(ms1Eval.blockers.some((b) => b.includes('rejected'))).toBe(true);
    expect(ms1Eval.blockers.some((b) => b.includes('Non-passing checks'))).toBe(
      true,
    );

    // Partially completed milestone (1 verified WP, 1 incomplete WP)
    const wp2 = await svc.delivery.createWorkPackage({
      title: 'WP2',
      objective: 'O',
      scope: 'S',
      deliverables: ['src/b.ts'],
      milestoneId: ms1.id,
      productRequirementIds: ['PRD-001'],
      ownedPaths: ['src/b.ts'],
      acceptanceCriteria: [{ description: 'OK', verificationMethod: 'unit' }],
    });
    await svc.tasks.createTask({
      workPackageId: wp2.id,
      title: 'Incomplete task',
      description: 'D',
      ownedPaths: ['src/b.ts'],
    });
    await svc.runtimeStore.update((d) => {
      d.workPackages[wp.id].status = 'verified';
    });
    const partialEval = await svc.validation.evaluateMilestoneCompletion(
      ms1.id,
    );
    expect(partialEval.status).toBe('partially_completed');

    // Acceptance: accepted on work_package + blocked by stale validation + rejected on milestone
    await svc.validation.runCheck({
      checkName: 'wp2-fresh',
      command: process.execPath,
      args: ['-e', 'console.log("ok")'],
      method: 'unit_test',
      workPackageId: wp2.id,
      inputPaths: ['src/b.ts'],
    });
    const wp2Accepted = await svc.acceptance.recordAcceptance({
      targetKind: 'work_package',
      targetId: wp2.id,
      decision: 'accepted',
      reviewer: 'owner',
      rationale: 'WP2 good',
    });
    expect(wp2Accepted.acceptance.decision).toBe('accepted');

    // Mutate src/b.ts to make wp2 validation stale, then attempt accepted -> throws
    await fs.promises.appendFile(
      path.join(projectDir, 'src', 'b.ts'),
      '\nexport const b2 = 3;\n',
      'utf8',
    );
    await expect(
      svc.acceptance.recordAcceptance({
        targetKind: 'work_package',
        targetId: wp2.id,
        decision: 'accepted',
        reviewer: 'owner',
        rationale: 'Should fail stale',
      }),
    ).rejects.toThrow(/stale/);

    await svc.acceptance.recordAcceptance({
      targetKind: 'milestone',
      targetId: ms1.id,
      decision: 'rejected',
      reviewer: 'owner',
      rationale: 'Milestone rejected',
      createGapClosure: false,
    });

    // Orchestrator remaining branches:
    // 1) ready task with unmet dep & blocked task in getReadyAndBlockedTasks
    // 2) planExecutionBatch with Impact sync error, peerWithoutPaths, overlapping ownedPaths, unresolvedPaths, truncated, indexedFiles===0, semantic conflict
    // 3) recoverInterruptedRuns with unmet dep -> blocked
    await svc.runtimeStore.update((d) => {
      d.tasks[tLeft.id].status = 'ready';
      d.tasks[tRoot.id].status = 'in_progress';
      d.tasks[tLeft.id].executionRuns.push({
        runId: 'run_stuck',
        mode: 'single_agent',
        executorId: 'exec',
        status: 'running',
        startedAt: new Date().toISOString(),
      });
      d.tasks[tLeft.id].status = 'in_progress';
    });
    const recBlocked = await svc.orchestrator.recoverInterruptedRuns();
    expect(recBlocked.recoveredTaskIds).toContain(tLeft.id);
    expect((await svc.tasks.getTask(tLeft.id))?.status).toBe('blocked');

    // Create fresh isolated service to test all orchestrator.planExecutionBatch branches cleanly
    const batchProj = path.join(tempRoot, 'batch-proj');
    await fs.promises.mkdir(path.join(batchProj, 'src'), { recursive: true });
    await fs.promises.writeFile(
      path.join(batchProj, 'src', 'x.ts'),
      'export const x = 1;\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(batchProj, 'src', 'y.ts'),
      'export const y = 2;\n',
      'utf8',
    );
    const batchStorage = new Storage(batchProj);
    await batchStorage.initialize();

    let syncCalls = 0;
    const mockImpact = {
      syncIndex: async () => {
        syncCalls++;
        if (syncCalls === 1) throw new Error('sync err');
      },
      explainDependency: async () => ({
        dependencyPaths: [],
        analysisCoverage: { indexedFiles: 0 },
      }),
    } as unknown as ImpactService;

    const batchSvc = new EngineeringLifecycleService({
      storage: batchStorage,
      impactService: mockImpact,
    });
    await batchSvc.initializeProject({ depth: 'lightweight' });
    const bMs = await batchSvc.delivery.createOrUpdateMilestone({
      title: 'B',
      objective: 'O',
      rationale: 'R',
    });
    const bWp = await batchSvc.delivery.createWorkPackage({
      title: 'BW',
      objective: 'O',
      scope: 'S',
      deliverables: [],
      milestoneId: bMs.id,
      acceptanceCriteria: [{ description: 'a', verificationMethod: 't' }],
    });

    // Active task with empty ownedPaths -> triggers peerWithoutPaths
    const tActiveNoPath = await batchSvc.tasks.createTask({
      workPackageId: bWp.id,
      title: 'Active no path',
      description: 'D',
      ownedComponents: ['ca'],
      ownedPaths: [],
    });
    await batchSvc.tasks.transitionTask(tActiveNoPath.id, 'in_progress');
    await batchSvc.tasks.createTask({
      workPackageId: bWp.id,
      title: 'Cand with path',
      description: 'D',
      ownedComponents: ['cb'],
      ownedPaths: ['src/x.ts'],
    });
    const planPeerNoPath = await batchSvc.orchestrator.planExecutionBatch();
    expect(planPeerNoPath.unresolvedRelationships.length).toBeGreaterThan(0);

    // Now test overlapping paths, unresolved paths, truncated, and indexedFiles===0
    await batchSvc.runtimeStore.update((d) => {
      d.tasks[tActiveNoPath.id].ownedPaths = ['src/x.ts'];
    });
    await batchSvc.tasks.createTask({
      workPackageId: bWp.id,
      title: 'Overlap',
      description: 'D',
      ownedComponents: ['cc'],
      ownedPaths: ['src/x.ts'],
    });
    await batchSvc.tasks.createTask({
      workPackageId: bWp.id,
      title: 'Unresolved file',
      description: 'D',
      ownedComponents: ['cd'],
      ownedPaths: ['src/missing.ts'],
    });
    await batchSvc.tasks.createTask({
      workPackageId: bWp.id,
      title: 'Indexed zero',
      description: 'D',
      ownedComponents: ['ce'],
      ownedPaths: ['src/y.ts'],
    });

    const expandSpy = vi
      .spyOn(semanticConflicts, 'expandOwnedSourceFiles')
      .mockResolvedValueOnce({
        files: [path.join(batchProj, 'src', 'y.ts')],
        unresolvedPaths: [],
        truncated: true,
      })
      .mockResolvedValueOnce({
        files: [path.join(batchProj, 'src', 'x.ts')],
        unresolvedPaths: [],
        truncated: true,
      });
    const conflictSpy = vi
      .spyOn(semanticConflicts, 'findSemanticOwnershipConflicts')
      .mockResolvedValueOnce({
        conflicts: [
          {
            taskId: tActiveNoPath.id,
            proposedFile: 'src/y.ts',
            existingFile: 'src/x.ts',
            direction: 'proposed_depends_on_existing',
          },
        ],
        unresolvedPairs: [
          { proposedFile: 'src/y.ts', existingFile: 'src/x.ts' },
        ],
        comparisons: 1,
        truncated: true,
      });
    const planConflicts = await batchSvc.orchestrator.planExecutionBatch();
    expect(planConflicts.serializedTasks.length).toBeGreaterThanOrEqual(3);

    // Call real explainDependency with indexedFiles === 0
    expandSpy.mockRestore();
    conflictSpy.mockRestore();
    const zeroBatch = await batchSvc.orchestrator.planExecutionBatch();
    expect(zeroBatch.unresolvedRelationships.length).toBeGreaterThan(0);

    // getReadyAndBlockedTasks when ready task has unmet dependency injected
    await batchSvc.runtimeStore.update((d) => {
      const firstId = Object.keys(d.tasks)[0];
      const secondId = Object.keys(d.tasks)[1];
      d.tasks[secondId].status = 'ready';
      d.tasks[secondId].dependsOnTaskIds = [firstId];
    });
    const rbCheck = await batchSvc.orchestrator.getReadyAndBlockedTasks();
    expect(rbCheck.blockedTasks.length).toBeGreaterThan(0);

    // validation.ts walkDir: symlink & ignored dirs (.git, node_modules, etc.) & unreadable dir
    await fs.promises.mkdir(path.join(batchProj, 'src', '.git'), {
      recursive: true,
    });
    await fs.promises.mkdir(path.join(batchProj, 'src', 'node_modules'), {
      recursive: true,
    });
    await fs.promises.symlink(
      path.join(batchProj, 'src', 'x.ts'),
      path.join(batchProj, 'src', 'sym.ts'),
    );
    const fpWithIgnored = await batchSvc.validation.computeFingerprint([]);
    expect(
      fpWithIgnored.inputFiles.some((f) => f.path.includes('node_modules')),
    ).toBe(false);
  });
});
