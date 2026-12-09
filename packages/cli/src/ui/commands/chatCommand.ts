import * as fsPromises from 'node:fs/promises';
import React from 'react';
import { Text } from 'ink';
import { theme } from '../semantic-colors.js';
import type {
  CommandContext,
  SlashCommand,
  SlashCommandActionReturn,
} from './types.js';
import { CommandKind } from './types.js';
import {
  decodeTagName,
  updateStoredSessionHistoryMetadata,
  type MessageActionReturn,
  INITIAL_HISTORY_LENGTH,
} from '@m31a/core';
import path from 'node:path';
import type {
  HistoryItemWithoutId,
  HistoryItemChatList,
  ChatDetail,
} from '../types.js';
import { MessageType } from '../types.js';
import { exportHistoryToFile } from '../utils/historyExportUtils.js';
import { convertToRestPayload } from '@m31a/core';
import { getSessionFiles, type SessionInfo } from '../../utils/sessionUtils.js';
import { opencodeCommand } from './opencodeCommand.js';

const CHECKPOINT_MENU_GROUP = 'checkpoints';

const getSavedChatTags = async (
  context: CommandContext,
  mtSortDesc: boolean,
): Promise<ChatDetail[]> => {
  const cfg = context.services.agentContext?.config;
  const m31aDir = cfg?.storage?.getProjectTempDir();
  if (!m31aDir) {
    return [];
  }
  try {
    const file_head = 'checkpoint-';
    const file_tail = '.json';
    const files = await fsPromises.readdir(m31aDir);
    const chatDetails: ChatDetail[] = [];

    for (const file of files) {
      if (file.startsWith(file_head) && file.endsWith(file_tail)) {
        const filePath = path.join(m31aDir, file);
        const stats = await fsPromises.stat(filePath);
        const tagName = file.slice(file_head.length, -file_tail.length);
        chatDetails.push({
          name: decodeTagName(tagName),
          mtime: stats.mtime.toISOString(),
        });
      }
    }

    chatDetails.sort((a, b) =>
      mtSortDesc
        ? b.mtime.localeCompare(a.mtime)
        : a.mtime.localeCompare(b.mtime),
    );

    return chatDetails;
  } catch {
    return [];
  }
};

const listCommand: SlashCommand = {
  name: 'list',
  description: 'List saved manual conversation checkpoints',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  takesArgs: false,
  action: async (context): Promise<void> => {
    const chatDetails = await getSavedChatTags(context, false);

    const item: HistoryItemChatList = {
      type: MessageType.CHAT_LIST,
      chats: chatDetails,
    };

    context.ui.addItem(item);
  },
};

const saveCommand: SlashCommand = {
  name: 'save',
  description:
    'Save the current conversation as a checkpoint. Usage: /resume save <tag>',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context, args): Promise<SlashCommandActionReturn | void> => {
    const tag = args.trim();
    if (!tag) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'Missing tag. Usage: /resume save <tag>',
      };
    }

    const { logger } = context.services;
    const config = context.services.agentContext?.config;
    await logger.initialize();

    if (!context.overwriteConfirmed) {
      const exists = await logger.checkpointExists(tag);
      if (exists) {
        return {
          type: 'confirm_action',
          prompt: React.createElement(
            Text,
            null,
            'A checkpoint with the tag ',
            React.createElement(Text, { color: theme.text.accent }, tag),
            ' already exists. Do you want to overwrite it?',
          ),
          originalInvocation: {
            raw: context.invocation?.raw || `/resume save ${tag}`,
          },
        };
      }
    }

    const chat = context.services.agentContext?.m31aClient?.getChat();
    if (!chat) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'No chat client available to save conversation.',
      };
    }

    const history = chat.getHistory();
    if (history.length > INITIAL_HISTORY_LENGTH) {
      const authType = config?.getContentGeneratorConfig()?.authType;
      await logger.saveCheckpoint({ history, authType }, tag);
      return {
        type: 'message',
        messageType: 'info',
        content: `Conversation checkpoint saved with tag: ${decodeTagName(
          tag,
        )}.`,
      };
    } else {
      return {
        type: 'message',
        messageType: 'info',
        content: 'No conversation found to save.',
      };
    }
  },
};

const resumeCheckpointCommand: SlashCommand = {
  name: 'resume',
  altNames: ['load'],
  description:
    'Resume a conversation from a checkpoint. Usage: /resume resume <tag>',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  requiresArgs: true,
  action: async (context, args) => {
    const tag = args.trim();
    if (!tag) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'Missing tag. Usage: /resume resume <tag>',
      };
    }

    const { logger } = context.services;
    const config = context.services.agentContext?.config;
    await logger.initialize();
    const checkpoint = await logger.loadCheckpoint(tag);
    const conversation = checkpoint.history;

    if (conversation.length === 0) {
      return {
        type: 'message',
        messageType: 'info',
        content: `No saved checkpoint found with tag: ${decodeTagName(tag)}.`,
      };
    }

    const currentAuthType = config?.getContentGeneratorConfig()?.authType;
    if (
      checkpoint.authType &&
      currentAuthType &&
      checkpoint.authType !== currentAuthType
    ) {
      return {
        type: 'message',
        messageType: 'error',
        content: `Cannot resume chat. It was saved with a different authentication method (${checkpoint.authType}) than the current one (${currentAuthType}).`,
      };
    }

    const rolemap: { [key: string]: MessageType } = {
      user: MessageType.USER,
      model: MessageType.M31A,
    };

    const uiHistory: HistoryItemWithoutId[] = [];

    for (const item of conversation.slice(INITIAL_HISTORY_LENGTH)) {
      const text =
        item.parts
          ?.filter((m) => !!m.text)
          .map((m) => m.text)
          .join('') || '';
      if (!text) {
        continue;
      }

      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      uiHistory.push({
        type: (item.role && rolemap[item.role]) || MessageType.M31A,
        text,
      } as HistoryItemWithoutId);
    }
    return {
      type: 'load_history',
      history: uiHistory,
      clientHistory: conversation,
    };
  },
  completion: async (context, partialArg) => {
    const chatDetails = await getSavedChatTags(context, true);
    return chatDetails
      .map((chat) => chat.name)
      .filter((name) => name.startsWith(partialArg));
  },
};

const deleteCommand: SlashCommand = {
  name: 'delete',
  description: 'Delete a conversation checkpoint. Usage: /resume delete <tag>',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  requiresArgs: true,
  action: async (context, args): Promise<MessageActionReturn> => {
    const tag = args.trim();
    if (!tag) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'Missing tag. Usage: /resume delete <tag>',
      };
    }

    const { logger } = context.services;
    await logger.initialize();
    const deleted = await logger.deleteCheckpoint(tag);

    if (deleted) {
      return {
        type: 'message',
        messageType: 'info',
        content: `Conversation checkpoint '${decodeTagName(tag)}' has been deleted.`,
      };
    } else {
      return {
        type: 'message',
        messageType: 'error',
        content: `Error: No checkpoint found with tag '${decodeTagName(tag)}'.`,
      };
    }
  },
  completion: async (context, partialArg) => {
    const chatDetails = await getSavedChatTags(context, true);
    return chatDetails
      .map((chat) => chat.name)
      .filter((name) => name.startsWith(partialArg));
  },
};

const shareCommand: SlashCommand = {
  name: 'share',
  description:
    'Share the current conversation to a markdown or json file. Usage: /resume share <file>',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  action: async (context, args): Promise<MessageActionReturn> => {
    let filePathArg = args.trim();
    if (!filePathArg) {
      filePathArg = `m31a-conversation-${Date.now()}.json`;
    }

    const filePath = path.resolve(filePathArg);
    const extension = path.extname(filePath);
    if (extension !== '.md' && extension !== '.json') {
      return {
        type: 'message',
        messageType: 'error',
        content: 'Invalid file format. Only .md and .json are supported.',
      };
    }

    const chat = context.services.agentContext?.m31aClient?.getChat();
    if (!chat) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'No chat client available to share conversation.',
      };
    }

    const history = chat.getHistory();

    // An empty conversation has a hidden message that sets up the context for
    // the chat. Thus, to check whether a conversation has been started, we
    // can't check for length 0.
    if (history.length <= INITIAL_HISTORY_LENGTH) {
      return {
        type: 'message',
        messageType: 'info',
        content: 'No conversation found to share.',
      };
    }

    try {
      await exportHistoryToFile({ history, filePath });
      return {
        type: 'message',
        messageType: 'info',
        content: `Conversation shared to ${filePath}`,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return {
        type: 'message',
        messageType: 'error',
        content: `Error sharing conversation: ${errorMessage}`,
      };
    }
  },
};

export const debugCommand: SlashCommand = {
  name: 'debug',
  description: 'Export the most recent API request as a JSON payload',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context): Promise<MessageActionReturn> => {
    const req = context.services.agentContext?.config.getLatestApiRequest();
    if (!req) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'No recent API request found to export.',
      };
    }

    const restPayload = convertToRestPayload(req);
    const filename = `gcli-request-${Date.now()}.json`;
    const filePath = path.join(process.cwd(), filename);

    try {
      await fsPromises.writeFile(
        filePath,
        JSON.stringify(restPayload, null, 2),
      );
      return {
        type: 'message',
        messageType: 'info',
        content: `Debug API request saved to ${filename}`,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return {
        type: 'message',
        messageType: 'error',
        content: `Error saving debug request: ${errorMessage}`,
      };
    }
  },
};

export const checkpointSubCommands: SlashCommand[] = [
  listCommand,
  saveCommand,
  resumeCheckpointCommand,
  deleteCommand,
  shareCommand,
];

const checkpointCompatibilityCommand: SlashCommand = {
  name: 'checkpoints',
  altNames: ['checkpoint'],
  description: 'Compatibility command for nested checkpoint operations',
  kind: CommandKind.BUILT_IN,
  hidden: true,
  autoExecute: false,
  subCommands: checkpointSubCommands,
};

/**
 * Resolve a /chat tag numeric selector using the history browser's default
 * order: pinned first, then newest first. Archived sessions are available by
 * ID but are not part of the normal numbered history view.
 */
export function resolveSessionForTag(
  sessions: SessionInfo[],
  identifier: string,
): SessionInfo | undefined {
  const exactMatch = sessions.find((session) => session.id === identifier);
  if (exactMatch) return exactMatch;
  if (!/^\d+$/.test(identifier)) return undefined;

  const number = Number.parseInt(identifier, 10);
  if (!Number.isSafeInteger(number) || number < 1) return undefined;

  const visibleSessions = sessions
    .filter((session) => !session.history?.archived)
    .sort((a, b) => {
      const pinOrder =
        Number(Boolean(b.history?.pinned)) - Number(Boolean(a.history?.pinned));
      if (pinOrder !== 0) return pinOrder;
      return (
        new Date(b.lastUpdated).getTime() - new Date(a.lastUpdated).getTime()
      );
    });
  return visibleSessions[number - 1];
}

const tagCommand: SlashCommand = {
  name: 'tag',
  description: 'Add or remove a tag from a saved conversation',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  takesArgs: true,
  action: async (context, args): Promise<SlashCommandActionReturn> => {
    const config = context.services.agentContext?.config;
    if (!config) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'Config not found',
      };
    }

    const [identifier, rawTag, ...extra] = args.trim().split(/\s+/);
    if (!identifier || !rawTag || extra.length > 0) {
      return {
        type: 'message',
        messageType: 'error',
        content:
          'Usage: /chat tag <session-id-or-number> <tag> (prefix the tag with - to remove it).',
      };
    }

    const remove = rawTag.startsWith('-');
    const tag = (remove ? rawTag.slice(1) : rawTag)
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');
    if (!tag) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'Tag must contain at least one letter or number.',
      };
    }

    const chatsDir = path.join(config.storage.getProjectTempDir(), 'chats');
    const sessions = await getSessionFiles(chatsDir, config.getSessionId(), {
      includeArchived: true,
    });
    const session = resolveSessionForTag(sessions, identifier);

    if (!session) {
      return {
        type: 'message',
        messageType: 'error',
        content: `No saved conversation found for "${identifier}". Use /chat to browse history or --list-sessions to see session IDs.`,
      };
    }

    const currentTags = session.history?.tags ?? [];
    const nextTags = remove
      ? currentTags.filter((existing) => existing !== tag)
      : Array.from(new Set([...currentTags, tag]));
    const updated = await updateStoredSessionHistoryMetadata(
      config,
      session.id,
      { tags: nextTags },
    );
    if (!updated) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'The selected conversation could not be updated.',
      };
    }

    return {
      type: 'message',
      messageType: 'info',
      content: remove
        ? `Removed #${tag} from "${session.displayName}".`
        : `Added #${tag} to "${session.displayName}".`,
    };
  },
};

export const chatResumeSubCommands: SlashCommand[] = [
  opencodeCommand,
  tagCommand,
  ...checkpointSubCommands.map((subCommand) => ({
    ...subCommand,
    suggestionGroup: CHECKPOINT_MENU_GROUP,
  })),
  checkpointCompatibilityCommand,
];

import { parseSlashCommand } from '../../utils/commands.js';

export const chatCommand: SlashCommand = {
  name: 'chat',
  description:
    'Browse auto-saved conversations, branches, tags, and checkpoints',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context, args) => {
    const trimmed = args.trim();
    if (trimmed) {
      const parsed = parseSlashCommand(`/${trimmed}`, chatResumeSubCommands);
      if (parsed.commandToExecute?.action) {
        return parsed.commandToExecute.action(context, parsed.args);
      }
      const available = chatResumeSubCommands
        .filter((c) => !c.hidden)
        .map((c) => c.name)
        .join(', ');
      return {
        type: 'message',
        messageType: 'error',
        content: `Unknown /chat subcommand "${trimmed.split(/\s+/)[0]}". Available: ${available}.`,
      };
    }
    return {
      type: 'dialog',
      dialog: 'sessionBrowser',
    };
  },
  subCommands: chatResumeSubCommands,
};
