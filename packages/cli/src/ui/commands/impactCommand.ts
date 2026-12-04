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

interface ParsedImpactArgs {
  positionals: string[];
  compact: boolean;
  json: boolean;
  staged: boolean;
  maxResults?: number;
  error?: string;
}

function parseImpactArgs(
  rawArgs: string,
  options: { allowStaged?: boolean } = {},
): ParsedImpactArgs {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  const positionals: string[] = [];
  let compact = false;
  let json = false;
  let staged = false;
  let maxResults: number | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '--compact') {
      compact = true;
    } else if (token === '--json') {
      json = true;
    } else if (token === '--staged' && options.allowStaged) {
      staged = true;
    } else if (
      token === '--max-results' ||
      token.startsWith('--max-results=')
    ) {
      const rawValue =
        token === '--max-results'
          ? tokens[++i]
          : token.slice('--max-results='.length);
      const parsed = rawValue ? Number(rawValue) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return {
          positionals,
          compact,
          json,
          staged,
          error: 'Invalid --max-results value. Expected a positive integer.',
        };
      }
      maxResults = parsed;
    } else if (token.startsWith('--')) {
      return {
        positionals,
        compact,
        json,
        staged,
        error: `Unknown /impact flag "${token}". Supported: --compact, --max-results <n>, --json${options.allowStaged ? ', --staged' : ''}.`,
      };
    } else {
      positionals.push(token);
    }
  }

  return { positionals, compact, json, staged, maxResults };
}

async function runImpactQuery(
  context: CommandContext,
  runner: (config: Config) => Promise<ImpactReport>,
  formatOptions: {
    compact?: boolean;
    json?: boolean;
    maxResults?: number;
  } = {},
): Promise<void> {
  const config = getConfig(context);
  if (!config) {
    addError(context, 'Configuration is not initialized.');
    return;
  }
  try {
    const report = await runner(config);
    const output = formatOptions.json
      ? JSON.stringify(report, null, 2)
      : formatImpactReportMarkdown(report, {
          compact: formatOptions.compact,
          maxResults: formatOptions.maxResults,
        });
    addInfo(context, output);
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
  action: async (context, args = '') => {
    const parsed = parseImpactArgs(args);
    if (parsed.error) {
      addError(context, parsed.error);
      return;
    }
    await runImpactQuery(
      context,
      (config) => config.getImpactService().getStatus({ refresh: true }),
      parsed,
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
  description:
    'Analyze blast radius of changing a file: /impact file <path> [--compact] [--max-results <n>] [--json]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context, args) => {
    const parsed = parseImpactArgs(args);
    if (parsed.error) {
      addError(context, parsed.error);
      return;
    }
    const target = parsed.positionals[0];
    if (!target) {
      addError(context, 'Usage: /impact file <path>');
      return;
    }
    await runImpactQuery(
      context,
      (config) => {
        const { resolvedPath, error } = validateWorkspacePath(config, target);
        if (error) {
          throw new Error(error);
        }
        return config.getImpactService().analyzeFile({
          filePath: resolvedPath,
          maxResults: parsed.maxResults,
        });
      },
      parsed,
    );
  },
};

const symbolSubCommand: SlashCommand = {
  name: 'symbol',
  description:
    'Analyze callers and references of a symbol: /impact symbol <name> [file] [--compact] [--max-results <n>] [--json]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context, args) => {
    const parsed = parseImpactArgs(args);
    if (parsed.error) {
      addError(context, parsed.error);
      return;
    }
    if (parsed.positionals.length === 0) {
      addError(context, 'Usage: /impact symbol <name> [file_path]');
      return;
    }
    const [symbol, fileArg] = parsed.positionals;
    await runImpactQuery(
      context,
      (config) => {
        let filePath: string | undefined;
        if (fileArg) {
          const { resolvedPath, error } = validateWorkspacePath(
            config,
            fileArg,
          );
          if (error) {
            throw new Error(error);
          }
          filePath = resolvedPath;
        }
        return config.getImpactService().analyzeSymbol({
          symbol,
          filePath,
          maxResults: parsed.maxResults,
        });
      },
      parsed,
    );
  },
};

const diffSubCommand: SlashCommand = {
  name: 'diff',
  description:
    'Analyze impact of current git changes: /impact diff [--staged] [--compact] [--max-results <n>] [--json]',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context, args) => {
    const parsed = parseImpactArgs(args, { allowStaged: true });
    if (parsed.error) {
      addError(context, parsed.error);
      return;
    }
    await runImpactQuery(
      context,
      (config) =>
        config.getImpactService().analyzeDiff({
          staged: parsed.staged,
          repoRoot: config.getTargetDir(),
          maxResults: parsed.maxResults,
        }),
      parsed,
    );
  },
};

const explainSubCommand: SlashCommand = {
  name: 'explain',
  description:
    'Explain dependency chain between two files or symbols: /impact explain <source> <target> [--compact] [--max-results <n>] [--json]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context, args) => {
    const parsed = parseImpactArgs(args);
    if (parsed.error) {
      addError(context, parsed.error);
      return;
    }
    if (parsed.positionals.length < 2) {
      addError(context, 'Usage: /impact explain <source> <target>');
      return;
    }
    const [source, target] = parsed.positionals;
    await runImpactQuery(
      context,
      (config) =>
        config.getImpactService().explainDependency({
          source,
          target,
        }),
      parsed,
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
    if (!trimmed || trimmed.startsWith('--')) {
      await statusSubCommand.action?.(context, trimmed);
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
