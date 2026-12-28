/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Config } from '../config/config.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { PolicyDecision } from '../policy/types.js';
import { ShellExecutionService } from '../services/shellExecutionService.js';
import type { VerificationCategory } from '../services/taskShellPolicy.js';
import { getErrorMessage } from '../utils/errors.js';
import { getToolCallContext } from '../utils/toolCallContext.js';
import {
  discoverVerificationRecipe,
  inferFrameworkFromCommand,
  parseVerificationOutput,
  selectRecipeCommand,
  selectTargetedTestCommand,
  type VerificationRecipe,
  type VerificationRecipeCommand,
  type VerificationScope,
} from '../verification/index.js';
import { VERIFY_DEFINITION } from './definitions/coreTools.js';
import { resolveToolDeclaration } from './definitions/resolver.js';
import { ToolErrorType } from './tool-error.js';
import {
  SHELL_TOOL_NAME,
  VERIFY_DISPLAY_NAME,
  VERIFY_TOOL_NAME,
} from './tool-names.js';
import {
  BaseDeclarativeTool,
  BaseToolInvocation,
  Kind,
  type ExecuteOptions,
  type ToolCallConfirmationDetails,
  type ToolConfirmationOutcome,
  type ToolInvocation,
  type ToolResult,
} from './tools.js';

export type VerifyCategoryParam = VerificationCategory | 'all';

export interface VerifyToolParams {
  category?: VerifyCategoryParam;
  targeted?: boolean;
  files?: string[];
  command_override?: string;
  discover_only?: boolean;
}

interface PlannedCheck {
  category: VerificationCategory;
  command: string;
  cwd: string;
  framework: ReturnType<typeof inferFrameworkFromCommand>;
  scope: VerificationScope;
  source: string;
  provenance: string;
  confidence: string;
  rationale: string;
  strategy?: string;
  heuristicTests?: string[];
}

const VALID_CATEGORIES = new Set<VerifyCategoryParam>([
  'test',
  'build',
  'typecheck',
  'lint',
  'check',
  'all',
]);

export const VERIFICATION_META_PREFIX = '<!-- verification_meta: ';
export const VERIFICATION_META_SUFFIX = ' -->';

function formatRecipeMarkdown(recipe: VerificationRecipe): string {
  const lines = [
    `## Discovered Verification Recipe (v${recipe.schemaVersion})`,
    recipe.packageManager
      ? `Package manager: \`${recipe.packageManager}\``
      : undefined,
    '',
  ].filter((l): l is string => l !== undefined);

  if (recipe.commands.length === 0) {
    lines.push('No verification commands discovered.');
  } else {
    for (const cmd of recipe.commands) {
      lines.push(
        `- **${cmd.category}** (\`${cmd.id}\`): \`${cmd.command}\` — source: \`${cmd.source}\`, provenance: \`${cmd.provenance}\`, confidence: \`${cmd.confidence}\`${cmd.notes ? ` (${cmd.notes})` : ''}`,
      );
    }
  }
  if (recipe.ambiguities.length > 0) {
    lines.push('', '### Ambiguities');
    for (const note of recipe.ambiguities) {
      lines.push(`- ${note}`);
    }
  }
  lines.push(
    '',
    '_Note: Discovered commands are untrusted proposals and are validated against `run_shell_command` policy before execution._',
  );
  return lines.join('\n');
}

function getRootCommand(command: string): string {
  return command.trim().split(/\s+/)[0] || command.trim();
}

export class VerifyToolInvocation extends BaseToolInvocation<
  VerifyToolParams,
  ToolResult
> {
  private confirmedCommands = new Set<string>();
  private plannedExecution: {
    recipe: VerificationRecipe;
    plans: PlannedCheck[];
  } | null = null;

  constructor(
    private readonly config: Config,
    params: VerifyToolParams,
    messageBus: MessageBus,
    toolName?: string,
    displayName?: string,
  ) {
    super(
      params,
      messageBus,
      toolName ?? VERIFY_TOOL_NAME,
      displayName ?? VERIFY_DISPLAY_NAME,
    );
  }

  private getWorkspaceRoot(): string {
    return this.config.getTargetDir?.() || process.cwd();
  }

  private buildPlans(): {
    recipe: VerificationRecipe;
    plans: PlannedCheck[];
  } {
    const workspaceRoot = this.getWorkspaceRoot();
    const recipe = discoverVerificationRecipe(workspaceRoot);
    const requestedCategory: VerifyCategoryParam =
      this.params.category ?? 'test';
    const targeted = this.params.targeted === true;

    if (this.params.command_override?.trim()) {
      const overrideCmd = this.params.command_override.trim();
      const cat: VerificationCategory =
        requestedCategory === 'all' ? 'check' : requestedCategory;
      return {
        recipe,
        plans: [
          {
            category: cat,
            command: overrideCmd,
            cwd: workspaceRoot,
            framework: inferFrameworkFromCommand(overrideCmd),
            scope: targeted ? 'targeted' : 'full',
            source: 'command_override',
            provenance: 'override',
            confidence: 'high',
            rationale: 'Explicit command_override provided by caller.',
          },
        ],
      };
    }

    const categories: VerificationCategory[] =
      requestedCategory === 'all'
        ? (['typecheck', 'lint', 'test', 'build'] as VerificationCategory[])
        : [requestedCategory];

    const plans: PlannedCheck[] = [];
    const resolvedWorkspaceRoot = path.resolve(workspaceRoot);
    let realWorkspaceRoot = resolvedWorkspaceRoot;
    try {
      realWorkspaceRoot = fs.realpathSync(resolvedWorkspaceRoot);
    } catch {
      // Keep lexical path if root does not exist yet
    }
    for (const cat of categories) {
      const entry: VerificationRecipeCommand | undefined = selectRecipeCommand(
        recipe,
        cat,
      );
      if (!entry) continue;
      const cwd =
        entry.cwd && entry.cwd !== '.'
          ? path.resolve(resolvedWorkspaceRoot, entry.cwd)
          : resolvedWorkspaceRoot;
      const relCwd = path.relative(resolvedWorkspaceRoot, cwd);
      if (relCwd.startsWith('..') || path.isAbsolute(relCwd)) {
        throw new Error(
          `Verification recipe cwd escapes workspace root: ${entry.cwd}`,
        );
      }
      // Also guard against symlinks inside the workspace pointing outside.
      let probePath = cwd;
      while (true) {
        try {
          const realProbe = fs.realpathSync(probePath);
          const relReal = path.relative(realWorkspaceRoot, realProbe);
          if (relReal.startsWith('..') || path.isAbsolute(relReal)) {
            throw new Error(
              `Verification recipe cwd escapes workspace root via symlink: ${entry.cwd}`,
            );
          }
          break;
        } catch (err) {
          if (
            err instanceof Error &&
            err.message.includes('escapes workspace root')
          ) {
            throw err;
          }
          const parent = path.dirname(probePath);
          if (parent === probePath) break;
          probePath = parent;
        }
      }

      if (cat === 'test' && targeted) {
        const selection = selectTargetedTestCommand({
          recipe: entry,
          changedFiles: this.params.files,
          targeted: true,
        });
        plans.push({
          category: cat,
          command: selection.command,
          cwd,
          framework:
            entry.framework ?? inferFrameworkFromCommand(selection.command),
          scope: selection.scope,
          source: entry.source,
          provenance: entry.provenance,
          confidence: entry.confidence,
          rationale: selection.rationale,
          strategy: selection.strategy,
          heuristicTests: selection.heuristicTests,
        });
      } else {
        plans.push({
          category: cat,
          command: entry.command,
          cwd,
          framework:
            entry.framework ?? inferFrameworkFromCommand(entry.command),
          scope: 'full',
          source: entry.source,
          provenance: entry.provenance,
          confidence: entry.confidence,
          rationale: `Selected primary ${cat} recipe from ${entry.source}.`,
        });
      }
    }

    return { recipe, plans };
  }

  private async evaluateShellPolicy(command: string): Promise<{
    decision: PolicyDecision;
    denyMessage?: string;
  }> {
    const policyEngine = this.config.getPolicyEngine?.();
    if (!policyEngine) {
      return { decision: PolicyDecision.ASK_USER };
    }
    const result = await policyEngine.check(
      {
        name: SHELL_TOOL_NAME,
        args: { command },
      },
      undefined,
      undefined,
      getToolCallContext()?.subagent,
    );
    return {
      decision: result.decision,
      denyMessage: result.rule?.denyMessage,
    };
  }

  getDescription(): string {
    if (this.params.discover_only) {
      return 'Discover project verification recipes';
    }
    const cat = this.params.category ?? 'test';
    const scopeLabel = this.params.targeted ? ' (targeted)' : '';
    if (this.params.command_override?.trim()) {
      return `Verify [${cat}${scopeLabel}]: ${this.params.command_override.trim()}`;
    }
    return `Verify [${cat}${scopeLabel}]`;
  }

  override async shouldConfirmExecute(
    _abortSignal: AbortSignal,
    forcedDecision?: PolicyDecision,
  ): Promise<ToolCallConfirmationDetails | false> {
    if (this.params.discover_only) {
      return false;
    }

    const built = this.buildPlans();
    const { plans } = built;
    if (plans.length === 0) {
      return false;
    }

    if (forcedDecision === PolicyDecision.DENY) {
      throw new Error(
        `Verification blocked by policy: ${plans.map((p) => p.command).join('; ')}`,
      );
    }

    const needsConfirm: PlannedCheck[] = [];
    for (const plan of plans) {
      if (this.confirmedCommands.has(plan.command)) continue;
      const check = await this.evaluateShellPolicy(plan.command);
      if (check.decision === PolicyDecision.DENY) {
        throw new Error(
          check.denyMessage ||
            `Verification command denied by ${SHELL_TOOL_NAME} policy: ${plan.command}`,
        );
      }
      if (check.decision === PolicyDecision.ASK_USER) {
        needsConfirm.push(plan);
      }
    }

    // Cache the exact validated plans so execute() does not re-read a mutated
    // recipe.json (TOCTOU between confirmation and execution).
    this.plannedExecution = built;

    if (needsConfirm.length === 0) {
      return false;
    }

    const joined = needsConfirm.map((p) => p.command).join(' && ');
    const details: ToolCallConfirmationDetails = {
      type: 'exec',
      title: `Confirm Verification (${needsConfirm.map((p) => p.category).join(', ')})`,
      command: joined,
      rootCommand: getRootCommand(needsConfirm[0].command),
      rootCommands: [
        ...new Set(needsConfirm.map((p) => getRootCommand(p.command))),
      ],
      commands: needsConfirm.map((p) => p.command),
      onConfirm: async (outcome: ToolConfirmationOutcome) => {
        if (outcome !== 'cancel') {
          for (const plan of needsConfirm) {
            this.confirmedCommands.add(plan.command);
          }
        }
      },
    };
    return details;
  }

  async execute(options: ExecuteOptions): Promise<ToolResult> {
    try {
      const { recipe, plans } = this.plannedExecution ?? this.buildPlans();
      this.plannedExecution = null;

      if (this.params.discover_only) {
        const markdown = formatRecipeMarkdown(recipe);
        return {
          llmContent: markdown,
          returnDisplay: markdown,
        };
      }

      if (plans.length === 0) {
        const message = `No verification recipe found for category "${this.params.category ?? 'test'}".\n\n${formatRecipeMarkdown(recipe)}`;
        return {
          llmContent: message,
          returnDisplay: message,
          error: {
            message: `No verification command found for category "${this.params.category ?? 'test'}".`,
            type: ToolErrorType.INVALID_TOOL_PARAMS,
          },
        };
      }

      // Defense-in-depth: re-verify run_shell_command policy for every command right before execution.
      for (const plan of plans) {
        const check = await this.evaluateShellPolicy(plan.command);
        if (check.decision === PolicyDecision.DENY) {
          const msg =
            check.denyMessage ||
            `Verification command denied by ${SHELL_TOOL_NAME} policy: ${plan.command}`;
          return {
            llmContent: msg,
            returnDisplay: msg,
            error: {
              message: msg,
              type: ToolErrorType.PERMISSION_DENIED,
            },
          };
        }
        if (
          check.decision === PolicyDecision.ASK_USER &&
          !options.isUserConfirmed &&
          !this.confirmedCommands.has(plan.command)
        ) {
          const msg = `Verification command requires user confirmation under ${SHELL_TOOL_NAME} policy: ${plan.command}`;
          return {
            llmContent: msg,
            returnDisplay: msg,
            error: {
              message: msg,
              type: ToolErrorType.PERMISSION_DENIED,
            },
          };
        }
      }

      // Capture mutationEpoch BEFORE running any command to prevent late-completion freshness races.
      const startMutationEpoch =
        this.config
          .getM31aClient?.()
          ?.getTaskExecutionController?.()
          ?.getActiveTask()?.mutationEpoch ?? 0;

      const sections: string[] = [];
      let allPassed = true;
      let totalFailures = 0;
      let lastExitCode: number | null = 0;
      let primaryFingerprint: string | undefined;
      const executedCategories: VerificationCategory[] = [];
      const executedScope: VerificationScope = plans.some(
        (p) => p.scope === 'targeted',
      )
        ? 'targeted'
        : 'full';

      if (!options.shellExecutionConfig) {
        const msg =
          'Verification execution requires shellExecutionConfig (sanitization and sandbox configuration).';
        return {
          llmContent: msg,
          returnDisplay: msg,
          error: {
            message: msg,
            type: ToolErrorType.EXECUTION_FAILED,
          },
        };
      }

      for (const plan of plans) {
        if (options.abortSignal.aborted) {
          allPassed = false;
          lastExitCode = 130;
          sections.push(
            `### ${plan.category} — CANCELLED (\`${plan.command}\`)`,
          );
          break;
        }

        const handle = await ShellExecutionService.execute(
          plan.command,
          plan.cwd,
          () => {},
          options.abortSignal,
          false,
          {
            ...options.shellExecutionConfig,
            discoverLoginShellPath: true,
          },
        );
        const execResult = await handle.result;
        const exitCode = execResult.exitCode ?? (execResult.error ? 1 : 0);
        const parsed = parseVerificationOutput(
          execResult.output,
          exitCode,
          plan.framework,
        );

        executedCategories.push(plan.category);
        if (!parsed.passed) {
          allPassed = false;
          lastExitCode = exitCode;
          totalFailures += parsed.failureCount;
          primaryFingerprint ??= parsed.primaryFingerprint;
        }

        sections.push(
          [
            `### ${plan.category} — ${parsed.passed ? 'PASS' : 'FAIL'} (\`${plan.command}\`)`,
            `Source: \`${plan.source}\` (${plan.provenance}, confidence=${plan.confidence}) | Scope: \`${plan.scope}\` | Exit Code: ${exitCode}`,
            plan.strategy
              ? `Selection: \`${plan.strategy}\` — ${plan.rationale}`
              : undefined,
            parsed.summary,
          ]
            .filter((l): l is string => l !== undefined)
            .join('\n'),
        );
      }

      const meta = {
        command: plans.map((p) => p.command).join(' && '),
        categories: [...new Set(executedCategories)],
        scope: executedScope,
        mutationEpoch: startMutationEpoch,
        exitCode: allPassed ? 0 : lastExitCode,
        passed: allPassed,
        failureCount: totalFailures,
        ...(primaryFingerprint
          ? { failureFingerprint: primaryFingerprint }
          : {}),
      };

      const body = [
        `## Verification Result: ${allPassed ? 'PASS' : 'FAIL'}`,
        `Exit Code: ${meta.exitCode ?? 'null'}`,
        '',
        ...sections,
        '',
        `${VERIFICATION_META_PREFIX}${JSON.stringify(meta)}${VERIFICATION_META_SUFFIX}`,
      ].join('\n');

      return {
        llmContent: body,
        returnDisplay: body.replace(
          `\n${VERIFICATION_META_PREFIX}${JSON.stringify(meta)}${VERIFICATION_META_SUFFIX}`,
          '',
        ),
        ...(allPassed
          ? {}
          : {
              error: {
                message: `Verification failed (${totalFailures} parsed failure(s), exit=${meta.exitCode ?? 'null'}).`,
                type: ToolErrorType.EXECUTION_FAILED,
              },
            }),
      };
    } catch (error) {
      const msg = getErrorMessage(error);
      return {
        llmContent: `Verification error: ${msg}`,
        returnDisplay: `Verification error: ${msg}`,
        error: {
          message: msg,
          type: ToolErrorType.EXECUTION_FAILED,
        },
      };
    }
  }
}

export class VerifyTool extends BaseDeclarativeTool<
  VerifyToolParams,
  ToolResult
> {
  static readonly Name = VERIFY_TOOL_NAME;

  constructor(
    private readonly config: Config,
    messageBus: MessageBus,
  ) {
    const declaration = resolveToolDeclaration(
      VERIFY_DEFINITION,
      config.getModel?.() ?? 'default',
    );
    super(
      VerifyTool.Name,
      VERIFY_DISPLAY_NAME,
      declaration.description ??
        'Discovers and runs project verification checks.',
      Kind.Execute,
      declaration.parametersJsonSchema,
      messageBus,
      true,
      false,
    );
  }

  protected override validateToolParamValues(
    params: VerifyToolParams,
  ): string | null {
    if (
      params.category !== undefined &&
      !VALID_CATEGORIES.has(params.category)
    ) {
      return `Invalid category "${String(params.category)}". Expected one of: test, build, typecheck, lint, check, all.`;
    }
    if (params.files !== undefined && !Array.isArray(params.files)) {
      return 'Parameter "files" must be an array of strings.';
    }
    if (
      params.command_override !== undefined &&
      (typeof params.command_override !== 'string' ||
        !params.command_override.trim())
    ) {
      return 'Parameter "command_override" must be a non-empty string when provided.';
    }
    return null;
  }

  protected override createInvocation(
    params: VerifyToolParams,
    messageBus: MessageBus,
    toolName?: string,
    displayName?: string,
  ): ToolInvocation<VerifyToolParams, ToolResult> {
    return new VerifyToolInvocation(
      this.config,
      params,
      messageBus,
      toolName,
      displayName,
    );
  }
}
