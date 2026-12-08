/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { EngineeringRuntimeStore } from './runtimeStore.js';
import type { EngineeringWorkspaceManager } from './workspace.js';
import {
  ArchitectureDecisionRecordSchema,
  type ArchitectureDecisionRecord,
  type SpaceDocumentMetadata,
  type SpaceDocumentStatus,
  type StaleSpecFinding,
} from './types.js';

export interface CreateAdrInput {
  id?: string;
  title: string;
  context: string;
  problem: string;
  alternatives: string[];
  decision: string;
  rationale: string;
  consequences?: string[];
  tradeOffs?: string[];
  relatedRequirementIds?: string[];
  relatedSpecDocIds?: string[];
  supersededDecisionIds?: string[];
}

export class GovernanceService {
  constructor(
    private readonly workspace: EngineeringWorkspaceManager,
    private readonly runtimeStore: EngineeringRuntimeStore,
  ) {}

  async transitionDocument(
    relativePath: string,
    targetStatus: SpaceDocumentStatus,
    actor: string,
    reason: string,
    options: { supersededBy?: string } = {},
  ): Promise<{
    metadata: SpaceDocumentMetadata;
    impactedDependentDocs: string[];
  }> {
    const result = await this.workspace.transitionDocumentStatus(
      relativePath,
      targetStatus,
      actor,
      options,
    );

    const impactedDependentDocs: string[] = [];
    const now = new Date().toISOString();

    await this.runtimeStore.update((state) => {
      state.documents[result.metadata.docId] = result.metadata;
      state.revisions.push({
        revisionId: `REV-${state.revisions.length + 1}`,
        docId: result.metadata.docId,
        relativePath,
        version: result.metadata.version,
        previousVersion: result.metadata.version - 1,
        previousStatus: result.previousStatus,
        newStatus: targetStatus,
        contentHash: result.contentHash,
        actor,
        reason,
        timestamp: now,
      });

      // Identify dependent docs referencing this document
      for (const other of Object.values(state.documents)) {
        if (
          other.docId !== result.metadata.docId &&
          other.relatedDocs.includes(result.metadata.docId)
        ) {
          impactedDependentDocs.push(other.docId);
        }
      }
    });

    await this.workspace.syncIndexDocument();
    return {
      metadata: result.metadata,
      impactedDependentDocs: impactedDependentDocs.sort(),
    };
  }

  async createDecision(
    input: CreateAdrInput,
  ): Promise<ArchitectureDecisionRecord> {
    const now = new Date().toISOString();
    const date = now.slice(0, 10);
    let adr!: ArchitectureDecisionRecord;

    await this.runtimeStore.update((state) => {
      let id = input.id;
      if (!id) {
        state.counters.decision += 1;
        id = `ADR-${String(state.counters.decision).padStart(4, '0')}`;
      }
      if (state.decisions[id]) {
        throw new Error(
          `ADR '${id}' already exists. Accepted decisions cannot be silently overwritten; supersede it instead.`,
        );
      }

      const documentPath = `governance/ADR/${id}.md`;
      adr = ArchitectureDecisionRecordSchema.parse({
        id,
        title: input.title,
        date,
        status: 'proposed',
        context: input.context,
        problem: input.problem,
        alternatives: input.alternatives,
        decision: input.decision,
        rationale: input.rationale,
        consequences: input.consequences ?? [],
        tradeOffs: input.tradeOffs ?? [],
        relatedRequirementIds: input.relatedRequirementIds ?? [],
        relatedSpecDocIds: input.relatedSpecDocIds ?? [],
        supersededDecisionIds: input.supersededDecisionIds ?? [],
        documentPath,
      });

      state.decisions[id] = adr;
    });

    await this.writeAdrDocument(adr, 'draft', now);
    await this.syncDecisionIndex();
    return adr;
  }

  async approveDecision(
    decisionId: string,
    approver: string,
  ): Promise<ArchitectureDecisionRecord> {
    if (!approver.trim()) {
      throw new Error('Approving an ADR requires an explicit approver.');
    }
    const now = new Date().toISOString();
    let updated!: ArchitectureDecisionRecord;

    await this.runtimeStore.update((state) => {
      const existing = state.decisions[decisionId];
      if (!existing) {
        throw new Error(`ADR '${decisionId}' not found.`);
      }
      if (existing.status === 'superseded') {
        throw new Error(`Cannot approve superseded ADR '${decisionId}'.`);
      }
      if (existing.status === 'accepted') {
        throw new Error(
          `ADR '${decisionId}' is already accepted; create a superseding ADR to change architectural direction.`,
        );
      }
      updated = {
        ...existing,
        status: 'accepted',
        approvedBy: approver,
        approvedAt: now,
      };
      state.decisions[decisionId] = updated;
    });

    await this.writeAdrDocument(updated, 'approved', now);
    await this.syncDecisionIndex();
    return updated;
  }

  async supersedeDecision(
    oldDecisionId: string,
    newInput: CreateAdrInput,
    approver?: string,
  ): Promise<{
    superseded: ArchitectureDecisionRecord;
    replacement: ArchitectureDecisionRecord;
  }> {
    const state = await this.runtimeStore.load();
    const oldAdr = state.decisions[oldDecisionId];
    if (!oldAdr) {
      throw new Error(`ADR '${oldDecisionId}' not found.`);
    }

    const replacement = await this.createDecision({
      ...newInput,
      supersededDecisionIds: [
        ...new Set([...(newInput.supersededDecisionIds ?? []), oldDecisionId]),
      ],
    });

    const finalReplacement = approver
      ? await this.approveDecision(replacement.id, approver)
      : replacement;

    const now = new Date().toISOString();
    let updatedOld!: ArchitectureDecisionRecord;
    await this.runtimeStore.update((draft) => {
      const target = draft.decisions[oldDecisionId];
      updatedOld = {
        ...target,
        status: 'superseded',
        supersededById: finalReplacement.id,
      };
      draft.decisions[oldDecisionId] = updatedOld;
    });

    await this.writeAdrDocument(updatedOld, 'superseded', now);
    await this.syncDecisionIndex();

    return {
      superseded: updatedOld,
      replacement: finalReplacement,
    };
  }

  async detectStaleSpecifications(): Promise<StaleSpecFinding[]> {
    const state = await this.runtimeStore.load();
    const docs = await this.workspace.discoverDocuments();
    const docById = new Map(
      docs
        .filter((d) => d.metadata !== null)
        .map((d) => [d.metadata!.docId, d]),
    );
    const findings: StaleSpecFinding[] = [];
    const now = new Date().toISOString();

    for (const doc of docs) {
      if (!doc.metadata) continue;
      const recorded = state.documents[doc.metadata.docId];
      if (
        recorded &&
        recorded.contentHash &&
        recorded.contentHash !== doc.contentHash
      ) {
        findings.push({
          docId: doc.metadata.docId,
          relativePath: doc.relativePath,
          reason:
            'Document content hash on disk differs from last governed revision.',
          changedDependencies: [],
          detectedAt: now,
        });
      }

      const newerUpstream: string[] = [];
      for (const relId of doc.metadata.relatedDocs) {
        const upstream = docById.get(relId);
        if (
          upstream?.metadata &&
          upstream.metadata.updatedAt > doc.metadata.updatedAt
        ) {
          newerUpstream.push(`${relId} (${upstream.metadata.updatedAt})`);
        }
      }
      if (newerUpstream.length > 0 && doc.metadata.status === 'approved') {
        findings.push({
          docId: doc.metadata.docId,
          relativePath: doc.relativePath,
          reason:
            'Approved specification is older than one or more related upstream documents.',
          changedDependencies: newerUpstream,
          detectedAt: now,
        });
      }
    }

    return findings;
  }

  private async writeAdrDocument(
    adr: ArchitectureDecisionRecord,
    docStatus: SpaceDocumentStatus,
    now: string,
  ): Promise<void> {
    const existing = await this.workspace.readDocument(adr.documentPath);
    const body = [
      `# ${adr.id}: ${adr.title}`,
      '',
      `- **Date:** ${adr.date}`,
      `- **Status:** ${adr.status}`,
      ...(adr.approvedBy
        ? [`- **Approved By:** ${adr.approvedBy} (${adr.approvedAt})`]
        : []),
      ...(adr.supersededById
        ? [`- **Superseded By:** ${adr.supersededById}`]
        : []),
      ...(adr.supersededDecisionIds.length > 0
        ? [`- **Supersedes:** ${adr.supersededDecisionIds.join(', ')}`]
        : []),
      '',
      '## Context',
      adr.context,
      '',
      '## Problem',
      adr.problem,
      '',
      '## Alternatives Considered',
      ...(adr.alternatives.length > 0
        ? adr.alternatives.map((a) => `- ${a}`)
        : ['- None recorded']),
      '',
      '## Decision',
      adr.decision,
      '',
      '## Rationale',
      adr.rationale,
      '',
      '## Consequences & Trade-offs',
      ...(adr.consequences.length > 0
        ? adr.consequences.map((c) => `- Consequence: ${c}`)
        : ['- Consequence: None recorded']),
      ...(adr.tradeOffs.length > 0
        ? adr.tradeOffs.map((t) => `- Trade-off: ${t}`)
        : []),
      '',
      '## Traceability',
      `- Related Requirements: ${adr.relatedRequirementIds.join(', ') || '—'}`,
      `- Related Specifications: ${adr.relatedSpecDocIds.join(', ') || '—'}`,
      '',
    ].join('\n');

    const metadata: SpaceDocumentMetadata = {
      docId: adr.id,
      title: adr.title,
      type: 'ADR',
      category: 'governance',
      version: (existing?.metadata?.version ?? 0) + 1,
      status: docStatus,
      createdAt: existing?.metadata?.createdAt ?? now,
      updatedAt: now,
      relatedDocs: [...adr.relatedRequirementIds, ...adr.relatedSpecDocIds],
      ...(adr.approvedBy ? { approvedBy: adr.approvedBy } : {}),
      ...(adr.approvedAt ? { approvedAt: adr.approvedAt } : {}),
      ...(adr.supersededById ? { supersededBy: adr.supersededById } : {}),
    };

    const written = await this.workspace.writeDocument(
      adr.documentPath,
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

  async syncDecisionIndex(): Promise<void> {
    const state = await this.runtimeStore.load();
    const decisions = Object.values(state.decisions).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const existing = await this.workspace.readDocument(
      'governance/DECISION_INDEX.md',
    );
    const now = new Date().toISOString();

    const rows = decisions.map(
      (d) =>
        `| \`${d.id}\` | [${d.title}](./ADR/${d.id}.md) | ${d.status} | ${d.date} | ${d.supersededById ?? '—'} |`,
    );

    const body = [
      '# Architecture Decision Index',
      '',
      '| Decision ID | Title | Status | Date | Superseded By |',
      '| --- | --- | --- | --- | --- |',
      ...(rows.length > 0
        ? rows
        : ['| — | _No architectural decisions recorded yet_ | — | — | — |']),
      '',
    ].join('\n');

    const metadata: SpaceDocumentMetadata = {
      docId: 'DOC-DECISION-INDEX',
      title: 'Architecture Decision Index',
      type: 'DECISION_INDEX',
      category: 'governance',
      version: (existing?.metadata?.version ?? 0) + 1,
      status: existing?.metadata?.status ?? 'draft',
      createdAt: existing?.metadata?.createdAt ?? now,
      updatedAt: now,
      relatedDocs: decisions.map((d) => d.id),
    };

    const written = await this.workspace.writeDocument(
      'governance/DECISION_INDEX.md',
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
}
