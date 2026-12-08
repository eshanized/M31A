/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ProjectDiscoveryReport } from './discovery.js';
import type { EngineeringRuntimeStore } from './runtimeStore.js';
import type { EngineeringWorkspaceManager } from './workspace.js';
import {
  RequirementRecordSchema,
  type ConsistencyFinding,
  type InformationClassification,
  type RequirementKind,
  type RequirementRecord,
  type SpaceDocumentCategory,
  type SpaceDocumentMetadata,
  type SpaceDocumentType,
} from './types.js';

export interface RequirementInput {
  id: string;
  kind: RequirementKind;
  title: string;
  statement: string;
  classification: InformationClassification;
  parentRequirementIds?: string[];
  acceptanceCriteriaIds?: string[];
  evidenceRefs?: string[];
}

export interface UpsertSpecDocumentInput {
  relativePath: string;
  docId: string;
  title: string;
  type: SpaceDocumentType;
  category: SpaceDocumentCategory;
  body: string;
  relatedDocs?: string[];
  expectedVersion?: number;
  allowOverwrite?: boolean;
}

export interface BaselineSpecGenerationOptions {
  discovery: ProjectDiscoveryReport;
  productGoal?: string;
  confirmedRequirements?: RequirementInput[];
  includeConditionalDocs?: boolean;
}

function defaultPathForConditionalDoc(
  docType: SpaceDocumentType,
): string | null {
  const map: Partial<Record<SpaceDocumentType, string>> = {
    BRD: 'product/BRD.md',
    PERSONAS: 'product/PERSONAS.md',
    USER_JOURNEYS: 'product/USER_JOURNEYS.md',
    FEATURE_CATALOG: 'product/FEATURE_CATALOG.md',
    PRODUCT_METRICS: 'product/PRODUCT_METRICS.md',
    DOMAIN_MODEL: 'technology/DOMAIN_MODEL.md',
    DATA_MODEL: 'technology/DATA_MODEL.md',
    API_CONTRACTS: 'technology/API_CONTRACTS.md',
    INTEGRATION_SPEC: 'technology/INTEGRATION_SPEC.md',
    SECURITY_MODEL: 'technology/SECURITY_MODEL.md',
    PERFORMANCE_RELIABILITY: 'technology/PERFORMANCE_RELIABILITY.md',
    RELEASE_STRATEGY: 'delivery/RELEASE_STRATEGY.md',
    DEPLOYMENT_GUIDE: 'delivery/DEPLOYMENT_GUIDE.md',
    OPERATIONS_RUNBOOK: 'delivery/OPERATIONS_RUNBOOK.md',
    MIGRATION_PLAN: 'delivery/MIGRATION_PLAN.md',
    RISK_REGISTER: 'delivery/RISK_REGISTER.md',
  };
  return map[docType] ?? null;
}

export class SpecificationService {
  constructor(
    private readonly workspace: EngineeringWorkspaceManager,
    private readonly runtimeStore: EngineeringRuntimeStore,
  ) {}

  async upsertSpecification(
    input: UpsertSpecDocumentInput,
  ): Promise<SpaceDocumentMetadata> {
    const existing = await this.workspace.readDocument(input.relativePath);
    const now = new Date().toISOString();

    const metadata: SpaceDocumentMetadata = {
      docId: input.docId,
      title: input.title,
      type: input.type,
      category: input.category,
      version: (existing?.metadata?.version ?? 0) + 1,
      status: existing?.metadata?.status ?? 'draft',
      createdAt: existing?.metadata?.createdAt ?? now,
      updatedAt: now,
      relatedDocs: input.relatedDocs ?? existing?.metadata?.relatedDocs ?? [],
    };

    const written = await this.workspace.writeDocument(
      input.relativePath,
      metadata,
      input.body,
      {
        allowCreate: true,
        allowOverwrite: input.allowOverwrite ?? !existing,
        expectedVersion: input.expectedVersion ?? existing?.metadata?.version,
      },
    );

    await this.runtimeStore.update((state) => {
      state.documents[written.metadata.docId] = written.metadata;
      if (input.allowOverwrite && existing?.metadata) {
        state.revisions.push({
          revisionId: `REV-${state.revisions.length + 1}`,
          docId: written.metadata.docId,
          relativePath: written.relativePath,
          version: written.metadata.version,
          previousVersion: existing.metadata.version,
          previousStatus: existing.metadata.status,
          newStatus: written.metadata.status,
          contentHash: written.contentHash,
          actor: 'specification-service',
          reason: 'Specification updated',
          timestamp: now,
        });
      }
    });

    await this.workspace.syncIndexDocument();
    return written.metadata;
  }

  async registerRequirement(
    input: RequirementInput,
    sourceDocId: string,
  ): Promise<RequirementRecord> {
    let saved!: RequirementRecord;
    await this.runtimeStore.update((state) => {
      const existing = state.requirements[input.id];
      saved = RequirementRecordSchema.parse({
        id: input.id,
        kind: input.kind,
        title: input.title,
        statement: input.statement,
        classification: input.classification,
        sourceDocId,
        parentRequirementIds: input.parentRequirementIds ?? [],
        acceptanceCriteriaIds:
          input.acceptanceCriteriaIds ?? existing?.acceptanceCriteriaIds ?? [],
        workPackageIds: existing?.workPackageIds ?? [],
        status: existing?.status ?? 'draft',
        evidenceRefs: input.evidenceRefs ?? [],
      });
      state.requirements[input.id] = saved;
    });
    return saved;
  }

  async generateBaselineSpecifications(
    options: BaselineSpecGenerationOptions,
  ): Promise<{ createdDocs: string[]; skippedExistingDocs: string[] }> {
    const { discovery } = options;
    const createdDocs: string[] = [];
    const skippedExistingDocs: string[] = [];

    const writeIfMissing = async (
      relativePath: string,
      docId: string,
      title: string,
      type: SpaceDocumentType,
      category: SpaceDocumentCategory,
      body: string,
      relatedDocs: string[],
    ) => {
      const existing = await this.workspace.readDocument(relativePath);
      if (existing) {
        skippedExistingDocs.push(relativePath);
        if (existing.metadata) {
          await this.runtimeStore.update((state) => {
            state.documents[existing.metadata!.docId] = existing.metadata!;
          });
        }
        return;
      }
      await this.upsertSpecification({
        relativePath,
        docId,
        title,
        type,
        category,
        body,
        relatedDocs,
        allowOverwrite: false,
      });
      createdDocs.push(relativePath);
    };

    const goalLine = options.productGoal
      ? `[user_confirmed] ${options.productGoal}`
      : `[unresolved] Confirm explicit product objective with project maintainers (observed repository: ${discovery.projectName}, ${discovery.projectType}).`;

    const charterBody = [
      `# ${discovery.projectName} — Engineering Charter`,
      '',
      '## Project Identity',
      `- [repository_observed] Name: \`${discovery.projectName}\``,
      `- [repository_observed] Project Type: ${discovery.projectType}`,
      `- [repository_observed] Root: \`${discovery.projectRoot}\``,
      '',
      '## Problem & Objectives',
      `- ${goalLine}`,
      '',
      '## Observed Scope Boundaries',
      `- [repository_observed] Top-level modules/directories: ${discovery.architectureSummary.topLevelDirs.join(', ') || 'none detected'}`,
      `- [repository_observed] Primary languages: ${discovery.languages.join(', ') || 'unclassified'}`,
      '',
      '## Open Questions & Assumptions',
      ...(discovery.openQuestions.length > 0
        ? discovery.openQuestions.map((q) => `- [unresolved] ${q}`)
        : [
            '- [repository_observed] Initial manifests and docs inspected without missing baseline signals.',
          ]),
      '',
    ].join('\n');

    await writeIfMissing(
      'product/CHARTER.md',
      'DOC-CHARTER',
      `${discovery.projectName} Charter`,
      'CHARTER',
      'product',
      charterBody,
      ['DOC-PRD', 'DOC-TRD'],
    );

    const confirmedProductReqs = (options.confirmedRequirements ?? []).filter(
      (r) => r.kind === 'product',
    );
    const productReqsToRecord: RequirementInput[] =
      confirmedProductReqs.length > 0
        ? confirmedProductReqs
        : [
            {
              id: 'PRD-001',
              kind: 'product',
              title: 'Preserve and evolve core project capabilities',
              statement: options.productGoal
                ? options.productGoal
                : `Maintain and advance ${discovery.projectName} capabilities safely with traceable verification.`,
              classification: options.productGoal
                ? 'user_confirmed'
                : 'agent_proposed',
              evidenceRefs: discovery.manifests,
            },
          ];

    for (const req of productReqsToRecord) {
      await this.registerRequirement(req, 'DOC-PRD');
    }

    const prdBody = [
      `# ${discovery.projectName} — Product Requirements Document (PRD)`,
      '',
      '## Executive Summary',
      `- ${goalLine}`,
      '',
      '## Existing Project Documentation References',
      ...(discovery.existingDocs.length > 0
        ? discovery.existingDocs.map((d) => `- [repository_observed] \`${d}\``)
        : ['- [repository_observed] No top-level documentation files found.']),
      '',
      '## Functional & Product Requirements',
      ...productReqsToRecord.map(
        (r) =>
          `- **${r.id}** [${r.classification}]: **${r.title}** — ${r.statement}`,
      ),
      '',
      '## Non-Goals & Constraints',
      '- [assumed] Avoid unverified behavioral regressions to existing supported workflows.',
      '',
      '## Open Questions',
      ...(discovery.openQuestions.length > 0
        ? discovery.openQuestions.map((q) => `- [unresolved] ${q}`)
        : [
            '- [unresolved] Confirm any additional product acceptance targets prior to milestone approval.',
          ]),
      '',
    ].join('\n');

    await writeIfMissing(
      'product/PRD.md',
      'DOC-PRD',
      `${discovery.projectName} Product Requirements`,
      'PRD',
      'product',
      prdBody,
      ['DOC-CHARTER', 'DOC-TRD'],
    );

    const confirmedTechReqs = (options.confirmedRequirements ?? []).filter(
      (r) => r.kind === 'technical',
    );
    const techReqsToRecord: RequirementInput[] =
      confirmedTechReqs.length > 0
        ? confirmedTechReqs
        : [
            {
              id: 'TRD-001',
              kind: 'technical',
              title: 'Satisfy repository build, typecheck, and test gates',
              statement:
                discovery.testSignals.testCommands.length > 0
                  ? `Pass observed project verification commands: ${discovery.testSignals.testCommands.join(', ')}.`
                  : 'Establish and pass deterministic build and automated verification checks.',
              classification:
                discovery.testSignals.testCommands.length > 0
                  ? 'repository_observed'
                  : 'agent_proposed',
              parentRequirementIds: [productReqsToRecord[0].id],
              evidenceRefs: discovery.manifests,
            },
          ];

    for (const req of techReqsToRecord) {
      await this.registerRequirement(req, 'DOC-TRD');
    }

    const trdBody = [
      `# ${discovery.projectName} — Technical Requirements Document (TRD)`,
      '',
      '## Technical Overview',
      `- [repository_observed] Languages: ${discovery.languages.join(', ') || 'Unknown'}`,
      `- [repository_observed] Frameworks/Libraries: ${discovery.frameworks.join(', ') || 'None detected in manifests'}`,
      `- [repository_observed] Manifests: ${discovery.manifests.join(', ') || 'None'}`,
      '',
      '## Technical Requirements',
      ...techReqsToRecord.map(
        (r) =>
          `- **${r.id}** [${r.classification}] (traces to ${(r.parentRequirementIds ?? []).join(', ') || '—'}): **${r.title}** — ${r.statement}`,
      ),
      '',
      '## Verification & Compatibility Constraints',
      `- [repository_observed] Observed test commands: ${discovery.testSignals.testCommands.join(', ') || 'None detected'}`,
      `- [repository_observed] Estimated test files: ${discovery.testSignals.testFileCountEstimate}`,
      '',
    ].join('\n');

    await writeIfMissing(
      'technology/TRD.md',
      'DOC-TRD',
      `${discovery.projectName} Technical Requirements`,
      'TRD',
      'technology',
      trdBody,
      ['DOC-PRD', 'DOC-ARCHITECTURE'],
    );

    const archBody = [
      `# ${discovery.projectName} — Architecture`,
      '',
      '## System Structure (Repository-Observed)',
      ...discovery.architectureSummary.topLevelDirs.map(
        (dir) => `- [repository_observed] \`${dir}/\``,
      ),
      '',
      '## Workspace Packages',
      ...(discovery.packages.length > 0
        ? discovery.packages.map(
            (pkg) =>
              `- [repository_observed] \`${pkg.name}\` (\`${pkg.relativePath}\`) — ${pkg.dependencies.length} dependencies`,
          )
        : [
            '- [repository_observed] Single-package or non-Node repository layout.',
          ]),
      '',
      '## Static Analysis & Impact Coverage',
      `- [repository_observed] M31A Impact Available: ${discovery.architectureSummary.impactAvailable}`,
      ...(discovery.architectureSummary.indexedFileCount !== undefined
        ? [
            `- [repository_observed] Indexed source files: ${discovery.architectureSummary.indexedFileCount}`,
          ]
        : []),
      ...discovery.architectureSummary.impactNotes.map(
        (note) => `- [repository_observed] ${note}`,
      ),
      '',
    ].join('\n');

    await writeIfMissing(
      'technology/ARCHITECTURE.md',
      'DOC-ARCHITECTURE',
      `${discovery.projectName} Architecture`,
      'ARCHITECTURE',
      'technology',
      archBody,
      ['DOC-TRD', 'DOC-SYSTEM-DESIGN'],
    );

    const sysDesignBody = [
      `# ${discovery.projectName} — System Design`,
      '',
      '## Component Interactions & Execution Paths',
      '- [repository_observed] Derived from repository manifests and module boundaries; refine per subsystem during Work Package design.',
      ...(discovery.packages.length > 0
        ? discovery.packages.map(
            (pkg) =>
              `- \`${pkg.name}\`: scripts [${Object.keys(pkg.scripts).join(', ') || 'none'}]`,
          )
        : []),
      '',
    ].join('\n');

    await writeIfMissing(
      'technology/SYSTEM_DESIGN.md',
      'DOC-SYSTEM-DESIGN',
      `${discovery.projectName} System Design`,
      'SYSTEM_DESIGN',
      'technology',
      sysDesignBody,
      ['DOC-ARCHITECTURE', 'DOC-TRD'],
    );

    if (
      options.includeConditionalDocs !== false &&
      discovery.depth !== 'lightweight'
    ) {
      for (const condType of discovery.applicableConditionalDocs) {
        const relPath = defaultPathForConditionalDoc(condType);
        if (!relPath) continue;
        const category = relPath.startsWith('product/')
          ? 'product'
          : relPath.startsWith('technology/')
            ? 'technology'
            : 'delivery';
        const docId = `DOC-${condType.replace(/_/g, '-')}`;
        const condBody = [
          `# ${discovery.projectName} — ${condType.replace(/_/g, ' ')}`,
          '',
          '## Applicability Basis',
          `- [repository_observed] Generated because repository discovery detected relevant signals (${discovery.frameworks.join(', ') || discovery.manifests.join(', ')}).`,
          '',
          '## Observed Scope & Unresolved Details',
          '- [unresolved] Populate subsystem-specific contracts and targets during detailed specification.',
          '',
        ].join('\n');
        await writeIfMissing(
          relPath,
          docId,
          `${discovery.projectName} ${condType.replace(/_/g, ' ')}`,
          condType,
          category,
          condBody,
          ['DOC-PRD', 'DOC-TRD'],
        );
      }
    }

    return { createdDocs, skippedExistingDocs };
  }

  async runConsistencyChecks(): Promise<ConsistencyFinding[]> {
    const findings: ConsistencyFinding[] = [];
    const state = await this.runtimeStore.load();
    const docs = await this.workspace.discoverDocuments();
    const refIssues = await this.workspace.validateDocumentReferences();

    for (const issue of refIssues) {
      findings.push({
        id: `CONS-REF-${findings.length + 1}`,
        severity: 'error',
        inconsistency: issue.reason,
        affectedDocs: [issue.sourcePath],
        evidence: `Missing reference '${issue.missingReference}' in ${issue.sourceDocId}`,
        proposedResolution: `Create '${issue.missingReference}' or remove stale reference from ${issue.sourcePath}.`,
        requiresApproval: false,
      });
    }

    const requirements = Object.values(state.requirements);
    const productReqs = requirements.filter((r) => r.kind === 'product');
    const techReqs = requirements.filter((r) => r.kind === 'technical');

    for (const prdReq of productReqs) {
      const coveredByTech = techReqs.some((tr) =>
        tr.parentRequirementIds.includes(prdReq.id),
      );
      if (!coveredByTech) {
        findings.push({
          id: `CONS-REQ-${findings.length + 1}`,
          severity: 'warning',
          inconsistency: `Product requirement '${prdReq.id}' has no traceable technical requirement in TRD.`,
          affectedDocs: ['product/PRD.md', 'technology/TRD.md'],
          evidence: `No technical requirement lists '${prdReq.id}' in parentRequirementIds.`,
          proposedResolution: `Add a TRD requirement referencing '${prdReq.id}' or mark '${prdReq.id}' out of scope.`,
          requiresApproval: true,
        });
      }
    }

    for (const trdReq of techReqs) {
      if (
        trdReq.acceptanceCriteriaIds.length === 0 &&
        trdReq.workPackageIds.length === 0
      ) {
        findings.push({
          id: `CONS-TRD-${findings.length + 1}`,
          severity: 'warning',
          inconsistency: `Technical requirement '${trdReq.id}' has no mapped acceptance criteria or Work Package.`,
          affectedDocs: ['technology/TRD.md', 'delivery/ACCEPTANCE_MATRIX.md'],
          evidence: `Requirement '${trdReq.id}' has 0 acceptanceCriteriaIds and 0 workPackageIds.`,
          proposedResolution: `Map '${trdReq.id}' to an acceptance criterion and Work Package.`,
          requiresApproval: false,
        });
      }
    }

    // Check ARCHITECTURE.md path references against actual projectRoot
    const archDoc = docs.find(
      (d) => d.relativePath === 'technology/ARCHITECTURE.md',
    );
    if (archDoc) {
      const raw = await this.workspace.readDocument(
        'technology/ARCHITECTURE.md',
      );
      if (raw) {
        const backtickPaths = raw.body.matchAll(
          /`([A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]*)`/g,
        );
        for (const match of backtickPaths) {
          const candidateRel = match[1].replace(/\/$/, '');
          if (
            candidateRel.startsWith('http') ||
            candidateRel.startsWith('.m31a/')
          ) {
            continue;
          }
          const full = path.join(this.workspace.projectRoot, candidateRel);
          if (!fs.existsSync(full)) {
            findings.push({
              id: `CONS-ARCH-${findings.length + 1}`,
              severity: 'warning',
              inconsistency: `Architecture doc references path '${candidateRel}' which does not exist in project root.`,
              affectedDocs: ['technology/ARCHITECTURE.md'],
              evidence: `Checked '${full}' -> ENOENT.`,
              proposedResolution: `Verify whether '${candidateRel}' was renamed/removed and propose an architecture review.`,
              requiresApproval: true,
            });
          }
        }
      }
    }

    // Check Work Packages without valid requirement relationships
    for (const wp of Object.values(state.workPackages)) {
      const reqRefs = [
        ...wp.productRequirementIds,
        ...wp.technicalRequirementIds,
      ];
      if (reqRefs.length === 0) {
        findings.push({
          id: `CONS-WP-${findings.length + 1}`,
          severity: 'warning',
          inconsistency: `Work Package '${wp.id}' has no linked product or technical requirements.`,
          affectedDocs: [wp.documentPath],
          evidence: `Work Package '${wp.id}' has empty productRequirementIds and technicalRequirementIds.`,
          proposedResolution: `Link '${wp.id}' to at least one PRD or TRD requirement.`,
          requiresApproval: false,
        });
      }
      for (const reqId of reqRefs) {
        if (!state.requirements[reqId]) {
          findings.push({
            id: `CONS-WP-REQ-${findings.length + 1}`,
            severity: 'error',
            inconsistency: `Work Package '${wp.id}' references unknown requirement '${reqId}'.`,
            affectedDocs: [wp.documentPath],
            evidence: `Requirement '${reqId}' not found in runtime specification registry.`,
            proposedResolution: `Register '${reqId}' in PRD/TRD or fix the reference in '${wp.id}'.`,
            requiresApproval: false,
          });
        }
      }
    }

    // Check approved documents for unrecorded out-of-band modifications
    for (const doc of docs) {
      if (!doc.metadata) continue;
      const recorded = state.documents[doc.metadata.docId];
      if (
        recorded &&
        recorded.status === 'approved' &&
        recorded.contentHash &&
        recorded.contentHash !== doc.contentHash
      ) {
        findings.push({
          id: `CONS-HASH-${findings.length + 1}`,
          severity: 'error',
          inconsistency: `Approved document '${doc.relativePath}' was modified on disk without a governance revision.`,
          affectedDocs: [doc.relativePath],
          evidence: `Recorded hash ${recorded.contentHash.slice(0, 12)} != disk hash ${doc.contentHash.slice(0, 12)}.`,
          proposedResolution: `Review the diff on '${doc.relativePath}' and record a formal revision/re-approval.`,
          requiresApproval: true,
        });
      }
    }

    return findings;
  }
}
