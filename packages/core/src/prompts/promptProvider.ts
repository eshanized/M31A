import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { HierarchicalMemory } from '../config/memory.js';
import { M31A_DIR, makeRelative } from '../utils/paths.js';
import { ApprovalMode } from '../policy/types.js';
import * as snippets from './snippets.js';
import {
  resolvePathFromEnv,
  applySubstitutions,
  isSectionEnabled,
  type ResolvedPath,
} from './utils.js';
import { CodebaseInvestigatorAgent } from '../agents/codebase-investigator.js';
import { isGitRepository } from '../utils/gitUtils.js';
import {
  WRITE_TODOS_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  AGENT_TOOL_NAME,
} from '../tools/tool-names.js';
import { DiscoveredMCPTool } from '../tools/mcp-tool.js';
import {
  getAllM31aMdFilenames,
  getGlobalMemoryFilePath,
  getProjectMemoryIndexFilePath,
} from '../tools/memoryTool.js';
import type { AgentLoopContext } from '../config/agent-loop-context.js';
import { composeCustomPrompt } from './prompt-validation.js';
import type { PromptContextSection } from './prompt-context.js';
import {
  buildWorkspaceToolAvailabilityFromRegistry,
  detectEngineeringWorkspaceState,
  type EngineeringWorkspacePromptOptions,
} from './engineering-workspace.js';
import {
  resolveToolCallingCapabilityForModel,
  type ToolCallingCapability,
} from './clarification.js';
import { renderProjectProfileSummary } from '../project-profile/render.js';
import { selectAdvertisedSkills } from '../project-profile/skillMatcher.js';
import type { ProjectProfile } from '../project-profile/types.js';

/**
 * Orchestrates prompt generation by gathering context and building options.
 */
export class PromptProvider {
  /**
   * Generates the core system prompt.
   */
  getCoreSystemPrompt(
    context: AgentLoopContext,
    userMemory?: string | HierarchicalMemory,
    interactiveOverride?: boolean,
    topicUpdateNarrationOverride?: boolean,
    promptOptions?: { taskText?: string; promptId?: string },
  ): string {
    const systemMdResolution = resolvePathFromEnv(
      process.env['M31A_SYSTEM_MD'],
    );

    const interactiveMode =
      interactiveOverride ?? context.config.isInteractive();
    const approvalMode =
      context.config.getApprovalMode?.() ?? ApprovalMode.DEFAULT;
    const isPlanMode = approvalMode === ApprovalMode.PLAN;
    const isYoloMode = approvalMode === ApprovalMode.YOLO;
    const skills = context.config.getSkillManager().getSkills();
    const projectProfile = context.config.getProjectProfile?.();
    const advertisedSkills = selectAdvertisedSkills(
      skills,
      projectProfile,
      promptOptions?.taskText,
    );
    const toolNames = context.toolRegistry.getAllToolNames();
    const isTopicUpdateNarrationEnabled =
      topicUpdateNarrationOverride ??
      context.config.isTopicUpdateNarrationEnabled();

    const enabledToolNames = new Set(toolNames);

    const approvedPlanPath = context.config.getApprovedPlanPath();

    const contextFilenames = getAllM31aMdFilenames();

    let trackerDir = context.config.isTrackerEnabled()
      ? context.config.storage.getProjectTempTrackerDir()
      : undefined;

    if (trackerDir) {
      // Sanitize path to prevent prompt injection
      trackerDir = trackerDir.replace(/\n/g, ' ').replace(/\]/g, '');
    }

    // --- Context Gathering ---
    let planModeToolsList = '';
    if (isPlanMode) {
      const allTools = context.toolRegistry.getAllTools();
      planModeToolsList = allTools
        .map((t) => {
          if (t instanceof DiscoveredMCPTool) {
            return `  <tool>\`${t.name}\` (${t.serverName})</tool>`;
          }
          return `  <tool>\`${t.name}\`</tool>`;
        })
        .join('\n');
    }

    const hasHierarchicalMemory =
      typeof userMemory === 'object' &&
      userMemory !== null &&
      (!!userMemory.global?.trim() ||
        !!userMemory.project?.trim() ||
        !!userMemory.userProjectMemory?.trim());

    const agentRegistry = context.config.getAgentRegistry();
    const workspaceState = detectEngineeringWorkspaceState(context.config);
    const baseWorkspaceTools = buildWorkspaceToolAvailabilityFromRegistry(
      (name) => enabledToolNames.has(name),
      { isPlanMode },
    );
    const engineeringWorkspace: EngineeringWorkspacePromptOptions = {
      workspaceInitialized: workspaceState.initialized,
      role: 'primary',
      isPlanMode,
      approvedPlanPath,
      trackerEnabled: Boolean(trackerDir),
      writeTodosEnabled: enabledToolNames.has(WRITE_TODOS_TOOL_NAME),
      tools: {
        ...baseWorkspaceTools,
        hasEngineeringResearcher:
          baseWorkspaceTools.invokeAgent &&
          agentRegistry.getDefinition('engineering_researcher') !== undefined,
        hasEngineeringPlanReviewer:
          baseWorkspaceTools.invokeAgent &&
          agentRegistry.getDefinition('engineering_plan_reviewer') !==
            undefined,
        hasEngineeringVerifier:
          baseWorkspaceTools.invokeAgent &&
          !isPlanMode &&
          agentRegistry.getDefinition('engineering_verifier') !== undefined,
      },
    };

    const generatorConfig =
      typeof context.config.getContentGeneratorConfig === 'function'
        ? context.config.getContentGeneratorConfig()
        : undefined;
    const activeModelForClarification =
      typeof context.config.getActiveModel === 'function'
        ? context.config.getActiveModel()
        : undefined;
    const toolCallingCapability: ToolCallingCapability =
      typeof context.config.resolveModelToolCallingCapability === 'function'
        ? context.config.resolveModelToolCallingCapability(
            activeModelForClarification,
          )
        : resolveToolCallingCapabilityForModel({
            effectiveModel: activeModelForClarification,
            configuredModel: generatorConfig?.model,
            configuredCapabilities: generatorConfig?.modelCapabilities,
          });

    const options: snippets.SystemPromptOptions = {
      clarification: {
        toolCallingCapability,
        askUserAvailable: toolCallingCapability !== 'unsupported',
      },
      runtimeContext: this.buildRuntimeContext(userMemory, projectProfile),
      engineeringWorkspace: this.withSection(
        'engineeringWorkspace',
        () => engineeringWorkspace,
      ),
      preamble: this.withSection('preamble', () => ({
        interactive: interactiveMode,
        approvalMode,
      })),
      coreMandates: this.withSection('coreMandates', () => ({
        interactive: interactiveMode,
        hasSkills: advertisedSkills.length > 0,
        hasHierarchicalMemory,
        contextFilenames,
        topicUpdateNarration: isTopicUpdateNarrationEnabled,
      })),
      subAgents: this.withSection(
        'agentContexts',
        () =>
          context.config
            .getAgentRegistry()
            .getAllDefinitions()
            .map((d) => ({
              name: d.name,
              description: d.description,
            })),
        enabledToolNames.has(AGENT_TOOL_NAME),
      ),
      agentSkills: this.withSection(
        'agentSkills',
        () =>
          advertisedSkills.map((s) => ({
            name: s.name,
            description: s.description,
            location: s.location,
          })),
        advertisedSkills.length > 0,
      ),
      taskTracker: trackerDir,
      hookContext: isSectionEnabled('hookContext') || undefined,
      primaryWorkflows: this.withSection(
        'primaryWorkflows',
        () => ({
          interactive: interactiveMode,
          enableCodebaseInvestigator:
            agentRegistry.getDefinition(CodebaseInvestigatorAgent.name) !==
            undefined,
          enableWriteTodosTool: enabledToolNames.has(WRITE_TODOS_TOOL_NAME),
          enableEnterPlanModeTool: enabledToolNames.has(
            ENTER_PLAN_MODE_TOOL_NAME,
          ),
          enableGrep: enabledToolNames.has(GREP_TOOL_NAME),
          enableGlob: enabledToolNames.has(GLOB_TOOL_NAME),
          approvedPlan: approvedPlanPath
            ? { path: approvedPlanPath }
            : undefined,
          taskTracker: trackerDir,
          topicUpdateNarration: isTopicUpdateNarrationEnabled,
          engineeringWorkspace,
        }),
        !isPlanMode,
      ),
      planningWorkflow: this.withSection(
        'planningWorkflow',
        () => ({
          interactive: interactiveMode,
          planModeToolsList,
          plansDir: makeRelative(
            context.config.storage.getPlansDir(),
            context.config.getProjectRoot(),
          ).replaceAll('\\', '/'),
          approvedPlanPath: (() => {
            const approvedPath = context.config.getApprovedPlanPath();
            return approvedPath
              ? makeRelative(
                  approvedPath,
                  context.config.getProjectRoot(),
                ).replaceAll('\\', '/')
              : undefined;
          })(),
          engineeringWorkspace,
        }),
        isPlanMode,
      ),
      operationalGuidelines: this.withSection('operationalGuidelines', () => ({
        interactive: interactiveMode,
        enableShellEfficiency: context.config.getEnableShellOutputEfficiency(),
        interactiveShellEnabled: context.config.isInteractiveShellEnabled(),
        topicUpdateNarration: isTopicUpdateNarrationEnabled,
        enableWebFetch: enabledToolNames.has(WEB_FETCH_TOOL_NAME),
        userProjectMemoryPath: normalizePromptPath(
          typeof context.config.storage.getProjectMemoryDir === 'function'
            ? getProjectMemoryIndexFilePath(context.config.storage)
            : '',
        ),
        globalMemoryPath: normalizePromptPath(getGlobalMemoryFilePath()),
      })),
      sandbox: this.withSection('sandbox', () => ({
        mode: getSandboxMode(),
        toolSandboxingEnabled:
          typeof context.config.getSandboxEnabled === 'function'
            ? context.config.getSandboxEnabled()
            : false,
      })),
      interactiveYoloMode: this.withSection(
        'interactiveYoloMode',
        () => true,
        isYoloMode && interactiveMode,
      ),
      gitRepo: this.withSection(
        'git',
        () => ({ interactive: interactiveMode }),
        isGitRepository(process.cwd()) ? true : false,
      ),
    };

    let basePrompt: string;

    // --- Template File Override ---
    if (systemMdResolution.value && !systemMdResolution.isDisabled) {
      let systemMdPath = path.resolve(path.join(M31A_DIR, 'system.md'));
      if (!systemMdResolution.isSwitch) {
        systemMdPath = systemMdResolution.value;
      }
      if (!fs.existsSync(systemMdPath)) {
        throw new Error(`missing system prompt file '${systemMdPath}'`);
      }
      let customPrompt = fs.readFileSync(systemMdPath, 'utf8');
      const skillsPrompt = snippets.renderAgentSkills(
        advertisedSkills.map((s) => ({
          name: s.name,
          description: s.description,
          location: s.location,
        })),
      );
      customPrompt = applySubstitutions(
        customPrompt,
        context.config,
        skillsPrompt,
      );
      basePrompt = composeCustomPrompt(
        snippets.getCoreSystemPrompt(options),
        customPrompt,
      );
    } else {
      basePrompt = snippets.getCoreSystemPrompt(options);
    }

    // --- Finalization (Shell) ---
    const finalPrompt = snippets.renderFinalShell(
      basePrompt,
      userMemory,
      contextFilenames,
    );

    // Sanitize erratic newlines from composition
    let sanitizedPrompt = finalPrompt.replace(/\n{3,}/g, '\n\n');

    // Context Reinjection (Active Topic)
    if (isTopicUpdateNarrationEnabled) {
      const activeTopic = context.config.topicState.getTopic();
      if (activeTopic) {
        const sanitizedTopic = activeTopic
          .replace(/\n/g, ' ')
          .replace(/\]/g, '');
        sanitizedPrompt += `\n\n[Active Topic: ${sanitizedTopic}]`;
      }
    }

    // Write back to file if requested
    this.maybeWriteSystemMd(
      sanitizedPrompt,
      systemMdResolution,
      path.resolve(path.join(M31A_DIR, 'system.md')),
    );

    // Record only skills actually present in the prompt sent to the primary
    // agent. This is availability, not activation or proof of use.
    if (
      promptOptions?.promptId &&
      sanitizedPrompt.includes('# Available Agent Skills')
    ) {
      const recordingService = context.config
        .getM31aClient?.()
        ?.getChatRecordingService?.();
      for (const skill of advertisedSkills) {
        recordingService?.recordSkillActivity({
          skillName: skill.name,
          source: 'agent-activation',
          status: 'available',
          promptId: promptOptions.promptId,
          agentId: 'main',
        });
      }
    }

    return sanitizedPrompt;
  }

  getCompressionPrompt(context: AgentLoopContext): string {
    return snippets.getCompressionPrompt(context.config.getApprovedPlanPath());
  }

  private buildRuntimeContext(
    userMemory?: string | HierarchicalMemory,
    projectProfile?: ProjectProfile,
  ): PromptContextSection[] {
    const profileSections = this.buildProjectProfileSection(projectProfile);
    if (!userMemory) return profileSections;
    if (typeof userMemory === 'string') {
      const content = userMemory.trim();
      return content
        ? [
            ...profileSections,
            {
              id: 'workspace-context',
              trust: 'project',
              source: 'workspace-memory',
              scope: 'workspace',
              authoritative: true,
              content,
            },
          ]
        : profileSections;
    }

    const sections: PromptContextSection[] = [...profileSections];
    const add = (
      id: string,
      trust: PromptContextSection['trust'],
      source: string,
      scope: string,
      authoritative: boolean,
      content?: string,
    ) => {
      if (content?.trim()) {
        sections.push({
          id,
          trust,
          source,
          scope,
          authoritative,
          content: content.trim(),
        });
      }
    };
    add(
      'subdirectory-context',
      'project',
      'subdirectory-memory',
      'matching-subdirectories',
      true,
      userMemory.project,
    );
    add(
      'private-project-memory',
      'project',
      'private-project-memory',
      'workspace',
      false,
      userMemory.userProjectMemory,
    );
    add(
      'global-personal-memory',
      'global',
      'global-personal-memory',
      'global',
      false,
      userMemory.global,
    );
    return sections;
  }

  private buildProjectProfileSection(
    profile?: ProjectProfile,
  ): PromptContextSection[] {
    if (!profile) return [];
    const content = renderProjectProfileSummary(profile);
    if (!content) return [];
    return [
      {
        id: 'project-profile',
        trust: 'project',
        source: 'project-profile-service',
        scope: 'workspace',
        authoritative: false,
        content,
      },
    ];
  }

  private withSection<T>(
    key: string,
    factory: () => T,
    guard: boolean = true,
  ): T | undefined {
    return guard && isSectionEnabled(key) ? factory() : undefined;
  }

  private maybeWriteSystemMd(
    basePrompt: string,
    resolution: ResolvedPath,
    defaultPath: string,
  ): void {
    const writeSystemMdResolution = resolvePathFromEnv(
      process.env['M31A_WRITE_SYSTEM_MD'],
    );
    if (writeSystemMdResolution.value && !writeSystemMdResolution.isDisabled) {
      const writePath = writeSystemMdResolution.isSwitch
        ? defaultPath
        : writeSystemMdResolution.value;
      fs.mkdirSync(path.dirname(writePath), { recursive: true });
      fs.writeFileSync(writePath, basePrompt);
    }
  }
}

function normalizePromptPath(filePath: string): string {
  return filePath.replaceAll('\\', '/');
}

// --- Internal Context Helpers ---

function getSandboxMode(): snippets.SandboxMode {
  if (process.env['SANDBOX'] === 'sandbox-exec') return 'macos-seatbelt';
  if (process.env['SANDBOX']) return 'generic';
  return 'outside';
}
