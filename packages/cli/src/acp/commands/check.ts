/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import {
  discoverVerificationRecipe,
  selectRecipeCommand,
  type VerificationCategory,
} from '@m31a/core';
import type {
  Command,
  CommandContext,
  CommandExecutionResponse,
} from './types.js';

const CATEGORY_MAP = new Map<string, VerificationCategory>([
  ['test', 'test'],
  ['build', 'build'],
  ['typecheck', 'typecheck'],
  ['lint', 'lint'],
  ['check', 'check'],
]);

export class CheckCommand implements Command {
  readonly name = 'check';
  readonly description =
    'Show discovered project verification recipes (test, typecheck, lint, build, check, all, recipe)';
  readonly requiresWorkspace = true;

  async execute(
    context: CommandContext,
    args: string[] = [],
  ): Promise<CommandExecutionResponse> {
    const json = args.includes('--json');
    const positional = args.filter((a) => !a.startsWith('--'));
    const target = positional[0] ?? 'recipe';

    const isMetaTarget = target === 'all' || target === 'recipe';
    const category = CATEGORY_MAP.get(target);
    if (!isMetaTarget && !category) {
      return {
        name: this.name,
        data: `Unknown /check argument "${target}". Usage: /check [test|typecheck|lint|build|check|all|recipe] [--json]`,
      };
    }

    const workspaceRoot =
      context.agentContext.config.getTargetDir?.() || process.cwd();
    const recipe = discoverVerificationRecipe(workspaceRoot);

    if (isMetaTarget) {
      if (json) {
        return { name: this.name, data: recipe };
      }
      const lines = [
        `Verification Recipe (v${recipe.schemaVersion})`,
        recipe.packageManager
          ? `Package manager: ${recipe.packageManager}`
          : undefined,
        '',
        ...(recipe.commands.length === 0
          ? ['No verification commands discovered.']
          : recipe.commands.map(
              (cmd) =>
                `- ${cmd.category} (${cmd.id}): ${cmd.command} [${cmd.source}, ${cmd.provenance}, confidence=${cmd.confidence}]`,
            )),
        '',
        'Discovered commands are proposals validated against run_shell_command policy before execution.',
      ].filter((l): l is string => l !== undefined);
      return { name: this.name, data: lines.join('\n') };
    }

    const selected = category
      ? selectRecipeCommand(recipe, category)
      : undefined;
    if (!selected) {
      return {
        name: this.name,
        data: json
          ? { category: target, found: false, recipe }
          : `No verification command discovered for category "${target}".`,
      };
    }

    return {
      name: this.name,
      data: json
        ? { category: target, found: true, command: selected }
        : `${selected.category}: ${selected.command} [${selected.source}, ${selected.provenance}, confidence=${selected.confidence}]`,
    };
  }
}
