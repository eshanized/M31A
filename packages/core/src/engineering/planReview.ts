/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { sha256Hex } from './io.js';
import type { EngineeringRuntimeStore } from './runtimeStore.js';
import type { EngineeringWorkspaceManager } from './workspace.js';
import {
  PlanReviewAttemptSchema,
  type PlanReviewAttempt,
  type PlanReviewFinding,
  type PlanReviewState,
} from './types.js';

export const DEFAULT_MAX_PLAN_REVIEW_ATTEMPTS = 3;

export interface PlanReviewOptions {
  planPath: string;
  maxAttempts?: number;
  reviewerId?: string;
  workPackageId?: string;
  independentFindings?: PlanReviewFinding[];
}

export interface PlanReviewOutcome {
  passed: boolean;
  halted: boolean;
  attempt: PlanReviewAttempt;
  state: PlanReviewState;
  reportMarkdown: string;
}

const REQ_REF_REGEX = /\b(?:PRD|TRD)-\d+[A-Z0-9-]*\b/g;
const ADR_REF_REGEX = /\bADR-\d+[A-Z0-9-]*\b/g;

export class PlanReviewService {
  constructor(
    private readonly projectRoot: string,
    private readonly workspace: EngineeringWorkspaceManager,
    private readonly runtimeStore: EngineeringRuntimeStore,
  ) {}

  async reviewPlan(options: PlanReviewOptions): Promise<PlanReviewOutcome> {
    const resolvedPlanPath = path.resolve(this.projectRoot, options.planPath);
    if (!fs.existsSync(resolvedPlanPath)) {
      throw new Error(`Plan file not found: '${resolvedPlanPath}'.`);
    }
    const content = await fs.promises.readFile(resolvedPlanPath, 'utf8');
    const trimmed = content.trim();
    const planHash = sha256Hex(content);
    const maxAttempts =
      options.maxAttempts && options.maxAttempts > 0
        ? options.maxAttempts
        : DEFAULT_MAX_PLAN_REVIEW_ATTEMPTS;

    const runtimeState = await this.runtimeStore.load();
    const existingReview = runtimeState.planReviews[resolvedPlanPath];
    const priorAttempts = existingReview?.attempts ?? [];

    if (
      existingReview &&
      priorAttempts.length >= maxAttempts &&
      priorAttempts[priorAttempts.length - 1]?.status !== 'passed' &&
      priorAttempts[priorAttempts.length - 1]?.planHash === planHash
    ) {
      const last = priorAttempts[priorAttempts.length - 1];
      return {
        passed: false,
        halted: true,
        attempt: last,
        state: existingReview,
        reportMarkdown: this.formatReviewReport(last, existingReview, true),
      };
    }

    const findings: PlanReviewFinding[] = [
      ...(options.independentFindings ?? []),
    ];

    // 1. Objective alignment & minimum structural completeness (nonempty Markdown alone is insufficient)
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const hasHeading = lines.some((l) => /^#{1,3}\s+/.test(l));
    if (!hasHeading || lines.length < 4) {
      findings.push({
        id: `PR-STRUCT-${findings.length + 1}`,
        category: 'objective_alignment',
        severity: 'high',
        affectedRequirements: [],
        evidence: `Plan has ${lines.length} non-empty lines and hasHeading=${hasHeading}.`,
        explanation:
          'A trivial or unstructured Markdown file is not an actionable engineering plan.',
        correctiveInstruction:
          'Structure the plan with explicit headings covering Objective, Scope/Files, Implementation Steps, Risks/Security, and Verification/Testing.',
      });
    }

    // 2. Testing strategy & acceptance methods must be present
    const hasTestSection =
      /(?:^|\n)#{1,4}\s+.*(?:test|verif|validat|acceptance)/i.test(content) ||
      /\b(?:vitest|jest|pytest|npm test|npm run test|typecheck|lint|verify|acceptance)\b/i.test(
        content,
      );
    if (!hasTestSection) {
      findings.push({
        id: `PR-TEST-${findings.length + 1}`,
        category: 'testing_strategy',
        severity: 'high',
        affectedRequirements: [],
        evidence:
          'No testing strategy, verification command, or acceptance method found in plan.',
        explanation:
          'Plans must specify how changes will be independently verified against requirements.',
        correctiveInstruction:
          'Add a Verification & Testing section specifying concrete automated checks and acceptance criteria.',
      });
    }

    // 3. Specification coverage & requirement traceability when .m31a/.space/ exists
    const docs = await this.workspace.discoverDocuments();
    const requirements = Object.values(runtimeState.requirements);
    const referencedReqs = [...new Set(content.match(REQ_REF_REGEX) ?? [])];

    if (requirements.length > 0) {
      if (referencedReqs.length === 0) {
        findings.push({
          id: `PR-TRACE-${findings.length + 1}`,
          category: 'requirement_traceability',
          severity: 'high',
          affectedRequirements: requirements.map((r) => r.id),
          evidence: `Workspace tracks ${requirements.length} requirements (${requirements
            .map((r) => r.id)
            .slice(0, 5)
            .join(', ')}), but plan references none.`,
          explanation:
            'Plan must trace its scope back to product or technical requirements in .m31a/.space/.',
          correctiveInstruction:
            'Explicitly cite the target PRD/TRD requirement IDs (e.g. PRD-001, TRD-001) or explain why the work is out of spec scope.',
        });
      } else {
        for (const reqId of referencedReqs) {
          if (!runtimeState.requirements[reqId]) {
            findings.push({
              id: `PR-UNKNOWN-REQ-${findings.length + 1}`,
              category: 'requirement_traceability',
              severity: 'high',
              affectedRequirements: [reqId],
              evidence: `Plan cites '${reqId}', which does not exist in Engineering Workspace requirements.`,
              explanation: 'Referenced requirement identifier is undefined.',
              correctiveInstruction: `Register '${reqId}' in PRD/TRD or correct the requirement identifier in the plan.`,
            });
          }
        }
      }
    }

    // 4. Architecture & ADR consistency
    const referencedAdrs = [...new Set(content.match(ADR_REF_REGEX) ?? [])];
    for (const adrId of referencedAdrs) {
      const adr = runtimeState.decisions[adrId];
      if (!adr) {
        findings.push({
          id: `PR-ADR-MISSING-${findings.length + 1}`,
          category: 'architecture_consistency',
          severity: 'medium',
          affectedRequirements: [],
          evidence: `Plan references '${adrId}', which is not in governance/ADR/.`,
          explanation: 'Plan cites an unknown Architecture Decision Record.',
          correctiveInstruction: `Create '${adrId}' or remove the invalid reference.`,
        });
      } else if (adr.status === 'superseded') {
        findings.push({
          id: `PR-ADR-SUPERSEDED-${findings.length + 1}`,
          category: 'architecture_consistency',
          severity: 'high',
          affectedRequirements: adr.relatedRequirementIds,
          evidence: `Plan relies on superseded '${adrId}' (superseded by '${adr.supersededById ?? 'unknown'}').`,
          explanation:
            'Implementation plan must align with active architectural decisions rather than superseded ADRs.',
          correctiveInstruction: `Update the plan to follow '${adr.supersededById ?? 'the superseding ADR'}'.`,
        });
      }
    }

    // 5. Security & migration checks when security model or schema/storage changes are present
    const hasSecurityDoc = docs.some(
      (d) => d.metadata?.type === 'SECURITY_MODEL',
    );
    const touchesSensitiveDomain =
      /\b(?:auth|token|secret|credential|permission|policy|sandbox|migration|schema|sqlite|database)\b/i.test(
        content,
      );
    if (
      (hasSecurityDoc || touchesSensitiveDomain) &&
      !/\b(?:security|auth|permission|policy|containment|rollback|migration|backup|sanitize|redact)\b/i.test(
        content,
      )
    ) {
      findings.push({
        id: `PR-SEC-${findings.length + 1}`,
        category: 'security',
        severity: 'medium',
        affectedRequirements: [],
        evidence:
          'Project defines a Security Model or plan touches security/migration-sensitive areas without explicit safeguards.',
        explanation:
          'Security and migration risks must be addressed explicitly in the plan.',
        correctiveInstruction:
          'Document security boundaries, policy compliance, and rollback/migration safety in the plan.',
      });
    }

    // 6. Work package ownership / scope alignment if workPackageId specified
    if (options.workPackageId) {
      const wp = runtimeState.workPackages[options.workPackageId];
      if (!wp) {
        findings.push({
          id: `PR-WP-${findings.length + 1}`,
          category: 'scope',
          severity: 'high',
          affectedRequirements: [],
          evidence: `Specified Work Package '${options.workPackageId}' does not exist.`,
          explanation: 'Plan targets an unknown Work Package.',
          correctiveInstruction: `Create Work Package '${options.workPackageId}' or target an existing Work Package.`,
        });
      } else if (
        wp.ownedPaths.length > 0 &&
        !wp.ownedPaths.some((p) => content.includes(p))
      ) {
        findings.push({
          id: `PR-OWN-${findings.length + 1}`,
          category: 'component_ownership',
          severity: 'medium',
          affectedRequirements: [
            ...wp.productRequirementIds,
            ...wp.technicalRequirementIds,
          ],
          evidence: `Work Package '${wp.id}' owns [${wp.ownedPaths.join(', ')}], none of which are mentioned in the plan.`,
          explanation:
            'Plan should explicitly address the owned files/components of its target Work Package.',
          correctiveInstruction: `Reference and scope the owned paths (${wp.ownedPaths.join(', ')}) in the plan.`,
        });
      }
    }

    const blockingFindings = findings.filter(
      (f) => f.severity === 'critical' || f.severity === 'high',
    );
    const nextAttemptNumber = priorAttempts.length + 1;
    const passed = blockingFindings.length === 0;
    const halted = !passed && nextAttemptNumber >= maxAttempts;

    const status = passed
      ? 'passed'
      : halted
        ? 'halted_max_attempts'
        : 'failed';

    const now = new Date().toISOString();
    const attempt = PlanReviewAttemptSchema.parse({
      attemptNumber: nextAttemptNumber,
      planPath: resolvedPlanPath,
      planHash,
      status,
      reviewerId: options.reviewerId ?? 'm31a-plan-reviewer',
      findings,
      summary: passed
        ? `Plan passed independent review on attempt ${nextAttemptNumber}/${maxAttempts} (${findings.length} non-blocking note(s)).`
        : halted
          ? `Plan failed independent review on final attempt ${nextAttemptNumber}/${maxAttempts}; automatic revision halted with ${blockingFindings.length} blocking finding(s).`
          : `Plan failed independent review on attempt ${nextAttemptNumber}/${maxAttempts} with ${blockingFindings.length} blocking finding(s).`,
      reviewedAt: now,
    });

    let updatedState!: PlanReviewState;
    await this.runtimeStore.update((draft) => {
      const prev = draft.planReviews[resolvedPlanPath] ?? {
        planPath: resolvedPlanPath,
        maxAttempts,
        attempts: [],
      };
      updatedState = {
        planPath: resolvedPlanPath,
        maxAttempts,
        attempts: [...prev.attempts, attempt],
        ...(passed ? { approvedPlanHash: planHash, approvedAt: now } : {}),
      };
      draft.planReviews[resolvedPlanPath] = updatedState;
    });

    return {
      passed,
      halted,
      attempt,
      state: updatedState,
      reportMarkdown: this.formatReviewReport(attempt, updatedState, halted),
    };
  }

  private formatReviewReport(
    attempt: PlanReviewAttempt,
    state: PlanReviewState,
    halted: boolean,
  ): string {
    const lines = [
      `## Independent Plan Review (Attempt ${attempt.attemptNumber}/${state.maxAttempts})`,
      '',
      `- **Status:** ${attempt.status}`,
      `- **Reviewer:** ${attempt.reviewerId}`,
      `- **Summary:** ${attempt.summary}`,
      '',
    ];

    if (attempt.findings.length > 0) {
      lines.push('### Findings');
      for (const f of attempt.findings) {
        lines.push(
          `- **[${f.severity.toUpperCase()}] (${f.category}) ${f.id}:** ${f.explanation}`,
          `  - Evidence: ${f.evidence}`,
          `  - Affected Requirements: ${f.affectedRequirements.join(', ') || '—'}`,
          `  - Corrective Action: ${f.correctiveInstruction}`,
        );
      }
      lines.push('');
    }

    if (halted) {
      lines.push(
        '> **Automatic Revision Halted:** Maximum review attempts reached. Present the unresolved issues above to the user before proceeding.',
      );
    }

    return lines.join('\n');
  }
}
