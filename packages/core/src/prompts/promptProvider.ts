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
import { isToolSupportedByFileSystemBackend } from '../tools/tool-capabilities.js';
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
    promptOptions?: { taskText?: string; taskStateSummary?: string },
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
    const enableGrep =
      enabledToolNames.has(GREP_TOOL_NAME) &&
      isToolSupportedByFileSystemBackend(context.config, GREP_TOOL_NAME);
    const enableGlob =
      enabledToolNames.has(GLOB_TOOL_NAME) &&
      isToolSupportedByFileSystemBackend(context.config, GLOB_TOOL_NAME);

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
      runtimeContext: this.buildRuntimeContext(
        userMemory,
        projectProfile,
        promptOptions?.taskStateSummary,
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
        enableGrep,
        enableGlob,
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
          enableGrep,
          enableGlob,
          approvedPlan: approvedPlanPath
            ? { path: approvedPlanPath }
            : undefined,
          taskTracker: trackerDir,
          topicUpdateNarration: isTopicUpdateNarrationEnabled,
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
        () => ({
          interactive: interactiveMode,
          attribution:
            typeof context.config.getGitAttributionConfig === 'function'
              ? context.config.getGitAttributionConfig()
              : undefined,
        }),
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

    // Memory is rendered exactly once, as typed runtime_context sections
    // built by buildRuntimeContext() above; no second rendering happens here.
    // Sanitize erratic newlines from composition
    let sanitizedPrompt = basePrompt.replace(/\n{3,}/g, '\n\n');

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

    return sanitizedPrompt;
  }

  getCompressionPrompt(context: AgentLoopContext): string {
    return snippets.getCompressionPrompt(context.config.getApprovedPlanPath());
  }

  private buildRuntimeContext(
    userMemory?: string | HierarchicalMemory,
    projectProfile?: ProjectProfile,
    taskStateSummary?: string,
  ): PromptContextSection[] {
    const profileSections = this.buildProjectProfileSection(projectProfile);
    const taskSections: PromptContextSection[] = taskStateSummary?.trim()
      ? [
          {
            id: 'task-execution-state',
            trust: 'task',
            source: 'task-execution-controller',
            scope: 'active-task',
            authoritative: true,
            content: taskStateSummary.trim(),
          },
        ]
      : [];
    const baseSections = [...taskSections, ...profileSections];
    if (!userMemory) return baseSections;
    if (typeof userMemory === 'string') {
      const content = userMemory.trim();
      return content
        ? [
            ...baseSections,
            {
              id: 'workspace-context',
              trust: 'project',
              source: 'workspace-memory',
              scope: 'workspace',
              authoritative: true,
              content,
            },
          ]
        : baseSections;
    }

    const sections: PromptContextSection[] = [...baseSections];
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
