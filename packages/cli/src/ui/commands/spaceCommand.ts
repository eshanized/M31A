/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { createElement } from 'react';
import { getErrorMessage, type Config } from '@m31a/core';
import { formatSpaceStatusMarkdown } from '../../commands/space.js';
import { EngineeringSpaceDialog } from '../components/EngineeringSpaceDialog.js';
import {
  CommandKind,
  type CommandContext,
  type SlashCommand,
  type SlashCommandActionReturn,
} from './types.js';

function getConfig(context: CommandContext): Config | null {
  return context.services.agentContext?.config ?? null;
}

export const spaceSlashCommand: SlashCommand = {
  name: 'space',
  description:
    'Inspect and manage the M31A Engineering Workspace (.m31a/.space/)',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  subCommands: [
    {
      name: 'view',
      description: 'Open interactive Engineering Workspace dialog',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      action: async (
        context: CommandContext,
      ): Promise<SlashCommandActionReturn> => {
        const config = getConfig(context);
        if (!config) {
          return {
            type: 'message',
            messageType: 'error',
            content: 'Configuration is not initialized.',
          };
        }
        const summary = await config.getEngineeringService().getStatusSummary();
        return {
          type: 'custom_dialog',
          component: createElement(EngineeringSpaceDialog, {
            summary,
            onClose: () => context.ui.removeComponent(),
          }),
        };
      },
    },
    {
      name: 'status',
      description: 'Show Engineering Workspace status summary',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      action: async (
        context: CommandContext,
      ): Promise<SlashCommandActionReturn> => {
        const config = getConfig(context);
        if (!config) {
          return {
            type: 'message',
            messageType: 'error',
            content: 'Configuration is not initialized.',
          };
        }
        const summary = await config.getEngineeringService().getStatusSummary();
        return {
          type: 'message',
          messageType: 'info',
          content: formatSpaceStatusMarkdown(summary),
        };
      },
    },
    {
      name: 'init',
      description: 'Initialize .m31a/.space/ safely from repository evidence',
      kind: CommandKind.BUILT_IN,
      autoExecute: false,
      action: async (
        context: CommandContext,
        args: string,
      ): Promise<SlashCommandActionReturn> => {
        const config = getConfig(context);
        if (!config) {
          return {
            type: 'message',
            messageType: 'error',
            content: 'Configuration is not initialized.',
          };
        }
        try {
          const depthArg = args.trim();
          const depth =
            depthArg === 'lightweight' ||
            depthArg === 'standard' ||
            depthArg === 'comprehensive'
              ? depthArg
              : 'standard';
          const result = await config
            .getEngineeringService()
            .initializeProject({
              depth,
            });
          return {
            type: 'message',
            messageType: 'info',
            content: `Initialized Engineering Workspace at ${result.init.spaceDir}\nCreated docs: ${result.createdDocs.join(', ') || 'none'}\nPreserved .m31a entries: ${result.init.preservedM31aEntries.join(', ') || 'none'}\nConsistency findings: ${result.consistencyFindings.length}`,
          };
        } catch (error) {
          return {
            type: 'message',
            messageType: 'error',
            content: `Failed to initialize workspace: ${getErrorMessage(error)}`,
          };
        }
      },
    },
    {
      name: 'consistency',
      description: 'Check cross-document and requirement consistency',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      action: async (
        context: CommandContext,
      ): Promise<SlashCommandActionReturn> => {
        const config = getConfig(context);
        if (!config) {
          return {
            type: 'message',
            messageType: 'error',
            content: 'Configuration is not initialized.',
          };
        }
        const findings = await config
          .getEngineeringService()
          .specifications.runConsistencyChecks();
        return {
          type: 'message',
          messageType: 'info',
          content:
            findings.length === 0
              ? 'No cross-document inconsistencies detected.'
              : findings
                  .map(
                    (f) =>
                      `- [${f.severity.toUpperCase()}] ${f.id}: ${f.inconsistency}`,
                  )
                  .join('\n'),
        };
      },
    },
    {
      name: 'stale',
      description: 'Detect stale specifications and stale validation evidence',
      kind: CommandKind.BUILT_IN,
      autoExecute: true,
      action: async (
        context: CommandContext,
      ): Promise<SlashCommandActionReturn> => {
        const config = getConfig(context);
        if (!config) {
          return {
            type: 'message',
            messageType: 'error',
            content: 'Configuration is not initialized.',
          };
        }
        const svc = config.getEngineeringService();
        const [staleSpecs, staleVals] = await Promise.all([
          svc.governance.detectStaleSpecifications(),
          svc.validation.listStaleValidations(),
        ]);
        return {
          type: 'message',
          messageType: 'info',
          content: [
            `Stale specifications: ${staleSpecs.length}`,
            ...staleSpecs.map((s) => `- ${s.relativePath}: ${s.reason}`),
            `Stale validations: ${staleVals.length}`,
            ...staleVals.map(
              (v) =>
                `- ${v.validationId} (${v.checkName}): changed [${v.changedFiles.join(', ')}]`,
            ),
          ].join('\n'),
        };
      },
    },
  ],
  action: async (
    context: CommandContext,
    args: string,
  ): Promise<SlashCommandActionReturn> => {
    const config = getConfig(context);
    if (!config) {
      return {
        type: 'message',
        messageType: 'error',
        content: 'Configuration is not initialized.',
      };
    }

    const trimmed = args.trim();
    if (!trimmed) {
      const summary = await config.getEngineeringService().getStatusSummary();
      if (config.isInteractive()) {
        return {
          type: 'custom_dialog',
          component: createElement(EngineeringSpaceDialog, {
            summary,
            onClose: () => context.ui.removeComponent(),
          }),
        };
      }
      return {
        type: 'message',
        messageType: 'info',
        content: formatSpaceStatusMarkdown(summary),
      };
    }

    return {
      type: 'message',
      messageType: 'info',
      content:
        'Usage: /space [view | status | init [lightweight|standard|comprehensive] | consistency | stale]',
    };
  },
};
