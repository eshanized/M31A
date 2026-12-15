import * as path from 'node:path';
import type { Part } from '@m31a/genai';
import type { Config } from '../config/config.js';
import type { SkillDefinition } from './skillLoader.js';
import { getFolderStructure } from '../utils/getFolderStructure.js';
import { isSubpath } from '../utils/paths.js';
import { getErrorMessage } from '../utils/errors.js';
import { ACTIVATE_SKILL_TOOL_NAME } from '../tools/tool-names.js';
import {
  ToolConfirmationOutcome,
  type ToolCallConfirmationDetails,
} from '../tools/tools.js';
import { PolicyDecision } from '../policy/types.js';
import { updatePolicy } from '../scheduler/policy.js';
import type { SerializableConfirmationDetails } from '../confirmation-bus/types.js';

export type SkillResolutionFailureReason =
  | 'skills_support_disabled'
  | 'admin_disabled'
  | 'disabled'
  | 'untrusted_workspace'
  | 'not_found';

export type ResolveSkillResult =
  | {
      ok: true;
      skill: SkillDefinition;
    }
  | {
      ok: false;
      reason: SkillResolutionFailureReason;
      skill?: SkillDefinition;
      message: string;
    };

export interface SkillConfirmationItem {
  skill: SkillDefinition;
  folderStructure: string;
  confirmationDetails: ToolCallConfirmationDetails;
}

export interface SkillConfirmationDecision {
  skillName: string;
  outcome: ToolConfirmationOutcome;
  cancelReason?: string;
}

export type ConfirmSkillActivationsFn = (
  items: readonly SkillConfirmationItem[],
  signal: AbortSignal,
) => Promise<
  | {
      approved: true;
      decisions: readonly SkillConfirmationDecision[];
    }
  | {
      approved: false;
      cancelled: boolean;
      cancelReason?: string;
      error?: string;
    }
>;

export interface PreparedSkillAttachment {
  skill: SkillDefinition;
  folderStructure: string;
  formattedXml: string;
}

export interface PrepareSkillAttachmentsOptions {
  signal?: AbortSignal;
  confirmSkillActivations?: ConfirmSkillActivationsFn;
  updatePolicyOnApproval?: boolean;
}

export interface PrepareSkillAttachmentsResult {
  ok: boolean;
  skills: PreparedSkillAttachment[];
  formattedParts: Part[];
  error?: string;
  cancelled?: boolean;
  failedSkillName?: string;
}

/**
 * Checks whether a skill's location belongs to workspace-level skill directories.
 * Built-in skills are never treated as workspace skills.
 */
export function isWorkspaceSkillLocation(
  config: Config,
  skill: Pick<SkillDefinition, 'location' | 'isBuiltin'>,
): boolean {
  if (skill.isBuiltin) {
    return false;
  }

  const projectDirs = [
    config.storage?.getProjectSkillsDir?.(),
    config.storage?.getProjectAgentSkillsDir?.(),
  ].filter((dir): dir is string => typeof dir === 'string' && dir.length > 0);

  if (projectDirs.length === 0 || !skill.location) {
    return false;
  }

  return projectDirs.some((dir) => isSubpath(dir, skill.location));
}

function isFolderTrustedForSkills(config: Config): boolean {
  return typeof config.isTrustedFolder === 'function'
    ? config.isTrustedFolder()
    : true;
}

function isSkillsSupportEnabledForConfig(config: Config): boolean {
  return typeof config.isSkillsSupportEnabled === 'function'
    ? config.isSkillsSupportEnabled()
    : true;
}

function isAdminSkillsEnabledForConfig(config: Config): boolean {
  const skillManager = config.getSkillManager?.();
  if (!skillManager) {
    return false;
  }
  return typeof skillManager.isAdminEnabled === 'function'
    ? skillManager.isAdminEnabled()
    : true;
}

/**
 * Returns all currently enabled, trusted, and available skills.
 */
export function getAvailableSkills(config: Config): SkillDefinition[] {
  if (!isSkillsSupportEnabledForConfig(config)) {
    return [];
  }
  if (!isAdminSkillsEnabledForConfig(config)) {
    return [];
  }

  const skillManager = config.getSkillManager?.();
  if (!skillManager) {
    return [];
  }

  const isTrusted = isFolderTrustedForSkills(config);
  return skillManager
    .getSkills()
    .filter((skill) => isTrusted || !isWorkspaceSkillLocation(config, skill));
}

/**
 * Resolves a single skill reference against SkillManager, settings, admin policy,
 * and workspace trust without mutating any state.
 */
export function resolveSkillReference(
  config: Config,
  name: string,
): ResolveSkillResult {
  const skillManager = config.getSkillManager?.();
  const discoveredSkill = skillManager?.getSkill?.(name) ?? null;

  if (!isSkillsSupportEnabledForConfig(config)) {
    return {
      ok: false,
      reason: 'skills_support_disabled',
      ...(discoveredSkill ? { skill: discoveredSkill } : {}),
      message: 'Agent skills support is disabled in configuration.',
    };
  }

  if (!skillManager) {
    return {
      ok: false,
      reason: 'not_found',
      message: `Skill "${name}" not found.`,
    };
  }

  if (!isAdminSkillsEnabledForConfig(config)) {
    return {
      ok: false,
      reason: 'admin_disabled',
      ...(discoveredSkill ? { skill: discoveredSkill } : {}),
      message: 'Agent skills are disabled by administrator settings.',
    };
  }

  if (!discoveredSkill) {
    const availableSkills = getAvailableSkills(config)
      .map((s) => s.name)
      .join(', ');
    return {
      ok: false,
      reason: 'not_found',
      message: availableSkills
        ? `Skill "${name}" not found. Available skills are: ${availableSkills}`
        : `Skill "${name}" not found.`,
    };
  }

  if (discoveredSkill.disabled) {
    return {
      ok: false,
      reason: 'disabled',
      skill: discoveredSkill,
      message: `Skill "${discoveredSkill.name}" is currently disabled.`,
    };
  }

  if (
    !isFolderTrustedForSkills(config) &&
    isWorkspaceSkillLocation(config, discoveredSkill)
  ) {
    return {
      ok: false,
      reason: 'untrusted_workspace',
      skill: discoveredSkill,
      message: `Skill "${discoveredSkill.name}" is a workspace skill and cannot be loaded in an untrusted workspace.`,
    };
  }

  return { ok: true, skill: discoveredSkill };
}

/**
 * Formats an activated or attached skill using M31A's canonical XML structure.
 */
export function formatActivatedSkillXml(
  skillName: string,
  instructions: string,
  folderStructure: string,
): string {
  return `<activated_skill name="${skillName}">
  <instructions>
    ${instructions}
  </instructions>

  <available_resources>
    ${folderStructure}
  </available_resources>
</activated_skill>`;
}

/**
 * Builds confirmation details matching ActivateSkillTool's security prompt.
 */
export function buildSkillConfirmationDetails(
  skill: SkillDefinition,
  folderStructure: string,
  onConfirm?: (outcome: ToolConfirmationOutcome) => Promise<void>,
): ToolCallConfirmationDetails {
  return {
    type: 'info',
    title: `Activate Skill: ${skill.name}`,
    prompt: `You are about to enable the specialized agent skill **${skill.name}**.

**Description:**
${skill.description}

**Resources to be shared with the model:**
${folderStructure}`,
    onConfirm: onConfirm ?? (async () => {}),
  };
}

/**
 * Transactionally resolves, validates, confirms, and prepares one or more skills
 * for attachment to a single user prompt without mutating global SkillManager
 * active skill state.
 */
export async function prepareSkillAttachments(
  config: Config,
  requestedNames: readonly string[],
  options: PrepareSkillAttachmentsOptions = {},
): Promise<PrepareSkillAttachmentsResult> {
  const signal = options.signal;
  if (signal?.aborted) {
    return {
      ok: false,
      skills: [],
      formattedParts: [],
      cancelled: true,
      error: 'Skill activation cancelled.',
    };
  }

  // 1. Resolve and deduplicate in order of first appearance.
  const seenCanonicalNames = new Set<string>();
  const resolvedSkills: SkillDefinition[] = [];

  for (const rawName of requestedNames) {
    const resolved = resolveSkillReference(config, rawName);
    if (!resolved.ok) {
      return {
        ok: false,
        skills: [],
        formattedParts: [],
        error: resolved.message,
        failedSkillName: resolved.skill?.name ?? rawName,
      };
    }

    const canonicalKey = resolved.skill.name.toLowerCase();
    if (seenCanonicalNames.has(canonicalKey)) {
      continue;
    }
    seenCanonicalNames.add(canonicalKey);
    resolvedSkills.push(resolved.skill);
  }

  if (resolvedSkills.length === 0) {
    return { ok: true, skills: [], formattedParts: [] };
  }

  // 2. Check policy engine for all distinct skills before prompting or mutating state.
  const policyEngine = config.getPolicyEngine?.();
  const policyDecisions = new Map<string, PolicyDecision>();

  for (const skill of resolvedSkills) {
    if (policyEngine) {
      const { decision, rule } = await policyEngine.check(
        { name: ACTIVATE_SKILL_TOOL_NAME, args: { name: skill.name } },
        undefined,
        undefined,
      );
      if (decision === PolicyDecision.DENY) {
        const denySuffix = rule?.denyMessage ? ` ${rule.denyMessage}` : '';
        return {
          ok: false,
          skills: [],
          formattedParts: [],
          error: `Skill "${skill.name}" execution denied by policy.${denySuffix}`,
          failedSkillName: skill.name,
        };
      }
      policyDecisions.set(skill.name, decision);
    } else {
      policyDecisions.set(skill.name, PolicyDecision.ASK_USER);
    }
  }

  // 3. Load folder structure for each distinct skill once (read-only).
  const loadedSkills = await Promise.all(
    resolvedSkills.map(async (skill) => ({
      skill,
      folderStructure: await getFolderStructure(path.dirname(skill.location)),
    })),
  );

  if (signal?.aborted) {
    return {
      ok: false,
      skills: [],
      formattedParts: [],
      cancelled: true,
      error: 'Skill activation cancelled.',
    };
  }

  // 4. Collect non-built-in skills requiring user confirmation.
  const confirmationItems: SkillConfirmationItem[] = [];
  for (const { skill, folderStructure } of loadedSkills) {
    if (skill.isBuiltin) {
      continue;
    }
    if (policyDecisions.get(skill.name) === PolicyDecision.ALLOW) {
      continue;
    }
    confirmationItems.push({
      skill,
      folderStructure,
      confirmationDetails: buildSkillConfirmationDetails(
        skill,
        folderStructure,
      ),
    });
  }

  let approvalDecisions: readonly SkillConfirmationDecision[] = [];
  if (confirmationItems.length > 0) {
    const isInteractive =
      typeof config.isInteractive === 'function'
        ? config.isInteractive()
        : true;
    if (!isInteractive || !options.confirmSkillActivations) {
      const firstSkillName = confirmationItems[0].skill.name;
      return {
        ok: false,
        skills: [],
        formattedParts: [],
        error: `Skill "${firstSkillName}" requires user confirmation, which is not available in this mode.`,
        failedSkillName: firstSkillName,
      };
    }

    const confirmationResult = await options.confirmSkillActivations(
      confirmationItems,
      signal ?? new AbortController().signal,
    );

    if (!confirmationResult.approved) {
      const reason = confirmationResult.cancelReason
        ? ` (${confirmationResult.cancelReason})`
        : '';
      return {
        ok: false,
        skills: [],
        formattedParts: [],
        cancelled: confirmationResult.cancelled,
        error:
          confirmationResult.error ??
          `Skill activation cancelled by user${reason}.`,
      };
    }

    approvalDecisions = confirmationResult.decisions;

    // Re-validate all skills after awaiting confirmation to guard against
    // runtime disablement or revocation during the prompt.
    if (signal?.aborted) {
      return {
        ok: false,
        skills: [],
        formattedParts: [],
        cancelled: true,
        error: 'Skill activation cancelled.',
      };
    }

    for (const { skill } of loadedSkills) {
      const recheck = resolveSkillReference(config, skill.name);
      if (!recheck.ok) {
        return {
          ok: false,
          skills: [],
          formattedParts: [],
          error: recheck.message,
          failedSkillName: skill.name,
        };
      }
    }
  }

  // 5. Commit workspace directory access transactionally.
  const workspaceContext = config.getWorkspaceContext?.();
  if (typeof workspaceContext?.addDirectory === 'function') {
    const previousDirectories =
      typeof workspaceContext.getDirectories === 'function'
        ? [...workspaceContext.getDirectories()]
        : undefined;

    for (const { skill } of loadedSkills) {
      try {
        workspaceContext.addDirectory(path.dirname(skill.location));
      } catch (err) {
        if (
          previousDirectories &&
          typeof workspaceContext.setDirectories === 'function'
        ) {
          try {
            workspaceContext.setDirectories(previousDirectories);
          } catch {
            // Best-effort rollback if a previously valid directory vanished.
          }
        }
        return {
          ok: false,
          skills: [],
          formattedParts: [],
          error: `Failed to load skill "${skill.name}": ${getErrorMessage(err)}`,
          failedSkillName: skill.name,
        };
      }
    }
  }

  // 6. Apply policy updates only after the entire batch is approved and valid.
  if (
    options.updatePolicyOnApproval !== false &&
    approvalDecisions.length > 0
  ) {
    const messageBus = config.getMessageBus?.();
    const activateSkillTool = config
      .getToolRegistry?.()
      ?.getTool?.(ACTIVATE_SKILL_TOOL_NAME);

    if (messageBus && activateSkillTool) {
      for (const decision of approvalDecisions) {
        if (
          decision.outcome === ToolConfirmationOutcome.ProceedAlways ||
          decision.outcome === ToolConfirmationOutcome.ProceedAlwaysAndSave
        ) {
          const item = confirmationItems.find(
            (c) => c.skill.name === decision.skillName,
          );
          await updatePolicy(
            activateSkillTool,
            decision.outcome,
            item?.confirmationDetails as
              | SerializableConfirmationDetails
              | undefined,
            config,
            messageBus,
          );
        }
      }
    }
  }

  // 7. Format delimited skill blocks for this single prompt.
  const preparedSkills: PreparedSkillAttachment[] = loadedSkills.map(
    ({ skill, folderStructure }) => ({
      skill,
      folderStructure,
      formattedXml: formatActivatedSkillXml(
        skill.name,
        skill.body,
        folderStructure,
      ),
    }),
  );

  const skillNames = preparedSkills.map((p) => p.skill.name);
  const formattedParts: Part[] = [
    {
      text: `\n<system_note>\nThe user has explicitly attached the following skill(s) for this request: ${skillNames.join(', ')}. Follow each skill's instructions within its scope while still adhering to all system policies, permissions, and tool restrictions.\n</system_note>\n`,
    },
    ...preparedSkills.map((p) => ({
      text: `\n${p.formattedXml}\n`,
    })),
  ];

  return {
    ok: true,
    skills: preparedSkills,
    formattedParts,
  };
}
