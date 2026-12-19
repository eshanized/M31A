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
import { TrackerService } from '../services/trackerService.js';
import { TaskStatus, TaskType } from '../services/trackerTypes.js';
import type { WorktreeService } from '../services/worktreeService.js';
import {
  EngineeringLifecycleService,
  assertSafeSpaceContainment,
} from './index.js';

describe('Engineering Workspace Remaining Branch Coverage', () => {
  let tempRoot: string;
  let homeDir: string;

  beforeEach(async () => {
    tempRoot = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'm31a-eng-final-'),
    );
    homeDir = path.join(tempRoot, 'home');
    await fs.promises.mkdir(homeDir, { recursive: true });
    vi.stubEnv('M31A_HOME', homeDir);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.promises.rm(tempRoot, { recursive: true, force: true });
  });

  it('covers discovery.ts, paths.ts, workspace.ts, specifications.ts, and research.ts final branches', async () => {
    const repo = path.join(tempRoot, 'disc-repo');
    await fs.promises.mkdir(path.join(repo, 'docs'), { recursive: true });
    await fs.promises.mkdir(path.join(repo, 'src', 'many'), {
      recursive: true,
    });
    await fs.promises.mkdir(path.join(repo, 'packages', 'bad-pkg'), {
      recursive: true,
    });
    await fs.promises.mkdir(path.join(repo, 'packages', 'unnamed-pkg'), {
      recursive: true,
    });

    await fs.promises.writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'min-root' }),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(repo, 'packages', 'bad-pkg', 'package.json'),
      JSON.stringify({ name: 123 }),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(repo, 'packages', 'unnamed-pkg', 'package.json'),
      JSON.stringify({ version: '1.0.0' }),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(repo, 'src', 'legacy.js'),
      'module.exports = 1;\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(repo, 'src', '.env'),
      'SECRET=abc\n',
      'utf8',
    );
    for (let i = 0; i < 410; i++) {
      await fs.promises.writeFile(
        path.join(repo, 'src', 'many', `f${String(i).padStart(3, '0')}.txt`),
        'x',
        'utf8',
      );
    }

    const storage = new Storage(repo);
    await storage.initialize();
    const throwingImpact = {
      syncIndex: async () => Promise.reject('string sync failure'),
      getStatus: async () => ({ indexedFiles: 0 }),
    } as unknown as ImpactService;

    const svc = new EngineeringLifecycleService({
      storage,
      impactService: throwingImpact,
    });

    await svc.workspace.initializeWorkspace();
    const contained = assertSafeSpaceContainment(
      svc.paths.spaceDir,
      path.join(svc.paths.spaceDir, 'product', 'PRD.md'),
    );
    expect(contained.normalizedRelative).toBe('product/PRD.md');
    const relContained = assertSafeSpaceContainment(
      svc.paths.spaceDir,
      'product/PRD.md',
    );
    expect(relContained.normalizedRelative).toBe('product/PRD.md');

    // Archived document transition error ("Allowed: none.")
    const tmpDoc = await svc.specifications.upsertSpecification({
      relativePath: 'product/ARCHIVED.md',
      docId: 'DOC-ARCH',
      title: 'Archived',
      type: 'CUSTOM',
      category: 'product',
      body: '# Archived\n',
    });
    expect(tmpDoc.docId).toBe('DOC-ARCH');
    await svc.workspace.transitionDocumentStatus(
      'product/ARCHIVED.md',
      'archived',
      'owner',
    );
    await expect(
      svc.workspace.transitionDocumentStatus(
        'product/ARCHIVED.md',
        'draft',
        'owner',
      ),
    ).rejects.toThrow(/Allowed: none/);

    // Lightweight discovery hitting 400-file cap inside directory, docs/, .js, .env, bad/unnamed subpkg
    const light = await svc.discovery.discover('lightweight');
    expect(light.existingDocs).toContain('docs/');
    expect(light.languages).toContain('JavaScript');
    expect(light.packages.some((p) => p.name === 'unnamed-pkg')).toBe(true);

    // Standard discovery with non-Error throw from impactService
    const std = await svc.discovery.discover('standard');
    expect(
      std.architectureSummary.impactNotes.some((n) =>
        n.includes('string sync failure'),
      ),
    ).toBe(true);

    // Specifications: conditional doc filter ('PRD' -> null), empty frameworks fallback to manifests, TRD without parentRequirementIds, and unstructured doc in runConsistencyChecks
    await svc.specifications.generateBaselineSpecifications({
      discovery: {
        ...std,
        frameworks: [],
        manifests: ['pyproject.toml'],
        applicableConditionalDocs: ['PRD', 'API_CONTRACTS'],
      },
      confirmedRequirements: [
        {
          id: 'PRD-C1',
          kind: 'product',
          title: 'PC1',
          statement: 'S',
          classification: 'user_confirmed',
        },
        {
          id: 'TRD-NO-PARENT',
          kind: 'technical',
          title: 'TNoParent',
          statement: 'S',
          classification: 'user_confirmed',
        },
        {
          id: 'TRD-WITH-PARENT',
          kind: 'technical',
          title: 'TWithParent',
          statement: 'S',
          classification: 'user_confirmed',
          parentRequirementIds: ['PRD-C1'],
        },
      ],
    });
    await fs.promises.writeFile(
      path.join(svc.paths.spaceDir, 'product', 'RAW_SPEC.md'),
      '# Unstructured\n',
      'utf8',
    );
    await svc.specifications.runConsistencyChecks();

    // Research: externalSources-only, empty pros/cons, >=2 records for sort
    await svc.research.recordResearch({
      title: 'Ext A',
      objective: 'O',
      scope: 'S',
      externalSources: ['https://example.com/a'],
      alternatives: [{ option: 'Opt 1', pros: [], cons: [] }],
    });
    await svc.research.recordResearch({
      title: 'Ext B',
      objective: 'O2',
      scope: 'S2',
      externalSources: ['https://example.com/b'],
    });
    const list = await svc.research.listResearch();
    expect(list).toHaveLength(2);
  });

  it('covers delivery.ts, planReview.ts, taskLifecycle.ts, orchestrator.ts, validation.ts, and acceptance.ts final branches', async () => {
    const repo = path.join(tempRoot, 'full-repo');
    await fs.promises.mkdir(path.join(repo, 'src', 'deep'), {
      recursive: true,
    });
    await fs.promises.writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'full-repo' }),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(repo, '.gitignore'),
      '.m31a/*\n!.m31a/.space/\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(repo, 'src', 'a.ts'),
      'export const a = 1;\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(repo, 'src', 'b.ts'),
      'export const b = 2;\n',
      'utf8',
    );

    execFileSync('git', ['init'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 't@m31a.local'], {
      cwd: repo,
    });
    execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: repo });
    execFileSync(
      'git',
      ['add', 'package.json', '.gitignore', 'src/a.ts', 'src/b.ts'],
      {
        cwd: repo,
      },
    );
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });

    const config = new Config({
      sessionId: 'final-sess',
      targetDir: repo,
      cwd: repo,
      debugMode: false,
      model: 'meta/llama-3.1-70b-instruct',
      interactive: false,
    });
    await config.initialize();

    try {
      const svc = config.getEngineeringService();
      await svc.initializeProject({ depth: 'lightweight' });

      // Clean git state check (gitHead present AND gitDirty === false) BEFORE creating .space untracked files? Wait .space IS tracked/ignored? Actually .m31a/* ignores untracked files inside .m31a, except !.m31a/.space/! Wait: test non-git clean check in separate clean git dir below too.

      // Delivery: requiresHumanAcceptance false + diamond WP dependency + isGapClosure without parentAcceptanceId
      const msAcc = await svc.delivery.createOrUpdateMilestone({
        title: 'Human Gate MS',
        objective: 'O',
        rationale: 'R',
        requirementIds: ['PRD-001'],
        requiresHumanAcceptance: true,
      });
      await svc.delivery.createOrUpdateMilestone({
        title: 'Auto Gate MS',
        objective: 'O',
        rationale: 'R',
        requirementIds: ['PRD-001'],
        requiresHumanAcceptance: false,
      });
      const wpA = await svc.delivery.createWorkPackage({
        title: 'WP A',
        objective: 'O',
        scope: 'S',
        deliverables: ['src/a.ts'],
        milestoneId: msAcc.id,
        productRequirementIds: ['PRD-001'],
        ownedPaths: ['src/a.ts'],
        acceptanceCriteria: [{ description: 'A', verificationMethod: 'unit' }],
      });
      const wpB = await svc.delivery.createWorkPackage({
        title: 'WP B',
        objective: 'O',
        scope: 'S',
        deliverables: ['src/a.ts'],
        milestoneId: msAcc.id,
        dependsOnWorkPackageIds: [wpA.id],
        productRequirementIds: ['PRD-001'],
        ownedPaths: ['src/a.ts'],
        acceptanceCriteria: [{ description: 'B', verificationMethod: 'unit' }],
      });
      const wpC = await svc.delivery.createWorkPackage({
        title: 'WP C',
        objective: 'O',
        scope: 'S',
        deliverables: ['src/a.ts'],
        milestoneId: msAcc.id,
        dependsOnWorkPackageIds: [wpA.id],
        productRequirementIds: ['PRD-001'],
        ownedPaths: ['src/a.ts'],
        acceptanceCriteria: [{ description: 'C', verificationMethod: 'unit' }],
      });
      await svc.delivery.createWorkPackage({
        title: 'WP D',
        objective: 'O',
        scope: 'S',
        deliverables: ['src/a.ts'],
        milestoneId: msAcc.id,
        dependsOnWorkPackageIds: [wpB.id, wpC.id],
        productRequirementIds: ['PRD-001'],
        ownedPaths: ['src/a.ts'],
        isGapClosure: true,
        acceptanceCriteria: [{ description: 'D', verificationMethod: 'unit' }],
      });

      // PlanReview: superseded ADR WITH supersededById
      const oldAdr = await svc.governance.createDecision({
        title: 'Old Auth',
        context: 'C',
        problem: 'P',
        alternatives: [],
        decision: 'Old',
        rationale: 'R',
      });
      await svc.governance.supersedeDecision(oldAdr.id, {
        title: 'New Auth',
        context: 'C',
        problem: 'P',
        alternatives: [],
        decision: 'New',
        rationale: 'R',
      });
      const adrPlanPath = path.join(repo, 'adr-plan.md');
      await fs.promises.writeFile(
        adrPlanPath,
        `# Plan\nCites ${oldAdr.id} on PRD-001 for src/a.ts.\n## Testing\n- vitest run\n`,
        'utf8',
      );
      const rev = await svc.planReview.reviewPlan({ planPath: adrPlanPath });
      expect(
        rev.attempt.findings.some((f) => f.id.startsWith('PR-ADR-SUPERSEDED')),
      ).toBe(true);

      // TaskLifecycle edge cases
      const tNoPath = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'No owned paths',
        description: 'D',
        ownedComponents: ['shared-comp'],
      });
      await svc.tasks.transitionTask(tNoPath.id, 'blocked');
      await svc.tasks.transitionTask(tNoPath.id, 'ready');

      const wpOnlyVal = await svc.validation.runCheck({
        checkName: 'wp-val',
        command: process.execPath,
        args: ['-e', 'console.log("ok")'],
        method: 'unit_test',
        workPackageId: wpA.id,
        inputPaths: ['src/a.ts'],
      });
      await svc.tasks.transitionTask(tNoPath.id, 'in_progress');
      await svc.tasks.transitionTask(tNoPath.id, 'needs_review');
      await svc.tasks.transitionTask(tNoPath.id, 'verified', {
        validationIds: [wpOnlyVal.id],
      });

      // Completed blocked by human acceptance; a caller cannot relax the
      // persisted milestone policy by passing requireHumanAcceptance: false
      await expect(
        svc.tasks.transitionTask(tNoPath.id, 'completed'),
      ).rejects.toThrow(/requires explicit human acceptance/);
      await expect(
        svc.tasks.transitionTask(tNoPath.id, 'completed', {
          requireHumanAcceptance: false,
        }),
      ).rejects.toThrow(/requires explicit human acceptance/);
      await svc.acceptance.recordAcceptance({
        targetKind: 'task',
        targetId: tNoPath.id,
        decision: 'accepted',
        reviewer: 'qa',
        rationale: 'Accepted for coverage',
      });
      await svc.tasks.transitionTask(tNoPath.id, 'completed');
      // Transitioning from 'completed' (Allowed: none)
      await expect(
        svc.tasks.transitionTask(tNoPath.id, 'ready'),
      ).rejects.toThrow(/Allowed: none/);

      // Completed satisfied via work_package acceptance, then milestone acceptance
      const tWpAcc = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'WP Acc',
        description: 'D',
        ownedPaths: ['src/a.ts'],
      });
      await svc.tasks.transitionTask(tWpAcc.id, 'in_progress');
      await svc.tasks.transitionTask(tWpAcc.id, 'needs_review');
      await svc.tasks.transitionTask(tWpAcc.id, 'verified', {
        validationIds: [wpOnlyVal.id],
      });

      // listTasks filter returning false branch on workPackageId & status
      expect(
        await svc.tasks.listTasks({
          workPackageId: 'OTHER-WP',
          status: 'verified',
        }),
      ).toHaveLength(0);
      expect(
        await svc.tasks.listTasks({ workPackageId: wpA.id, status: 'pending' }),
      ).toHaveLength(0);

      await svc.acceptance.recordAcceptance({
        targetKind: 'milestone',
        targetId: msAcc.id,
        decision: 'changes_requested',
        reviewer: 'qa',
        rationale: 'Needs work',
        createGapClosure: false,
      });
      // partially_accepted without unmetCriteria (createGapClosure undefined -> false)
      const partNoGap = await svc.acceptance.recordAcceptance({
        targetKind: 'milestone',
        targetId: msAcc.id,
        decision: 'partially_accepted',
        reviewer: 'qa',
        rationale: 'Partial without unmet',
      });
      expect(partNoGap.gapClosureWorkPackages).toHaveLength(0);
      await svc.tasks.transitionTask(tWpAcc.id, 'completed');

      // Test partially_accepted WITH unmetCriteria (creates gap closure WP) on wpA
      const wpPartGap = await svc.acceptance.recordAcceptance({
        targetKind: 'work_package',
        targetId: wpA.id,
        decision: 'partially_accepted',
        reviewer: 'qa',
        rationale: 'Partial WP',
        unmetCriteria: ['Finish edge test'],
      });
      expect(wpPartGap.gapClosureWorkPackages).toHaveLength(1);

      // TrackerService sync: existing trackerTask with undefined metadata + empty/unknown canonicalTaskId + BLOCKED
      const tracker = new TrackerService(path.join(repo, '.m31a', 'tracker'));
      const rawTracker = await tracker.createTask({
        title: 'Bare',
        description: 'D',
        type: TaskType.TASK,
        status: TaskStatus.OPEN,
        dependencies: [],
      });
      await tracker.createTask({
        title: 'Empty canonical',
        description: 'D',
        type: TaskType.TASK,
        status: TaskStatus.OPEN,
        dependencies: [],
        metadata: { canonicalTaskId: '' },
      });
      await tracker.createTask({
        title: 'Unknown canonical',
        description: 'D',
        type: TaskType.TASK,
        status: TaskStatus.OPEN,
        dependencies: [],
        metadata: { canonicalTaskId: 'TASK-9999' },
      });
      const tTrack = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Track Blocked',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      await svc.runtimeStore.update((d) => {
        d.tasks[tTrack.id].trackerTaskId = rawTracker.id;
      });
      await svc.tasks.mirrorToTrackerService(tTrack.id, tracker);
      await tracker.updateTask(rawTracker.id, { status: TaskStatus.BLOCKED });
      await svc.tasks.syncFromTrackerService(tracker);
      expect((await svc.tasks.getTask(tTrack.id))?.status).toBe('blocked');

      // Also test syncFromTrackerService BLOCKED from canonical 'in_progress' + orphaned WP in transitionTask('completed')
      const tTrackInProg = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Track InProg Blocked',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      await svc.tasks.transitionTask(tTrackInProg.id, 'in_progress');
      const rawInProg = await svc.tasks.mirrorToTrackerService(
        tTrackInProg.id,
        tracker,
      );
      await tracker.updateTask(rawInProg.id, { status: TaskStatus.BLOCKED });
      await svc.tasks.syncFromTrackerService(tracker);
      expect((await svc.tasks.getTask(tTrackInProg.id))?.status).toBe(
        'blocked',
      );

      const tOrphan = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Orphaned WP task',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      await svc.tasks.transitionTask(tOrphan.id, 'in_progress');
      await svc.tasks.transitionTask(tOrphan.id, 'needs_review');
      await svc.tasks.transitionTask(tOrphan.id, 'verified', {
        validationIds: [wpOnlyVal.id],
      });
      const wpSaved = (await svc.runtimeStore.load()).workPackages[wpA.id];
      await svc.runtimeStore.update((d) => {
        delete d.workPackages[wpA.id];
      });
      await svc.tasks.transitionTask(tOrphan.id, 'completed');
      await svc.runtimeStore.update((d) => {
        d.workPackages[wpA.id] = wpSaved;
      });

      // TeamService sync: empty ownedPaths, blocked without summary, completed without summary
      const team = new TeamService({ teamName: 'final-team' });
      team.spawnTeammate({ id: 'w1' });
      const tTeamNoPath = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Team empty path',
        description: 'D',
      });
      const bound1 = await svc.tasks.bindToTeamTask(tTeamNoPath.id, team);
      team.claimTask(bound1.id, 'w1');
      const realListTasks = team.listTasks.bind(team);
      vi.spyOn(team, 'listTasks').mockImplementationOnce(() =>
        realListTasks().map((t) =>
          t.id === bound1.id ? { ...t, summary: undefined } : t,
        ),
      );
      team.blockTask(bound1.id, 'w1', 'reason');
      await svc.tasks.syncFromTeamService(team);
      expect((await svc.tasks.getTask(tTeamNoPath.id))?.status).toBe('blocked');

      const tTeamComp = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Team comp no summary',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      const bound2 = await svc.tasks.bindToTeamTask(tTeamComp.id, team);
      team.claimTask(bound2.id, 'w1');
      team.completeTask(bound2.id, 'w1', 'done');
      vi.spyOn(team, 'listTasks').mockImplementationOnce(() =>
        realListTasks().map((t) =>
          t.id === bound2.id ? { ...t, summary: undefined } : t,
        ),
      );
      await svc.tasks.syncFromTeamService(team);
      expect((await svc.tasks.getTask(tTeamComp.id))?.status).toBe(
        'needs_review',
      );

      // Orchestrator: shared ownedComponents, empty ownedPaths candidate, no ImpactService
      const tShare1 = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Share 1',
        description: 'D',
        ownedComponents: ['shared-c'],
        ownedPaths: ['src/a.ts'],
      });
      const tShare2 = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Share 2',
        description: 'D',
        ownedComponents: ['shared-c'],
        ownedPaths: ['src/b.ts'],
      });
      const tCandEmpty = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Cand empty',
        description: 'D',
        ownedComponents: ['other-c'],
      });
      await svc.tasks.transitionTask(tShare1.id, 'in_progress');
      await svc.tasks.transitionTask(tShare2.id, 'ready').catch(() => {});
      expect(tCandEmpty.ownedPaths).toHaveLength(0);

      // Put tShare1 as in_progress, create fresh ready task sharing 'shared-c' + empty ownedPaths
      const planShared = await svc.orchestrator.planExecutionBatch();
      expect(
        planShared.serializedTasks.some((s) =>
          s.reason.includes('Shares component ownership'),
        ),
      ).toBe(true);
      expect(
        planShared.serializedTasks.some((s) =>
          s.reason.includes('no declared ownedPaths'),
        ),
      ).toBe(true);

      // Orchestrator executeSingleAgentTask: cancelled return, AbortError catch, non-Error throw, failing worktree cleanup
      const tExec = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Exec Cancel',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      const cancelRes = await svc.orchestrator.executeSingleAgentTask(
        tExec.id,
        async () => ({ success: false, cancelled: true, summary: 'halted' }),
      );
      expect(cancelRes.run.status).toBe('cancelled');

      const tAbort = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Exec Abort',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      const abortRes = await svc.orchestrator.executeSingleAgentTask(
        tAbort.id,
        async () => {
          const err = new Error('aborted by signal');
          err.name = 'AbortError';
          throw err;
        },
      );
      expect(abortRes.task.status).toBe('cancelled');

      const tStrErr = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Exec String Err',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      const strErrRes = await svc.orchestrator.executeSingleAgentTask(
        tStrErr.id,
        async () => Promise.reject('string-failure'),
      );
      expect(strErrRes.task.status).toBe('failed');

      const tSigCancel = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Exec Signal Return Cancel',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      const ac1 = new AbortController();
      ac1.abort();
      const sigRetCancel = await svc.orchestrator.executeSingleAgentTask(
        tSigCancel.id,
        async () => ({ success: false, summary: 'aborted signal return' }),
        { signal: ac1.signal },
      );
      expect(sigRetCancel.run.status).toBe('cancelled');

      const tSigThrow = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Exec Signal Throw Abort',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      const sigThrowRes = await svc.orchestrator.executeSingleAgentTask(
        tSigThrow.id,
        async () => {
          throw new Error('non-AbortError thrown while signal aborted');
        },
        { signal: ac1.signal },
      );
      expect(sigThrowRes.task.status).toBe('cancelled');

      // executeSingleAgentTask with worktree cleanup rejecting
      const wtDir = path.join(tempRoot, 'mock-wt');
      await fs.promises.mkdir(wtDir, { recursive: true });
      const wtSvc = {
        setup: async () => ({
          path: wtDir,
          branch: 'b',
          headSha: 'abc',
          baseSha: 'abc',
          name: 'wt',
        }),
        maybeCleanup: async () => {
          throw new Error('cleanup failed');
        },
      } as unknown as WorktreeService;
      const noImpactSvc = new EngineeringLifecycleService({
        storage: config.storage,
        worktreeService: wtSvc,
      });
      await noImpactSvc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Ready Distinct For NoImpact',
        description: 'D',
        ownedComponents: ['distinct-comp-z'],
        ownedPaths: ['src/deep/distinct.ts'],
      });
      await noImpactSvc.orchestrator.planExecutionBatch();

      const throwingSyncImpact = {
        syncIndex: async () => Promise.reject('string-sync-err'),
      } as unknown as ImpactService;
      const strSyncSvc = new EngineeringLifecycleService({
        storage: config.storage,
        impactService: throwingSyncImpact,
      });
      const strBatch = await strSyncSvc.orchestrator.planExecutionBatch();
      expect(
        strBatch.unresolvedRelationships.some((u) =>
          u.includes('string-sync-err'),
        ),
      ).toBe(true);
      const tWt = await noImpactSvc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'WT Task',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      const wtRes = await noImpactSvc.orchestrator.executeSingleAgentTask(
        tWt.id,
        async () => ({ success: true, summary: 'ok wt' }),
        { useWorktree: true },
      );
      expect(wtRes.run.status).toBe('finished');

      // executeTeamTask: missing task, non-ready task, completed without result, failed without error, cancelled
      await expect(
        svc.orchestrator.executeTeamTask('TASK-MISSING', team, 'w1', 'go'),
      ).rejects.toThrow(/not found/);
      await expect(
        svc.orchestrator.executeTeamTask(tNoPath.id, team, 'w1', 'go'),
      ).rejects.toThrow(/not 'ready'/);

      const tTeamRunOk = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Team Run Ok',
        description: 'D',
        ownedPaths: ['src/deep/ok.ts'],
      });
      const okTeamSpy = vi.spyOn(team, 'awaitRun').mockResolvedValueOnce({
        id: 'tr1',
        status: 'completed',
      } as never);
      const teamOk = await svc.orchestrator.executeTeamTask(
        tTeamRunOk.id,
        team,
        'w1',
        'run it',
      );
      expect(teamOk.task.status).toBe('needs_review');
      okTeamSpy.mockRestore();

      const tTeamRunFail = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Team Run Fail',
        description: 'D',
        ownedPaths: ['src/deep/fail.ts'],
      });
      vi.spyOn(team, 'awaitRun').mockResolvedValueOnce({
        id: 'tr2',
        status: 'failed',
      } as never);
      const teamFail = await svc.orchestrator.executeTeamTask(
        tTeamRunFail.id,
        team,
        'w1',
        'fail it',
      );
      expect(teamFail.task.status).toBe('failed');

      const tTeamRunCancel = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Team Run Cancel',
        description: 'D',
        ownedPaths: ['src/deep/cancel.ts'],
      });
      vi.spyOn(team, 'awaitRun').mockResolvedValueOnce({
        id: 'tr3',
        status: 'cancelled',
      } as never);
      const teamCancel = await svc.orchestrator.executeTeamTask(
        tTeamRunCancel.id,
        team,
        'w1',
        'cancel it',
      );
      expect(teamCancel.task.status).toBe('cancelled');

      // recoverInterruptedRuns keeping an existing finished run unchanged alongside a running run
      await svc.runtimeStore.update((d) => {
        d.tasks[tTeamRunCancel.id].status = 'in_progress';
        d.tasks[tTeamRunCancel.id].executionRuns = [
          {
            runId: 'prev-finished',
            mode: 'single_agent',
            executorId: 'e1',
            status: 'finished',
            startedAt: new Date().toISOString(),
          },
          {
            runId: 'stuck-running',
            mode: 'single_agent',
            executorId: 'e1',
            status: 'running',
            startedAt: new Date().toISOString(),
          },
        ];
      });
      const recRes = await svc.orchestrator.recoverInterruptedRuns();
      expect(recRes.recoveredTaskIds).toContain(tTeamRunCancel.id);

      // Validation: SIGKILL -> inconclusive (exitCode === null), verifyTaskWithEvidence encountering inconclusive
      const incTask = await svc.tasks.createTask({
        workPackageId: wpA.id,
        title: 'Inconclusive task',
        description: 'D',
        ownedPaths: ['src/a.ts'],
      });
      const incVal = await svc.validation.runCheck({
        checkName: 'sigkill-check',
        command: process.execPath,
        args: ['-e', 'process.kill(process.pid, "SIGKILL")'],
        method: 'unit_test',
        taskId: incTask.id,
        inputPaths: ['src/a.ts'],
      });
      // SIGKILL has no signal representation on Windows (plain exit code),
      // so the same check classifies as 'failed' there, not 'inconclusive'.
      expect(incVal.outcome).toBe(
        process.platform === 'win32' ? 'failed' : 'inconclusive',
      );
      const incVerify = await svc.validation.verifyTaskWithEvidence(
        incTask.id,
        'verifier',
      );
      expect(incVerify.verified).toBe(false);

      // Milestone evaluation: missing prerequisite milestone & all-verified WP lacking fresh passing validation
      const msGate = await svc.delivery.createOrUpdateMilestone({
        title: 'Missing Dep MS',
        objective: 'O',
        rationale: 'R',
      });
      await svc.runtimeStore.update((d) => {
        d.milestones[msGate.id].dependsOnMilestoneIds = ['MS-DOES-NOT-EXIST'];
      });
      const wpNoVal = await svc.delivery.createWorkPackage({
        title: 'No Fresh Val WP',
        objective: 'O',
        scope: 'S',
        deliverables: ['src/b.ts'],
        milestoneId: msGate.id,
        ownedPaths: ['src/b.ts'],
        acceptanceCriteria: [{ description: 'OK', verificationMethod: 'u' }],
      });
      const tVerified = await svc.tasks.createTask({
        workPackageId: wpNoVal.id,
        title: 'Done without fresh WP val',
        description: 'D',
        ownedPaths: ['src/b.ts'],
      });
      await svc.runtimeStore.update((d) => {
        d.tasks[tVerified.id].status = 'verified';
      });
      const msGateEval = await svc.validation.evaluateMilestoneCompletion(
        msGate.id,
      );
      expect(
        msGateEval.blockers.some((b) =>
          b.includes('lacks fresh passing validation evidence'),
        ),
      ).toBe(true);
      expect(msGateEval.blockers.some((b) => b.includes("is 'missing'"))).toBe(
        true,
      );
    } finally {
      await config.dispose();
    }
  });

  it('covers validation.ts clean git repo, >500 fingerprint files, unreadable subdir, .env, and FIFO entry', async () => {
    const valRepo = path.join(tempRoot, 'val-repo');
    await fs.promises.mkdir(path.join(valRepo, 'tests'), { recursive: true });
    await fs.promises.writeFile(
      path.join(valRepo, 'tests', 't1.ts'),
      'export const t = 1;\n',
      'utf8',
    );
    await fs.promises.mkdir(path.join(valRepo, 'src', 'locked'), {
      recursive: true,
    });
    await fs.promises.mkdir(path.join(valRepo, 'src', 'lot'), {
      recursive: true,
    });
    await fs.promises.writeFile(
      path.join(valRepo, '.gitignore'),
      '.m31a/\n',
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(valRepo, 'package.json'),
      JSON.stringify({ name: 'val-repo' }),
      'utf8',
    );
    await fs.promises.writeFile(
      path.join(valRepo, 'src', '.env'),
      'TOKEN=secret\n',
      'utf8',
    );
    for (let i = 0; i < 505; i++) {
      const subDir = path.join(
        valRepo,
        'src',
        'lot',
        `d${String(i).padStart(3, '0')}`,
      );
      await fs.promises.mkdir(subDir, { recursive: true });
      await fs.promises.writeFile(
        path.join(subDir, 'f.ts'),
        `export const v${i} = ${i};\n`,
        'utf8',
      );
    }
    execFileSync('mkfifo', [path.join(valRepo, 'src', 'pipe.sock')]);
    execFileSync('git', ['init'], { cwd: valRepo });
    execFileSync('git', ['config', 'user.email', 'v@m31a.local'], {
      cwd: valRepo,
    });
    execFileSync('git', ['config', 'user.name', 'Val'], { cwd: valRepo });
    execFileSync('git', ['add', '.gitignore', 'package.json'], {
      cwd: valRepo,
    });
    execFileSync('git', ['commit', '-m', 'clean-head'], { cwd: valRepo });

    const storage = new Storage(valRepo);
    await storage.initialize();
    const svc = new EngineeringLifecycleService({ storage });

    // Clean git check (HEAD exists AND porcelain empty because src/ is untracked? Wait: remove src untracked or pass clean git repo first!)
    const cleanOnlyRepo = path.join(tempRoot, 'clean-git');
    await fs.promises.mkdir(cleanOnlyRepo, { recursive: true });
    await fs.promises.writeFile(
      path.join(cleanOnlyRepo, 'package.json'),
      '{"name":"clean"}',
      'utf8',
    );
    execFileSync('git', ['init'], { cwd: cleanOnlyRepo });
    execFileSync('git', ['config', 'user.email', 'v@m31a.local'], {
      cwd: cleanOnlyRepo,
    });
    execFileSync('git', ['config', 'user.name', 'Val'], { cwd: cleanOnlyRepo });
    const preCommitStorage = new Storage(cleanOnlyRepo);
    await preCommitStorage.initialize();
    const preCommitSvc = new EngineeringLifecycleService({
      storage: preCommitStorage,
    });
    const noHeadFp = await preCommitSvc.validation.computeFingerprint([
      'package.json',
    ]);
    expect(noHeadFp.gitHead).toBeUndefined();
    execFileSync('git', ['add', '.'], { cwd: cleanOnlyRepo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: cleanOnlyRepo });
    const cleanStorage = new Storage(cleanOnlyRepo);
    await cleanStorage.initialize();
    const cleanSvc = new EngineeringLifecycleService({ storage: cleanStorage });
    const cleanFp = await cleanSvc.validation.computeFingerprint([
      'package.json',
    ]);
    expect(cleanFp.gitHead).toBeTruthy();
    expect(cleanFp.gitDirty).toBe(false);

    await fs.promises.chmod(path.join(valRepo, 'src', 'locked'), 0o000);
    try {
      const fp = await svc.validation.computeFingerprint([]);
      // Fingerprints are never truncated: all discovered files are included
      // and completeness is recorded explicitly.
      expect(fp.inputFiles.length).toBeGreaterThan(500);
      expect(fp.truncated).toBe(false);
      expect(fp.totalFileCount).toBe(fp.inputFiles.length);
    } finally {
      await fs.promises.chmod(path.join(valRepo, 'src', 'locked'), 0o755);
    }
  });
});
