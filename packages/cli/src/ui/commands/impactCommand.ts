/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import {
  formatImpactReportMarkdown,
  validatePath,
  type Config,
  type ImpactReport,
} from '@m31a/core';
import { MessageType } from '../types.js';
import {
  CommandKind,
  type CommandContext,
  type SlashCommand,
} from './types.js';

function getConfig(context: CommandContext): Config | null {
  return context.services.agentContext?.config ?? null;
}

function addError(context: CommandContext, text: string): void {
  context.ui.addItem({
    type: MessageType.ERROR,
    text,
  });
}

function addInfo(context: CommandContext, text: string): void {
  context.ui.addItem({
    type: MessageType.INFO,
    text,
  });
}

function validateWorkspacePath(
  config: Config,
  rawPath: string,
): {
  resolvedPath: string;
  error: string | null;
} {
  const pathCheck = validatePath(rawPath);
  if (!pathCheck.isValid) {
    return {
      resolvedPath: rawPath,
      error: `Invalid path: ${pathCheck.error}`,
    };
  }
  const resolved = path.resolve(config.getTargetDir(), rawPath);
  const accessError = config.validatePathAccess(resolved, 'read');
  return { resolvedPath: resolved, error: accessError };
}

async function runImpactQuery(
  context: CommandContext,
  runner: (config: Config) => Promise<ImpactReport>,
): Promise<void> {
  const config = getConfig(context);
  if (!config) {
    addError(context, 'Configuration is not initialized.');
    return;
  }
  try {
    const report = await runner(config);
    addInfo(context, formatImpactReportMarkdown(report));
  } catch (error) {
    addError(
      context,
      `Impact analysis failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const statusSubCommand: SlashCommand = {
  name: 'status',
  description: 'Show M31A Impact index coverage and workspace status.',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context) => {
    await runImpactQuery(context, (config) =>
      config.getImpactService().getStatus({ refresh: true }),
    );
  },
};

const indexSubCommand: SlashCommand = {
  name: 'index',
  description: 'Build or refresh the workspace semantic dependency index.',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context, args) => {
    const config = getConfig(context);
    if (!config) {
      addError(context, 'Configuration is not initialized.');
      return;
    }
    const forceRebuild = args.trim().split(/\s+/).includes('--rebuild');
    try {
      const stats = await config.getImpactService().syncIndex({ forceRebuild });
      addInfo(
        context,
        `M31A Impact index synchronized: ${stats.indexedFiles} file(s) indexed (${stats.parsedFiles} parsed, ${stats.reusedCachedFiles} cached, ${stats.removedFiles} removed, ${stats.unsupportedFiles} unsupported, ${stats.skippedIgnored} ignored, ${stats.skippedSymlinkEscapes} symlink escape(s) blocked).`,
      );
    } catch (error) {
      addError(
        context,
        `Impact indexing failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
};

const fileSubCommand: SlashCommand = {
  name: 'file',
  description: 'Analyze blast radius of changing a file: /impact file <path>',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context, args) => {
    const target = args.trim();
    if (!target) {
      addError(context, 'Usage: /impact file <path>');
      return;
    }
    await runImpactQuery(context, (config) => {
      const { resolvedPath, error } = validateWorkspacePath(config, target);
      if (error) {
        throw new Error(error);
      }
      return config.getImpactService().analyzeFile({ filePath: resolvedPath });
    });
  },
};

const symbolSubCommand: SlashCommand = {
  name: 'symbol',
  description:
    'Analyze callers and references of a symbol: /impact symbol <name> [file]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context, args) => {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      addError(context, 'Usage: /impact symbol <name> [file_path]');
      return;
    }
    const [symbol, fileArg] = parts;
    await runImpactQuery(context, (config) => {
      let filePath: string | undefined;
      if (fileArg) {
        const { resolvedPath, error } = validateWorkspacePath(config, fileArg);
        if (error) {
          throw new Error(error);
        }
        filePath = resolvedPath;
      }
      return config.getImpactService().analyzeSymbol({ symbol, filePath });
    });
  },
};

const diffSubCommand: SlashCommand = {
  name: 'diff',
  description: 'Analyze impact of current git changes: /impact diff [--staged]',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context, args) => {
    const tokens = args.trim().split(/\s+/).filter(Boolean);
    const staged = tokens.includes('--staged');
    await runImpactQuery(context, (config) =>
      config.getImpactService().analyzeDiff({
        staged,
        repoRoot: config.getTargetDir(),
      }),
    );
  },
};

const explainSubCommand: SlashCommand = {
  name: 'explain',
  description:
    'Explain dependency chain between two files or symbols: /impact explain <source> <target>',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context, args) => {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) {
      addError(context, 'Usage: /impact explain <source> <target>');
      return;
    }
    const [source, target] = parts;
    await runImpactQuery(context, (config) =>
      config.getImpactService().explainDependency({ source, target }),
    );
  },
};

export const impactCommand: SlashCommand = {
  name: 'impact',
  description:
    'Run native code-intelligence and dependency impact analysis (status, index, file, symbol, diff, explain).',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  subCommands: [
    statusSubCommand,
    indexSubCommand,
    fileSubCommand,
    symbolSubCommand,
    diffSubCommand,
    explainSubCommand,
  ],
  action: async (context, args) => {
    const trimmed = args.trim();
    if (!trimmed) {
      await statusSubCommand.action?.(context, '');
      return;
    }
    const [sub, ...rest] = trimmed.split(/\s+/);
    const restStr = rest.join(' ');
    const matched = impactCommand.subCommands?.find((c) => c.name === sub);
    if (matched?.action) {
      await matched.action(context, restStr);
      return;
    }
    addError(
      context,
      `Unknown /impact subcommand "${sub}". Available: status, index, file, symbol, diff, explain.`,
    );
  },
};
