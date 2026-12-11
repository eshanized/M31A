/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as path from 'node:path';
import {
  formatImpactReportMarkdown,
  validatePath,
  IMPACT_ANALYSIS_TOOL_NAME,
  IMPACT_PARAM_EXPLAIN_TARGET,
  IMPACT_PARAM_MAX_RESULTS,
  IMPACT_PARAM_MODE,
  IMPACT_PARAM_STAGED,
  IMPACT_PARAM_TARGET,
  PARAM_FILE_PATH,
  type Config,
  type ImpactReport,
  type ToolActionReturn,
} from '@m31a/core';
import { MessageType } from '../types.js';
import {
  CommandKind,
  type CommandContext,
  type SlashCommand,
} from './types.js';
import {
  buildImpactAnalystPrompt,
  buildImpactInvestigationPrompt,
} from './impactAnalystPrompt.js';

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

/**
 * Pre-flight workspace-boundary check for the AI path. When configuration is
 * available, enforce the same boundary as the deterministic path before
 * scheduling the tool. When it is not available (or is only partially
 * initialized), defer to the Impact tool itself, which re-validates the path
 * against the indexed workspace roots at execution time.
 */
function aiFileArgAllowed(context: CommandContext, rawPath: string): boolean {
  const config = getConfig(context);
  if (!config) {
    return true;
  }
  try {
    const { error } = validateWorkspacePath(config, rawPath);
    if (error) {
      addError(context, error);
      return false;
    }
  } catch {
    return true;
  }
  return true;
}

interface ParsedImpactArgs {
  positionals: string[];
  compact: boolean;
  json: boolean;
  staged: boolean;
  maxResults?: number;
  error?: string;
}

function parsePositiveMaxResults(rawValue: string | undefined): {
  value?: number;
  error?: string;
} {
  const parsed = rawValue ? Number(rawValue) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return {
      error: 'Invalid --max-results value. Expected a positive integer.',
    };
  }
  return { value: parsed };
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
      const parsedMax = parsePositiveMaxResults(rawValue);
      if (parsedMax.error) {
        return {
          positionals,
          compact,
          json,
          staged,
          error: parsedMax.error,
        };
      }
      maxResults = parsedMax.value;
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

/**
 * Extracts known flags from the edges of a natural-language request so the
 * remaining argument text stays an intelligible sentence (flags in the
 * middle of the sentence are left as ordinary text). Unknown leading or
 * trailing `--flags` are errors, matching subcommand behavior.
 */
interface EdgeFlagParse {
  text: string;
  compact: boolean;
  json: boolean;
  staged: boolean;
  maxResults?: number;
  error?: string;
}

function parseEdgeFlags(rawArgs: string): EdgeFlagParse {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  let compact = false;
  let json = false;
  let staged = false;
  let maxResults: number | undefined;

  const unknownFlag = (token: string): EdgeFlagParse => ({
    text: tokens.join(' '),
    compact,
    json,
    staged,
    maxResults,
    error: `Unknown /impact flag "${token}". Supported: --compact, --max-results <n>, --json, --staged.`,
  });

  // Leading flags, e.g. `/impact --compact what if ...`.
  while (tokens.length > 0) {
    const token = tokens[0];
    if (token === '--compact' || token === '--json' || token === '--staged') {
      if (token === '--compact') compact = true;
      if (token === '--json') json = true;
      if (token === '--staged') staged = true;
      tokens.shift();
    } else if (token === '--max-results') {
      const parsedMax = parsePositiveMaxResults(tokens[1]);
      if (parsedMax.error)
        return { text: '', compact, json, staged, error: parsedMax.error };
      maxResults = parsedMax.value;
      tokens.splice(0, 2);
    } else if (token.startsWith('--max-results=')) {
      const parsedMax = parsePositiveMaxResults(
        token.slice('--max-results='.length),
      );
      if (parsedMax.error)
        return { text: '', compact, json, staged, error: parsedMax.error };
      maxResults = parsedMax.value;
      tokens.shift();
    } else if (token.startsWith('--')) {
      return unknownFlag(token);
    } else {
      break;
    }
  }

  // Trailing flags, e.g. `/impact what if ... --compact`.
  while (tokens.length > 0) {
    const token = tokens[tokens.length - 1];
    if (token === '--compact' || token === '--json' || token === '--staged') {
      if (token === '--compact') compact = true;
      if (token === '--json') json = true;
      if (token === '--staged') staged = true;
      tokens.pop();
    } else if (token === '--max-results') {
      const parsedMax = parsePositiveMaxResults(tokens[tokens.length - 2]);
      if (parsedMax.error)
        return { text: '', compact, json, staged, error: parsedMax.error };
      maxResults = parsedMax.value;
      tokens.pop();
      tokens.pop();
    } else if (token.startsWith('--max-results=')) {
      const parsedMax = parsePositiveMaxResults(
        token.slice('--max-results='.length),
      );
      if (parsedMax.error)
        return { text: '', compact, json, staged, error: parsedMax.error };
      maxResults = parsedMax.value;
      tokens.pop();
    } else if (token.startsWith('--')) {
      return unknownFlag(token);
    } else {
      break;
    }
  }

  return { text: tokens.join(' '), compact, json, staged, maxResults };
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

function maxResultsToolArg(
  maxResults: number | undefined,
): Record<string, unknown> {
  return maxResults === undefined
    ? {}
    : { [IMPACT_PARAM_MAX_RESULTS]: maxResults };
}

/**
 * Schedule a deterministic diff query, then submit the analyst instructions
 * so the active model interprets the tool result already present in the
 * conversation. No model or provider is instantiated here; the scheduled
 * tool and the follow-up prompt run through the existing M31A pipeline.
 */
function diffToolAction(parsed: {
  staged: boolean;
  compact: boolean;
  maxResults?: number;
}): ToolActionReturn {
  return {
    type: 'tool',
    toolName: IMPACT_ANALYSIS_TOOL_NAME,
    toolArgs: {
      [IMPACT_PARAM_MODE]: 'diff',
      ...(parsed.staged ? { [IMPACT_PARAM_STAGED]: true } : {}),
      ...maxResultsToolArg(parsed.maxResults),
    },
    postSubmitPrompt: buildImpactAnalystPrompt(
      parsed.staged
        ? 'the staged Git changes'
        : 'the current working-tree Git changes',
      { compact: parsed.compact, maxResults: parsed.maxResults },
    ),
  };
}

async function runDeterministicDiff(
  context: CommandContext,
  parsed: ParsedImpactArgs,
): Promise<void> {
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
    if (parsed.positionals.length > 0) {
      addError(
        context,
        'Usage: /impact status [--compact] [--max-results <n>] [--json]',
      );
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
  action: async (context, args = '') => {
    const tokens = args.trim().split(/\s+/).filter(Boolean);
    let forceRebuild = false;
    for (const token of tokens) {
      if (token === '--rebuild') {
        forceRebuild = true;
      } else {
        addError(
          context,
          `Unknown /impact index argument "${token}". Usage: /impact index [--rebuild]`,
        );
        return;
      }
    }
    const config = getConfig(context);
    if (!config) {
      addError(context, 'Configuration is not initialized.');
      return;
    }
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
    'AI impact analysis for changing a file (deterministic report with --json): /impact file <path> [--compact] [--max-results <n>] [--json]',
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
    if (!target || parsed.positionals.length > 1) {
      addError(context, 'Usage: /impact file <path>');
      return;
    }
    if (parsed.json) {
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
      return;
    }
    if (!aiFileArgAllowed(context, target)) {
      return;
    }
    return {
      type: 'tool',
      toolName: IMPACT_ANALYSIS_TOOL_NAME,
      toolArgs: {
        [IMPACT_PARAM_MODE]: 'file',
        [PARAM_FILE_PATH]: target,
        ...maxResultsToolArg(parsed.maxResults),
      },
      postSubmitPrompt: buildImpactAnalystPrompt(
        `changing the file \`${target}\``,
        { compact: parsed.compact, maxResults: parsed.maxResults },
      ),
    } satisfies ToolActionReturn;
  },
};

const symbolSubCommand: SlashCommand = {
  name: 'symbol',
  description:
    'AI impact analysis for a symbol and its dependents (deterministic report with --json): /impact symbol <name> [file] [--compact] [--max-results <n>] [--json]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context, args) => {
    const parsed = parseImpactArgs(args);
    if (parsed.error) {
      addError(context, parsed.error);
      return;
    }
    if (parsed.positionals.length === 0 || parsed.positionals.length > 2) {
      addError(context, 'Usage: /impact symbol <name> [file_path]');
      return;
    }
    const [symbol, fileArg] = parsed.positionals;
    if (parsed.json) {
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
      return;
    }
    if (fileArg && !aiFileArgAllowed(context, fileArg)) {
      return;
    }
    return {
      type: 'tool',
      toolName: IMPACT_ANALYSIS_TOOL_NAME,
      toolArgs: {
        [IMPACT_PARAM_MODE]: 'symbol',
        [IMPACT_PARAM_TARGET]: symbol,
        ...(fileArg ? { [PARAM_FILE_PATH]: fileArg } : {}),
        ...maxResultsToolArg(parsed.maxResults),
      },
      postSubmitPrompt: buildImpactAnalystPrompt(
        fileArg
          ? `changing the symbol \`${symbol}\` in \`${fileArg}\``
          : `changing the symbol \`${symbol}\``,
        { compact: parsed.compact, maxResults: parsed.maxResults },
      ),
    } satisfies ToolActionReturn;
  },
};

const diffSubCommand: SlashCommand = {
  name: 'diff',
  description:
    'AI impact analysis of current git changes (deterministic report with --json): /impact diff [--staged] [--compact] [--max-results <n>] [--json]',
  kind: CommandKind.BUILT_IN,
  autoExecute: true,
  action: async (context, args) => {
    const parsed = parseImpactArgs(args, { allowStaged: true });
    if (parsed.error) {
      addError(context, parsed.error);
      return;
    }
    if (parsed.positionals.length > 0) {
      addError(
        context,
        'Usage: /impact diff [--staged] [--compact] [--max-results <n>] [--json]',
      );
      return;
    }
    if (parsed.json) {
      await runDeterministicDiff(context, parsed);
      return;
    }
    return diffToolAction(parsed);
  },
};

const explainSubCommand: SlashCommand = {
  name: 'explain',
  description:
    'AI explanation of the dependency chain between two files or symbols (deterministic report with --json): /impact explain <source> <target> [--compact] [--max-results <n>] [--json]',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  requiresArgs: true,
  action: async (context, args) => {
    const parsed = parseImpactArgs(args);
    if (parsed.error) {
      addError(context, parsed.error);
      return;
    }
    if (parsed.positionals.length !== 2) {
      addError(context, 'Usage: /impact explain <source> <target>');
      return;
    }
    const [source, target] = parsed.positionals;
    if (parsed.json) {
      await runImpactQuery(
        context,
        (config) =>
          config.getImpactService().explainDependency({
            source,
            target,
          }),
        parsed,
      );
      return;
    }
    return {
      type: 'tool',
      toolName: IMPACT_ANALYSIS_TOOL_NAME,
      toolArgs: {
        [IMPACT_PARAM_MODE]: 'explain',
        [IMPACT_PARAM_TARGET]: source,
        [IMPACT_PARAM_EXPLAIN_TARGET]: target,
        ...maxResultsToolArg(parsed.maxResults),
      },
      postSubmitPrompt: buildImpactAnalystPrompt(
        `the dependency relationship from \`${source}\` to \`${target}\``,
        { compact: parsed.compact, maxResults: parsed.maxResults },
      ),
    } satisfies ToolActionReturn;
  },
};

const impactSubCommands: SlashCommand[] = [
  statusSubCommand,
  indexSubCommand,
  fileSubCommand,
  symbolSubCommand,
  diffSubCommand,
  explainSubCommand,
];

export const impactCommand: SlashCommand = {
  name: 'impact',
  description:
    'AI-powered impact analysis of Git changes, a file, a symbol, a dependency chain, or a natural-language request (deterministic: status, index, --json).',
  kind: CommandKind.BUILT_IN,
  autoExecute: false,
  subCommands: impactSubCommands,
  action: async (context, args = '') => {
    const trimmed = (args ?? '').trim();

    // Bare `/impact` (and flag-only variants) analyses the working-tree
    // changes; the deterministic report is still available with --json.
    if (!trimmed) {
      return diffToolAction({
        staged: false,
        compact: false,
        maxResults: undefined,
      });
    }

    const [first, ...rest] = trimmed.split(/\s+/);
    const matched = impactSubCommands.find((c) => c.name === first);
    if (matched?.action) {
      // The slash-command processor normally routes explicit subcommands
      // directly to their action; returning the subcommand result here keeps
      // direct invocation of the parent action (and non-UI hosts) working.
      return matched.action(context, rest.join(' '));
    }

    // Anything else is a natural-language impact request, optionally framed
    // by known flags at either edge.
    const edge = parseEdgeFlags(trimmed);
    if (edge.error) {
      addError(context, edge.error);
      return;
    }
    if (!edge.text) {
      const parsed: ParsedImpactArgs = {
        positionals: [],
        compact: edge.compact,
        json: edge.json,
        staged: edge.staged,
        maxResults: edge.maxResults,
      };
      if (edge.json) {
        await runDeterministicDiff(context, parsed);
        return;
      }
      return diffToolAction(parsed);
    }
    if (edge.json) {
      addError(
        context,
        '--json cannot be combined with a natural-language /impact request. Use a subcommand (file, symbol, diff, or explain) with --json for the deterministic JSON report, or omit --json for AI analysis.',
      );
      return;
    }
    return {
      type: 'submit_prompt',
      content: buildImpactInvestigationPrompt(edge.text, {
        compact: edge.compact,
        maxResults: edge.maxResults,
      }),
    };
  },
};
