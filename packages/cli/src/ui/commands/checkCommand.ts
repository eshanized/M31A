/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import {
  discoverVerificationRecipe,
  VERIFY_PARAM_CATEGORY,
  VERIFY_PARAM_DISCOVER_ONLY,
  VERIFY_PARAM_TARGETED,
  VERIFY_TOOL_NAME,
  type VerificationCategory,
  type VerificationRecipe,
} from '@m31a/core';
import {
  CommandKind,
  type CommandContext,
  type SlashCommand,
  type SlashCommandActionReturn,
} from './types.js';

type CheckCategoryArg = VerificationCategory | 'all' | 'recipe';

const CHECK_ARG_MAP = new Map<string, CheckCategoryArg>([
  ['test', 'test'],
  ['build', 'build'],
  ['typecheck', 'typecheck'],
  ['lint', 'lint'],
  ['check', 'check'],
  ['all', 'all'],
  ['recipe', 'recipe'],
]);

function formatRecipeSummary(recipe: VerificationRecipe): string {
  const lines = [
    `Verification Recipe (v${recipe.schemaVersion})`,
    recipe.packageManager
      ? `Package manager: ${recipe.packageManager}`
      : undefined,
    '',
  ].filter((line): line is string => line !== undefined);

  if (recipe.commands.length === 0) {
    lines.push('No verification commands discovered.');
  } else {
    for (const cmd of recipe.commands) {
      lines.push(
        `- ${cmd.category} (${cmd.id}): ${cmd.command} [${cmd.source}, ${cmd.provenance}, confidence=${cmd.confidence}]`,
      );
    }
  }
  if (recipe.ambiguities.length > 0) {
    lines.push('', 'Ambiguities:');
    for (const note of recipe.ambiguities) {
      lines.push(`- ${note}`);
    }
  }
  lines.push(
    '',
    'Discovered commands are proposals validated against run_shell_command policy before execution.',
  );
  return lines.join('\n');
}

export function parseCheckArgs(rawArgs: string): {
  target: CheckCategoryArg;
  targeted: boolean;
  json: boolean;
  error?: string;
} {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  let target: CheckCategoryArg = 'test';
  let targeted = false;
  let json = false;
  let sawTarget = false;

  for (const token of tokens) {
    if (token === '--targeted') {
      targeted = true;
      continue;
    }
    if (token === '--json') {
      json = true;
      continue;
    }
    const matchedTarget = !sawTarget ? CHECK_ARG_MAP.get(token) : undefined;
    if (matchedTarget) {
      target = matchedTarget;
      sawTarget = true;
      continue;
    }
    return {
      target,
      targeted,
      json,
      error: `Unknown /check argument "${token}". Usage: /check [test|typecheck|lint|build|check|all|recipe] [--targeted] [--json]`,
    };
  }

  return { target, targeted, json };
}

export const checkCommand: SlashCommand = {
  name: 'check',
  description:
    'Discover or run project verification checks (test, typecheck, lint, build, check, all, recipe)',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (
    context: CommandContext,
    args: string,
  ): Promise<SlashCommandActionReturn> => {
    const parsed = parseCheckArgs(args);
    if (parsed.error) {
      return {
        type: 'message',
        messageType: 'error',
        content: parsed.error,
      };
    }

    if (parsed.target === 'recipe') {
      const workspaceRoot =
        context.services.agentContext?.config?.getTargetDir?.() ||
        process.cwd();
      const recipe = discoverVerificationRecipe(workspaceRoot);
      return {
        type: 'message',
        messageType: 'info',
        content: parsed.json
          ? JSON.stringify(recipe, null, 2)
          : formatRecipeSummary(recipe),
      };
    }

    return {
      type: 'tool',
      toolName: VERIFY_TOOL_NAME,
      toolArgs: {
        [VERIFY_PARAM_CATEGORY]: parsed.target,
        ...(parsed.targeted ? { [VERIFY_PARAM_TARGETED]: true } : {}),
        ...(parsed.json ? { [VERIFY_PARAM_DISCOVER_ONLY]: false } : {}),
      },
    };
  },
};
