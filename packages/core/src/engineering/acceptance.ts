/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { DeliveryService } from './delivery.js';
import type { EngineeringRuntimeStore } from './runtimeStore.js';
import type { ValidationService } from './validation.js';
import {
  AcceptanceRecordSchema,
  type AcceptanceDecision,
  type AcceptanceRecord,
  type WorkPackageRecord,
} from './types.js';

export interface RecordAcceptanceInput {
  targetKind: 'milestone' | 'work_package' | 'task';
  targetId: string;
  decision: AcceptanceDecision;
  reviewer: string;
  rationale: string;
  unmetCriteria?: string[];
  knownLimitations?: string[];
  openRisks?: string[];
  createGapClosure?: boolean;
}

export class AcceptanceService {
  constructor(
    private readonly runtimeStore: EngineeringRuntimeStore,
    private readonly delivery: DeliveryService,
    private readonly validation: ValidationService,
  ) {}

  async recordAcceptance(input: RecordAcceptanceInput): Promise<{
    acceptance: AcceptanceRecord;
    gapClosureWorkPackages: WorkPackageRecord[];
  }> {
    if (!input.reviewer.trim()) {
      throw new Error(
        'Explicit human acceptance requires a non-empty reviewer identity.',
      );
    }
    if (!input.rationale.trim()) {
      throw new Error('Human acceptance decision requires a rationale.');
    }

    const state = await this.runtimeStore.load();
    let requirementIds: string[] = [];
    let validationIds: string[] = [];
    let milestoneIdForGap: string | undefined;

    if (input.targetKind === 'milestone') {
      const ms = state.milestones[input.targetId];
      if (!ms) throw new Error(`Milestone '${input.targetId}' not found.`);
      requirementIds = [...ms.requirementIds];
      milestoneIdForGap = ms.id;
      validationIds = Object.values(state.validations)
        .filter((v) => v.milestoneId === ms.id)
        .map((v) => v.id);
    } else if (input.targetKind === 'work_package') {
      const wp = state.workPackages[input.targetId];
      if (!wp) throw new Error(`Work Package '${input.targetId}' not found.`);
      requirementIds = [
        ...wp.productRequirementIds,
        ...wp.technicalRequirementIds,
      ];
      milestoneIdForGap = wp.milestoneId;
      validationIds = Object.values(state.validations)
        .filter((v) => v.workPackageId === wp.id)
        .map((v) => v.id);
    } else {
      const task = state.tasks[input.targetId];
      if (!task)
        throw new Error(`Canonical task '${input.targetId}' not found.`);
      requirementIds = [...task.requirementIds];
      validationIds = [...task.validationIds];
      const wp = state.workPackages[task.workPackageId];
      milestoneIdForGap = wp?.milestoneId;
    }

    if (input.decision === 'accepted' && validationIds.length > 0) {
      for (const vid of validationIds) {
        const val = state.validations[vid];
        if (val) {
          const staleness = await this.validation.checkValidationStaleness(val);
          if (staleness.stale) {
            throw new Error(
              `Cannot record 'accepted' while validation '${vid}' is stale (${staleness.changedFiles.join(', ')} changed).`,
            );
          }
        }
      }
    }

    const now = new Date().toISOString();
    let acceptance!: AcceptanceRecord;

    await this.runtimeStore.update((draft) => {
      draft.counters.acceptance += 1;
      const id = `ACC-${String(draft.counters.acceptance).padStart(4, '0')}`;
      acceptance = AcceptanceRecordSchema.parse({
        id,
        targetKind: input.targetKind,
        targetId: input.targetId,
        decision: input.decision,
        reviewer: input.reviewer,
        rationale: input.rationale,
        requirementIds,
        validationIds,
        unmetCriteria: input.unmetCriteria ?? [],
        knownLimitations: input.knownLimitations ?? [],
        openRisks: input.openRisks ?? [],
        gapClosureWorkPackageIds: [],
        decidedAt: now,
      });
      draft.acceptances.push(acceptance);

      if (
        input.targetKind === 'work_package' &&
        draft.workPackages[input.targetId]
      ) {
        const wp = draft.workPackages[input.targetId];
        if (input.decision === 'accepted') {
          wp.status = 'completed';
        } else if (
          input.decision === 'rejected' ||
          input.decision === 'changes_requested'
        ) {
          wp.status = 'rejected';
        }
        wp.updatedAt = now;
      }

      if (
        input.targetKind === 'milestone' &&
        draft.milestones[input.targetId]
      ) {
        const ms = draft.milestones[input.targetId];
        if (input.decision === 'accepted') {
          ms.status = 'completed';
        } else if (input.decision === 'partially_accepted') {
          ms.status = 'partially_completed';
        } else if (
          input.decision === 'rejected' ||
          input.decision === 'changes_requested'
        ) {
          ms.status = 'blocked';
        }
        ms.updatedAt = now;
      }
    });

    const gapClosureWorkPackages: WorkPackageRecord[] = [];
    const shouldCreateGapClosure =
      input.createGapClosure ??
      (input.decision === 'rejected' ||
        input.decision === 'changes_requested' ||
        (input.decision === 'partially_accepted' &&
          (input.unmetCriteria?.length ?? 0) > 0));

    if (shouldCreateGapClosure && milestoneIdForGap) {
      const criteriaList =
        input.unmetCriteria && input.unmetCriteria.length > 0
          ? input.unmetCriteria
          : [input.rationale];

      const validReqIds = requirementIds.filter(
        (id) => state.requirements[id] !== undefined,
      );
      const productReqIds = validReqIds.filter(
        (id) => state.requirements[id]?.kind === 'product',
      );
      const techReqIds = validReqIds.filter(
        (id) => state.requirements[id]?.kind === 'technical',
      );

      const gapWp = await this.delivery.createWorkPackage({
        title: `Gap Closure for ${input.targetId} (${acceptance.id})`,
        objective: `Resolve unmet acceptance criteria from ${acceptance.id}: ${criteriaList.join('; ')}`,
        scope: `Address findings from ${acceptance.id} (${input.decision}) without discarding prior implementation or acceptance history.`,
        deliverables: criteriaList.map((c) => `Remediate: ${c}`),
        milestoneId: milestoneIdForGap,
        productRequirementIds: productReqIds,
        technicalRequirementIds: techReqIds,
        acceptanceCriteria: criteriaList.map((c) => ({
          description: `Verified resolution of: ${c}`,
          requirementIds: validReqIds,
          verificationMethod:
            'Re-run affected automated checks and human re-acceptance',
        })),
        isGapClosure: true,
        parentAcceptanceId: acceptance.id,
      });

      gapClosureWorkPackages.push(gapWp);

      await this.runtimeStore.update((draft) => {
        const idx = draft.acceptances.findIndex((a) => a.id === acceptance.id);
        acceptance = {
          ...acceptance,
          gapClosureWorkPackageIds: [
            ...acceptance.gapClosureWorkPackageIds,
            gapWp.id,
          ],
        };
        draft.acceptances[idx] = acceptance;
      });
    }

    await this.delivery.syncAcceptanceMatrixDocument();
    await this.delivery.syncMilestoneMapDocument();

    return {
      acceptance,
      gapClosureWorkPackages,
    };
  }

  async listAcceptanceHistory(targetId?: string): Promise<AcceptanceRecord[]> {
    const state = await this.runtimeStore.load();
    return state.acceptances.filter((a) =>
      targetId ? a.targetId === targetId : true,
    );
  }
}
