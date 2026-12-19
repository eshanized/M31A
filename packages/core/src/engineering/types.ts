/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { z } from 'zod';

export const ENGINEERING_SPACE_DIR_NAME = '.space';
export const ENGINEERING_RUNTIME_SCHEMA_VERSION = 1;

export const SpaceDocumentCategorySchema = z.enum([
  'root',
  'product',
  'technology',
  'discovery',
  'delivery',
  'governance',
]);
export type SpaceDocumentCategory = z.infer<typeof SpaceDocumentCategorySchema>;

export const SpaceDocumentTypeSchema = z.enum([
  'INDEX',
  'CHARTER',
  'VISION',
  'PRD',
  'BRD',
  'PERSONAS',
  'USER_JOURNEYS',
  'FEATURE_CATALOG',
  'PRODUCT_METRICS',
  'TRD',
  'ARCHITECTURE',
  'SYSTEM_DESIGN',
  'DOMAIN_MODEL',
  'DATA_MODEL',
  'API_CONTRACTS',
  'INTEGRATION_SPEC',
  'SECURITY_MODEL',
  'PERFORMANCE_RELIABILITY',
  'RESEARCH_INDEX',
  'RESEARCH',
  'MILESTONE_MAP',
  'ACCEPTANCE_MATRIX',
  'QUALITY_PLAN',
  'TEST_STRATEGY',
  'RELEASE_STRATEGY',
  'DEPLOYMENT_GUIDE',
  'OPERATIONS_RUNBOOK',
  'MIGRATION_PLAN',
  'RISK_REGISTER',
  'WORK_PACKAGE',
  'DECISION_INDEX',
  'ADR',
  'CUSTOM',
]);
export type SpaceDocumentType = z.infer<typeof SpaceDocumentTypeSchema>;

export const SpaceDocumentStatusSchema = z.enum([
  'draft',
  'in_review',
  'approved',
  'superseded',
  'archived',
]);
export type SpaceDocumentStatus = z.infer<typeof SpaceDocumentStatusSchema>;

export const ALLOWED_DOCUMENT_TRANSITIONS: Record<
  SpaceDocumentStatus,
  readonly SpaceDocumentStatus[]
> = {
  draft: ['in_review', 'archived'],
  in_review: ['draft', 'approved', 'archived'],
  approved: ['in_review', 'superseded', 'archived'],
  superseded: ['archived'],
  archived: [],
};

export const InformationClassificationSchema = z.enum([
  'user_confirmed',
  'repository_observed',
  'externally_sourced',
  'agent_proposed',
  'assumed',
  'unverified',
  'unresolved',
]);
export type InformationClassification = z.infer<
  typeof InformationClassificationSchema
>;

export const SpaceDocumentMetadataSchema = z.object({
  docId: z.string().min(1),
  title: z.string().min(1),
  type: SpaceDocumentTypeSchema,
  category: SpaceDocumentCategorySchema,
  version: z.number().int().positive(),
  status: SpaceDocumentStatusSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  relatedDocs: z.array(z.string()).default([]),
  approvedBy: z.string().optional(),
  approvedAt: z.string().optional(),
  supersededBy: z.string().optional(),
  sourceRevision: z.string().optional(),
  contentHash: z.string().optional(),
});
export type SpaceDocumentMetadata = z.infer<typeof SpaceDocumentMetadataSchema>;

export interface DiscoveredSpaceDocument {
  relativePath: string;
  absolutePath: string;
  metadata: SpaceDocumentMetadata | null;
  parseError?: string;
  contentHash: string;
  lineCount: number;
  headings: string[];
  referencedIds: string[];
  referencedPaths: string[];
}

export const DocumentRevisionRecordSchema = z.object({
  revisionId: z.string().min(1),
  docId: z.string().min(1),
  relativePath: z.string().min(1),
  version: z.number().int().positive(),
  previousVersion: z.number().int().positive().optional(),
  previousStatus: SpaceDocumentStatusSchema.optional(),
  newStatus: SpaceDocumentStatusSchema,
  contentHash: z.string().min(1),
  actor: z.string().min(1),
  reason: z.string().min(1),
  timestamp: z.string().min(1),
});
export type DocumentRevisionRecord = z.infer<
  typeof DocumentRevisionRecordSchema
>;

export const RequirementKindSchema = z.enum(['product', 'technical']);
export type RequirementKind = z.infer<typeof RequirementKindSchema>;

export const RequirementRecordSchema = z.object({
  id: z.string().min(1),
  kind: RequirementKindSchema,
  title: z.string().min(1),
  statement: z.string().min(1),
  classification: InformationClassificationSchema,
  sourceDocId: z.string().min(1),
  parentRequirementIds: z.array(z.string()).default([]),
  acceptanceCriteriaIds: z.array(z.string()).default([]),
  workPackageIds: z.array(z.string()).default([]),
  status: SpaceDocumentStatusSchema.default('draft'),
  evidenceRefs: z.array(z.string()).default([]),
});
export type RequirementRecord = z.infer<typeof RequirementRecordSchema>;

export const AcceptanceCriterionSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  requirementIds: z.array(z.string()).default([]),
  verificationMethod: z.string().min(1),
  status: z
    .enum(['unverified', 'verified', 'failed', 'waived'])
    .default('unverified'),
});
export type AcceptanceCriterion = z.infer<typeof AcceptanceCriterionSchema>;

export const ResearchEvidenceSchema = z.object({
  source: z.string().min(1),
  kind: z.enum(['repository', 'external', 'runtime', 'analysis']),
  reference: z.string().min(1),
  summary: z.string().min(1),
});
export type ResearchEvidence = z.infer<typeof ResearchEvidenceSchema>;

export const ResearchAlternativeSchema = z.object({
  option: z.string().min(1),
  pros: z.array(z.string()).default([]),
  cons: z.array(z.string()).default([]),
});
export type ResearchAlternative = z.infer<typeof ResearchAlternativeSchema>;

export const ResearchRecordSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  objective: z.string().min(1),
  scope: z.string().min(1),
  questions: z.array(z.string()).default([]),
  filesInspected: z.array(z.string()).default([]),
  externalSources: z.array(z.string()).default([]),
  findings: z.array(z.string()).default([]),
  evidence: z.array(ResearchEvidenceSchema).default([]),
  alternatives: z.array(ResearchAlternativeSchema).default([]),
  tradeOffs: z.array(z.string()).default([]),
  assumptions: z.array(z.string()).default([]),
  confidence: z.enum(['high', 'medium', 'low']),
  uncertaintyNotes: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  recommendations: z.array(z.string()).default([]),
  openQuestions: z.array(z.string()).default([]),
  relatedRequirementIds: z.array(z.string()).default([]),
  relatedDecisionIds: z.array(z.string()).default([]),
  documentPath: z.string().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ResearchRecord = z.infer<typeof ResearchRecordSchema>;

export const DecisionStatusSchema = z.enum([
  'proposed',
  'accepted',
  'rejected',
  'superseded',
  'deprecated',
]);
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

export const ArchitectureDecisionRecordSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  date: z.string().min(1),
  status: DecisionStatusSchema,
  context: z.string().min(1),
  problem: z.string().min(1),
  alternatives: z.array(z.string()).default([]),
  decision: z.string().min(1),
  rationale: z.string().min(1),
  consequences: z.array(z.string()).default([]),
  tradeOffs: z.array(z.string()).default([]),
  relatedRequirementIds: z.array(z.string()).default([]),
  relatedSpecDocIds: z.array(z.string()).default([]),
  supersededDecisionIds: z.array(z.string()).default([]),
  supersededById: z.string().optional(),
  approvedBy: z.string().optional(),
  approvedAt: z.string().optional(),
  documentPath: z.string().min(1),
});
export type ArchitectureDecisionRecord = z.infer<
  typeof ArchitectureDecisionRecordSchema
>;

export const MilestoneStatusSchema = z.enum([
  'planned',
  'active',
  'partially_completed',
  'completed',
  'blocked',
  'cancelled',
]);
export type MilestoneStatus = z.infer<typeof MilestoneStatusSchema>;

export const MilestoneRecordSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  objective: z.string().min(1),
  rationale: z.string().min(1),
  scope: z.array(z.string()).default([]),
  requirementIds: z.array(z.string()).default([]),
  specDocIds: z.array(z.string()).default([]),
  workPackageIds: z.array(z.string()).default([]),
  dependsOnMilestoneIds: z.array(z.string()).default([]),
  completionConditions: z.array(z.string()).default([]),
  validationRequirements: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  requiresHumanAcceptance: z.boolean().default(true),
  status: MilestoneStatusSchema.default('planned'),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type MilestoneRecord = z.infer<typeof MilestoneRecordSchema>;

export const WorkPackageStatusSchema = z.enum([
  'draft',
  'ready',
  'in_progress',
  'blocked',
  'needs_review',
  'verified',
  'completed',
  'rejected',
]);
export type WorkPackageStatus = z.infer<typeof WorkPackageStatusSchema>;

export const WorkPackageRecordSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  objective: z.string().min(1),
  scope: z.string().min(1),
  deliverables: z.array(z.string()).default([]),
  milestoneId: z.string().min(1),
  productRequirementIds: z.array(z.string()).default([]),
  technicalRequirementIds: z.array(z.string()).default([]),
  decisionIds: z.array(z.string()).default([]),
  researchIds: z.array(z.string()).default([]),
  constraints: z.array(z.string()).default([]),
  dependsOnWorkPackageIds: z.array(z.string()).default([]),
  ownedComponents: z.array(z.string()).default([]),
  ownedPaths: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(AcceptanceCriterionSchema).default([]),
  verificationMethods: z.array(z.string()).default([]),
  completionConditions: z.array(z.string()).default([]),
  status: WorkPackageStatusSchema.default('draft'),
  isGapClosure: z.boolean().default(false),
  parentAcceptanceId: z.string().optional(),
  documentPath: z.string().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type WorkPackageRecord = z.infer<typeof WorkPackageRecordSchema>;

export const PlanReviewSeveritySchema = z.enum([
  'critical',
  'high',
  'medium',
  'low',
]);
export type PlanReviewSeverity = z.infer<typeof PlanReviewSeveritySchema>;

export const PlanReviewFindingSchema = z.object({
  id: z.string().min(1),
  category: z.enum([
    'objective_alignment',
    'specification_coverage',
    'requirement_traceability',
    'technical_feasibility',
    'architecture_consistency',
    'dependencies',
    'component_ownership',
    'scope',
    'security',
    'compatibility',
    'migration_risk',
    'testing_strategy',
    'acceptance_methods',
  ]),
  severity: PlanReviewSeveritySchema,
  affectedRequirements: z.array(z.string()).default([]),
  evidence: z.string().min(1),
  explanation: z.string().min(1),
  correctiveInstruction: z.string().min(1),
});
export type PlanReviewFinding = z.infer<typeof PlanReviewFindingSchema>;

export const PlanReviewStatusSchema = z.enum([
  'passed',
  'failed',
  'halted_max_attempts',
]);
export type PlanReviewStatus = z.infer<typeof PlanReviewStatusSchema>;

export const PlanReviewAttemptSchema = z.object({
  attemptNumber: z.number().int().positive(),
  planPath: z.string().min(1),
  planHash: z.string().min(1),
  status: PlanReviewStatusSchema,
  reviewerId: z.string().min(1),
  findings: z.array(PlanReviewFindingSchema).default([]),
  summary: z.string().min(1),
  reviewedAt: z.string().min(1),
});
export type PlanReviewAttempt = z.infer<typeof PlanReviewAttemptSchema>;

export const PlanReviewStateSchema = z.object({
  planPath: z.string().min(1),
  maxAttempts: z.number().int().positive().default(3),
  attempts: z.array(PlanReviewAttemptSchema).default([]),
  approvedPlanHash: z.string().optional(),
  approvedAt: z.string().optional(),
});
export type PlanReviewState = z.infer<typeof PlanReviewStateSchema>;

export const CanonicalTaskStatusSchema = z.enum([
  'pending',
  'ready',
  'in_progress',
  'blocked',
  'failed',
  'needs_review',
  'verified',
  'completed',
  'cancelled',
]);
export type CanonicalTaskStatus = z.infer<typeof CanonicalTaskStatusSchema>;

export const ALLOWED_CANONICAL_TASK_TRANSITIONS: Record<
  CanonicalTaskStatus,
  readonly CanonicalTaskStatus[]
> = {
  pending: ['ready', 'blocked', 'cancelled'],
  ready: ['in_progress', 'blocked', 'cancelled'],
  in_progress: ['blocked', 'failed', 'needs_review', 'cancelled'],
  blocked: ['pending', 'ready', 'in_progress', 'cancelled'],
  failed: ['ready', 'blocked', 'cancelled'],
  needs_review: ['verified', 'in_progress', 'failed', 'blocked', 'cancelled'],
  verified: ['completed', 'needs_review', 'failed'],
  completed: [],
  cancelled: [],
};

export const ExecutionModeSchema = z.enum([
  'single_agent',
  'team_agent',
  'manual',
]);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const ExecutionRunRefSchema = z.object({
  runId: z.string().min(1),
  mode: ExecutionModeSchema,
  executorId: z.string().min(1),
  teamName: z.string().optional(),
  teamTaskId: z.string().optional(),
  worktreePath: z.string().optional(),
  status: z.enum(['running', 'finished', 'failed', 'cancelled']),
  startedAt: z.string().min(1),
  endedAt: z.string().optional(),
  summary: z.string().optional(),
});
export type ExecutionRunRef = z.infer<typeof ExecutionRunRefSchema>;

export const CanonicalEngineeringTaskSchema = z.object({
  id: z.string().min(1),
  workPackageId: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  requirementIds: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string()).default([]),
  dependsOnTaskIds: z.array(z.string()).default([]),
  ownedComponents: z.array(z.string()).default([]),
  ownedPaths: z.array(z.string()).default([]),
  assignee: z.string().optional(),
  verificationMethods: z.array(z.string()).default([]),
  status: CanonicalTaskStatusSchema.default('pending'),
  blockedReason: z.string().optional(),
  executionRuns: z.array(ExecutionRunRefSchema).default([]),
  validationIds: z.array(z.string()).default([]),
  completionEvidence: z.array(z.string()).default([]),
  trackerTaskId: z.string().optional(),
  teamTaskRef: z
    .object({
      teamName: z.string().min(1),
      teamTaskId: z.string().min(1),
    })
    .optional(),
  retryCount: z.number().int().nonnegative().default(0),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type CanonicalEngineeringTask = z.infer<
  typeof CanonicalEngineeringTaskSchema
>;

export const ValidationOutcomeSchema = z.enum([
  'passed',
  'failed',
  'skipped',
  'unavailable',
  'inconclusive',
  'cancelled',
]);
export type ValidationOutcome = z.infer<typeof ValidationOutcomeSchema>;

export const ValidationFingerprintSchema = z.object({
  algorithm: z.literal('sha256'),
  digest: z.string().min(1),
  gitHead: z.string().optional(),
  gitDirty: z.boolean(),
  inputFiles: z.array(
    z.object({
      path: z.string().min(1),
      sha256: z.string().min(1),
    }),
  ),
  // Fail-closed default: records persisted before completeness was tracked
  // may have been silently truncated (historical 500-file cap), so a missing
  // flag must be treated as incomplete, never as complete.
  truncated: z.boolean().default(true),
  totalFileCount: z.number().int().nonnegative().optional(),
  computedAt: z.string().min(1),
});
export type ValidationFingerprint = z.infer<typeof ValidationFingerprintSchema>;

export const ValidationEvidenceRecordSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().optional(),
  workPackageId: z.string().optional(),
  milestoneId: z.string().optional(),
  requirementIds: z.array(z.string()).default([]),
  checkName: z.string().min(1),
  command: z.string().min(1),
  method: z.enum([
    'static_analysis',
    'typecheck',
    'lint',
    'unit_test',
    'integration_test',
    'system_test',
    'regression_test',
    'build',
    'api_contract',
    'security_check',
    'performance_check',
    'manual',
    'verifier_inspection',
  ]),
  exitCode: z.number().int().nullable(),
  outcome: ValidationOutcomeSchema,
  outputExcerpt: z.string().default(''),
  environment: z.object({
    nodeVersion: z.string().min(1),
    platform: z.string().min(1),
    cwd: z.string().min(1),
    verifierId: z.string().min(1),
  }),
  fingerprint: ValidationFingerprintSchema,
  timestamp: z.string().min(1),
});
export type ValidationEvidenceRecord = z.infer<
  typeof ValidationEvidenceRecordSchema
>;

export const AcceptanceDecisionSchema = z.enum([
  'accepted',
  'rejected',
  'changes_requested',
  'partially_accepted',
  'not_applicable',
]);
export type AcceptanceDecision = z.infer<typeof AcceptanceDecisionSchema>;

export const AcceptanceRecordSchema = z.object({
  id: z.string().min(1),
  targetKind: z.enum(['milestone', 'work_package', 'task']),
  targetId: z.string().min(1),
  decision: AcceptanceDecisionSchema,
  reviewer: z.string().min(1),
  rationale: z.string().min(1),
  requirementIds: z.array(z.string()).default([]),
  validationIds: z.array(z.string()).default([]),
  unmetCriteria: z.array(z.string()).default([]),
  knownLimitations: z.array(z.string()).default([]),
  openRisks: z.array(z.string()).default([]),
  gapClosureWorkPackageIds: z.array(z.string()).default([]),
  decidedAt: z.string().min(1),
});
export type AcceptanceRecord = z.infer<typeof AcceptanceRecordSchema>;

export const ConsistencyFindingSchema = z.object({
  id: z.string().min(1),
  severity: z.enum(['error', 'warning', 'info']),
  inconsistency: z.string().min(1),
  affectedDocs: z.array(z.string()).default([]),
  evidence: z.string().min(1),
  proposedResolution: z.string().min(1),
  requiresApproval: z.boolean().default(false),
});
export type ConsistencyFinding = z.infer<typeof ConsistencyFindingSchema>;

export const StaleSpecFindingSchema = z.object({
  docId: z.string().min(1),
  relativePath: z.string().min(1),
  reason: z.string().min(1),
  changedDependencies: z.array(z.string()).default([]),
  detectedAt: z.string().min(1),
});
export type StaleSpecFinding = z.infer<typeof StaleSpecFindingSchema>;

export const DiscoveryDepthSchema = z.enum([
  'lightweight',
  'standard',
  'comprehensive',
]);
export type DiscoveryDepth = z.infer<typeof DiscoveryDepthSchema>;

export const EngineeringRuntimeStateSchema = z.object({
  schemaVersion: z.literal(ENGINEERING_RUNTIME_SCHEMA_VERSION),
  projectId: z.string().min(1),
  projectRoot: z.string().min(1),
  spaceDir: z.string().min(1),
  initializedAt: z.string().optional(),
  updatedAt: z.string().min(1),
  discoveryDepth: DiscoveryDepthSchema.optional(),
  documents: z.record(z.string(), SpaceDocumentMetadataSchema).default({}),
  revisions: z.array(DocumentRevisionRecordSchema).default([]),
  requirements: z.record(z.string(), RequirementRecordSchema).default({}),
  research: z.record(z.string(), ResearchRecordSchema).default({}),
  decisions: z.record(z.string(), ArchitectureDecisionRecordSchema).default({}),
  milestones: z.record(z.string(), MilestoneRecordSchema).default({}),
  workPackages: z.record(z.string(), WorkPackageRecordSchema).default({}),
  tasks: z.record(z.string(), CanonicalEngineeringTaskSchema).default({}),
  planReviews: z.record(z.string(), PlanReviewStateSchema).default({}),
  validations: z.record(z.string(), ValidationEvidenceRecordSchema).default({}),
  acceptances: z.array(AcceptanceRecordSchema).default([]),
  counters: z
    .object({
      research: z.number().int().nonnegative().default(0),
      decision: z.number().int().nonnegative().default(0),
      milestone: z.number().int().nonnegative().default(0),
      workPackage: z.number().int().nonnegative().default(0),
      task: z.number().int().nonnegative().default(0),
      validation: z.number().int().nonnegative().default(0),
      acceptance: z.number().int().nonnegative().default(0),
    })
    .default({}),
});
export type EngineeringRuntimeState = z.infer<
  typeof EngineeringRuntimeStateSchema
>;

export const PersistedEngineeringRuntimeEnvelopeSchema = z.object({
  schemaVersion: z.literal(ENGINEERING_RUNTIME_SCHEMA_VERSION),
  checksumSha256: z.string().min(1),
  state: EngineeringRuntimeStateSchema,
});
export type PersistedEngineeringRuntimeEnvelope = z.infer<
  typeof PersistedEngineeringRuntimeEnvelopeSchema
>;
