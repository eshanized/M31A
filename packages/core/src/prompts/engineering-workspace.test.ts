/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PromptProvider } from './promptProvider.js';
import {
  detectEngineeringWorkspaceState,
  renderEngineeringWorkspaceProtocol,
  renderSharedEngineeringWorkspaceContract,
} from './engineering-workspace.js';
import { ApprovalMode } from '../policy/types.js';
import { DEFAULT_M31A_MODEL } from '../config/models.js';
import { TopicState } from '../config/topicState.js';
import type { Config } from '../config/config.js';
import {
  AGENT_TOOL_NAME,
  GIT_DIFF_TOOL_NAME,
  GIT_STATUS_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  IMPACT_ANALYSIS_TOOL_NAME,
  LS_TOOL_NAME,
  LSP_TOOL_NAME,
  READ_FILE_TOOL_NAME,
  SPACE_MANAGE_TOOL_NAME,
  SPACE_QUERY_TOOL_NAME,
  SPACE_VALIDATE_TOOL_NAME,
  WRITE_TODOS_TOOL_NAME,
} from '../tools/tool-names.js';
import {
  EngineeringPlanReviewerAgent,
  EngineeringResearcherAgent,
  EngineeringVerifierAgent,
} from '../agents/engineering-agents.js';
import { CodebaseInvestigatorAgent } from '../agents/codebase-investigator.js';
import { GeneralistAgent } from '../agents/generalist-agent.js';

function createTestConfig(
  projectRoot: string,
  options: {
    tools?: string[];
    approvalMode?: ApprovalMode;
    trackerEnabled?: boolean;
    interactive?: boolean;
    agents?: Array<{ name: string; description: string }>;
    approvedPlanPath?: string;
  } = {},
): Config {
  const spaceDir = path.join(projectRoot, '.m31a', '.space');
  const plansDir = path.join(projectRoot, '.m31a', 'tmp', 'plans');
  const trackerDir = path.join(projectRoot, '.m31a', 'tmp', 'tracker');
  const memoryDir = path.join(projectRoot, '.m31a', 'tmp', 'memory');
  const toolNames = options.tools ?? [
    READ_FILE_TOOL_NAME,
    GREP_TOOL_NAME,
    GLOB_TOOL_NAME,
    SPACE_QUERY_TOOL_NAME,
    SPACE_MANAGE_TOOL_NAME,
    SPACE_VALIDATE_TOOL_NAME,
    IMPACT_ANALYSIS_TOOL_NAME,
    AGENT_TOOL_NAME,
  ];
  const agentDefs = options.agents ?? [
    { name: 'engineering_researcher', description: 'Researcher' },
    { name: 'engineering_plan_reviewer', description: 'Plan Reviewer' },
    { name: 'engineering_verifier', description: 'Verifier' },
    { name: 'codebase_investigator', description: 'Investigator' },
  ];

  const toolRegistry = {
    getAllToolNames: () => toolNames,
    getAllTools: () => toolNames.map((name) => ({ name })),
  };

  const getEngineeringService = vi.fn(() => {
    throw new Error(
      'Prompt generation must not instantiate EngineeringLifecycleService',
    );
  });

  const configObj = {
    get config() {
      return this;
    },
    get toolRegistry() {
      return toolRegistry;
    },
    getToolRegistry: () => toolRegistry,
    getProjectRoot: () => projectRoot,
    topicState: new TopicState(),
    getEnableShellOutputEfficiency: () => true,
    getSandboxEnabled: () => false,
    storage: {
      getProjectTempDir: () => path.join(projectRoot, '.m31a', 'tmp'),
      getPlansDir: () => plansDir,
      getProjectMemoryDir: () => memoryDir,
      getProjectTempTrackerDir: () => trackerDir,
      getEngineeringSpaceDir: () => spaceDir,
    },
    isInteractive: () => options.interactive ?? true,
    isInteractiveShellEnabled: () => true,
    isTopicUpdateNarrationEnabled: () => false,
    getSkillManager: () => ({ getSkills: () => [] }),
    getActiveModel: () => DEFAULT_M31A_MODEL,
    getAgentRegistry: () => ({
      getAllDefinitions: () => agentDefs,
      getDefinition: (name: string) => agentDefs.find((a) => a.name === name),
    }),
    getApprovedPlanPath: () => options.approvedPlanPath,
    getApprovalMode: () => options.approvalMode ?? ApprovalMode.DEFAULT,
    isTrackerEnabled: () => options.trackerEnabled ?? false,
    getEngineeringService,
  };

  return configObj as unknown as Config;
}

describe('Engineering Workspace Prompt Integration', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31a-ew-prompt-'));
    vi.stubEnv('M31A_SYSTEM_MD', '');
    vi.stubEnv('M31A_WRITE_SYSTEM_MD', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('detects workspace initialization via lightweight checks without instantiating services', () => {
    const config = createTestConfig(tempDir);
    expect(detectEngineeringWorkspaceState(config)).toEqual({
      initialized: false,
    });

    const spaceDir = path.join(tempDir, '.m31a', '.space');
    fs.mkdirSync(spaceDir, { recursive: true });
    // Directory alone without INDEX.md is not considered initialized
    expect(detectEngineeringWorkspaceState(config)).toEqual({
      initialized: false,
    });

    fs.writeFileSync(path.join(spaceDir, 'INDEX.md'), '# Index\n', 'utf8');
    expect(detectEngineeringWorkspaceState(config)).toEqual({
      initialized: true,
    });
    expect(
      (config as unknown as { getEngineeringService: ReturnType<typeof vi.fn> })
        .getEngineeringService,
    ).not.toHaveBeenCalled();
  });

  it('keeps uninitialized workspaces from auto-initializing and preserves lightweight task tracking', () => {
    const config = createTestConfig(tempDir, {
      trackerEnabled: true,
      tools: [
        READ_FILE_TOOL_NAME,
        WRITE_TODOS_TOOL_NAME,
        SPACE_QUERY_TOOL_NAME,
        SPACE_MANAGE_TOOL_NAME,
      ],
    });
    const prompt = new PromptProvider().getCoreSystemPrompt(config);

    expect(prompt).toContain('# Engineering Workspace Protocol');
    expect(prompt).toContain(
      'Engineering Workspace (`.m31a/.space/`): not initialized',
    );
    expect(prompt).toContain('Never initialize `.m31a/.space/` automatically');
    expect(prompt).not.toContain('## Engineering Lifecycle Protocol');
    expect(prompt).toContain('# TASK MANAGEMENT PROTOCOL');
    expect(prompt).toContain('`tracker_create_task`');
    expect(prompt).toContain('`write_todos`');
    expect(fs.existsSync(path.join(tempDir, '.m31a', '.space'))).toBe(false);
  });

  it('instructs progressive consultation, task-aware scaling, provenance, ADR governance, and 8-stage lifecycle when initialized', () => {
    const spaceDir = path.join(tempDir, '.m31a', '.space');
    fs.mkdirSync(spaceDir, { recursive: true });
    fs.writeFileSync(path.join(spaceDir, 'INDEX.md'), '# Index\n', 'utf8');

    const config = createTestConfig(tempDir);
    const prompt = new PromptProvider().getCoreSystemPrompt(config);

    expect(prompt).toContain(
      'Engineering Workspace (`.m31a/.space/`): initialized',
    );
    expect(prompt).toContain('## Task-Aware Consultation Policy');
    expect(prompt).toContain(
      '**General question:** No unnecessary Workspace operations.',
    );
    expect(prompt).toContain(
      '**Small localized implementation/fix:** Check relevant constraints if initialized; avoid creating unnecessary Work Packages or canonical tasks.',
    );
    expect(prompt).toContain(
      '**Architectural modification:** Perform explicit specification (PRD/TRD/Architecture) and ADR consultation before changing implementation.',
    );
    expect(prompt).toContain(
      '**Multi-file or multi-stage implementation:** Consult PRD/TRD requirements, ADRs, and existing Work Packages/tasks; reuse existing Work Packages/tasks rather than duplicating.',
    );

    // Provenance & ADR rules
    expect(prompt).toContain('`user_confirmed`');
    expect(prompt).toContain('`repository_observed`');
    expect(prompt).toContain('`externally_sourced`');
    expect(prompt).toContain('`agent_proposed`');
    expect(prompt).toContain('`assumed`');
    expect(prompt).toContain('`unverified`');
    expect(prompt).toContain('`unresolved`');
    expect(prompt).toContain(
      '`agent_proposed` requirement is NOT an approved requirement',
    );
    expect(prompt).toContain('Superseded ADRs are historical context only');
    expect(prompt).toContain('Never silently rewrite approved specifications');
    expect(prompt).toContain('Document presence does not imply approval');

    // 8-stage lifecycle + verification & acceptance boundaries
    expect(prompt).toContain(
      '**Understand -> Consult -> Assess -> Plan -> Execute -> Validate -> Independently Verify -> Accept**',
    );
    expect(prompt).toContain('`engineering_verifier`');
    expect(prompt).toContain('`space_validate`');
    expect(prompt).toContain('Reject stale validation evidence');
    expect(prompt).toContain(
      'Never report unexecuted, skipped, unavailable, or inconclusive checks as passed',
    );
    expect(prompt).toContain('Never invent a human reviewer');
    expect(prompt).toContain(
      'instead of treating a string-based `reviewer` field as proof of approval',
    );
  });

  it('reconciles task-management precedence when Workspace is initialized with tracker and write_todos enabled', () => {
    const spaceDir = path.join(tempDir, '.m31a', '.space');
    fs.mkdirSync(spaceDir, { recursive: true });
    fs.writeFileSync(path.join(spaceDir, 'INDEX.md'), '# Index\n', 'utf8');

    const config = createTestConfig(tempDir, {
      trackerEnabled: true,
      tools: [
        READ_FILE_TOOL_NAME,
        WRITE_TODOS_TOOL_NAME,
        SPACE_QUERY_TOOL_NAME,
        SPACE_MANAGE_TOOL_NAME,
        SPACE_VALIDATE_TOOL_NAME,
      ],
    });
    const prompt = new PromptProvider().getCoreSystemPrompt(config);

    expect(prompt).toContain('CANONICAL TASK PRECEDENCE');
    expect(prompt).toContain(
      'do not create duplicate tasks in the legacy tracker or `write_todos`',
    );
    expect(prompt).toContain(
      'do not duplicate tasks in `write_todos` or the legacy tracker',
    );
    expect(prompt).toContain('`sync_tracker`');
    expect(prompt).not.toContain(
      'you MUST use the `tracker_create_task` tool to decompose it into discrete tasks',
    );
  });

  it('respects Plan Mode boundaries and omits mutating space_manage / space_validate instructions', () => {
    const spaceDir = path.join(tempDir, '.m31a', '.space');
    fs.mkdirSync(spaceDir, { recursive: true });
    fs.writeFileSync(path.join(spaceDir, 'INDEX.md'), '# Index\n', 'utf8');

    const config = createTestConfig(tempDir, {
      approvalMode: ApprovalMode.PLAN,
      tools: [
        READ_FILE_TOOL_NAME,
        SPACE_QUERY_TOOL_NAME,
        SPACE_MANAGE_TOOL_NAME,
        SPACE_VALIDATE_TOOL_NAME,
        IMPACT_ANALYSIS_TOOL_NAME,
        AGENT_TOOL_NAME,
      ],
    });
    const prompt = new PromptProvider().getCoreSystemPrompt(config);

    expect(prompt).toContain('# Active Approval Mode: Plan');
    expect(prompt).toContain('Plan Mode boundary');
    expect(prompt).toContain('`space_query`');
    expect(prompt).toContain('`impact_analysis`');
    expect(prompt).toContain('exit_plan_mode');
    expect(prompt).toContain('Engineering Workspace Traceability');
    // Plan Mode must not instruct calling mutating space_manage or space_validate
    expect(prompt).not.toContain('call `space_manage`');
    expect(prompt).not.toContain('via `space_manage`');
    expect(prompt).not.toContain('via `space_validate`');
  });

  it('omits disabled Workspace and Impact tools accurately from primary prompt', () => {
    const spaceDir = path.join(tempDir, '.m31a', '.space');
    fs.mkdirSync(spaceDir, { recursive: true });
    fs.writeFileSync(path.join(spaceDir, 'INDEX.md'), '# Index\n', 'utf8');

    const config = createTestConfig(tempDir, {
      tools: [READ_FILE_TOOL_NAME, GREP_TOOL_NAME],
    });
    const prompt = new PromptProvider().getCoreSystemPrompt(config);

    expect(prompt).toContain('none registered in this context');
    expect(prompt).toContain('.m31a/.space/INDEX.md');
    expect(prompt).not.toContain('`space_query`');
    expect(prompt).not.toContain('`space_manage`');
    expect(prompt).not.toContain('`space_validate`');
    expect(prompt).not.toContain('`impact_analysis`');
  });

  it('preserves mandatory Engineering Workspace protocol when M31A_SYSTEM_MD custom prompt is loaded', () => {
    const spaceDir = path.join(tempDir, '.m31a', '.space');
    fs.mkdirSync(spaceDir, { recursive: true });
    fs.writeFileSync(path.join(spaceDir, 'INDEX.md'), '# Index\n', 'utf8');

    const customPath = path.join(tempDir, 'custom-system.md');
    fs.writeFileSync(
      customPath,
      'Custom operator guidance for this project.',
      'utf8',
    );
    vi.stubEnv('M31A_SYSTEM_MD', customPath);

    const config = createTestConfig(tempDir);
    const prompt = new PromptProvider().getCoreSystemPrompt(config);

    expect(prompt).toContain('# Engineering Workspace Protocol');
    expect(prompt).toContain('# Operator Prompt Extension');
    expect(prompt.indexOf('# Engineering Workspace Protocol')).toBeLessThan(
      prompt.indexOf('# Operator Prompt Extension'),
    );
  });

  it('builds GeneralistAgent with full-primary Engineering Workspace integration respecting registered tools', () => {
    const spaceDir = path.join(tempDir, '.m31a', '.space');
    fs.mkdirSync(spaceDir, { recursive: true });
    fs.writeFileSync(path.join(spaceDir, 'INDEX.md'), '# Index\n', 'utf8');

    const config = createTestConfig(tempDir, {
      tools: [READ_FILE_TOOL_NAME, SPACE_QUERY_TOOL_NAME],
    });
    const generalist = GeneralistAgent(config);
    expect(generalist.promptInheritance).toBe('full-primary');
    expect(generalist.promptConfig.systemPrompt).toContain(
      '# Engineering Workspace Protocol',
    );
    expect(generalist.promptConfig.systemPrompt).toContain('`space_query`');
    expect(generalist.promptConfig.systemPrompt).not.toContain(
      '`space_manage`',
    );
    expect(generalist.promptConfig.systemPrompt).not.toContain(
      '`space_validate`',
    );
  });

  it('equips engineering specialists with role-appropriate Workspace contracts and respects disabled tools', () => {
    const config = createTestConfig(tempDir, {
      tools: [
        LS_TOOL_NAME,
        READ_FILE_TOOL_NAME,
        GLOB_TOOL_NAME,
        GREP_TOOL_NAME,
        GIT_STATUS_TOOL_NAME,
        GIT_DIFF_TOOL_NAME,
        IMPACT_ANALYSIS_TOOL_NAME,
        LSP_TOOL_NAME,
        SPACE_QUERY_TOOL_NAME,
        SPACE_VALIDATE_TOOL_NAME,
      ],
    });

    const researcher = EngineeringResearcherAgent(config);
    expect(researcher.promptConfig.systemPrompt).toContain(
      '# Specialist Contract: Engineering Researcher',
    );
    expect(researcher.promptConfig.systemPrompt).toContain(
      'Allowed mutations: none',
    );
    expect(researcher.promptConfig.systemPrompt).toContain('`space_query`');
    expect(researcher.promptConfig.systemPrompt).toContain('`impact_analysis`');
    expect(researcher.promptConfig.systemPrompt).toContain(
      '`repository_observed`',
    );
    expect(researcher.promptConfig.systemPrompt).toContain('`superseded` ADRs');
    expect(researcher.promptConfig.systemPrompt).not.toContain(
      '`space_manage`',
    );
    expect(researcher.promptConfig.systemPrompt).not.toContain(
      '`space_validate`',
    );

    const reviewer = EngineeringPlanReviewerAgent(config);
    expect(reviewer.promptConfig.systemPrompt).toContain(
      '# Specialist Contract: Engineering Plan Reviewer',
    );
    expect(reviewer.promptConfig.systemPrompt).toContain('`space_query`');
    expect(reviewer.promptConfig.systemPrompt).toContain(
      'requirement traceability',
    );
    expect(reviewer.promptConfig.systemPrompt).toContain('`ownedPaths`');
    expect(reviewer.promptConfig.systemPrompt).not.toContain('`space_manage`');

    const verifier = EngineeringVerifierAgent(config);
    expect(verifier.promptConfig.systemPrompt).toContain(
      '# Specialist Contract: Engineering Verifier',
    );
    expect(verifier.promptConfig.systemPrompt).toContain('`git_diff`');
    expect(verifier.promptConfig.systemPrompt).toContain('`space_validate`');
    expect(verifier.promptConfig.systemPrompt).toContain('freshness');
    expect(verifier.promptConfig.systemPrompt).toContain('`inconclusive`');
    expect(verifier.promptConfig.systemPrompt).toContain(
      'having a different agent name or `verifier_id`',
    );
    expect(verifier.promptConfig.systemPrompt).not.toContain('`space_manage`');

    // When space_validate and space_query are disabled in toolRegistry
    const restrictedConfig = createTestConfig(tempDir, {
      tools: [READ_FILE_TOOL_NAME, GREP_TOOL_NAME],
    });
    const restrictedResearcher = EngineeringResearcherAgent(restrictedConfig);
    expect(restrictedResearcher.promptConfig.systemPrompt).not.toContain(
      '`space_query`',
    );
    expect(restrictedResearcher.promptConfig.systemPrompt).not.toContain(
      '`impact_analysis`',
    );

    const restrictedVerifier = EngineeringVerifierAgent(restrictedConfig);
    expect(restrictedVerifier.promptConfig.systemPrompt).not.toContain(
      '`space_validate`',
    );
    expect(restrictedVerifier.promptConfig.query).not.toContain(
      'space_validate',
    );
  });

  it('never emits impossible Workspace tool instructions for subagents without Workspace tools', () => {
    const sharedContractNoWorkspaceTools =
      renderSharedEngineeringWorkspaceContract({
        workspaceInitialized: true,
        role: 'specialist',
        tools: {
          spaceQuery: false,
          spaceManage: false,
          spaceValidate: false,
          impactAnalysis: false,
          readFile: true,
        },
      });

    expect(sharedContractNoWorkspaceTools).toContain(
      '# Shared Engineering Workspace Contract',
    );
    expect(sharedContractNoWorkspaceTools).toContain(
      'none registered in this context',
    );
    expect(sharedContractNoWorkspaceTools).toContain('`read_file`');
    expect(sharedContractNoWorkspaceTools).not.toContain('space_query');
    expect(sharedContractNoWorkspaceTools).not.toContain('space_manage');
    expect(sharedContractNoWorkspaceTools).not.toContain('space_validate');
    expect(sharedContractNoWorkspaceTools).not.toContain('impact_analysis');

    const investigator = CodebaseInvestigatorAgent(createTestConfig(tempDir));
    expect(investigator.toolConfig?.tools).not.toContain(SPACE_QUERY_TOOL_NAME);
    expect(investigator.promptConfig.systemPrompt).not.toContain('space_query');

    // Also verify primary renderer defaults safely when called without options
    const defaultPrimary = renderEngineeringWorkspaceProtocol();
    expect(defaultPrimary).toContain('# Engineering Workspace Protocol');
    expect(defaultPrimary).not.toContain('space_query');
    expect(defaultPrimary).not.toContain('space_manage');
    expect(defaultPrimary).not.toContain('space_validate');
  });
});
