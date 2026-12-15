import * as path from 'node:path';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ToolResult,
  type ToolCallConfirmationDetails,
  type ToolInvocation,
  type ToolConfirmationOutcome,
  type ExecuteOptions,
} from './tools.js';
import type { Config } from '../config/config.js';
import { ACTIVATE_SKILL_TOOL_NAME } from './tool-names.js';
import { ToolErrorType } from './tool-error.js';
import { getActivateSkillDefinition } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import { getErrorMessage } from '../utils/errors.js';
import { isValidPathString } from '../utils/paths.js';
import {
  buildSkillConfirmationDetails,
  formatActivatedSkillXml,
  loadSkillFolderStructure,
  resolveSkillReference,
} from '../skills/skillPreparation.js';

/**
 * Parameters for the ActivateSkill tool
 */
export interface ActivateSkillToolParams {
  /**
   * The name of the skill to activate
   */
  name: string;
}

class ActivateSkillToolInvocation extends BaseToolInvocation<
  ActivateSkillToolParams,
  ToolResult
> {
  private cachedFolderStructure: string | undefined;

  constructor(
    private config: Config,
    params: ActivateSkillToolParams,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
  ) {
    super(params, messageBus, _toolName, _toolDisplayName);
  }

  getDescription(): string {
    const skillName = this.params.name;
    const resolved = resolveSkillReference(this.config, skillName);
    if (resolved.ok) {
      return `"${resolved.skill.name}": ${resolved.skill.description}`;
    }
    return `"${skillName}" (?) unknown skill`;
  }

  private async getOrFetchFolderStructure(
    skillLocation: string,
  ): Promise<string> {
    if (this.cachedFolderStructure === undefined) {
      const folderRes = await loadSkillFolderStructure(skillLocation);
      this.cachedFolderStructure = folderRes.ok
        ? folderRes.folderStructure
        : folderRes.error;
    }
    return this.cachedFolderStructure;
  }

  protected override async getConfirmationDetails(
    abortSignal: AbortSignal,
  ): Promise<ToolCallConfirmationDetails | false> {
    if (!this.messageBus || abortSignal.aborted) {
      return false;
    }

    const skillName = this.params.name;
    const resolved = resolveSkillReference(this.config, skillName);

    if (!resolved.ok) {
      return false;
    }

    const skill = resolved.skill;

    if (skill.isBuiltin) {
      return false;
    }

    const folderStructure = await this.getOrFetchFolderStructure(
      skill.location,
    );

    if (abortSignal.aborted) {
      return false;
    }

    return buildSkillConfirmationDetails(
      skill,
      folderStructure,
      async (outcome: ToolConfirmationOutcome) => {
        await this.publishPolicyUpdate(outcome);
      },
    );
  }

  private cancelledResult(skillName: string): ToolResult {
    const message = `Activation of skill "${skillName}" was cancelled.`;
    return {
      llmContent: `Error: ${message}`,
      returnDisplay: message,
      error: {
        message,
        type: ToolErrorType.EXECUTION_FAILED,
      },
    };
  }

  async execute({ abortSignal }: ExecuteOptions): Promise<ToolResult> {
    const skillName = this.params.name;

    // Stage A — Resolve and validate without mutating global state.
    if (abortSignal?.aborted) {
      return this.cancelledResult(skillName);
    }

    const resolved = resolveSkillReference(this.config, skillName);
    if (!resolved.ok) {
      return {
        llmContent: `Error: ${resolved.message}`,
        returnDisplay: `Error: ${resolved.message}`,
        error: {
          message: resolved.message,
          type: ToolErrorType.INVALID_TOOL_PARAMS,
        },
      };
    }

    const skill = resolved.skill;
    if (!skill.location || !isValidPathString(skill.location)) {
      const message = `Skill "${skill.name}" has an invalid location.`;
      return {
        llmContent: `Error: ${message}`,
        returnDisplay: `Error: ${message}`,
        error: {
          message,
          type: ToolErrorType.INVALID_TOOL_PARAMS,
        },
      };
    }

    const skillDir = path.dirname(skill.location);

    // Stage B — Prepare resources & model-facing XML without side effects.
    if (abortSignal?.aborted) {
      return this.cancelledResult(skill.name);
    }

    const folderRes = await loadSkillFolderStructure(skill.location);
    if (abortSignal?.aborted) {
      return this.cancelledResult(skill.name);
    }
    if (!folderRes.ok) {
      const message = `Failed to load resources for skill "${skill.name}": ${folderRes.error}`;
      return {
        llmContent: `Error: ${message}`,
        returnDisplay: `Error: ${message}`,
        error: {
          message,
          type: ToolErrorType.READ_CONTENT_FAILURE,
        },
      };
    }

    // Re-validate in case configuration/trust/disablement changed during I/O.
    const revalidated = resolveSkillReference(this.config, skill.name);
    if (!revalidated.ok) {
      return {
        llmContent: `Error: ${revalidated.message}`,
        returnDisplay: `Error: ${revalidated.message}`,
        error: {
          message: revalidated.message,
          type: ToolErrorType.INVALID_TOOL_PARAMS,
        },
      };
    }

    const folderStructure = folderRes.folderStructure;
    this.cachedFolderStructure = folderStructure;
    const llmContent = formatActivatedSkillXml(
      skill.name,
      skill.body,
      folderStructure,
    );
    const returnDisplay = `Skill **${skill.name}** activated. Resources loaded from \`${skillDir}\`:\n\n${folderStructure}`;

    // Stage C — Commit directory permissions & active skill state transactionally.
    const skillManager = this.config.getSkillManager();
    const workspaceContext = this.config.getWorkspaceContext();
    const wasAlreadyActive =
      typeof skillManager.isSkillActive === 'function'
        ? skillManager.isSkillActive(skill.name)
        : false;
    const beforeSet =
      typeof workspaceContext.getDirectories === 'function'
        ? new Set(workspaceContext.getDirectories())
        : undefined;
    const addedDirectories: string[] = [];

    const rollbackCommit = () => {
      if (
        addedDirectories.length > 0 &&
        typeof workspaceContext.getDirectories === 'function' &&
        typeof workspaceContext.setDirectories === 'function'
      ) {
        try {
          const addedSet = new Set(addedDirectories);
          workspaceContext.setDirectories(
            workspaceContext.getDirectories().filter((d) => !addedSet.has(d)),
          );
        } catch {
          // Best-effort surgical rollback of directories added by this activation.
        }
      }
      if (
        !wasAlreadyActive &&
        typeof skillManager.deactivateSkill === 'function'
      ) {
        skillManager.deactivateSkill(skill.name);
      }
    };

    try {
      workspaceContext.addDirectory(skillDir);
      if (beforeSet && typeof workspaceContext.getDirectories === 'function') {
        for (const dir of workspaceContext.getDirectories()) {
          if (!beforeSet.has(dir)) {
            addedDirectories.push(dir);
          }
        }
      }

      if (abortSignal?.aborted) {
        rollbackCommit();
        return this.cancelledResult(skill.name);
      }

      skillManager.activateSkill(skill.name);

      if (abortSignal?.aborted) {
        rollbackCommit();
        return this.cancelledResult(skill.name);
      }
    } catch (err) {
      rollbackCommit();
      const message = `Failed to activate skill "${skill.name}": ${getErrorMessage(err)}`;
      return {
        llmContent: `Error: ${message}`,
        returnDisplay: `Error: ${message}`,
        error: {
          message,
          type: ToolErrorType.EXECUTION_FAILED,
        },
      };
    }

    return {
      llmContent,
      returnDisplay,
    };
  }
}

/**
 * Implementation of the ActivateSkill tool logic
 */
export class ActivateSkillTool extends BaseDeclarativeTool<
  ActivateSkillToolParams,
  ToolResult
> {
  static readonly Name = ACTIVATE_SKILL_TOOL_NAME;

  constructor(
    private config: Config,
    messageBus: MessageBus,
  ) {
    const skills = config.getSkillManager().getSkills();
    const skillNames = skills.map((s) => s.name);
    const definition = getActivateSkillDefinition(skillNames);

    super(
      ActivateSkillTool.Name,
      'Activate Skill',
      definition.base.description!,
      Kind.Other,
      definition.base.parametersJsonSchema,
      messageBus,
      true,
      false,
    );
  }

  protected createInvocation(
    params: ActivateSkillToolParams,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
  ): ToolInvocation<ActivateSkillToolParams, ToolResult> {
    return new ActivateSkillToolInvocation(
      this.config,
      params,
      messageBus,
      _toolName,
      _toolDisplayName ?? 'Activate Skill',
    );
  }

  override getSchema(modelId?: string) {
    const skills = this.config.getSkillManager().getSkills();
    const skillNames = skills.map((s) => s.name);
    return resolveToolDeclaration(
      getActivateSkillDefinition(skillNames),
      modelId,
    );
  }
}
