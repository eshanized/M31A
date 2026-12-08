/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type { EngineeringRuntimeStore } from './runtimeStore.js';
import type { EngineeringWorkspaceManager } from './workspace.js';
import {
  ResearchRecordSchema,
  type ResearchAlternative,
  type ResearchEvidence,
  type ResearchRecord,
  type SpaceDocumentMetadata,
} from './types.js';

export interface CreateResearchInput {
  id?: string;
  title: string;
  objective: string;
  scope: string;
  questions?: string[];
  filesInspected?: string[];
  externalSources?: string[];
  findings?: string[];
  evidence?: ResearchEvidence[];
  alternatives?: ResearchAlternative[];
  tradeOffs?: string[];
  assumptions?: string[];
  confidence?: 'high' | 'medium' | 'low';
  uncertaintyNotes?: string[];
  risks?: string[];
  recommendations?: string[];
  openQuestions?: string[];
  relatedRequirementIds?: string[];
  relatedDecisionIds?: string[];
}

function formatList(
  items: readonly string[],
  emptyFallback = '- None recorded',
): string {
  if (items.length === 0) return emptyFallback;
  return items.map((item) => `- ${item}`).join('\n');
}

export class ResearchService {
  constructor(
    private readonly workspace: EngineeringWorkspaceManager,
    private readonly runtimeStore: EngineeringRuntimeStore,
  ) {}

  async recordResearch(input: CreateResearchInput): Promise<ResearchRecord> {
    if (
      (input.evidence?.length ?? 0) === 0 &&
      (input.filesInspected?.length ?? 0) === 0 &&
      (input.externalSources?.length ?? 0) === 0
    ) {
      throw new Error(
        'Research record requires traceable evidence, inspected repository files, or external sources.',
      );
    }

    const now = new Date().toISOString();
    let record!: ResearchRecord;

    await this.runtimeStore.update((state) => {
      let id = input.id;
      if (!id) {
        state.counters.research += 1;
        id = `RES-${String(state.counters.research).padStart(4, '0')}`;
      }
      const documentPath = `discovery/research/${id}.md`;
      const existing = state.research[id];

      record = ResearchRecordSchema.parse({
        id,
        title: input.title,
        objective: input.objective,
        scope: input.scope,
        questions: input.questions ?? [],
        filesInspected: input.filesInspected ?? [],
        externalSources: input.externalSources ?? [],
        findings: input.findings ?? [],
        evidence: input.evidence ?? [],
        alternatives: input.alternatives ?? [],
        tradeOffs: input.tradeOffs ?? [],
        assumptions: input.assumptions ?? [],
        confidence: input.confidence ?? 'medium',
        uncertaintyNotes: input.uncertaintyNotes ?? [],
        risks: input.risks ?? [],
        recommendations: input.recommendations ?? [],
        openQuestions: input.openQuestions ?? [],
        relatedRequirementIds: input.relatedRequirementIds ?? [],
        relatedDecisionIds: input.relatedDecisionIds ?? [],
        documentPath,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });

      state.research[id] = record;
    });

    const body = [
      `# ${record.id}: ${record.title}`,
      '',
      '## Objective',
      record.objective,
      '',
      '## Scope',
      record.scope,
      '',
      '## Research Questions',
      formatList(record.questions),
      '',
      '## Repository & Files Inspected',
      formatList(record.filesInspected),
      '',
      '## External Sources',
      formatList(record.externalSources),
      '',
      '## Findings',
      formatList(record.findings),
      '',
      '## Evidence',
      ...(record.evidence.length > 0
        ? record.evidence.map(
            (e) =>
              `- **[${e.kind}]** \`${e.reference}\` (${e.source}): ${e.summary}`,
          )
        : ['- None recorded']),
      '',
      '## Alternatives & Trade-offs',
      ...(record.alternatives.length > 0
        ? record.alternatives.flatMap((alt) => [
            `### ${alt.option}`,
            `- Pros: ${alt.pros.join('; ') || '—'}`,
            `- Cons: ${alt.cons.join('; ') || '—'}`,
          ])
        : ['- No alternatives recorded']),
      '',
      formatList(record.tradeOffs, ''),
      '',
      '## Assumptions & Confidence',
      `- **Confidence:** ${record.confidence}`,
      formatList(record.assumptions, '- Assumptions: None recorded'),
      formatList(record.uncertaintyNotes, '- Uncertainty: None recorded'),
      '',
      '## Risks',
      formatList(record.risks),
      '',
      '## Recommendations',
      formatList(record.recommendations),
      '',
      '## Open Questions',
      formatList(record.openQuestions),
      '',
      '## Traceability',
      `- Related Requirements: ${record.relatedRequirementIds.join(', ') || '—'}`,
      `- Related Decisions: ${record.relatedDecisionIds.join(', ') || '—'}`,
      '',
    ]
      .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
      .join('\n');

    const existingDoc = await this.workspace.readDocument(record.documentPath);
    const metadata: SpaceDocumentMetadata = {
      docId: record.id,
      title: record.title,
      type: 'RESEARCH',
      category: 'discovery',
      version: (existingDoc?.metadata?.version ?? 0) + 1,
      status: existingDoc?.metadata?.status ?? 'draft',
      createdAt: existingDoc?.metadata?.createdAt ?? now,
      updatedAt: now,
      relatedDocs: [
        ...record.relatedRequirementIds,
        ...record.relatedDecisionIds,
      ],
    };

    const written = await this.workspace.writeDocument(
      record.documentPath,
      metadata,
      body,
      {
        allowCreate: true,
        allowOverwrite: true,
        expectedVersion: existingDoc?.metadata?.version,
      },
    );

    await this.runtimeStore.update((state) => {
      state.documents[written.metadata.docId] = written.metadata;
    });

    await this.syncResearchIndex();
    return record;
  }

  async syncResearchIndex(): Promise<void> {
    const state = await this.runtimeStore.load();
    const records = Object.values(state.research).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const existing = await this.workspace.readDocument(
      'discovery/RESEARCH_INDEX.md',
    );
    const now = new Date().toISOString();

    const rows = records.map(
      (r) =>
        `| \`${r.id}\` | [${r.title}](./research/${r.id}.md) | ${r.confidence} | ${r.relatedRequirementIds.join(', ') || '—'} | ${r.openQuestions.length} |`,
    );

    const body = [
      '# Research Index',
      '',
      'Evidence-backed engineering and architectural investigations.',
      '',
      '| Research ID | Title | Confidence | Related Requirements | Open Questions |',
      '| --- | --- | --- | --- | --- |',
      ...(rows.length > 0
        ? rows
        : ['| — | _No research records yet_ | — | — | — |']),
      '',
    ].join('\n');

    const metadata: SpaceDocumentMetadata = {
      docId: 'DOC-RESEARCH-INDEX',
      title: 'Research Index',
      type: 'RESEARCH_INDEX',
      category: 'discovery',
      version: (existing?.metadata?.version ?? 0) + 1,
      status: existing?.metadata?.status ?? 'draft',
      createdAt: existing?.metadata?.createdAt ?? now,
      updatedAt: now,
      relatedDocs: records.map((r) => r.id),
    };

    const written = await this.workspace.writeDocument(
      'discovery/RESEARCH_INDEX.md',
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

  async listResearch(): Promise<ResearchRecord[]> {
    const state = await this.runtimeStore.load();
    return Object.values(state.research).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
  }
}
