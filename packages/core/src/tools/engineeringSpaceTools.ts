/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { z } from 'zod';
import type { Config } from '../config/config.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import {
  AcceptanceDecisionSchema,
  CanonicalTaskStatusSchema,
  DiscoveryDepthSchema,
  InformationClassificationSchema,
  PlanReviewFindingSchema,
  RequirementKindSchema,
  SpaceDocumentCategorySchema,
  SpaceDocumentStatusSchema,
  SpaceDocumentTypeSchema,
  type ValidationEvidenceRecord,
} from '../engineering/types.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import {
  SPACE_MANAGE_DEFINITION,
  SPACE_QUERY_DEFINITION,
  SPACE_VALIDATE_DEFINITION,
} from './definitions/engineeringTools.js';
import {
  SPACE_MANAGE_TOOL_NAME,
  SPACE_QUERY_TOOL_NAME,
  SPACE_VALIDATE_TOOL_NAME,
} from './tool-names.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ExecuteOptions,
  type ToolResult,
} from './tools.js';
import { ToolErrorType } from './tool-error.js';

export interface SpaceQueryParams {
  action:
    | 'status'
    | 'discover'
    | 'list_docs'
    | 'read_doc'
    | 'consistency_check'
    | 'stale_specs'
    | 'list_research'
    | 'list_decisions'
    | 'list_milestones'
    | 'list_work_packages'
    | 'list_tasks'
    | 'ready_work'
    | 'plan_batch'
    | 'milestone_status'
    | 'stale_validations'
    | 'acceptance_history';
  path?: string;
  depth?: 'lightweight' | 'standard' | 'comprehensive';
  milestone_id?: string;
  work_package_id?: string;
  target_id?: string;
}

class SpaceQueryInvocation extends BaseToolInvocation<
  SpaceQueryParams,
  ToolResult
> {
  constructor(
    params: SpaceQueryParams,
    messageBus: MessageBus,
    toolName: string,
    toolDisplayName: string,
    private readonly config: Config,
  ) {
    super(params, messageBus, toolName, toolDisplayName);
  }

  getDescription(): string {
    return `Query Engineering Workspace (${this.params.action})`;
  }

  async execute(_options: ExecuteOptions): Promise<ToolResult> {
    const svc = this.config.getEngineeringService();
    let payload: unknown;

    switch (this.params.action) {
      case 'status':
        payload = await svc.getStatusSummary();
        break;
      case 'discover':
        payload = await svc.discovery.discover(this.params.depth ?? 'standard');
        break;
      case 'list_docs':
        payload = await svc.workspace.discoverDocuments();
        break;
      case 'read_doc': {
        if (!this.params.path) {
          return {
            llmContent: 'path is required for read_doc.',
            returnDisplay: 'Missing path parameter',
            error: {
              message: 'path is required for read_doc.',
              type: ToolErrorType.INVALID_TOOL_PARAMS,
            },
          };
        }
        payload = await svc.workspace.readDocument(this.params.path);
        break;
      }
      case 'consistency_check':
        payload = await svc.specifications.runConsistencyChecks();
        break;
      case 'stale_specs':
        payload = await svc.governance.detectStaleSpecifications();
        break;
      case 'list_research':
        payload = await svc.research.listResearch();
        break;
      case 'list_decisions': {
        const state = await svc.runtimeStore.load();
        payload = Object.values(state.decisions);
        break;
      }
      case 'list_milestones': {
        const state = await svc.runtimeStore.load();
        payload = Object.values(state.milestones);
        break;
      }
      case 'list_work_packages': {
        const state = await svc.runtimeStore.load();
        payload = Object.values(state.workPackages);
        break;
      }
      case 'list_tasks':
        payload = await svc.tasks.listTasks({
          workPackageId: this.params.work_package_id,
        });
        break;
      case 'ready_work':
        payload = await svc.orchestrator.getReadyAndBlockedTasks();
        break;
      case 'plan_batch':
        payload = await svc.orchestrator.planExecutionBatch();
        break;
      case 'milestone_status': {
        if (!this.params.milestone_id) {
          return {
            llmContent: 'milestone_id is required for milestone_status.',
            returnDisplay: 'Missing milestone_id',
            error: {
              message: 'milestone_id is required for milestone_status.',
              type: ToolErrorType.INVALID_TOOL_PARAMS,
            },
          };
        }
        payload = await svc.validation.evaluateMilestoneCompletion(
          this.params.milestone_id,
        );
        break;
      }
      case 'stale_validations':
        payload = await svc.validation.listStaleValidations();
        break;
      case 'acceptance_history':
        payload = await svc.acceptance.listAcceptanceHistory(
          this.params.target_id,
        );
        break;
      default: {
        const exhaustive: never = this.params.action;
        throw new Error(
          `Unsupported space_query action: ${String(exhaustive)}`,
        );
      }
    }

    const formatted = JSON.stringify(payload, null, 2);
    return {
      llmContent: formatted,
      returnDisplay: `space_query (${this.params.action}) complete`,
    };
  }
}

export class SpaceQueryTool extends BaseDeclarativeTool<
  SpaceQueryParams,
  ToolResult
> {
  static readonly Name = SPACE_QUERY_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      SpaceQueryTool.Name,
      'Space Query',
      SPACE_QUERY_DEFINITION.base.description!,
      Kind.Search,
      SPACE_QUERY_DEFINITION.base.parametersJsonSchema,
      messageBus,
    );
  }

  protected createInvocation(
    params: SpaceQueryParams,
    messageBus: MessageBus,
    toolName: string,
    toolDisplayName: string,
  ): SpaceQueryInvocation {
    return new SpaceQueryInvocation(
      params,
      messageBus,
      toolName,
      toolDisplayName,
      this.config,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(SPACE_QUERY_DEFINITION, modelId);
  }
}

export interface SpaceManageParams {
  action:
    | 'init'
    | 'upsert_doc'
    | 'transition_doc'
    | 'register_requirement'
    | 'record_research'
    | 'create_adr'
    | 'approve_adr'
    | 'supersede_adr'
    | 'upsert_milestone'
    | 'create_work_package'
    | 'review_plan'
    | 'create_task'
    | 'transition_task'
    | 'retry_task'
    | 'recover_runs'
    | 'sync_tracker'
    | 'record_acceptance';
  payload?: Record<string, unknown>;
}

const InitPayloadSchema = z.object({
  depth: DiscoveryDepthSchema.optional(),
  productGoal: z.string().optional(),
  configureGitignore: z.boolean().optional(),
  includeConditionalDocs: z.boolean().optional(),
});

const UpsertDocPayloadSchema = z.object({
  relativePath: z.string().min(1),
  docId: z.string().min(1),
  title: z.string().min(1),
  type: SpaceDocumentTypeSchema,
  category: SpaceDocumentCategorySchema,
  body: z.string().min(1),
  relatedDocs: z.array(z.string()).optional(),
  expectedVersion: z.number().int().positive().optional(),
  allowOverwrite: z.boolean().optional(),
});

const TransitionDocPayloadSchema = z.object({
  relativePath: z.string().min(1),
  targetStatus: SpaceDocumentStatusSchema,
  actor: z.string().min(1),
  reason: z.string().min(1),
  supersededBy: z.string().optional(),
});

const RegisterReqPayloadSchema = z.object({
  id: z.string().min(1),
  kind: RequirementKindSchema,
  title: z.string().min(1),
  statement: z.string().min(1),
  classification: InformationClassificationSchema,
  sourceDocId: z.string().min(1),
  parentRequirementIds: z.array(z.string()).optional(),
  evidenceRefs: z.array(z.string()).optional(),
});

const RecordResearchPayloadSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  objective: z.string().min(1),
  scope: z.string().min(1),
  questions: z.array(z.string()).optional(),
  filesInspected: z.array(z.string()).optional(),
  externalSources: z.array(z.string()).optional(),
  findings: z.array(z.string()).optional(),
  confidence: z.enum(['high', 'medium', 'low']).optional(),
  recommendations: z.array(z.string()).optional(),
  openQuestions: z.array(z.string()).optional(),
  relatedRequirementIds: z.array(z.string()).optional(),
});

const CreateAdrPayloadSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  context: z.string().min(1),
  problem: z.string().min(1),
  alternatives: z.array(z.string()).default([]),
  decision: z.string().min(1),
  rationale: z.string().min(1),
  consequences: z.array(z.string()).optional(),
  tradeOffs: z.array(z.string()).optional(),
  relatedRequirementIds: z.array(z.string()).optional(),
  relatedSpecDocIds: z.array(z.string()).optional(),
});

const ApproveAdrPayloadSchema = z.object({
  decisionId: z.string().min(1),
  approver: z.string().min(1),
});

const SupersedeAdrPayloadSchema = z.object({
  oldDecisionId: z.string().min(1),
  replacement: CreateAdrPayloadSchema,
  approver: z.string().optional(),
});

const UpsertMilestonePayloadSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  objective: z.string().min(1),
  rationale: z.string().min(1),
  scope: z.array(z.string()).optional(),
  requirementIds: z.array(z.string()).optional(),
  dependsOnMilestoneIds: z.array(z.string()).optional(),
  requiresHumanAcceptance: z.boolean().optional(),
});

const CreateWorkPackagePayloadSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  objective: z.string().min(1),
  scope: z.string().min(1),
  deliverables: z.array(z.string()),
  milestoneId: z.string().min(1),
  productRequirementIds: z.array(z.string()).optional(),
  technicalRequirementIds: z.array(z.string()).optional(),
  decisionIds: z.array(z.string()).optional(),
  researchIds: z.array(z.string()).optional(),
  dependsOnWorkPackageIds: z.array(z.string()).optional(),
  ownedComponents: z.array(z.string()).optional(),
  ownedPaths: z.array(z.string()).optional(),
  acceptanceCriteria: z.array(
    z.object({
      id: z.string().optional(),
      description: z.string().min(1),
      requirementIds: z.array(z.string()).optional(),
      verificationMethod: z.string().min(1),
    }),
  ),
});

const ReviewPlanPayloadSchema = z.object({
  planPath: z.string().min(1),
  maxAttempts: z.number().int().positive().optional(),
  reviewerId: z.string().optional(),
  workPackageId: z.string().optional(),
  independentFindings: z.array(PlanReviewFindingSchema).optional(),
});

const CreateTaskPayloadSchema = z.object({
  id: z.string().optional(),
  workPackageId: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  dependsOnTaskIds: z.array(z.string()).optional(),
  ownedComponents: z.array(z.string()).optional(),
  ownedPaths: z.array(z.string()).optional(),
  assignee: z.string().optional(),
});

const TransitionTaskPayloadSchema = z.object({
  taskId: z.string().min(1),
  targetStatus: CanonicalTaskStatusSchema,
  reason: z.string().optional(),
  assignee: z.string().optional(),
  validationIds: z.array(z.string()).optional(),
  completionEvidence: z.array(z.string()).optional(),
  // NOTE: no requireHumanAcceptance field — persisted milestone policy is
  // non-relaxable and must never be weakened by tool/model parameters.
});

const TaskIdPayloadSchema = z.object({
  taskId: z.string().min(1),
});

const RecordAcceptancePayloadSchema = z.object({
  targetKind: z.enum(['milestone', 'work_package', 'task']),
  targetId: z.string().min(1),
  decision: AcceptanceDecisionSchema,
  reviewer: z.string().min(1),
  rationale: z.string().min(1),
  unmetCriteria: z.array(z.string()).optional(),
  knownLimitations: z.array(z.string()).optional(),
  openRisks: z.array(z.string()).optional(),
  createGapClosure: z.boolean().optional(),
});

class SpaceManageInvocation extends BaseToolInvocation<
  SpaceManageParams,
  ToolResult
> {
  constructor(
    params: SpaceManageParams,
    messageBus: MessageBus,
    toolName: string,
    toolDisplayName: string,
    private readonly config: Config,
  ) {
    super(params, messageBus, toolName, toolDisplayName);
  }

  getDescription(): string {
    return `Manage Engineering Workspace (${this.params.action})`;
  }

  async execute(_options: ExecuteOptions): Promise<ToolResult> {
    const svc = this.config.getEngineeringService();
    const rawPayload = this.params.payload ?? {};
    let result: unknown;

    switch (this.params.action) {
      case 'init': {
        const parsed = InitPayloadSchema.parse(rawPayload);
        result = await svc.initializeProject(parsed);
        break;
      }
      case 'upsert_doc': {
        const parsed = UpsertDocPayloadSchema.parse(rawPayload);
        result = await svc.specifications.upsertSpecification(parsed);
        break;
      }
      case 'transition_doc': {
        const parsed = TransitionDocPayloadSchema.parse(rawPayload);
        result = await svc.governance.transitionDocument(
          parsed.relativePath,
          parsed.targetStatus,
          parsed.actor,
          parsed.reason,
          { supersededBy: parsed.supersededBy },
        );
        break;
      }
      case 'register_requirement': {
        const parsed = RegisterReqPayloadSchema.parse(rawPayload);
        result = await svc.specifications.registerRequirement(
          parsed,
          parsed.sourceDocId,
        );
        break;
      }
      case 'record_research': {
        const parsed = RecordResearchPayloadSchema.parse(rawPayload);
        result = await svc.research.recordResearch(parsed);
        break;
      }
      case 'create_adr': {
        const parsed = CreateAdrPayloadSchema.parse(rawPayload);
        result = await svc.governance.createDecision(parsed);
        break;
      }
      case 'approve_adr': {
        const parsed = ApproveAdrPayloadSchema.parse(rawPayload);
        result = await svc.governance.approveDecision(
          parsed.decisionId,
          parsed.approver,
        );
        break;
      }
      case 'supersede_adr': {
        const parsed = SupersedeAdrPayloadSchema.parse(rawPayload);
        result = await svc.governance.supersedeDecision(
          parsed.oldDecisionId,
          parsed.replacement,
          parsed.approver,
        );
        break;
      }
      case 'upsert_milestone': {
        const parsed = UpsertMilestonePayloadSchema.parse(rawPayload);
        result = await svc.delivery.createOrUpdateMilestone(parsed);
        break;
      }
      case 'create_work_package': {
        const parsed = CreateWorkPackagePayloadSchema.parse(rawPayload);
        result = await svc.delivery.createWorkPackage(parsed);
        break;
      }
      case 'review_plan': {
        const parsed = ReviewPlanPayloadSchema.parse(rawPayload);
        result = await svc.planReview.reviewPlan(parsed);
        break;
      }
      case 'create_task': {
        const parsed = CreateTaskPayloadSchema.parse(rawPayload);
        result = await svc.tasks.createTask(parsed);
        break;
      }
      case 'transition_task': {
        const parsed = TransitionTaskPayloadSchema.parse(rawPayload);
        if (parsed.targetStatus === 'verified') {
          // Verified transitions go through the single authoritative
          // verification path (freshness + independence + provenance),
          // with verifier identity derived from trusted session context.
          const trustedVerifierId =
            typeof this.config.getSessionId === 'function'
              ? this.config.getSessionId()
              : 'm31a-independent-verifier';
          result = await svc.validation.verifyTaskWithEvidence(
            parsed.taskId,
            trustedVerifierId,
          );
        } else {
          result = await svc.tasks.transitionTask(
            parsed.taskId,
            parsed.targetStatus,
            parsed,
          );
        }
        break;
      }
      case 'retry_task': {
        const parsed = TaskIdPayloadSchema.parse(rawPayload);
        result = await svc.orchestrator.retryTask(parsed.taskId);
        break;
      }
      case 'recover_runs': {
        result = await svc.orchestrator.recoverInterruptedRuns();
        break;
      }
      case 'sync_tracker': {
        const tracker = this.config.getTrackerService();
        result = await svc.tasks.syncFromTrackerService(tracker);
        break;
      }
      case 'record_acceptance': {
        const parsed = RecordAcceptancePayloadSchema.parse(rawPayload);
        result = await svc.acceptance.recordAcceptance(parsed);
        break;
      }
      default: {
        const exhaustive: never = this.params.action;
        throw new Error(
          `Unsupported space_manage action: ${String(exhaustive)}`,
        );
      }
    }

    return {
      llmContent: JSON.stringify(result, null, 2),
      returnDisplay: `space_manage (${this.params.action}) complete`,
    };
  }
}

export class SpaceManageTool extends BaseDeclarativeTool<
  SpaceManageParams,
  ToolResult
> {
  static readonly Name = SPACE_MANAGE_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      SpaceManageTool.Name,
      'Space Manage',
      SPACE_MANAGE_DEFINITION.base.description!,
      Kind.Edit,
      SPACE_MANAGE_DEFINITION.base.parametersJsonSchema,
      messageBus,
    );
  }

  protected createInvocation(
    params: SpaceManageParams,
    messageBus: MessageBus,
    toolName: string,
    toolDisplayName: string,
  ): SpaceManageInvocation {
    return new SpaceManageInvocation(
      params,
      messageBus,
      toolName,
      toolDisplayName,
      this.config,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(SPACE_MANAGE_DEFINITION, modelId);
  }
}

export interface SpaceValidateParams {
  action: 'run_check' | 'verify_task' | 'check_staleness';
  check_name?: string;
  command?: string;
  args?: string[];
  method?: ValidationEvidenceRecord['method'];
  task_id?: string;
  work_package_id?: string;
  milestone_id?: string;
  // No verifier_id: verifier identity is derived from trusted session
  // context in Config, never from model-supplied parameters.
  input_paths?: string[];
  skip_reason?: string;
}

class SpaceValidateInvocation extends BaseToolInvocation<
  SpaceValidateParams,
  ToolResult
> {
  constructor(
    params: SpaceValidateParams,
    messageBus: MessageBus,
    toolName: string,
    toolDisplayName: string,
    private readonly config: Config,
  ) {
    super(params, messageBus, toolName, toolDisplayName);
  }

  getDescription(): string {
    return `Validate Engineering Lifecycle (${this.params.action})`;
  }

  async execute(options: ExecuteOptions): Promise<ToolResult> {
    const svc = this.config.getEngineeringService();
    let result: unknown;
    const trustedVerifierId =
      typeof this.config.getSessionId === 'function'
        ? this.config.getSessionId()
        : 'm31a-independent-verifier';

    switch (this.params.action) {
      case 'run_check': {
        if (!this.params.command && !this.params.skip_reason) {
          return {
            llmContent: 'command (or skip_reason) is required for run_check.',
            returnDisplay: 'Missing command',
            error: {
              message: 'command (or skip_reason) is required for run_check.',
              type: ToolErrorType.INVALID_TOOL_PARAMS,
            },
          };
        }
        result = await svc.validation.runCheck({
          checkName: this.params.check_name ?? 'engineering-check',
          command: this.params.command ?? 'skipped',
          args: this.params.args,
          method: this.params.method ?? 'unit_test',
          taskId: this.params.task_id,
          workPackageId: this.params.work_package_id,
          milestoneId: this.params.milestone_id,
          verifierId: trustedVerifierId,
          inputPaths: this.params.input_paths,
          skipReason: this.params.skip_reason,
          abortSignal: options.abortSignal,
        });
        break;
      }
      case 'verify_task': {
        if (!this.params.task_id) {
          return {
            llmContent: 'task_id is required for verify_task.',
            returnDisplay: 'Missing task_id',
            error: {
              message: 'task_id is required for verify_task.',
              type: ToolErrorType.INVALID_TOOL_PARAMS,
            },
          };
        }
        result = await svc.validation.verifyTaskWithEvidence(
          this.params.task_id,
          trustedVerifierId,
        );
        break;
      }
      case 'check_staleness':
        result = await svc.validation.listStaleValidations();
        break;
      default: {
        const exhaustive: never = this.params.action;
        throw new Error(
          `Unsupported space_validate action: ${String(exhaustive)}`,
        );
      }
    }

    return {
      llmContent: JSON.stringify(result, null, 2),
      returnDisplay: `space_validate (${this.params.action}) complete`,
    };
  }
}

export class SpaceValidateTool extends BaseDeclarativeTool<
  SpaceValidateParams,
  ToolResult
> {
  static readonly Name = SPACE_VALIDATE_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    super(
      SpaceValidateTool.Name,
      'Space Validate',
      SPACE_VALIDATE_DEFINITION.base.description!,
      Kind.Execute,
      SPACE_VALIDATE_DEFINITION.base.parametersJsonSchema,
      messageBus,
    );
  }

  protected createInvocation(
    params: SpaceValidateParams,
    messageBus: MessageBus,
    toolName: string,
    toolDisplayName: string,
  ): SpaceValidateInvocation {
    return new SpaceValidateInvocation(
      params,
      messageBus,
      toolName,
      toolDisplayName,
      this.config,
    );
  }

  override getSchema(modelId?: string) {
    return resolveToolDeclaration(SPACE_VALIDATE_DEFINITION, modelId);
  }
}
