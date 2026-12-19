/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Storage } from '../config/storage.js';
import type { ImpactService } from '../impact/service.js';
import type { WorktreeService } from '../services/worktreeService.js';
import { getProjectHash } from '../utils/paths.js';
import { AcceptanceService } from './acceptance.js';
import { DeliveryService } from './delivery.js';
import {
  EngineeringDiscoveryService,
  type ProjectDiscoveryReport,
} from './discovery.js';
import { GovernanceService } from './governance.js';
import { EngineeringOrchestrator } from './orchestrator.js';
import {
  resolveEngineeringPaths,
  type ResolvedEngineeringPaths,
} from './paths.js';
import { PlanReviewService } from './planReview.js';
import { ResearchService } from './research.js';
import { EngineeringRuntimeStore } from './runtimeStore.js';
import {
  SpecificationService,
  type RequirementInput,
} from './specifications.js';
import { CanonicalTaskService } from './taskLifecycle.js';
import type {
  ConsistencyFinding,
  DiscoveryDepth,
  EngineeringRuntimeState,
} from './types.js';
import { ValidationService } from './validation.js';
import {
  EngineeringWorkspaceManager,
  type SpaceInspectionReport,
  type WorkspaceInitResult,
} from './workspace.js';

export interface EngineeringLifecycleServiceOptions {
  storage: Storage;
  impactService?: ImpactService;
  worktreeService?: WorktreeService;
  /**
   * Trusted source of the executing principal identity for validation
   * provenance (e.g. the M31A session id). Model/tool callers cannot
   * override the identity derived from this provider.
   */
  verifierIdProvider?: () => string;
}

export interface ProjectInitializationOptions {
  depth?: DiscoveryDepth;
  productGoal?: string;
  confirmedRequirements?: RequirementInput[];
  configureGitignore?: boolean;
  includeConditionalDocs?: boolean;
}

export interface ProjectInitializationResult {
  init: WorkspaceInitResult;
  discovery: ProjectDiscoveryReport;
  createdDocs: string[];
  skippedExistingDocs: string[];
  consistencyFindings: ConsistencyFinding[];
  recoveredTaskIds: string[];
}

export interface EngineeringStatusSummary {
  initialized: boolean;
  paths: ResolvedEngineeringPaths;
  inspection: SpaceInspectionReport;
  runtime: EngineeringRuntimeState;
  staleValidationCount: number;
  consistencyFindings: ConsistencyFinding[];
}

export class EngineeringLifecycleService {
  readonly paths: ResolvedEngineeringPaths;
  readonly workspace: EngineeringWorkspaceManager;
  readonly runtimeStore: EngineeringRuntimeStore;
  readonly discovery: EngineeringDiscoveryService;
  readonly research: ResearchService;
  readonly specifications: SpecificationService;
  readonly governance: GovernanceService;
  readonly delivery: DeliveryService;
  readonly planReview: PlanReviewService;
  readonly tasks: CanonicalTaskService;
  readonly orchestrator: EngineeringOrchestrator;
  readonly validation: ValidationService;
  readonly acceptance: AcceptanceService;

  constructor(options: EngineeringLifecycleServiceOptions) {
    this.paths = resolveEngineeringPaths(options.storage);
    const projectId = getProjectHash(this.paths.projectRoot).slice(0, 12);

    this.workspace = new EngineeringWorkspaceManager(
      this.paths.projectRoot,
      this.paths.m31aDir,
      this.paths.spaceDir,
    );
    this.runtimeStore = new EngineeringRuntimeStore(
      this.paths.runtimeEngineeringDir,
      projectId,
      this.paths.projectRoot,
      this.paths.spaceDir,
    );
    this.discovery = new EngineeringDiscoveryService(
      this.paths.projectRoot,
      options.impactService,
    );
    this.research = new ResearchService(this.workspace, this.runtimeStore);
    this.specifications = new SpecificationService(
      this.workspace,
      this.runtimeStore,
    );
    this.governance = new GovernanceService(this.workspace, this.runtimeStore);
    this.delivery = new DeliveryService(this.workspace, this.runtimeStore);
    this.planReview = new PlanReviewService(
      this.paths.projectRoot,
      this.workspace,
      this.runtimeStore,
    );
    this.tasks = new CanonicalTaskService(this.runtimeStore);
    this.orchestrator = new EngineeringOrchestrator(
      this.paths.projectRoot,
      this.runtimeStore,
      this.tasks,
      options.impactService,
      options.worktreeService,
    );
    this.validation = new ValidationService(
      this.paths.projectRoot,
      this.runtimeStore,
      this.tasks,
      options.verifierIdProvider,
    );
    this.acceptance = new AcceptanceService(
      this.runtimeStore,
      this.delivery,
      this.validation,
    );
  }

  isWorkspaceInitialized(): boolean {
    return (
      fs.existsSync(this.paths.spaceDir) &&
      fs.existsSync(path.join(this.paths.spaceDir, 'INDEX.md'))
    );
  }

  async initializeProject(
    options: ProjectInitializationOptions = {},
  ): Promise<ProjectInitializationResult> {
    const depth = options.depth ?? 'standard';
    const discoveryReport = await this.discovery.discover(depth);

    const init = await this.workspace.initializeWorkspace({
      projectName: discoveryReport.projectName,
      configureGitignore: options.configureGitignore,
      createIndexIfMissing: true,
    });

    await this.runtimeStore.update((state) => {
      state.initializedAt ??= new Date().toISOString();
      state.discoveryDepth = depth;
    });

    const specResult = await this.specifications.generateBaselineSpecifications(
      {
        discovery: discoveryReport,
        productGoal: options.productGoal,
        confirmedRequirements: options.confirmedRequirements,
        includeConditionalDocs: options.includeConditionalDocs,
      },
    );

    await this.delivery.ensureQualityAndTestDocs(
      discoveryReport.projectName,
      discoveryReport.testSignals.testCommands,
    );
    await this.research.syncResearchIndex();
    await this.governance.syncDecisionIndex();
    await this.delivery.syncMilestoneMapDocument();
    await this.delivery.syncAcceptanceMatrixDocument();

    const recovery = await this.orchestrator.recoverInterruptedRuns();
    const consistencyFindings =
      await this.specifications.runConsistencyChecks();

    return {
      init,
      discovery: discoveryReport,
      createdDocs: specResult.createdDocs,
      skippedExistingDocs: specResult.skippedExistingDocs,
      consistencyFindings,
      recoveredTaskIds: recovery.recoveredTaskIds,
    };
  }

  async getStatusSummary(): Promise<EngineeringStatusSummary> {
    const inspection = await this.workspace.inspectWorkspace();
    const runtime = await this.runtimeStore.load();
    const stale = await this.validation.listStaleValidations();
    const consistencyFindings = inspection.spaceDirExists
      ? await this.specifications.runConsistencyChecks()
      : [];

    return {
      initialized: this.isWorkspaceInitialized(),
      paths: this.paths,
      inspection,
      runtime,
      staleValidationCount: stale.length,
      consistencyFindings,
    };
  }
}
