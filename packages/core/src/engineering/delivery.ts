/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { EngineeringRuntimeStore } from './runtimeStore.js';
import type { EngineeringWorkspaceManager } from './workspace.js';
import {
  AcceptanceCriterionSchema,
  MilestoneRecordSchema,
  WorkPackageRecordSchema,
  type AcceptanceCriterion,
  type MilestoneRecord,
  type SpaceDocumentMetadata,
  type WorkPackageRecord,
} from './types.js';

export interface CreateMilestoneInput {
  id?: string;
  title: string;
  objective: string;
  rationale: string;
  scope?: string[];
  requirementIds?: string[];
  specDocIds?: string[];
  dependsOnMilestoneIds?: string[];
  completionConditions?: string[];
  validationRequirements?: string[];
  risks?: string[];
  requiresHumanAcceptance?: boolean;
}

export interface CreateWorkPackageInput {
  id?: string;
  title: string;
  objective: string;
  scope: string;
  deliverables: string[];
  milestoneId: string;
  productRequirementIds?: string[];
  technicalRequirementIds?: string[];
  decisionIds?: string[];
  researchIds?: string[];
  constraints?: string[];
  dependsOnWorkPackageIds?: string[];
  ownedComponents?: string[];
  ownedPaths?: string[];
  acceptanceCriteria: Array<{
    id?: string;
    description: string;
    requirementIds?: string[];
    verificationMethod: string;
  }>;
  verificationMethods?: string[];
  completionConditions?: string[];
  isGapClosure?: boolean;
  parentAcceptanceId?: string;
}

export class DeliveryService {
  constructor(
    private readonly workspace: EngineeringWorkspaceManager,
    private readonly runtimeStore: EngineeringRuntimeStore,
  ) {}

  async createOrUpdateMilestone(
    input: CreateMilestoneInput,
  ): Promise<MilestoneRecord> {
    const now = new Date().toISOString();
    let saved!: MilestoneRecord;

    await this.runtimeStore.update((state) => {
      let id = input.id;
      if (!id) {
        state.counters.milestone += 1;
        id = `MS-${String(state.counters.milestone).padStart(3, '0')}`;
      }
      for (const depId of input.dependsOnMilestoneIds ?? []) {
        if (depId === id) {
          throw new Error(`Milestone '${id}' cannot depend on itself.`);
        }
        if (!state.milestones[depId]) {
          throw new Error(`Milestone dependency '${depId}' does not exist.`);
        }
      }

      const existing = state.milestones[id];
      const dependsOnMilestoneIds = input.dependsOnMilestoneIds ?? [];

      // A completed milestone that acquires an unsatisfied prerequisite is
      // no longer complete; reconcile its status instead of preserving a
      // completion claim the dependency graph contradicts.
      const hasUnsatisfiedDependency = dependsOnMilestoneIds.some(
        (depId) => state.milestones[depId]?.status !== 'completed',
      );
      const reconciledStatus =
        existing?.status === 'completed' && hasUnsatisfiedDependency
          ? 'active'
          : (existing?.status ?? 'planned');

      saved = MilestoneRecordSchema.parse({
        id,
        title: input.title,
        objective: input.objective,
        rationale: input.rationale,
        scope: input.scope ?? [],
        requirementIds: input.requirementIds ?? [],
        specDocIds: input.specDocIds ?? [],
        workPackageIds: existing?.workPackageIds ?? [],
        dependsOnMilestoneIds,
        completionConditions: input.completionConditions ?? [],
        validationRequirements: input.validationRequirements ?? [],
        risks: input.risks ?? [],
        requiresHumanAcceptance: input.requiresHumanAcceptance ?? true,
        status: reconciledStatus,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      this.assertNoMilestoneCycles(state.milestones, saved);
      state.milestones[id] = saved;
    });

    await this.syncMilestoneMapDocument();
    return saved;
  }

  async createWorkPackage(
    input: CreateWorkPackageInput,
  ): Promise<WorkPackageRecord> {
    const now = new Date().toISOString();
    let wp!: WorkPackageRecord;

    await this.runtimeStore.update((state) => {
      const milestone = state.milestones[input.milestoneId];
      if (!milestone) {
        throw new Error(
          `Milestone '${input.milestoneId}' not found for Work Package.`,
        );
      }

      let id = input.id;
      if (!id) {
        state.counters.workPackage += 1;
        id = `WP-${String(state.counters.workPackage).padStart(4, '0')}`;
      }

      for (const depId of input.dependsOnWorkPackageIds ?? []) {
        if (depId === id) {
          throw new Error(`Work Package '${id}' cannot depend on itself.`);
        }
        if (!state.workPackages[depId]) {
          throw new Error(`Work Package dependency '${depId}' does not exist.`);
        }
      }

      const reqIds = [
        ...(input.productRequirementIds ?? []),
        ...(input.technicalRequirementIds ?? []),
      ];
      for (const reqId of reqIds) {
        if (!state.requirements[reqId]) {
          throw new Error(
            `Requirement '${reqId}' referenced by Work Package '${id}' is not registered.`,
          );
        }
      }

      const criteria: AcceptanceCriterion[] = input.acceptanceCriteria.map(
        (c, index) =>
          AcceptanceCriterionSchema.parse({
            id: c.id ?? `${id}-AC-${index + 1}`,
            description: c.description,
            requirementIds: c.requirementIds ?? reqIds,
            verificationMethod: c.verificationMethod,
            status: 'unverified',
          }),
      );

      const documentPath = `delivery/work-packages/${id}.md`;
      const existing = state.workPackages[id];

      wp = WorkPackageRecordSchema.parse({
        id,
        title: input.title,
        objective: input.objective,
        scope: input.scope,
        deliverables: input.deliverables,
        milestoneId: input.milestoneId,
        productRequirementIds: input.productRequirementIds ?? [],
        technicalRequirementIds: input.technicalRequirementIds ?? [],
        decisionIds: input.decisionIds ?? [],
        researchIds: input.researchIds ?? [],
        constraints: input.constraints ?? [],
        dependsOnWorkPackageIds: input.dependsOnWorkPackageIds ?? [],
        ownedComponents: input.ownedComponents ?? [],
        ownedPaths: input.ownedPaths ?? [],
        acceptanceCriteria: criteria,
        verificationMethods:
          input.verificationMethods ??
          criteria.map((c) => c.verificationMethod),
        completionConditions: input.completionConditions ?? [],
        status: existing?.status ?? 'ready',
        isGapClosure: input.isGapClosure ?? false,
        parentAcceptanceId: input.parentAcceptanceId,
        documentPath,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });

      this.assertNoWorkPackageCycles(state.workPackages, wp);

      state.workPackages[id] = wp;
      if (!milestone.workPackageIds.includes(id)) {
        milestone.workPackageIds.push(id);
        milestone.updatedAt = now;
      }

      for (const reqId of reqIds) {
        const req = state.requirements[reqId];
        if (req) {
          if (!req.workPackageIds.includes(id)) {
            req.workPackageIds.push(id);
          }
          for (const ac of criteria) {
            if (
              ac.requirementIds.includes(reqId) &&
              !req.acceptanceCriteriaIds.includes(ac.id)
            ) {
              req.acceptanceCriteriaIds.push(ac.id);
            }
          }
        }
      }
    });

    await this.writeWorkPackageDocument(wp, now);
    await this.syncMilestoneMapDocument();
    await this.syncAcceptanceMatrixDocument();
    return wp;
  }

  private assertNoMilestoneCycles(
    existingMap: Record<string, MilestoneRecord>,
    candidate: MilestoneRecord,
  ): void {
    const merged: Record<string, MilestoneRecord> = {
      ...existingMap,
      [candidate.id]: candidate,
    };
    const visited = new Set<string>();
    const stack = new Set<string>();

    const visit = (id: string) => {
      if (stack.has(id)) {
        throw new Error(
          `Circular milestone dependency detected involving '${id}'.`,
        );
      }
      if (visited.has(id)) return;
      stack.add(id);
      const node = merged[id];
      if (node) {
        for (const depId of node.dependsOnMilestoneIds) {
          visit(depId);
        }
      }
      stack.delete(id);
      visited.add(id);
    };

    visit(candidate.id);
  }

  private assertNoWorkPackageCycles(
    existingMap: Record<string, WorkPackageRecord>,
    candidate: WorkPackageRecord,
  ): void {
    const merged: Record<string, WorkPackageRecord> = {
      ...existingMap,
      [candidate.id]: candidate,
    };
    const visited = new Set<string>();
    const stack = new Set<string>();

    const visit = (id: string) => {
      if (stack.has(id)) {
        throw new Error(
          `Circular Work Package dependency detected involving '${id}'.`,
        );
      }
      if (visited.has(id)) return;
      stack.add(id);
      const node = merged[id];
      if (node) {
        for (const depId of node.dependsOnWorkPackageIds) {
          visit(depId);
        }
      }
      stack.delete(id);
      visited.add(id);
    };

    visit(candidate.id);
  }

  private async writeWorkPackageDocument(
    wp: WorkPackageRecord,
    now: string,
  ): Promise<void> {
    const existing = await this.workspace.readDocument(wp.documentPath);
    const body = [
      `# ${wp.id}: ${wp.title}`,
      '',
      `- **Milestone:** ${wp.milestoneId}`,
      `- **Status:** ${wp.status}`,
      ...(wp.isGapClosure
        ? [
            `- **Gap Closure:** Yes (from acceptance \`${wp.parentAcceptanceId ?? 'unknown'}\`)`,
          ]
        : []),
      '',
      '## Objective',
      wp.objective,
      '',
      '## Scope',
      wp.scope,
      '',
      '## Expected Deliverables',
      ...(wp.deliverables.length > 0
        ? wp.deliverables.map((d) => `- ${d}`)
        : ['- None specified']),
      '',
      '## Traceability',
      `- Product Requirements: ${wp.productRequirementIds.join(', ') || '—'}`,
      `- Technical Requirements: ${wp.technicalRequirementIds.join(', ') || '—'}`,
      `- Architecture Decisions: ${wp.decisionIds.join(', ') || '—'}`,
      `- Research Records: ${wp.researchIds.join(', ') || '—'}`,
      `- Dependencies: ${wp.dependsOnWorkPackageIds.join(', ') || '—'}`,
      '',
      '## Ownership & Constraints',
      `- Components: ${wp.ownedComponents.join(', ') || '—'}`,
      `- Paths: ${wp.ownedPaths.join(', ') || '—'}`,
      ...(wp.constraints.length > 0
        ? wp.constraints.map((c) => `- Constraint: ${c}`)
        : ['- Constraints: Follow project policies and specifications']),
      '',
      '## Acceptance Criteria & Verification',
      ...wp.acceptanceCriteria.map(
        (ac) =>
          `- **${ac.id}** [${ac.status}] (${ac.verificationMethod}): ${ac.description}`,
      ),
      '',
      '## Completion Conditions',
      ...(wp.completionConditions.length > 0
        ? wp.completionConditions.map((c) => `- ${c}`)
        : ['- All acceptance criteria verified with fresh evidence']),
      '',
    ].join('\n');

    const metadata: SpaceDocumentMetadata = {
      docId: wp.id,
      title: wp.title,
      type: 'WORK_PACKAGE',
      category: 'delivery',
      version: (existing?.metadata?.version ?? 0) + 1,
      status: existing?.metadata?.status ?? 'draft',
      createdAt: existing?.metadata?.createdAt ?? now,
      updatedAt: now,
      relatedDocs: [
        wp.milestoneId,
        ...wp.productRequirementIds,
        ...wp.technicalRequirementIds,
        ...wp.decisionIds,
        ...wp.researchIds,
      ],
    };

    const written = await this.workspace.writeDocument(
      wp.documentPath,
      metadata,
      body,
      {
        allowCreate: true,
        allowOverwrite: true,
        expectedVersion: existing?.metadata?.version,
        allowApprovedRevision: true,
      },
    );

    await this.runtimeStore.update((state) => {
      state.documents[written.metadata.docId] = written.metadata;
    });
  }

  async syncMilestoneMapDocument(): Promise<void> {
    const state = await this.runtimeStore.load();
    const milestones = Object.values(state.milestones).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const existing = await this.workspace.readDocument(
      'delivery/MILESTONE_MAP.md',
    );
    const now = new Date().toISOString();

    const sections = milestones.flatMap((ms) => [
      `## ${ms.id}: ${ms.title} (${ms.status})`,
      '',
      `- **Objective:** ${ms.objective}`,
      `- **Rationale:** ${ms.rationale}`,
      `- **Requirements:** ${ms.requirementIds.join(', ') || '—'}`,
      `- **Work Packages:** ${ms.workPackageIds.join(', ') || '—'}`,
      `- **Dependencies:** ${ms.dependsOnMilestoneIds.join(', ') || '—'}`,
      `- **Human Acceptance Required:** ${ms.requiresHumanAcceptance ? 'Yes' : 'No'}`,
      '',
    ]);

    const body = [
      '# Milestone Map',
      '',
      ...(sections.length > 0
        ? sections
        : ['_No milestones defined yet._', '']),
    ].join('\n');

    const metadata: SpaceDocumentMetadata = {
      docId: 'DOC-MILESTONE-MAP',
      title: 'Milestone Map',
      type: 'MILESTONE_MAP',
      category: 'delivery',
      version: (existing?.metadata?.version ?? 0) + 1,
      status: existing?.metadata?.status ?? 'draft',
      createdAt: existing?.metadata?.createdAt ?? now,
      updatedAt: now,
      relatedDocs: milestones.flatMap((m) => [m.id, ...m.workPackageIds]),
    };

    const written = await this.workspace.writeDocument(
      'delivery/MILESTONE_MAP.md',
      metadata,
      body,
      {
        allowCreate: true,
        allowOverwrite: true,
        expectedVersion: existing?.metadata?.version,
        allowApprovedRevision: true,
      },
    );

    await this.runtimeStore.update((draft) => {
      draft.documents[written.metadata.docId] = written.metadata;
    });
    await this.workspace.syncIndexDocument();
  }

  async syncAcceptanceMatrixDocument(): Promise<void> {
    const state = await this.runtimeStore.load();
    const wps = Object.values(state.workPackages).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const existing = await this.workspace.readDocument(
      'delivery/ACCEPTANCE_MATRIX.md',
    );
    const now = new Date().toISOString();

    const rows: string[] = [];
    for (const wp of wps) {
      const reqs =
        [...wp.productRequirementIds, ...wp.technicalRequirementIds].join(
          ', ',
        ) || '—';
      const adrs = wp.decisionIds.join(', ') || '—';
      const validations = Object.values(state.validations).filter(
        (v) => v.workPackageId === wp.id,
      );
      const valSummary =
        validations.length > 0
          ? validations.map((v) => `${v.id}:${v.outcome}`).join(', ')
          : 'none';
      const latestAcc = [...state.acceptances]
        .reverse()
        .find((a) => a.targetId === wp.id || a.targetId === wp.milestoneId);
      const accSummary = latestAcc
        ? `${latestAcc.decision} (${latestAcc.reviewer})`
        : 'pending';

      for (const ac of wp.acceptanceCriteria) {
        rows.push(
          `| \`${wp.id}\` | \`${reqs}\` | \`${adrs}\` | \`${ac.id}\` | ${ac.verificationMethod} | ${valSummary} | ${accSummary} |`,
        );
      }
    }

    const body = [
      '# Acceptance Matrix',
      '',
      '| Work Package | Requirements | ADRs | Criterion | Verification Method | Validation Evidence | Human Acceptance |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...(rows.length > 0 ? rows : ['| — | — | — | — | — | — | — |']),
      '',
    ].join('\n');

    const metadata: SpaceDocumentMetadata = {
      docId: 'DOC-ACCEPTANCE-MATRIX',
      title: 'Acceptance Matrix',
      type: 'ACCEPTANCE_MATRIX',
      category: 'delivery',
      version: (existing?.metadata?.version ?? 0) + 1,
      status: existing?.metadata?.status ?? 'draft',
      createdAt: existing?.metadata?.createdAt ?? now,
      updatedAt: now,
      relatedDocs: wps.map((w) => w.id),
    };

    const written = await this.workspace.writeDocument(
      'delivery/ACCEPTANCE_MATRIX.md',
      metadata,
      body,
      {
        allowCreate: true,
        allowOverwrite: true,
        expectedVersion: existing?.metadata?.version,
        allowApprovedRevision: true,
      },
    );

    await this.runtimeStore.update((draft) => {
      draft.documents[written.metadata.docId] = written.metadata;
    });
    await this.workspace.syncIndexDocument();
  }

  async ensureQualityAndTestDocs(
    projectName: string,
    testCommands: string[],
  ): Promise<void> {
    const now = new Date().toISOString();
    const qualityExisting = await this.workspace.readDocument(
      'delivery/QUALITY_PLAN.md',
    );
    if (!qualityExisting) {
      const body = [
        `# ${projectName} — Quality Plan`,
        '',
        '## Quality Gates',
        '- Independent plan review before execution (bounded to 3 revision attempts).',
        '- Canonical engineering task lifecycle separating execution from verification and human acceptance.',
        '- Fresh deterministic validation evidence required; skipped/unavailable checks are never treated as passed.',
        '',
      ].join('\n');
      const meta: SpaceDocumentMetadata = {
        docId: 'DOC-QUALITY-PLAN',
        title: `${projectName} Quality Plan`,
        type: 'QUALITY_PLAN',
        category: 'delivery',
        version: 1,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
        relatedDocs: ['DOC-TEST-STRATEGY', 'DOC-TRD'],
      };
      const written = await this.workspace.writeDocument(
        'delivery/QUALITY_PLAN.md',
        meta,
        body,
        { allowCreate: true },
      );
      await this.runtimeStore.update((s) => {
        s.documents[written.metadata.docId] = written.metadata;
      });
    }

    const testExisting = await this.workspace.readDocument(
      'delivery/TEST_STRATEGY.md',
    );
    if (!testExisting) {
      const body = [
        `# ${projectName} — Test Strategy`,
        '',
        '## Test Levels & Observed Commands',
        ...(testCommands.length > 0
          ? testCommands.map((cmd) => `- \`${cmd}\``)
          : ['- [unresolved] Configure automated test runner commands.']),
        '',
        '## Verification Rules',
        '- Fingerprint source, test, and configuration files to invalidate stale evidence automatically.',
        '- Separate executor self-reports from independent verification.',
        '',
      ].join('\n');
      const meta: SpaceDocumentMetadata = {
        docId: 'DOC-TEST-STRATEGY',
        title: `${projectName} Test Strategy`,
        type: 'TEST_STRATEGY',
        category: 'delivery',
        version: 1,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
        relatedDocs: ['DOC-QUALITY-PLAN', 'DOC-ACCEPTANCE-MATRIX'],
      };
      const written = await this.workspace.writeDocument(
        'delivery/TEST_STRATEGY.md',
        meta,
        body,
        { allowCreate: true },
      );
      await this.runtimeStore.update((s) => {
        s.documents[written.metadata.docId] = written.metadata;
      });
    }
    await this.workspace.syncIndexDocument(projectName);
  }
}
