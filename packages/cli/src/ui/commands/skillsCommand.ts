import {
  type CommandContext,
  type SlashCommand,
  type SlashCommandActionReturn,
  CommandKind,
} from './types.js';
import {
  type HistoryItemInfo,
  type HistoryItemSkillsList,
  MessageType,
} from '../types.js';
import { disableSkill, enableSkill } from '../../utils/skillSettings.js';

import {
  getAdminErrorMessage,
  getErrorMessage,
  selectAdvertisedSkills,
} from '@m31a/core';
import {
  linkSkill,
  renderSkillActionFeedback,
} from '../../utils/skillUtils.js';
import { SettingScope } from '../../config/settings.js';
import {
  requestConsentInteractive,
  skillsConsentString,
} from '../utils/interactiveConsent.js';

async function activityAction(context: CommandContext): Promise<void> {
  const recordingService =
    context.services.agentContext?.config.getM31aClient?.()
      ?.getChatRecordingService?.();
  const conversation = recordingService?.getConversation();
  const events = conversation?.historyEvents ?? [];
  const promptOrder: string[] = [];
  const latest = new Map<
    string,
    {
      promptId: string;
      activity: NonNullable<(typeof events)[number]['skillActivity']>;
    }
  >();

  for (const event of events) {
    if (event.type !== 'skill.activity' || !event.skillActivity) continue;
    const activity = event.skillActivity;
    if (!promptOrder.includes(activity.promptId)) {
      promptOrder.push(activity.promptId);
    }
    const key = [
      activity.promptId,
      activity.agentId ?? 'main',
      activity.source,
      activity.skillName,
    ].join('|');
    latest.set(key, { promptId: activity.promptId, activity });
  }

  if (latest.size === 0) {
    context.ui.addItem({
      type: MessageType.INFO,
      text: 'No skill activity has been recorded for this session yet.',
    });
    return;
  }

  const statusLabel = (
    activity: NonNullable<(typeof events)[number]['skillActivity']>,
  ) => {
    switch (activity.status) {
      case 'available':
        return 'Available';
      case 'requested':
        return 'Activation requested';
      case 'awaiting_approval':
        return 'Waiting for approval';
      case 'attached':
        return 'Attached';
      case 'loaded':
        return 'Loaded';
      case 'failed':
        return activity.error ? `Failed: ${activity.error}` : 'Failed';
      case 'cancelled':
        return 'Cancelled';
      case 'not_activated':
        return 'Available, not activated';
    }
  };

  const lines = ['Skill Activity'];
  for (const [turnIndex, promptId] of promptOrder.entries()) {
    const turnActivities = [...latest.values()].filter(
      (item) => item.promptId === promptId,
    );
    if (turnActivities.length === 0) continue;
    const byAgent = new Map<string, typeof turnActivities>();
    for (const item of turnActivities) {
      const agentId = item.activity.agentId ?? 'main';
      const group = byAgent.get(agentId) ?? [];
      group.push(item);
      byAgent.set(agentId, group);
    }
    for (const [agentId, agentActivities] of byAgent) {
      const agentLabel =
        agentId === 'main' ? 'main agent' : `subagent: ${agentId}`;
      lines.push(`Turn ${turnIndex + 1} · ${agentLabel}`);
      for (const item of agentActivities) {
        const source =
          item.activity.source === 'user-attachment'
            ? '@skill'
            : 'agent activation';
        const status = statusLabel(item.activity);
        lines.push(`  ${item.activity.skillName} — ${status} (${source})`);
      }
    }
  }

  context.ui.addItem({
    type: MessageType.INFO,
    text: lines.join('\n'),
  });
}

async function listAction(
  context: CommandContext,
  args: string,
): Promise<void | SlashCommandActionReturn> {
  const subArgs = args.trim().split(/\s+/);

  // Default to SHOWING descriptions. The user can hide them with 'nodesc'.
  // Built-in skills are listed by default (#192); 'all'/'--all' are accepted
  // for backwards compatibility.
  let useShowDescriptions = true;

  for (const arg of subArgs) {
    if (arg === 'nodesc' || arg === '--nodesc') {
      useShowDescriptions = false;
    }
  }

  const skillManager = context.services.agentContext?.config.getSkillManager();
  if (!skillManager) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: 'Could not retrieve skill manager.',
    });
    return;
  }

  const allSkills = skillManager.getAllSkills();
  // Mark tagged skills the project profile would advertise (#192).
  const profile = context.services.agentContext?.config.getProjectProfile?.();
  const matchedNames = profile
    ? new Set(
        selectAdvertisedSkills(allSkills, profile)
          .filter((s) => s.applicability?.length)
          .map((s) => s.name),
      )
    : new Set<string>();

  const skillsListItem: HistoryItemSkillsList = {
    type: MessageType.SKILLS_LIST,
    skills: allSkills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      disabled: skill.disabled,
      location: skill.location,
      body: skill.body,
      isBuiltin: skill.isBuiltin,
      ...(matchedNames.has(skill.name) ? { matchesProject: true } : {}),
    })),
    showDescriptions: useShowDescriptions,
  };

  context.ui.addItem(skillsListItem);
}

async function linkAction(
  context: CommandContext,
  args: string,
): Promise<void | SlashCommandActionReturn> {
  const parts = args.trim().split(/\s+/);
  const sourcePath = parts[0];

  if (!sourcePath) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: 'Usage: /skills link <path> [--scope user|workspace]',
    });
    return;
  }

  let scopeArg = 'user';
  if (parts.length >= 3 && parts[1] === '--scope') {
    scopeArg = parts[2];
  } else if (parts.length >= 2 && parts[1].startsWith('--scope=')) {
    scopeArg = parts[1].split('=')[1];
  } else if (parts.length > 1) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: 'Usage: /skills link <path> [--scope user|workspace]',
    });
    return;
  }

  if (scopeArg !== 'user' && scopeArg !== 'workspace') {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: `Invalid scope "${scopeArg}". Expected "user" or "workspace".`,
    });
    return;
  }

  const scope = scopeArg;

  try {
    await linkSkill(
      sourcePath,
      scope,
      (msg) =>
        context.ui.addItem({
          type: MessageType.INFO,
          text: msg,
        }),
      async (skills, targetDir) => {
        const consentString = await skillsConsentString(
          skills,
          sourcePath,
          targetDir,
          true,
        );
        return requestConsentInteractive(
          consentString,
          context.ui.setConfirmationRequest.bind(context.ui),
          () => context.ui.setConfirmationRequest(null),
        );
      },
    );

    context.ui.addItem({
      type: MessageType.INFO,
      text: `Successfully linked skills from "${sourcePath}" (${scope}).`,
    });

    if (context.services.agentContext?.config) {
      await context.services.agentContext.config.reloadSkills();
    }
  } catch (error) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: `Failed to link skills: ${getErrorMessage(error)}`,
    });
  }
}

async function disableAction(
  context: CommandContext,
  args: string,
): Promise<void | SlashCommandActionReturn> {
  const skillName = args.trim();
  if (!skillName) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: 'Please provide a skill name to disable.',
    });
    return;
  }
  const skillManager = context.services.agentContext?.config.getSkillManager();
  if (skillManager?.isAdminEnabled() === false) {
    context.ui.addItem(
      {
        type: MessageType.ERROR,
        text: getAdminErrorMessage(
          'Agent skills',
          context.services.agentContext?.config ?? undefined,
        ),
      },
      Date.now(),
    );
    return;
  }

  const skill = skillManager?.getSkill(skillName);
  if (!skill) {
    context.ui.addItem(
      {
        type: MessageType.ERROR,
        text: `Skill "${skillName}" not found.`,
      },
      Date.now(),
    );
    return;
  }

  const scope = context.services.settings.workspace.path
    ? SettingScope.Workspace
    : SettingScope.User;

  const result = disableSkill(context.services.settings, skillName, scope);

  let feedback = renderSkillActionFeedback(
    result,
    (label, path) => `${label} (${path})`,
  );
  if (result.status === 'success' || result.status === 'no-op') {
    feedback +=
      ' You can run "/skills reload" to refresh your current instance.';
  }

  context.ui.addItem({
    type: MessageType.INFO,
    text: feedback,
  });
}

async function enableAction(
  context: CommandContext,
  args: string,
): Promise<void | SlashCommandActionReturn> {
  const skillName = args.trim();
  if (!skillName) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: 'Please provide a skill name to enable.',
    });
    return;
  }

  const skillManager = context.services.agentContext?.config.getSkillManager();
  if (skillManager?.isAdminEnabled() === false) {
    context.ui.addItem(
      {
        type: MessageType.ERROR,
        text: getAdminErrorMessage(
          'Agent skills',
          context.services.agentContext?.config ?? undefined,
        ),
      },
      Date.now(),
    );
    return;
  }

  const result = enableSkill(context.services.settings, skillName);

  let feedback = renderSkillActionFeedback(
    result,
    (label, path) => `${label} (${path})`,
  );
  if (result.status === 'success' || result.status === 'no-op') {
    feedback +=
      ' You can run "/skills reload" to refresh your current instance.';
  }

  context.ui.addItem({
    type: MessageType.INFO,
    text: feedback,
  });
}

async function reloadAction(
  context: CommandContext,
): Promise<void | SlashCommandActionReturn> {
  const config = context.services.agentContext?.config;
  if (!config) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: 'Could not retrieve configuration.',
    });
    return;
  }

  const skillManager = config.getSkillManager();
  const beforeNames = new Set(skillManager.getSkills().map((s) => s.name));

  const startTime = Date.now();
  let pendingItemSet = false;
  const pendingTimeout = setTimeout(() => {
    context.ui.setPendingItem({
      type: MessageType.INFO,
      text: 'Reloading agent skills...',
    });
    pendingItemSet = true;
  }, 100);

  try {
    await config.reloadSkills();

    clearTimeout(pendingTimeout);
    if (pendingItemSet) {
      // If we showed the pending item, make sure it stays for at least 500ms
      // total to avoid a "flicker" where it appears and immediately disappears.
      const elapsed = Date.now() - startTime;
      const minVisibleDuration = 500;
      if (elapsed < minVisibleDuration) {
        await new Promise((resolve) =>
          setTimeout(resolve, minVisibleDuration - elapsed),
        );
      }
      context.ui.setPendingItem(null);
    }

    context.ui.reloadCommands();

    const afterSkills = skillManager.getSkills();
    const afterNames = new Set(afterSkills.map((s) => s.name));

    const added = afterSkills.filter((s) => !beforeNames.has(s.name));
    const removedCount = [...beforeNames].filter(
      (name) => !afterNames.has(name),
    ).length;

    let successText = 'Agent skills reloaded successfully.';
    const details: string[] = [];

    if (added.length > 0) {
      details.push(
        `${added.length} newly available skill${added.length > 1 ? 's' : ''}`,
      );
    }
    if (removedCount > 0) {
      details.push(
        `${removedCount} skill${removedCount > 1 ? 's' : ''} no longer available`,
      );
    }

    if (details.length > 0) {
      successText += ` ${details.join(' and ')}.`;
    }

    context.ui.addItem({
      type: 'info',
      text: successText,
      icon: '✓ ',
      color: 'green',
    } as HistoryItemInfo);
  } catch (error) {
    clearTimeout(pendingTimeout);
    if (pendingItemSet) {
      context.ui.setPendingItem(null);
    }
    context.ui.addItem({
      type: MessageType.ERROR,
      text: `Failed to reload skills: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

function disableCompletion(
  context: CommandContext,
  partialArg: string,
): string[] {
  const skillManager = context.services.agentContext?.config.getSkillManager();
  if (!skillManager) {
    return [];
  }
  return skillManager
    .getAllSkills()
    .filter((s) => !s.disabled && s.name.startsWith(partialArg))
    .map((s) => s.name);
}

function enableCompletion(
  context: CommandContext,
  partialArg: string,
): string[] {
  const skillManager = context.services.agentContext?.config.getSkillManager();
  if (!skillManager) {
    return [];
  }
  return skillManager
    .getAllSkills()
    .filter((s) => s.disabled && s.name.startsWith(partialArg))
    .map((s) => s.name);
}

import { parseSlashCommand } from '../../utils/commands.js';

export const skillsCommand: SlashCommand = {
  name: 'skills',
  description:
    'List skills or inspect session usage. Usage: /skills [list | activity | disable <name> | enable <name> | reload]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  subCommands: [
    {
      name: 'list',
      description:
        'List available agent skills. Usage: /skills list [nodesc] [all]',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      action: listAction,
    },
    {
      name: 'activity',
      description:
        'Show skill availability and activation across this session. Usage: /skills activity',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      action: activityAction,
    },
    {
      name: 'link',
      description:
        'Link an agent skill from a local path. Usage: /skills link <path> [--scope user|workspace]',
      kind: CommandKind.BUILT_IN,
      requiresArgs: true,
      action: linkAction,
    },
    {
      name: 'disable',
      description: 'Disable a skill by name. Usage: /skills disable <name>',
      kind: CommandKind.BUILT_IN,
      requiresArgs: true,
      action: disableAction,
      completion: disableCompletion,
    },
    {
      name: 'enable',
      description:
        'Enable a disabled skill by name. Usage: /skills enable <name>',
      kind: CommandKind.BUILT_IN,
      requiresArgs: true,
      action: enableAction,
      completion: enableCompletion,
    },
    {
      name: 'reload',
      altNames: ['refresh'],
      description:
        'Reload the list of discovered skills. Usage: /skills reload',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      action: reloadAction,
    },
  ],
  action: async (context, args) => {
    const trimmed = args.trim();
    if (trimmed) {
      const parsed = parseSlashCommand(
        `/${trimmed}`,
        skillsCommand.subCommands!,
      );
      if (parsed.commandToExecute?.action) {
        return parsed.commandToExecute.action(context, parsed.args);
      }
      const tokens = trimmed.split(/\s+/).filter(Boolean);
      const listFlags = new Set(['nodesc', '--nodesc', 'all', '--all']);
      if (!tokens.every((t) => listFlags.has(t))) {
        return {
          type: 'message',
          messageType: 'error',
          content: `Unknown /skills subcommand "${tokens[0]}". Available: list, activity, link, disable, enable, reload.`,
        };
      }
    }
    return listAction(context, args);
  },
};
