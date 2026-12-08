/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as crypto from 'node:crypto';
import type { ImpactService } from '../impact/service.js';
import type { WorktreeService } from '../services/worktreeService.js';
import type { TeamService } from '../agents/team/service.js';
import {
  expandOwnedSourceFiles,
  findSemanticOwnershipConflicts,
} from '../agents/team/semanticConflicts.js';
import type { EngineeringRuntimeStore } from './runtimeStore.js';
import type { CanonicalTaskService } from './taskLifecycle.js';
import type { CanonicalEngineeringTask, ExecutionRunRef } from './types.js';

export interface ParallelBatchPlan {
  readyTasks: CanonicalEngineeringTask[];
  blockedTasks: Array<{
    task: CanonicalEngineeringTask;
    blockedByTaskIds: string[];
  }>;
  parallelBatch: CanonicalEngineeringTask[];
  serializedTasks: Array<{
    task: CanonicalEngineeringTask;
    reason: string;
  }>;
  unresolvedRelationships: string[];
}

export interface TaskExecutorContext {
  task: CanonicalEngineeringTask;
  runId: string;
  worktreePath?: string;
  signal?: AbortSignal;
}

export interface TaskExecutorResult {
  success: boolean;
  summary: string;
  cancelled?: boolean;
}

export type SingleAgentTaskExecutor = (
  context: TaskExecutorContext,
) => Promise<TaskExecutorResult>;

export class EngineeringOrchestrator {
  constructor(
    private readonly projectRoot: string,
    private readonly runtimeStore: EngineeringRuntimeStore,
    private readonly taskService: CanonicalTaskService,
    private readonly impactService?: ImpactService,
    private readonly worktreeService?: WorktreeService,
  ) {}

  async getReadyAndBlockedTasks(): Promise<{
    readyTasks: CanonicalEngineeringTask[];
    blockedTasks: Array<{
      task: CanonicalEngineeringTask;
      blockedByTaskIds: string[];
    }>;
  }> {
    const state = await this.runtimeStore.load();
    const readyTasks: CanonicalEngineeringTask[] = [];
    const blockedTasks: Array<{
      task: CanonicalEngineeringTask;
      blockedByTaskIds: string[];
    }> = [];

    for (const task of Object.values(state.tasks).sort((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      if (task.status === 'ready') {
        const unmet = task.dependsOnTaskIds.filter((depId) => {
          const dep = state.tasks[depId];
          return (
            !dep || (dep.status !== 'verified' && dep.status !== 'completed')
          );
        });
        if (unmet.length === 0) {
          readyTasks.push(task);
        } else {
          blockedTasks.push({ task, blockedByTaskIds: unmet });
        }
      } else if (task.status === 'pending' || task.status === 'blocked') {
        const unmet = task.dependsOnTaskIds.filter((depId) => {
          const dep = state.tasks[depId];
          return (
            !dep || (dep.status !== 'verified' && dep.status !== 'completed')
          );
        });
        blockedTasks.push({ task, blockedByTaskIds: unmet });
      }
    }

    return { readyTasks, blockedTasks };
  }

  /**
   * Computes a safe parallel execution batch from currently ready tasks.
   * Reuses M31A Impact and Team semantic conflict detection.
   * Unknown relationships or missing path ownership never assume independence.
   */
  async planExecutionBatch(): Promise<ParallelBatchPlan> {
    const state = await this.runtimeStore.load();
    const { readyTasks, blockedTasks } = await this.getReadyAndBlockedTasks();

    const activeTasks = Object.values(state.tasks).filter(
      (t) => t.status === 'in_progress',
    );
    const parallelBatch: CanonicalEngineeringTask[] = [];
    const serializedTasks: Array<{
      task: CanonicalEngineeringTask;
      reason: string;
    }> = [];
    const unresolvedRelationships: string[] = [];

    if (this.impactService) {
      try {
        await this.impactService.syncIndex();
      } catch (error) {
        unresolvedRelationships.push(
          `Impact index sync failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const activeAndAccepted = [...activeTasks];

    for (const candidate of readyTasks) {
      // First task can always start if no active tasks conflict with it.
      if (activeAndAccepted.length === 0) {
        parallelBatch.push(candidate);
        activeAndAccepted.push(candidate);
        continue;
      }

      // Check shared component ownership
      const sharedComponentPeer = activeAndAccepted.find((peer) =>
        peer.ownedComponents.some((c) => candidate.ownedComponents.includes(c)),
      );
      if (sharedComponentPeer) {
        serializedTasks.push({
          task: candidate,
          reason: `Shares component ownership with '${sharedComponentPeer.id}'.`,
        });
        continue;
      }

      // Unknown or empty ownedPaths -> never assume parallel independence
      if (candidate.ownedPaths.length === 0) {
        const msg = `Task '${candidate.id}' has no declared ownedPaths; relationship to '${activeAndAccepted.map((t) => t.id).join(', ')}' is unknown.`;
        unresolvedRelationships.push(msg);
        serializedTasks.push({
          task: candidate,
          reason: msg,
        });
        continue;
      }

      const peerWithoutPaths = activeAndAccepted.find(
        (peer) => peer.ownedPaths.length === 0,
      );
      if (peerWithoutPaths) {
        const msg = `Active/selected task '${peerWithoutPaths.id}' has no declared ownedPaths; cannot verify safe parallelization for '${candidate.id}'.`;
        unresolvedRelationships.push(msg);
        serializedTasks.push({
          task: candidate,
          reason: msg,
        });
        continue;
      }

      // Path overlap check
      const overlappingPeer = activeAndAccepted.find((peer) =>
        peer.ownedPaths.some((left) =>
          candidate.ownedPaths.some(
            (right) =>
              left === right ||
              left.startsWith(`${right}/`) ||
              right.startsWith(`${left}/`),
          ),
        ),
      );
      if (overlappingPeer) {
        serializedTasks.push({
          task: candidate,
          reason: `Overlapping ownedPaths with '${overlappingPeer.id}'.`,
        });
        continue;
      }

      // Semantic dependency check via M31A Impact
      if (this.impactService) {
        const candidateExpanded = await expandOwnedSourceFiles(
          this.projectRoot,
          candidate.ownedPaths,
        );
        const peerBoundaries = await Promise.all(
          activeAndAccepted.map(async (peer) => {
            const exp = await expandOwnedSourceFiles(
              this.projectRoot,
              peer.ownedPaths,
            );
            return {
              id: peer.id,
              status: 'in_progress' as const,
              ownedPaths: exp.files,
              unresolvedPaths: exp.unresolvedPaths,
              truncated: exp.truncated,
            };
          }),
        );

        const incompleteReasons: string[] = [];
        if (candidateExpanded.unresolvedPaths.length > 0) {
          incompleteReasons.push(
            `Unresolved candidate paths: ${candidateExpanded.unresolvedPaths.join(', ')}`,
          );
        }
        if (candidateExpanded.truncated) {
          incompleteReasons.push('Candidate file expansion truncated.');
        }
        for (const peer of peerBoundaries) {
          if (peer.unresolvedPaths.length > 0 || peer.truncated) {
            incompleteReasons.push(
              `Peer '${peer.id}' has unresolved or truncated owned paths.`,
            );
          }
        }

        const analysis = await findSemanticOwnershipConflicts(
          candidateExpanded.files,
          peerBoundaries,
          async (sourceFile, targetFile) => {
            const report = await this.impactService!.explainDependency({
              source: sourceFile,
              target: targetFile,
              maxDepth: 6,
            });
            if (report.dependencyPaths.length > 0) {
              return 'dependent';
            }
            if (report.analysisCoverage.indexedFiles === 0) {
              return 'unknown';
            }
            return 'independent';
          },
        );

        if (
          analysis.conflicts.length > 0 ||
          analysis.unresolvedPairs.length > 0 ||
          analysis.truncated ||
          incompleteReasons.length > 0
        ) {
          const reasonParts = [
            ...analysis.conflicts.map(
              (c) =>
                `Dependency conflict with ${c.taskId}: ${c.proposedFile} <-> ${c.existingFile} (${c.direction})`,
            ),
            ...analysis.unresolvedPairs.map(
              (u) =>
                `Unknown dependency relation between ${u.proposedFile} and ${u.existingFile}`,
            ),
            ...(analysis.truncated
              ? ['Semantic conflict analysis comparison budget truncated.']
              : []),
            ...incompleteReasons,
          ];
          const reason = reasonParts.join('; ');
          if (
            analysis.unresolvedPairs.length > 0 ||
            analysis.truncated ||
            incompleteReasons.length > 0
          ) {
            unresolvedRelationships.push(`Task '${candidate.id}': ${reason}`);
          }
          serializedTasks.push({ task: candidate, reason });
          continue;
        }
      } else {
        // Without ImpactService, different files cannot be proven independent across imports!
        const msg = `ImpactService unavailable; cross-file dependencies for '${candidate.id}' remain unknown.`;
        unresolvedRelationships.push(msg);
        serializedTasks.push({
          task: candidate,
          reason: msg,
        });
        continue;
      }

      parallelBatch.push(candidate);
      activeAndAccepted.push(candidate);
    }

    return {
      readyTasks,
      blockedTasks,
      parallelBatch,
      serializedTasks,
      unresolvedRelationships,
    };
  }

  async executeSingleAgentTask(
    taskId: string,
    executor: SingleAgentTaskExecutor,
    options: {
      executorId?: string;
      useWorktree?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<{ task: CanonicalEngineeringTask; run: ExecutionRunRef }> {
    const task = await this.taskService.getTask(taskId);
    if (!task) {
      throw new Error(`Canonical task '${taskId}' not found.`);
    }
    if (task.status !== 'ready') {
      throw new Error(
        `Task '${taskId}' is '${task.status}', not 'ready' for execution.`,
      );
    }

    let worktreePath: string | undefined;
    let worktreeInfo: Awaited<ReturnType<WorktreeService['setup']>> | undefined;
    if (options.useWorktree && this.worktreeService) {
      worktreeInfo = await this.worktreeService.setup(`task-${taskId}`);
      worktreePath = worktreeInfo.path;
    }

    const runId = `run_${crypto.randomUUID().slice(0, 8)}`;
    const startedAt = new Date().toISOString();
    const runRef: ExecutionRunRef = {
      runId,
      mode: 'single_agent',
      executorId: options.executorId ?? 'm31a-agent',
      ...(worktreePath ? { worktreePath } : {}),
      status: 'running',
      startedAt,
    };

    await this.taskService.transitionTask(taskId, 'in_progress', {
      assignee: runRef.executorId,
    });
    await this.taskService.recordExecutionRun(taskId, runRef);

    try {
      try {
        const res = await executor({
          task: (await this.taskService.getTask(taskId))!,
          runId,
          worktreePath,
          signal: options.signal,
        });

        const endedAt = new Date().toISOString();
        if (res.cancelled || options.signal?.aborted) {
          const cancelledRun: ExecutionRunRef = {
            ...runRef,
            status: 'cancelled',
            endedAt,
            summary: res.summary,
          };
          await this.taskService.recordExecutionRun(taskId, cancelledRun);
          const updatedTask = await this.taskService.transitionTask(
            taskId,
            'cancelled',
            { reason: res.summary },
          );
          return { task: updatedTask, run: cancelledRun };
        }

        if (!res.success) {
          const failedRun: ExecutionRunRef = {
            ...runRef,
            status: 'failed',
            endedAt,
            summary: res.summary,
          };
          await this.taskService.recordExecutionRun(taskId, failedRun);
          const updatedTask = await this.taskService.transitionTask(
            taskId,
            'failed',
            { reason: res.summary },
          );
          return { task: updatedTask, run: failedRun };
        }

        const finishedRun: ExecutionRunRef = {
          ...runRef,
          status: 'finished',
          endedAt,
          summary: res.summary,
        };
        await this.taskService.recordExecutionRun(taskId, finishedRun);
        const updatedTask = await this.taskService.transitionTask(
          taskId,
          'needs_review',
          { completionEvidence: [res.summary] },
        );
        return { task: updatedTask, run: finishedRun };
      } catch (error) {
        const endedAt = new Date().toISOString();
        const message = error instanceof Error ? error.message : String(error);
        const isAbort =
          options.signal?.aborted ||
          (error instanceof Error && error.name === 'AbortError');
        const finalRun: ExecutionRunRef = {
          ...runRef,
          status: isAbort ? 'cancelled' : 'failed',
          endedAt,
          summary: message,
        };
        await this.taskService.recordExecutionRun(taskId, finalRun);
        const updatedTask = await this.taskService.transitionTask(
          taskId,
          isAbort ? 'cancelled' : 'failed',
          { reason: message },
        );
        return { task: updatedTask, run: finalRun };
      }
    } finally {
      if (worktreeInfo && this.worktreeService) {
        await this.worktreeService.maybeCleanup(worktreeInfo).catch(() => {});
      }
    }
  }

  async executeTeamTask(
    taskId: string,
    teamService: TeamService,
    agentId: string,
    message: string,
    options: { priority?: number; completeTeamTaskOnSuccess?: boolean } = {},
  ): Promise<{ task: CanonicalEngineeringTask; runId: string }> {
    const task = await this.taskService.getTask(taskId);
    if (!task) {
      throw new Error(`Canonical task '${taskId}' not found.`);
    }
    if (task.status !== 'ready') {
      throw new Error(
        `Canonical task '${taskId}' is '${task.status}', not 'ready'.`,
      );
    }

    const teamTask = await this.taskService.bindToTeamTask(
      taskId,
      teamService,
      {
        assignee: agentId,
      },
    );

    const teamRun = teamService.startRun({
      agentId,
      taskId: teamTask.id,
      message,
      priority: options.priority,
    });

    const runRef: ExecutionRunRef = {
      runId: teamRun.id,
      mode: 'team_agent',
      executorId: agentId,
      teamName: teamService.getTeamName(),
      teamTaskId: teamTask.id,
      status: 'running',
      startedAt: new Date().toISOString(),
    };
    await this.taskService.recordExecutionRun(taskId, runRef);

    const settled = await teamService.awaitRun(teamRun.id);
    const endedAt = new Date().toISOString();

    if (settled.status === 'completed') {
      if (options.completeTeamTaskOnSuccess !== false) {
        const currentTeamTask = teamService.getTask(teamTask.id);
        if (currentTeamTask && currentTeamTask.status !== 'completed') {
          teamService.completeTask(
            teamTask.id,
            agentId,
            settled.result ?? 'Team run completed',
          );
        }
      }
      await this.taskService.recordExecutionRun(taskId, {
        ...runRef,
        status: 'finished',
        endedAt,
        summary: settled.result,
      });
      await this.taskService.syncFromTeamService(teamService);
      return {
        task: (await this.taskService.getTask(taskId))!,
        runId: teamRun.id,
      };
    }

    await this.taskService.recordExecutionRun(taskId, {
      ...runRef,
      status: settled.status === 'cancelled' ? 'cancelled' : 'failed',
      endedAt,
      summary: settled.error ?? `Team run ${settled.status}`,
    });

    const updated = await this.taskService.transitionTask(
      taskId,
      settled.status === 'cancelled' ? 'cancelled' : 'failed',
      { reason: settled.error ?? `Team run ${settled.status}` },
    );
    return { task: updated, runId: teamRun.id };
  }

  async retryTask(taskId: string): Promise<CanonicalEngineeringTask> {
    const task = await this.taskService.getTask(taskId);
    if (!task) {
      throw new Error(`Canonical task '${taskId}' not found.`);
    }
    if (task.status !== 'failed') {
      throw new Error(
        `Only 'failed' tasks can be retried (task '${taskId}' is '${task.status}').`,
      );
    }

    await this.runtimeStore.update((state) => {
      const target = state.tasks[taskId];
      if (target) {
        target.retryCount += 1;
      }
    });

    return this.taskService.transitionTask(taskId, 'ready');
  }

  async recoverInterruptedRuns(): Promise<{ recoveredTaskIds: string[] }> {
    const recoveredTaskIds: string[] = [];
    const now = new Date().toISOString();

    await this.runtimeStore.update((state) => {
      for (const task of Object.values(state.tasks)) {
        let hadRunning = false;
        task.executionRuns = task.executionRuns.map((run) => {
          if (run.status === 'running') {
            hadRunning = true;
            return {
              ...run,
              status: 'cancelled',
              endedAt: now,
              summary: 'Interrupted run recovered after restart/termination.',
            };
          }
          return run;
        });

        if (task.status === 'in_progress' && hadRunning) {
          const depsReady = task.dependsOnTaskIds.every((depId) => {
            const dep = state.tasks[depId];
            return (
              dep !== undefined &&
              (dep.status === 'verified' || dep.status === 'completed')
            );
          });
          task.status = depsReady ? 'ready' : 'blocked';
          if (!depsReady) {
            task.blockedReason =
              'Recovered from interrupted run while dependencies remain incomplete.';
          }
          task.updatedAt = now;
          recoveredTaskIds.push(task.id);
        }
      }
    });

    return { recoveredTaskIds };
  }
}
