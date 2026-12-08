/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { formatSpaceStatusMarkdown } from '../../commands/space.js';
import type {
  Command,
  CommandContext,
  CommandExecutionResponse,
} from './types.js';

export class SpaceCommand implements Command {
  name = 'space';
  description =
    'Inspect and manage the M31A Engineering Workspace (.m31a/.space/)';
  requiresWorkspace = true;

  async execute(
    context: CommandContext,
    args: string[] = [],
  ): Promise<CommandExecutionResponse> {
    const svc = context.agentContext.config.getEngineeringService();
    const sub = args[0] ?? 'status';

    if (sub === 'init') {
      const depthArg = args[1];
      const depth =
        depthArg === 'lightweight' ||
        depthArg === 'standard' ||
        depthArg === 'comprehensive'
          ? depthArg
          : 'standard';
      const result = await svc.initializeProject({ depth });
      return {
        name: this.name,
        data: {
          type: 'message',
          messageType: 'info',
          content: `Initialized Engineering Workspace at ${result.init.spaceDir} (created: ${result.createdDocs.join(', ') || 'none'}).`,
        },
      };
    }

    const summary = await svc.getStatusSummary();
    return {
      name: this.name,
      data: {
        type: 'message',
        messageType: 'info',
        content: formatSpaceStatusMarkdown(summary),
      },
    };
  }
}
