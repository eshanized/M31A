/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import {
  TaskStatus,
  TaskType,
  type TrackerTask,
} from '../services/trackerTypes.js';
import type { TrackerService } from '../services/trackerService.js';
import type { TeamService } from '../agents/team/service.js';
import type { TeamTask } from '../agents/team/types.js';
import { normalizeOwnedPaths } from '../agents/team/store.js';
import type { EngineeringRuntimeStore } from './runtimeStore.js';
import {
  ALLOWED_CANONICAL_TASK_TRANSITIONS,
  CanonicalEngineeringTaskSchema,
  type CanonicalEngineeringTask,
  type CanonicalTaskStatus,
  type ExecutionRunRef,
  type ValidationEvidenceRecord,
} from './types.js';

/**
 * Whether a validation record may satisfy a task-specific gate.
 *
 * A record explicitly attached to a different task never counts, even when
 * both tasks share a Work Package. Work-Package-scoped records (no taskId)
 * intentionally count for every task in that Work Package.
 */
export function isValidationScopedToTask(
  record: Pick<ValidationEvidenceRecord, 'taskId' | 'workPackageId'>,
  task: Pick<CanonicalEngineeringTask, 'id' | 'workPackageId'>,
): boolean {
  if (record.taskId !== undefined) {
    return record.taskId === task.id;
  }
  return record.workPackageId === task.workPackageId;
}

/** Identities that executed a task; evidence produced by them is not independent. */
export function getTaskExecutorIds(
  task: Pick<CanonicalEngineeringTask, 'assignee' | 'executionRuns'>,
): Set<string> {
  const ids = new Set<string>();
  if (task.assignee) ids.add(task.assignee);
  for (const run of task.executionRuns) {
    if (run.executorId) ids.add(run.executorId);
  }
  return ids;
}

export interface CreateCanonicalTaskInput {
  id?: string;
  workPackageId: string;
  title: string;
  description: string;
  requirementIds?: string[];
  acceptanceCriteria?: string[];
  dependsOnTaskIds?: string[];
  ownedComponents?: string[];
  ownedPaths?: string[];
  assignee?: string;
  verificationMethods?: string[];
}

export interface TransitionTaskOptions {
  reason?: string;
  assignee?: string;
  validationIds?: string[];
  completionEvidence?: string[];
  requireHumanAcceptance?: boolean;
  /** Trusted identity of the caller requesting verification (never model-supplied). */
  verifierId?: string;
}

export class CanonicalTaskService {
  private evidenceFreshnessChecker:
    | ((record: ValidationEvidenceRecord) => Promise<boolean>)
    | undefined;

  constructor(private readonly runtimeStore: EngineeringRuntimeStore) {}

  /**
   * Registers the authoritative freshness check for validation evidence
   * (wired by ValidationService, which owns fingerprint computation).
   * Verified transitions fail closed when no checker is registered.
   */
  setEvidenceFreshnessChecker(
    checker: (record: ValidationEvidenceRecord) => Promise<boolean>,
  ): void {
    this.evidenceFreshnessChecker = checker;
  }

  async createTask(
    input: CreateCanonicalTaskInput,
  ): Promise<CanonicalEngineeringTask> {
    const now = new Date().toISOString();
    let created!: CanonicalEngineeringTask;

    await this.runtimeStore.update((state) => {
      const wp = state.workPackages[input.workPackageId];
      if (!wp) {
        throw new Error(
          `Work Package '${input.workPackageId}' not found for task.`,
        );
      }

      let id = input.id;
      if (!id) {
        state.counters.task += 1;
        id = `TASK-${String(state.counters.task).padStart(4, '0')}`;
      }
      if (state.tasks[id]) {
        throw new Error(`Canonical task '${id}' already exists.`);
      }

      const dependsOnTaskIds = [...new Set(input.dependsOnTaskIds ?? [])];
      for (const depId of dependsOnTaskIds) {
        if (depId === id) {
          throw new Error(`Task '${id}' cannot depend on itself.`);
        }
        if (!state.tasks[depId]) {
          throw new Error(
            `Dependency task '${depId}' does not exist for '${id}'.`,
          );
        }
      }

      const depsSatisfied = dependsOnTaskIds.every((depId) => {
        const dep = state.tasks[depId];
        return (
          dep !== undefined &&
          (dep.status === 'verified' || dep.status === 'completed')
        );
      });

      const ownedPaths = normalizeOwnedPaths(input.ownedPaths) ?? [];

      created = CanonicalEngineeringTaskSchema.parse({
        id,
        workPackageId: input.workPackageId,
        title: input.title,
        description: input.description,
        requirementIds: input.requirementIds ?? [
          ...wp.productRequirementIds,
          ...wp.technicalRequirementIds,
        ],
        acceptanceCriteria:
          input.acceptanceCriteria ??
          wp.acceptanceCriteria.map((c) => `${c.id}: ${c.description}`),
        dependsOnTaskIds,
        ownedComponents: input.ownedComponents ?? wp.ownedComponents,
        ownedPaths,
        assignee: input.assignee,
        verificationMethods:
          input.verificationMethods ?? wp.verificationMethods,
        status: depsSatisfied ? 'ready' : 'pending',
        executionRuns: [],
        validationIds: [],
        completionEvidence: [],
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
      });

      this.assertNoTaskCycles(state.tasks, created);
      state.tasks[id] = created;
    });

    return created;
  }

  private assertNoTaskCycles(
    tasks: Record<string, CanonicalEngineeringTask>,
    candidate: CanonicalEngineeringTask,
  ): void {
    const merged: Record<string, CanonicalEngineeringTask> = {
      ...tasks,
      [candidate.id]: candidate,
    };
    const visited = new Set<string>();
    const stack = new Set<string>();

    const visit = (id: string) => {
      if (stack.has(id)) {
        throw new Error(`Circular task dependency detected involving '${id}'.`);
      }
      if (visited.has(id)) return;
      stack.add(id);
      const node = merged[id];
      if (node) {
        for (const depId of node.dependsOnTaskIds) {
          visit(depId);
        }
      }
      stack.delete(id);
      visited.add(id);
    };

    visit(candidate.id);
  }

  async addDependency(
    taskId: string,
    dependsOnId: string,
  ): Promise<CanonicalEngineeringTask> {
    if (taskId === dependsOnId) {
      throw new Error(`Task '${taskId}' cannot depend on itself.`);
    }
    let updated!: CanonicalEngineeringTask;
    const now = new Date().toISOString();

    await this.runtimeStore.update((state) => {
      const task = state.tasks[taskId];
      const dep = state.tasks[dependsOnId];
      if (!task) throw new Error(`Task '${taskId}' not found.`);
      if (!dep) throw new Error(`Dependency task '${dependsOnId}' not found.`);

      if (!task.dependsOnTaskIds.includes(dependsOnId)) {
        const candidate: CanonicalEngineeringTask = {
          ...task,
          dependsOnTaskIds: [...task.dependsOnTaskIds, dependsOnId],
          updatedAt: now,
        };
        this.assertNoTaskCycles(state.tasks, candidate);

        // Dependencies may only change while the task has not started (or
        // after failing/blocking, whose transitions re-guard dependencies).
        // Active or terminal work cannot silently acquire a prerequisite it
        // never satisfied.
        const mutableStatuses: CanonicalTaskStatus[] = [
          'pending',
          'ready',
          'blocked',
          'failed',
        ];
        if (!mutableStatuses.includes(candidate.status)) {
          throw new Error(
            `Cannot add a dependency to task '${taskId}' in status '${candidate.status}'; ` +
              `dependency changes are only allowed for pending, ready, blocked, or failed tasks.`,
          );
        }

        const depsSatisfied = (t: CanonicalEngineeringTask): boolean =>
          t.dependsOnTaskIds.every((depId) => {
            const d = state.tasks[depId];
            return (
              d !== undefined &&
              (d.status === 'verified' || d.status === 'completed')
            );
          });

        // Reconcile readiness in both directions.
        if (candidate.status === 'ready' && !depsSatisfied(candidate)) {
          candidate.status = 'pending';
        } else if (candidate.status === 'pending' && depsSatisfied(candidate)) {
          candidate.status = 'ready';
        }
        state.tasks[taskId] = candidate;
        updated = candidate;

        // Cascade readiness reconciliation to downstream pending/ready
        // dependents so persisted status never contradicts the graph.
        const queue: string[] = [taskId];
        const visited = new Set<string>([taskId]);
        while (queue.length > 0) {
          const currentId = queue.shift()!;
          for (const dependent of Object.values(state.tasks)) {
            if (
              visited.has(dependent.id) ||
              !dependent.dependsOnTaskIds.includes(currentId)
            ) {
              continue;
            }
            visited.add(dependent.id);
            queue.push(dependent.id);
            if (
              dependent.status !== 'pending' &&
              dependent.status !== 'ready'
            ) {
              continue;
            }
            const satisfied = depsSatisfied(dependent);
            const nextStatus = satisfied ? 'ready' : 'pending';
            if (dependent.status !== nextStatus) {
              dependent.status = nextStatus;
              dependent.updatedAt = now;
            }
          }
        }
      } else {
        updated = task;
      }
    });

    return updated;
  }

  async transitionTask(
    taskId: string,
    targetStatus: CanonicalTaskStatus,
    options: TransitionTaskOptions = {},
  ): Promise<CanonicalEngineeringTask> {
    const now = new Date().toISOString();
    let updated!: CanonicalEngineeringTask;

    await this.runtimeStore.update(async (state) => {
      const task = state.tasks[taskId];
      if (!task) {
        throw new Error(`Canonical task '${taskId}' not found.`);
      }

      const allowed = ALLOWED_CANONICAL_TASK_TRANSITIONS[task.status];
      if (!allowed.includes(targetStatus)) {
        throw new Error(
          `Invalid canonical task transition for '${taskId}': '${task.status}' -> '${targetStatus}'. Allowed: ${allowed.join(', ') || 'none'}.`,
        );
      }

      if (targetStatus === 'ready' || targetStatus === 'in_progress') {
        const blockingDeps = task.dependsOnTaskIds.filter((depId) => {
          const dep = state.tasks[depId];
          return (
            !dep || (dep.status !== 'verified' && dep.status !== 'completed')
          );
        });
        if (blockingDeps.length > 0) {
          throw new Error(
            `Task '${taskId}' cannot transition to '${targetStatus}' while dependencies [${blockingDeps.join(', ')}] are not verified/completed.`,
          );
        }
      }

      if (targetStatus === 'verified') {
        const candidateValIds =
          options.validationIds && options.validationIds.length > 0
            ? options.validationIds
            : task.validationIds;
        const passingVals = candidateValIds
          .map((vid) => state.validations[vid])
          .filter(
            (v) =>
              v !== undefined &&
              v.outcome === 'passed' &&
              isValidationScopedToTask(v, task),
          );
        if (passingVals.length === 0) {
          throw new Error(
            `Task '${taskId}' cannot be marked 'verified' without passing ValidationEvidenceRecord(s).`,
          );
        }

        // Independent verification is enforced here, at the service
        // boundary, so no caller can bypass it via a direct transition:
        // the requesting verifier and the evidence producer must both
        // differ from the task executor(s), and evidence must be fresh.
        const executorIds = getTaskExecutorIds(task);
        if (
          options.verifierId !== undefined &&
          executorIds.has(options.verifierId)
        ) {
          throw new Error(
            `Independent verification violated: verifier '${options.verifierId}' cannot be the same as task executor '${task.assignee}'.`,
          );
        }
        const independentVals = passingVals.filter(
          (v) => !executorIds.has(v.environment.verifierId),
        );
        if (independentVals.length === 0) {
          throw new Error(
            `Task '${taskId}' cannot be marked 'verified' with ValidationEvidenceRecord(s) produced by its own executor; independent verification evidence is required.`,
          );
        }
        if (!this.evidenceFreshnessChecker) {
          throw new Error(
            `Task '${taskId}' cannot be marked 'verified': no validation freshness checker is configured, so evidence freshness cannot be established.`,
          );
        }
        const freshVals: ValidationEvidenceRecord[] = [];
        for (const val of independentVals) {
          if (await this.evidenceFreshnessChecker(val)) {
            freshVals.push(val);
          }
        }
        if (freshVals.length === 0) {
          throw new Error(
            `Task '${taskId}' cannot be marked 'verified': all ValidationEvidenceRecord(s) are stale; re-run validation.`,
          );
        }
      }

      if (targetStatus === 'completed') {
        const wp = state.workPackages[task.workPackageId];
        const milestone = wp ? state.milestones[wp.milestoneId] : undefined;
        // Persisted policy is non-relaxable: a caller may strengthen the
        // requirement, but passing false can never override a milestone
        // that requires human acceptance.
        const requireAcc =
          (milestone?.requiresHumanAcceptance ?? false) ||
          (options.requireHumanAcceptance ?? false);
        if (requireAcc) {
          const accepted = state.acceptances.some(
            (a) =>
              (a.targetId === task.id ||
                a.targetId === task.workPackageId ||
                (milestone && a.targetId === milestone.id)) &&
              (a.decision === 'accepted' ||
                a.decision === 'partially_accepted'),
          );
          if (!accepted) {
            throw new Error(
              `Task '${taskId}' requires explicit human acceptance before transitioning to 'completed'.`,
            );
          }
        }
      }

      const nextValidationIds = options.validationIds
        ? [...new Set([...task.validationIds, ...options.validationIds])]
        : task.validationIds;
      const nextEvidence = options.completionEvidence
        ? [
            ...new Set([
              ...task.completionEvidence,
              ...options.completionEvidence,
            ]),
          ]
        : task.completionEvidence;

      updated = {
        ...task,
        status: targetStatus,
        ...(options.assignee !== undefined
          ? { assignee: options.assignee }
          : {}),
        ...(targetStatus === 'blocked' && options.reason
          ? { blockedReason: options.reason }
          : targetStatus !== 'blocked'
            ? { blockedReason: undefined }
            : {}),
        validationIds: nextValidationIds,
        completionEvidence: nextEvidence,
        updatedAt: now,
      };
      state.tasks[taskId] = updated;

      // Refresh downstream pending tasks if this task became verified or completed
      if (targetStatus === 'verified' || targetStatus === 'completed') {
        for (const candidate of Object.values(state.tasks)) {
          if (candidate.status !== 'pending') continue;
          const allDepsReady = candidate.dependsOnTaskIds.every((depId) => {
            const dep = state.tasks[depId];
            return (
              dep !== undefined &&
              (dep.status === 'verified' || dep.status === 'completed')
            );
          });
          if (allDepsReady) {
            candidate.status = 'ready';
            candidate.updatedAt = now;
          }
        }
      }
    });

    return updated;
  }

  async recordExecutionRun(
    taskId: string,
    runRef: ExecutionRunRef,
  ): Promise<CanonicalEngineeringTask> {
    const now = new Date().toISOString();
    let updated!: CanonicalEngineeringTask;

    await this.runtimeStore.update((state) => {
      const task = state.tasks[taskId];
      if (!task) throw new Error(`Canonical task '${taskId}' not found.`);
      const idx = task.executionRuns.findIndex((r) => r.runId === runRef.runId);
      const runs = [...task.executionRuns];
      if (idx >= 0) {
        runs[idx] = runRef;
      } else {
        runs.push(runRef);
      }
      updated = {
        ...task,
        executionRuns: runs,
        updatedAt: now,
      };
      state.tasks[taskId] = updated;
    });

    return updated;
  }

  async listTasks(filter?: {
    workPackageId?: string;
    status?: CanonicalTaskStatus;
  }): Promise<CanonicalEngineeringTask[]> {
    const state = await this.runtimeStore.load();
    return Object.values(state.tasks)
      .filter((t) => {
        if (filter?.workPackageId && t.workPackageId !== filter.workPackageId) {
          return false;
        }
        if (filter?.status && t.status !== filter.status) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async getTask(taskId: string): Promise<CanonicalEngineeringTask | null> {
    const state = await this.runtimeStore.load();
    return state.tasks[taskId] ?? null;
  }

  /**
   * Mirrors a canonical task into M31A's TrackerService for interactive todo display
   * while keeping canonical lifecycle state authoritative in runtimeStore.
   */
  async mirrorToTrackerService(
    taskId: string,
    trackerService: TrackerService,
  ): Promise<TrackerTask> {
    const task = await this.getTask(taskId);
    if (!task) {
      throw new Error(`Canonical task '${taskId}' not found.`);
    }

    const mappedStatus = mapCanonicalStatusToTrackerStatus(task.status);
    if (task.trackerTaskId) {
      const existing = await trackerService.getTask(task.trackerTaskId);
      if (existing) {
        return trackerService.updateTask(existing.id, {
          title: `[${task.id}] ${task.title}`,
          description: task.description,
          status: mappedStatus,
          metadata: {
            ...(existing.metadata ?? {}),
            canonicalTaskId: task.id,
            workPackageId: task.workPackageId,
            canonicalStatus: task.status,
          },
        });
      }
    }

    const created = await trackerService.createTask({
      title: `[${task.id}] ${task.title}`,
      description: task.description,
      type: TaskType.TASK,
      status: mappedStatus,
      dependencies: [],
      metadata: {
        canonicalTaskId: task.id,
        workPackageId: task.workPackageId,
        canonicalStatus: task.status,
      },
    });

    await this.runtimeStore.update((state) => {
      const target = state.tasks[taskId];
      if (target) {
        target.trackerTaskId = created.id;
        target.updatedAt = new Date().toISOString();
      }
    });

    return created;
  }

  /**
   * Synchronizes status updates from TrackerService back into canonical tasks
   * WITHOUT allowing tracker `closed` status to bypass verification or acceptance.
   */
  async syncFromTrackerService(
    trackerService: TrackerService,
  ): Promise<{ updatedTaskIds: string[] }> {
    const trackerTasks = await trackerService.listTasks();
    const updatedTaskIds: string[] = [];

    for (const tt of trackerTasks) {
      const rawCanonicalId = tt.metadata?.['canonicalTaskId'];
      if (typeof rawCanonicalId !== 'string' || !rawCanonicalId) continue;

      const canonical = await this.getTask(rawCanonicalId);
      if (!canonical) continue;

      if (
        tt.status === TaskStatus.IN_PROGRESS &&
        canonical.status === 'ready'
      ) {
        await this.transitionTask(canonical.id, 'in_progress', {
          reason: 'Synced from TrackerService',
        });
        updatedTaskIds.push(canonical.id);
      } else if (
        tt.status === TaskStatus.BLOCKED &&
        (canonical.status === 'ready' || canonical.status === 'in_progress')
      ) {
        await this.transitionTask(canonical.id, 'blocked', {
          reason: 'Blocked in TrackerService',
        });
        updatedTaskIds.push(canonical.id);
      } else if (
        tt.status === TaskStatus.CLOSED &&
        canonical.status === 'in_progress'
      ) {
        // Closing a tracker item NEVER verifies or completes the canonical task;
        // it enters `needs_review` awaiting independent verification.
        await this.transitionTask(canonical.id, 'needs_review', {
          reason: 'Tracker task closed; awaiting independent verification',
        });
        updatedTaskIds.push(canonical.id);
      }
    }

    return { updatedTaskIds };
  }

  /**
   * Creates or links a TeamTask inside TeamService bound to a canonical engineering task ID.
   */
  async bindToTeamTask(
    canonicalTaskId: string,
    teamService: TeamService,
    options: { createdBy?: string; assignee?: string } = {},
  ): Promise<TeamTask> {
    const canonical = await this.getTask(canonicalTaskId);
    if (!canonical) {
      throw new Error(`Canonical task '${canonicalTaskId}' not found.`);
    }

    const state = await this.runtimeStore.load();
    const teamDependsOn: string[] = [];
    for (const depId of canonical.dependsOnTaskIds) {
      const depTask = state.tasks[depId];
      if (
        depTask?.teamTaskRef &&
        depTask.teamTaskRef.teamName === teamService.getTeamName()
      ) {
        teamDependsOn.push(depTask.teamTaskRef.teamTaskId);
      }
    }

    const teamTask = teamService.addTask({
      title: canonical.title,
      description: canonical.description,
      createdBy: options.createdBy ?? teamService.getLeadId(),
      assignee: options.assignee ?? canonical.assignee,
      dependsOn: teamDependsOn,
      ownedPaths:
        canonical.ownedPaths.length > 0 ? canonical.ownedPaths : undefined,
      canonicalTaskId: canonical.id,
      workPackageId: canonical.workPackageId,
    });

    await this.runtimeStore.update((draft) => {
      const target = draft.tasks[canonicalTaskId];
      if (target) {
        target.teamTaskRef = {
          teamName: teamService.getTeamName(),
          teamTaskId: teamTask.id,
        };
        target.updatedAt = new Date().toISOString();
      }
    });

    if (teamTask.status === 'in_progress' && canonical.status === 'ready') {
      await this.transitionTask(canonical.id, 'in_progress', {
        assignee: teamTask.assignee,
      });
    }

    return teamTask;
  }

  /**
   * Synchronizes TeamService task board outcomes back into canonical tasks.
   * A completed TeamTask moves the canonical task to `needs_review` — never `verified` or `completed`.
   */
  async syncFromTeamService(
    teamService: TeamService,
  ): Promise<{ updatedTaskIds: string[] }> {
    const teamTasks = teamService.listTasks();
    const updatedTaskIds: string[] = [];

    for (const tt of teamTasks) {
      if (!tt.canonicalTaskId) continue;
      const canonical = await this.getTask(tt.canonicalTaskId);
      if (!canonical) continue;

      if (tt.status === 'in_progress' && canonical.status === 'ready') {
        await this.transitionTask(canonical.id, 'in_progress', {
          assignee: tt.assignee,
        });
        updatedTaskIds.push(canonical.id);
      } else if (
        tt.status === 'blocked' &&
        (canonical.status === 'ready' || canonical.status === 'in_progress')
      ) {
        await this.transitionTask(canonical.id, 'blocked', {
          reason: tt.summary ?? 'Blocked in team execution',
        });
        updatedTaskIds.push(canonical.id);
      } else if (tt.status === 'completed') {
        if (canonical.status === 'ready') {
          await this.transitionTask(canonical.id, 'in_progress', {
            assignee: tt.assignee,
          });
        }
        const refreshed = await this.getTask(canonical.id);
        if (refreshed?.status === 'in_progress') {
          await this.transitionTask(canonical.id, 'needs_review', {
            assignee: tt.assignee,
            completionEvidence: tt.summary ? [tt.summary] : undefined,
          });
          updatedTaskIds.push(canonical.id);
        }
      }
    }

    return { updatedTaskIds };
  }
}

export function mapCanonicalStatusToTrackerStatus(
  status: CanonicalTaskStatus,
): TaskStatus {
  switch (status) {
    case 'pending':
    case 'ready':
      return TaskStatus.OPEN;
    case 'in_progress':
      return TaskStatus.IN_PROGRESS;
    case 'blocked':
    case 'failed':
      return TaskStatus.BLOCKED;
    case 'needs_review':
    case 'verified':
    case 'completed':
    case 'cancelled':
      return TaskStatus.CLOSED;
    default: {
      const exhaustive: never = status;
      throw new Error(`Unhandled canonical task status: ${String(exhaustive)}`);
    }
  }
}
