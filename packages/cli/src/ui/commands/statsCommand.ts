import path from 'node:path';
import type {
  HistoryItemStats,
  HistoryItemModelStats,
  HistoryItemToolStats,
  HistoryItemHeatmapStats,
} from '../types.js';
import { MessageType } from '../types.js';
import { formatDuration } from '../utils/formatters.js';
import {
  aggregateUsageFromRecordings,
  DEFAULT_HEATMAP_WINDOW_DAYS,
  formatLocalDateKey,
  resolveHeatmapDateArg,
} from '@m31a/core';
import {
  type CommandContext,
  type SlashCommand,
  CommandKind,
} from './types.js';

function getSelectedAuthType(context: CommandContext): string {
  return context.services.settings.merged.security.auth.selectedType || '';
}

async function defaultSessionView(context: CommandContext) {
  const now = new Date();
  const { sessionStartTime } = context.session.stats;
  if (!sessionStartTime) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: 'Session start time is unavailable, cannot calculate stats.',
    });
    return;
  }
  const wallDuration = now.getTime() - sessionStartTime.getTime();

  const selectedAuthType = getSelectedAuthType(context);
  const currentModel = context.services.agentContext?.config.getModel();

  const statsItem: HistoryItemStats = {
    type: MessageType.STATS,
    duration: formatDuration(wallDuration),
    selectedAuthType,
    currentModel,
  };

  context.ui.addItem(statsItem);
}

async function heatmapView(context: CommandContext, rawArgs: string) {
  const now = new Date();
  const parsedDate = resolveHeatmapDateArg(rawArgs, now);
  if (!parsedDate.ok) {
    context.ui.addItem({
      type: MessageType.ERROR,
      text: parsedDate.error,
    });
    return;
  }

  let chatsDir = '';
  try {
    const projectTempDir =
      context.services.agentContext?.config?.storage?.getProjectTempDir();
    if (projectTempDir) {
      chatsDir = path.join(projectTempDir, 'chats');
    }
  } catch {
    chatsDir = '';
  }

  const dataset = await aggregateUsageFromRecordings(
    chatsDir,
    DEFAULT_HEATMAP_WINDOW_DAYS,
    now,
  );

  const heatmapItem: HistoryItemHeatmapStats = {
    type: MessageType.HEATMAP_STATS,
    dailyUsage: Object.fromEntries(dataset.dailyUsage),
    totalWindowTokens: dataset.totalWindowTokens,
    totalWindowSessions: dataset.totalWindowSessions,
    totalWindowTurns: dataset.totalWindowTurns,
    totalWindowToolCalls: dataset.totalWindowToolCalls,
    totalWindowSuccessfulToolCalls: dataset.totalWindowSuccessfulToolCalls,
    totalWindowFailedToolCalls: dataset.totalWindowFailedToolCalls,
    totalWindowCancelledToolCalls: dataset.totalWindowCancelledToolCalls,
    totalWindowFileEdits: dataset.totalWindowFileEdits,
    totalWindowShellCommands: dataset.totalWindowShellCommands,
    today: formatLocalDateKey(now),
    selectedDate: parsedDate.date,
  };

  context.ui.addItem(heatmapItem);
}

export const statsCommand: SlashCommand = {
  name: 'stats',
  altNames: ['usage'],
  description:
    'Check session stats and engineering activity. Usage: /stats [session|model|tools|heatmap]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  isSafeConcurrent: true,
  action: async (context: CommandContext, args?: string) => {
    const trimmed = (args ?? '').trim();
    if (!trimmed) {
      await defaultSessionView(context);
      return;
    }
    if (trimmed === 'heatmap' || trimmed.startsWith('heatmap ')) {
      await heatmapView(context, trimmed.slice('heatmap'.length));
      return;
    }
    const subName = trimmed.split(/\s+/)[0];
    const matched = statsCommand.subCommands?.find(
      (sc) => sc.name === subName || sc.altNames?.includes(subName),
    );
    if (matched?.action) {
      await matched.action(context, trimmed.slice(subName.length).trim());
      return;
    }
    context.ui.addItem({
      type: MessageType.ERROR,
      text: `Unknown /stats subcommand "${subName}". Usage: /stats [session|model|tools|heatmap]`,
    });
  },
  subCommands: [
    {
      name: 'session',
      description: 'Show session-specific usage statistics',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      isSafeConcurrent: true,
      action: async (context: CommandContext) => {
        await defaultSessionView(context);
      },
    },
    {
      name: 'model',
      description: 'Show model-specific usage statistics',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      isSafeConcurrent: true,
      action: (context: CommandContext) => {
        const selectedAuthType = getSelectedAuthType(context);
        const currentModel = context.services.agentContext?.config.getModel();
        context.ui.addItem({
          type: MessageType.MODEL_STATS,
          selectedAuthType,
          currentModel,
        } as HistoryItemModelStats);
      },
    },
    {
      name: 'tools',
      description: 'Show tool-specific usage statistics',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      isSafeConcurrent: true,
      action: (context: CommandContext) => {
        context.ui.addItem({
          type: MessageType.TOOL_STATS,
        } as HistoryItemToolStats);
      },
    },
    {
      name: 'heatmap',
      description:
        'Show daily engineering activity and tool outcomes. Usage: /stats heatmap [today|yesterday|YYYY-MM-DD]',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      isSafeConcurrent: true,
      showCompletionLoading: false,
      completion: (_context: CommandContext, partialArg: string) => {
        const prefix = partialArg.trim().toLowerCase();
        return ['today', 'yesterday'].filter((opt) => opt.startsWith(prefix));
      },
      action: async (context: CommandContext, args: string) => {
        await heatmapView(context, args);
      },
    },
  ],
};
