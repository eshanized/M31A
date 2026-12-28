import {
  MAX_SUBAGENT_DEPTH,
  type AgentLoopContext,
} from '../config/agent-loop-context.js';
import { reportError } from '../utils/errorReporting.js';
import { randomUUID } from 'node:crypto';
import { ApprovalMode } from '../policy/types.js';
import { M31aChat, StreamEventType } from '../core/m31aChat.js';
import {
  type Content,
  type Part,
  type FunctionCall,
  type FunctionDeclaration,
} from '@m31a/genai';
import { ToolRegistry } from '../tools/tool-registry.js';
import { PromptRegistry } from '../prompts/prompt-registry.js';
import { ResourceRegistry } from '../resources/resource-registry.js';
import {
  type AnyDeclarativeTool,
  ToolConfirmationOutcome,
  Kind,
} from '../tools/tools.js';
import {
  DiscoveredMCPTool,
  isMcpToolName,
  parseMcpToolName,
  MCP_TOOL_PREFIX,
} from '../tools/mcp-tool.js';
import { CompressionStatus } from '../core/turn.js';
import { type ToolCallRequestInfo } from '../scheduler/types.js';
import {
  ChatCompressionService,
  calculateHistoryByteSize,
  COLLAPSE_HISTORY_BYTE_THRESHOLD,
  collapseOlderFunctionResponses,
  DEFAULT_COMPRESSION_TOKEN_THRESHOLD,
  ProactiveCompactionLifecycle,
} from '../context/chatCompressionService.js';
import { MAX_STORED_TOOL_OUTPUT_BYTES } from '../utils/constants.js';
import {
  truncateFunctionResponsePart,
  truncateToolOutput,
} from '../utils/tool-utils.js';
import { getDirectoryContextString } from '../utils/environmentContext.js';
import { renderUserMemory, renderAgentSkills } from '../prompts/snippets.js';
import { selectAdvertisedSkills } from '../project-profile/skillMatcher.js';
import { renderProjectProfileSummary } from '../project-profile/render.js';
import { promptIdContext } from '../utils/promptIdContext.js';
import {
  logAgentStart,
  logAgentFinish,
  logRecoveryAttempt,
} from '../telemetry/loggers.js';
import {
  AgentStartEvent,
  AgentFinishEvent,
  LlmRole,
  RecoveryAttemptEvent,
} from '../telemetry/types.js';
import {
  AgentTerminateMode,
  DEFAULT_QUERY_STRING,
  DEFAULT_MAX_TURNS,
  DEFAULT_MAX_TIME_MINUTES,
  SubagentActivityErrorType,
  SUBAGENT_REJECTED_ERROR_PREFIX,
  SUBAGENT_CANCELLED_ERROR_MESSAGE,
  type LocalAgentDefinition,
  type AgentInputs,
  type OutputObject,
  type SubagentActivityEvent,
} from './types.js';
import { getErrorMessage } from '../utils/errors.js';
import { resolveInheritedAgentModel, templateString } from './utils.js';
import { isAutoModel } from '../config/models.js';
import { tokenLimit } from '../core/tokenLimits.js';
import { estimateTokenCountSync } from '../utils/tokenCalculation.js';
import type { RoutingContext } from '../routing/routingStrategy.js';
import { LRUCache } from 'mnemonist';
import { parseThought } from '../utils/thoughtUtils.js';
import { type z } from 'zod';
import { debugLogger } from '../utils/debugLogger.js';
import { getModelConfigAlias } from './registry.js';
import { getVersion } from '../utils/version.js';
import { getToolCallContext } from '../utils/toolCallContext.js';
import { AGENT_TOOL_NAME, ASK_USER_TOOL_NAME } from '../tools/tool-names.js';
import { scheduleAgentTools } from './agent-scheduler.js';
import { renderCoreAgentContract } from '../prompts/prompt-contract.js';
import {
  ensureClarificationIdentity,
  isPendingClarification,
  parseClarificationPayload,
  renderClarificationContinuationContext,
  renderClarificationProtocol,
  stripClarificationProtocol,
  type StructuredClarificationRequest,
} from '../prompts/clarification.js';
import { DeadlineTimer } from '../utils/deadlineTimer.js';
import {
  formatUserHintsForModel,
  formatBackgroundCompletionForModel,
} from '../utils/fastAckHelper.js';
import type { InjectionSource } from '../config/injectionService.js';
import {
  createScopedWorkspaceContext,
  runWithScopedAutoMemoryExtractionWriteAccess,
  runWithScopedMemoryInboxAccess,
  runWithScopedWorkspaceContext,
} from '../config/scoped-config.js';
import { CompleteTaskTool } from '../tools/complete-task.js';
import {
  COMPLETE_TASK_TOOL_NAME,
  ACTIVATE_SKILL_TOOL_NAME,
  UPDATE_TOPIC_TOOL_NAME,
} from '../tools/definitions/base-declarations.js';

/** A callback function to report on agent activity. */
export type ActivityCallback = (activity: SubagentActivityEvent) => void;

const GRACE_PERIOD_MS = 60 * 1000; // 1 min

/** Bounds for partial findings retained for failed runs. */
const MAX_PARTIAL_FINDINGS = 10;
const MAX_PARTIAL_FINDING_CHARS = 800;
const MAX_PARTIAL_FINDINGS_TOTAL_CHARS = 6000;

/** The possible outcomes of a single agent turn. */
type AgentTurnResult =
  | {
      status: 'continue';
      nextMessage: Content;
    }
  | {
      status: 'stop';
      terminateReason: AgentTerminateMode;
      finalResult: string | null;
    };

export function createUnauthorizedToolError(toolName: string): string {
  return `Unauthorized tool call: '${toolName}' is not available to this agent.`;
}

/** Extracts readable text from tool response parts (fallback when no resultDisplay). */
function extractResponsePartsText(
  parts: Part[] | undefined,
): string | undefined {
  if (!parts || parts.length === 0) return undefined;
  const texts: string[] = [];
  for (const part of parts) {
    if (part.text) texts.push(part.text);
    const response: unknown = part.functionResponse?.response;
    if (response && typeof response === 'object') {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const record = response as Record<string, unknown>;
      const out = record['output'] ?? record['error'];
      if (typeof out === 'string') {
        texts.push(out);
      } else if (out !== undefined) {
        texts.push(JSON.stringify(out));
      }
    }
  }
  return texts.length > 0 ? texts.join('\n') : undefined;
}

/** Unicode-safe truncation used for partial-finding excerpts. */
function truncateForPartialFinding(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return chars.slice(0, Math.max(0, maxChars - 3)).join('') + '...';
}

/**
 * Executes an agent loop based on an {@link AgentDefinition}.
 *
 * This executor runs the agent in a loop, calling tools until it calls the
 * mandatory `complete_task` tool to signal completion.
 */
export class LocalAgentExecutor<TOutput extends z.ZodTypeAny> {
  readonly definition: LocalAgentDefinition<TOutput>;

  readonly agentId: string;
  private readonly toolRegistry: ToolRegistry;
  private readonly promptRegistry: PromptRegistry;
  private readonly resourceRegistry: ResourceRegistry;
  private readonly context: AgentLoopContext;
  private readonly onActivity?: ActivityCallback;
  private readonly compressionService: ChatCompressionService;
  private readonly compactionLifecycle: ProactiveCompactionLifecycle;
  private readonly parentCallId?: string;
  private hasFailedCompressionAttempt = false;
  private cache: LRUCache<string, string>;
  /**
   * Tool outputs collected during the run, retained so a run that fails
   * (max turns / timeout / missing completion call) can return its partial
   * findings to the parent instead of discarding them.
   */
  private partialToolFindings: Array<{ toolName: string; output: string }> = [];

  private get executionContext(): AgentLoopContext {
    return {
      config: this.context.config,
      promptId: this.agentId,
      parentSessionId: this.context.parentSessionId || this.context.promptId, // Always preserve the main agent session ID
      subagentDepth: this.context.subagentDepth,
      m31aClient: this.context.m31aClient,
      sandboxManager: this.context.sandboxManager,
      toolRegistry: this.toolRegistry,
      promptRegistry: this.promptRegistry,
      resourceRegistry: this.resourceRegistry,
      messageBus: this.toolRegistry.getMessageBus(),
    };
  }

  /**
   * Creates and validates a new `AgentExecutor` instance.
   *
   * This method ensures that all tools specified in the agent's definition are
   * safe for non-interactive use before creating the executor.
   *
   * @param definition The definition object for the agent.
   * @param context The execution context.
   * @param onActivity An optional callback to receive activity events.
   * @returns A promise that resolves to a new `LocalAgentExecutor` instance.
   */
  static async create<TOutput extends z.ZodTypeAny>(
    definition: LocalAgentDefinition<TOutput>,
    context: AgentLoopContext,
    onActivity?: ActivityCallback,
  ): Promise<LocalAgentExecutor<TOutput>> {
    const parentMessageBus = context.messageBus;

    // Create an override object to inject the subagent name into tool confirmation requests
    const subagentMessageBus = parentMessageBus.derive(definition.name);

    // Create isolated registries for this agent instance.
    const agentToolRegistry = new ToolRegistry(
      context.config,
      subagentMessageBus,
    );
    const agentPromptRegistry = new PromptRegistry();
    const agentResourceRegistry = new ResourceRegistry();

    if (definition.mcpServers) {
      const globalMcpManager = context.config.getMcpClientManager();
      if (globalMcpManager) {
        for (const [name, config] of Object.entries(definition.mcpServers)) {
          await globalMcpManager.maybeDiscoverMcpServer(name, config, {
            toolRegistry: agentToolRegistry,
            promptRegistry: agentPromptRegistry,
            resourceRegistry: agentResourceRegistry,
          });
        }
      }
    }

    const parentToolRegistry = context.toolRegistry;

    const registerToolInstance = (tool: AnyDeclarativeTool) => {
      if (tool.kind === Kind.Agent) {
        const nextDepth = (context.subagentDepth ?? 0) + 1;
        // Only expose invoke_agent when the definition explicitly opts in and
        // the child can still legally invoke another subagent level.
        // Other agent-kind tools (including agent_team) remain unavailable to
        // children, and the global depth cap prevents unbounded delegation.
        if (
          tool.name !== AGENT_TOOL_NAME ||
          !definition.allowSubagents ||
          nextDepth >= MAX_SUBAGENT_DEPTH
        ) {
          return;
        }

        const clonedTool = tool.clone(subagentMessageBus);
        const contextAwareTool = clonedTool as AnyDeclarativeTool & {
          setAgentLoopContext?: (context: AgentLoopContext) => void;
        };
        contextAwareTool.setAgentLoopContext?.({
          config: context.config,
          promptId: context.promptId,
          parentSessionId: context.parentSessionId ?? context.promptId,
          toolRegistry: agentToolRegistry,
          promptRegistry: agentPromptRegistry,
          resourceRegistry: agentResourceRegistry,
          messageBus: subagentMessageBus,
          m31aClient: context.m31aClient,
          sandboxManager: context.sandboxManager,
          subagentDepth: nextDepth,
        });
        agentToolRegistry.registerTool(clonedTool);
        return;
      }

      if (tool.name === UPDATE_TOPIC_TOOL_NAME) {
        return;
      }

      // Centralized clarification: delegated agents never question the user
      // directly. `ask_user` is withheld so a subagent escalates a structured
      // clarification request through its result and the primary agent asks.
      if (tool.name === ASK_USER_TOOL_NAME) {
        return;
      }

      // Clone the tool, so it gets its own state and subagent messageBus.
      const clonedTool = tool.clone(subagentMessageBus);
      agentToolRegistry.registerTool(clonedTool);
    };

    const registerToolByName = (toolName: string) => {
      // Handle global wildcard
      if (toolName === '*') {
        for (const tool of parentToolRegistry.getAllTools()) {
          registerToolInstance(tool);
        }
        return;
      }

      // Handle MCP wildcards
      if (isMcpToolName(toolName)) {
        if (toolName === `${MCP_TOOL_PREFIX}*`) {
          for (const tool of parentToolRegistry.getAllTools()) {
            if (tool instanceof DiscoveredMCPTool) {
              registerToolInstance(tool);
            }
          }
          return;
        }

        const knownServers = new Set<string>();
        for (const t of parentToolRegistry.getAllTools()) {
          if (t instanceof DiscoveredMCPTool) {
            knownServers.add(t.serverName);
          }
        }
        const parsed = parseMcpToolName(
          toolName,
          knownServers.size > 0 ? knownServers : undefined,
        );
        if (parsed.serverName && parsed.toolName === '*') {
          for (const tool of parentToolRegistry.getToolsByServer(
            parsed.serverName,
          )) {
            registerToolInstance(tool);
          }
          return;
        }
      }

      // If the tool is referenced by name, retrieve it from the parent
      // registry and register it with the agent's isolated registry.
      const tool = parentToolRegistry.getTool(toolName);
      if (tool) {
        registerToolInstance(tool);
      }
    };

    if (definition.toolConfig) {
      for (const toolRef of definition.toolConfig.tools) {
        if (typeof toolRef === 'string') {
          registerToolByName(toolRef);
        } else if (
          typeof toolRef === 'object' &&
          'name' in toolRef &&
          'build' in toolRef
        ) {
          // Route direct tool instances through the same cloning, subagent
          // bus isolation, depth gating, and withholding checks as named tools.
          registerToolInstance(toolRef);
        }
        // Note: Raw `FunctionDeclaration` objects in the config don't need to be
        // registered; their schemas are passed directly to the model later.
      }
    } else {
      // If no tools are explicitly configured, default to all available tools.
      for (const toolName of parentToolRegistry.getAllToolNames()) {
        registerToolByName(toolName);
      }
    }

    agentToolRegistry.sortTools();

    // Register the mandatory completion tool for this agent.
    agentToolRegistry.registerTool(
      new CompleteTaskTool(
        subagentMessageBus,
        definition.outputConfig,
        definition.processOutput,
      ),
    );

    // Get the parent tool call ID from context
    const toolContext = getToolCallContext();
    const parentCallId = toolContext?.callId;

    return new LocalAgentExecutor(
      definition,
      context,
      agentToolRegistry,
      agentPromptRegistry,
      agentResourceRegistry,
      onActivity,
      parentCallId,
    );
  }

  /**
   * Constructs a new AgentExecutor instance.
   *
   * @private This constructor is private. Use the static `create` method to
   * instantiate the class.
   */
  private constructor(
    definition: LocalAgentDefinition<TOutput>,
    context: AgentLoopContext,
    toolRegistry: ToolRegistry,
    promptRegistry: PromptRegistry,
    resourceRegistry: ResourceRegistry,
    onActivity?: ActivityCallback,
    parentCallId?: string,
  ) {
    this.definition = definition;
    this.context = context;
    this.toolRegistry = toolRegistry;
    this.promptRegistry = promptRegistry;
    this.resourceRegistry = resourceRegistry;
    this.onActivity = onActivity;
    this.compressionService = new ChatCompressionService();
    this.compactionLifecycle = new ProactiveCompactionLifecycle(
      this.compressionService,
    );
    this.parentCallId = parentCallId;
    this.cache = new LRUCache<string, string>(10);

    this.agentId = randomUUID();
  }

  /**
   * Executes a single turn of the agent's logic, from calling the model
   * to processing its response.
   *
   * @returns An {@link AgentTurnResult} object indicating whether to continue
   * or stop the agent loop.
   */
  private async executeTurn(
    chat: M31aChat,
    currentMessage: Content,
    turnCounter: number,
    combinedSignal: AbortSignal,
    timeoutSignal: AbortSignal, // Pass the timeout controller's signal
    onWaitingForConfirmation?: (waiting: boolean) => void,
  ): Promise<AgentTurnResult> {
    const promptId = `${this.agentId}#${turnCounter}`;

    await this.scheduleProactiveCompaction(chat, promptId);
    await this.tryCompressChat(chat, promptId, combinedSignal);

    // Allow the agent definition to modify history before the model call
    // (e.g., superseding stale tool outputs to reclaim context tokens).
    await this.definition.onBeforeTurn?.(chat, combinedSignal);

    const { functionCalls, textResponse, modelToUse } =
      await promptIdContext.run(promptId, async () =>
        this.callModel(chat, currentMessage, combinedSignal, promptId),
      );

    if (combinedSignal.aborted) {
      const terminateReason = timeoutSignal.aborted
        ? AgentTerminateMode.TIMEOUT
        : AgentTerminateMode.ABORTED;
      return {
        status: 'stop',
        terminateReason,
        finalResult: null, // 'run' method will set the final timeout string
      };
    }

    // If the model stops calling tools without calling complete_task, it's an error.
    if (functionCalls.length === 0) {
      this.emitActivity('ERROR', {
        error: `Agent stopped calling tools but did not call '${COMPLETE_TASK_TOOL_NAME}' to finalize the session.`,
        context: 'protocol_violation',
        errorType: SubagentActivityErrorType.GENERIC,
      });
      return {
        status: 'stop',
        terminateReason: AgentTerminateMode.ERROR_NO_COMPLETE_TASK_CALL,
        // Preserve the model's final text as partial evidence; the caller
        // surfaces it when the recovery turn also fails to complete.
        finalResult: textResponse.trim() ? textResponse : null,
      };
    }

    const { nextMessage, submittedOutput, taskCompleted, aborted } =
      await this.processFunctionCalls(
        chat,
        modelToUse,
        functionCalls,
        combinedSignal,
        promptId,
        onWaitingForConfirmation,
      );

    if (aborted) {
      return {
        status: 'stop',
        terminateReason: AgentTerminateMode.ABORTED,
        finalResult: null,
      };
    }

    if (taskCompleted) {
      const finalResult = submittedOutput ?? 'Task completed successfully.';
      return {
        status: 'stop',
        terminateReason: AgentTerminateMode.GOAL,
        finalResult,
      };
    }

    // Task is not complete, continue to the next turn.
    return {
      status: 'continue',
      nextMessage,
    };
  }

  /**
   * Generates a specific warning message for the agent's final turn.
   */
  private getFinalWarningMessage(
    reason:
      | AgentTerminateMode.TIMEOUT
      | AgentTerminateMode.MAX_TURNS
      | AgentTerminateMode.ERROR_NO_COMPLETE_TASK_CALL,
  ): string {
    let explanation = '';
    switch (reason) {
      case AgentTerminateMode.TIMEOUT:
        explanation = 'You have exceeded the time limit.';
        break;
      case AgentTerminateMode.MAX_TURNS:
        explanation = 'You have exceeded the maximum number of turns.';
        break;
      case AgentTerminateMode.ERROR_NO_COMPLETE_TASK_CALL:
        explanation = 'You have stopped calling tools without finishing.';
        break;
      default:
        throw new Error(`Unknown terminate reason: ${reason}`);
    }
    return `${explanation} You have one final chance to complete the task with a short grace period. You MUST call \`${COMPLETE_TASK_TOOL_NAME}\` immediately with your best answer and explain that your investigation was interrupted. Do not call any other tools.`;
  }

  /**
   * Attempts a single, final recovery turn if the agent stops for a recoverable reason.
   * Gives the agent a grace period to call `complete_task`.
   *
   * @returns The final result string if recovery was successful, or `null` if it failed.
   */
  private async executeFinalWarningTurn(
    chat: M31aChat,
    turnCounter: number,
    reason:
      | AgentTerminateMode.TIMEOUT
      | AgentTerminateMode.MAX_TURNS
      | AgentTerminateMode.ERROR_NO_COMPLETE_TASK_CALL,
    externalSignal: AbortSignal, // The original signal passed to run()
    onWaitingForConfirmation?: (waiting: boolean) => void,
  ): Promise<string | null> {
    this.emitActivity('THOUGHT_CHUNK', {
      text: `Execution limit reached (${reason}). Attempting one final recovery turn with a grace period.`,
    });

    const recoveryStartTime = Date.now();
    let success = false;

    const gracePeriodMs = GRACE_PERIOD_MS;
    const graceTimeoutController = new AbortController();
    const graceTimeoutId = setTimeout(
      () => graceTimeoutController.abort(new Error('Grace period timed out.')),
      gracePeriodMs,
    );

    try {
      const recoveryMessage: Content = {
        role: 'user',
        parts: [{ text: this.getFinalWarningMessage(reason) }],
      };

      // We monitor both the external signal and our new grace period timeout
      /* eslint-disable @typescript-eslint/no-unsafe-type-assertion */
      const combinedSignal = (
        AbortSignal as unknown as {
          any: (signals: AbortSignal[]) => AbortSignal;
        }
      ).any([externalSignal, graceTimeoutController.signal]);
      /* eslint-enable @typescript-eslint/no-unsafe-type-assertion */

      const turnResult = await this.executeTurn(
        chat,
        recoveryMessage,
        turnCounter, // This will be the "last" turn number
        combinedSignal,
        graceTimeoutController.signal, // Pass grace signal to identify a *grace* timeout
        onWaitingForConfirmation,
      );

      if (
        turnResult.status === 'stop' &&
        turnResult.terminateReason === AgentTerminateMode.GOAL
      ) {
        // Success!
        this.emitActivity('THOUGHT_CHUNK', {
          text: 'Graceful recovery succeeded.',
        });
        success = true;
        return turnResult.finalResult ?? 'Task completed during grace period.';
      }

      // Any other outcome (continue, error, non-GOAL stop) is a failure.
      this.emitActivity('ERROR', {
        error: `Graceful recovery attempt failed. Reason: ${turnResult.status}`,
        context: 'recovery_turn',
        errorType: SubagentActivityErrorType.GENERIC,
      });
      return null;
    } catch (error) {
      // This catch block will likely catch the 'Grace period timed out' error.
      this.emitActivity('ERROR', {
        error: `Graceful recovery attempt failed: ${String(error)}`,
        context: 'recovery_turn',
        errorType: SubagentActivityErrorType.GENERIC,
      });
      return null;
    } finally {
      clearTimeout(graceTimeoutId);
      logRecoveryAttempt(
        this.context.config,
        new RecoveryAttemptEvent(
          this.agentId,
          this.definition.name,
          reason,
          Date.now() - recoveryStartTime,
          success,
          turnCounter,
        ),
      );
    }
  }

  /**
   * Runs the agent.
   *
   * @param inputs The validated input parameters for this invocation.
   * @param signal An `AbortSignal` for cancellation.
   * @returns A promise that resolves to the agent's final output.
   */
  async run(inputs: AgentInputs, signal: AbortSignal): Promise<OutputObject> {
    const runWithWorkspaceScope = () => {
      // If the agent definition declares additional workspace directories,
      // wrap execution in a scoped workspace context. All calls to
      // Config.getWorkspaceContext() within this scope will see the extended
      // directories, without mutating the shared Config.
      const dirs = this.definition.workspaceDirectories;
      if (dirs && dirs.length > 0) {
        const scopedCtx = createScopedWorkspaceContext(
          this.context.config.getWorkspaceContext(),
          dirs,
        );
        return runWithScopedWorkspaceContext(scopedCtx, () =>
          this.runInternal(inputs, signal),
        );
      }
      return this.runInternal(inputs, signal);
    };

    const runWithInboxScope = () =>
      this.definition.memoryInboxAccess
        ? runWithScopedMemoryInboxAccess(runWithWorkspaceScope)
        : runWithWorkspaceScope();

    if (this.definition.autoMemoryExtractionWriteAccess) {
      return runWithScopedAutoMemoryExtractionWriteAccess(runWithInboxScope);
    }

    return runWithInboxScope();
  }

  private async runInternal(
    inputs: AgentInputs,
    signal: AbortSignal,
  ): Promise<OutputObject> {
    const startTime = Date.now();
    let turnCounter = 0;
    let terminateReason: AgentTerminateMode = AgentTerminateMode.ERROR;
    let finalResult: string | null = null;

    const maxTimeMinutes =
      this.definition.runConfig.maxTimeMinutes ?? DEFAULT_MAX_TIME_MINUTES;
    const maxTurns = this.definition.runConfig.maxTurns ?? DEFAULT_MAX_TURNS;

    const deadlineTimer = new DeadlineTimer(
      maxTimeMinutes * 60 * 1000,
      'Agent timed out.',
    );

    // Track time spent waiting for user confirmation to credit it back to the agent.
    const onWaitingForConfirmation = (waiting: boolean) => {
      if (waiting) {
        deadlineTimer.pause();
      } else {
        deadlineTimer.resume();
      }
    };

    // Combine the external signal with the internal timeout signal.
    /* eslint-disable @typescript-eslint/no-unsafe-type-assertion */
    const combinedSignal = (
      AbortSignal as unknown as { any: (signals: AbortSignal[]) => AbortSignal }
    ).any([signal, deadlineTimer.signal]);
    /* eslint-enable @typescript-eslint/no-unsafe-type-assertion */

    logAgentStart(
      this.context.config,
      new AgentStartEvent(this.agentId, this.definition.name),
    );

    let chat: M31aChat | undefined;
    let tools: FunctionDeclaration[] | undefined;
    try {
      // Inject standard runtime context into inputs
      const augmentedInputs = {
        ...inputs,
        cliVersion: await getVersion(),
        activeModel: this.context.config.getActiveModel(),
        today: new Date().toLocaleDateString(),
      };

      tools = this.prepareToolsList();
      chat = await this.createChatObject(augmentedInputs, tools);
      const query = this.definition.promptConfig.query
        ? templateString(this.definition.promptConfig.query, augmentedInputs)
        : DEFAULT_QUERY_STRING;

      const pendingHintsQueue: string[] = [];
      const pendingBgCompletionsQueue: string[] = [];
      const injectionListener = (text: string, source: InjectionSource) => {
        if (source === 'user_steering') {
          pendingHintsQueue.push(text);
        } else if (source === 'background_completion') {
          pendingBgCompletionsQueue.push(text);
        }
      };
      // Capture the index of the last hint before starting to avoid re-injecting old hints.
      // NOTE: Hints added AFTER this point will be broadcast to all currently running
      // local agents via the listener below.
      const startIndex =
        this.context.config.injectionService.getLatestInjectionIndex();
      this.context.config.injectionService.onInjection(injectionListener);

      try {
        const initialHints =
          this.context.config.injectionService.getInjectionsAfter(
            startIndex,
            'user_steering',
          );
        const formattedInitialHints = formatUserHintsForModel(initialHints);

        // Inject loaded memory files (project session context).
        const environmentMemory = this.context.config.getSessionMemory();

        const initialParts: Part[] = [];
        if (environmentMemory) {
          initialParts.push({ text: environmentMemory });
        }
        if (formattedInitialHints) {
          initialParts.push({ text: formattedInitialHints });
        }
        initialParts.push({ text: query });

        let currentMessage: Content = {
          role: 'user',
          parts: initialParts,
        };

        while (true) {
          // Check for termination conditions like max turns.
          const reason = this.checkTermination(turnCounter, maxTurns);
          if (reason) {
            terminateReason = reason;
            break;
          }

          // Check for timeout or external abort.
          if (combinedSignal.aborted) {
            // Determine which signal caused the abort.
            terminateReason = deadlineTimer.signal.aborted
              ? AgentTerminateMode.TIMEOUT
              : AgentTerminateMode.ABORTED;
            break;
          }

          const turnResult = await this.executeTurn(
            chat,
            currentMessage,
            turnCounter++,
            combinedSignal,
            deadlineTimer.signal,
            onWaitingForConfirmation,
          );

          if (turnResult.status === 'stop') {
            terminateReason = turnResult.terminateReason;
            // Only set finalResult if the turn provided one (e.g., error or goal).
            if (turnResult.finalResult) {
              finalResult = turnResult.finalResult;
            }
            break; // Exit the loop for *any* stop reason.
          }

          // If status is 'continue', update message for the next loop
          currentMessage = turnResult.nextMessage;

          // Prepend inter-turn injections. User hints are unshifted first so
          // that bg completions (unshifted second) appear before them in the
          // final message — the model sees context before the user's reaction.
          if (pendingHintsQueue.length > 0) {
            const hintsToProcess = [...pendingHintsQueue];
            pendingHintsQueue.length = 0;
            const formattedHints = formatUserHintsForModel(hintsToProcess);
            if (formattedHints) {
              currentMessage.parts ??= [];
              currentMessage.parts.unshift({ text: formattedHints });
            }
          }

          if (pendingBgCompletionsQueue.length > 0) {
            const bgText = pendingBgCompletionsQueue.join('\n');
            pendingBgCompletionsQueue.length = 0;
            currentMessage.parts ??= [];
            currentMessage.parts.unshift({
              text: formatBackgroundCompletionForModel(bgText),
            });
          }
        }
      } finally {
        this.context.config.injectionService.offInjection(injectionListener);

        const globalMcpManager = this.context.config.getMcpClientManager();
        if (globalMcpManager) {
          globalMcpManager.removeRegistries({
            toolRegistry: this.toolRegistry,
            promptRegistry: this.promptRegistry,
            resourceRegistry: this.resourceRegistry,
          });
        }
      }

      // === UNIFIED RECOVERY BLOCK ===
      // Only attempt recovery if it's a known recoverable reason.
      // We don't recover from GOAL (already done) or ABORTED (user cancelled).
      if (
        terminateReason !== AgentTerminateMode.ERROR &&
        terminateReason !== AgentTerminateMode.ABORTED &&
        terminateReason !== AgentTerminateMode.NEEDS_CLARIFICATION &&
        terminateReason !== AgentTerminateMode.GOAL
      ) {
        const recoveryResult = await this.executeFinalWarningTurn(
          chat,
          turnCounter, // Use current turnCounter for the recovery attempt
          terminateReason,
          signal, // Pass the external signal
          onWaitingForConfirmation,
        );

        if (recoveryResult !== null) {
          // Recovery Succeeded
          terminateReason = AgentTerminateMode.GOAL;
          finalResult = recoveryResult;
        } else {
          // Recovery Failed. Surface the failure header (kept identical in
          // activity/telemetry) plus whatever partial evidence the run
          // collected, so the parent can still use the work already done.
          let failureHeader: string;
          let failureContext: string;
          if (terminateReason === AgentTerminateMode.TIMEOUT) {
            failureHeader = `Agent timed out after ${maxTimeMinutes} minutes.`;
            failureContext = 'timeout';
          } else if (terminateReason === AgentTerminateMode.MAX_TURNS) {
            failureHeader = `Agent reached max turns limit (${maxTurns}).`;
            failureContext = 'max_turns';
          } else {
            failureHeader = `Agent stopped calling tools but did not call '${COMPLETE_TASK_TOOL_NAME}'.`;
            failureContext = 'protocol_violation';
          }
          this.emitActivity('ERROR', {
            error: failureHeader,
            context: failureContext,
            errorType: SubagentActivityErrorType.GENERIC,
          });
          const lastTextSection =
            terminateReason ===
              AgentTerminateMode.ERROR_NO_COMPLETE_TASK_CALL &&
            finalResult?.trim()
              ? `\n\nLast assistant response before stopping:\n${truncateForPartialFinding(finalResult.trim(), 1000)}`
              : '';
          finalResult =
            failureHeader +
            lastTextSection +
            this.buildPartialFindingsSection();
        }
      }

      // A pending clarification is a blocked state, never GOAL: the agent
      // stopped because a user decision is outstanding, so dependent work
      // did not complete. This conversion is the single guard at every
      // GOAL exit (including recovery turns that set GOAL above).
      const goalClarification = this.clarificationFromResult(
        finalResult,
        this.delegationIdFromInputs(inputs),
      );
      const goalBlocked =
        terminateReason === AgentTerminateMode.GOAL &&
        goalClarification !== undefined &&
        isPendingClarification(goalClarification);

      if (terminateReason === AgentTerminateMode.GOAL && !goalBlocked) {
        // Save the session summary upon completion
        if (finalResult && chat) {
          try {
            const summary = this.getTruncatedSummary(finalResult);
            chat.getChatRecordingService()?.saveSummary(summary);
          } catch (error) {
            debugLogger.warn('Failed to save subagent session summary.', error);
          }
        }

        return {
          result: finalResult || 'Task completed.',
          terminate_reason: terminateReason,
          turn_count: turnCounter,
          duration_ms: Date.now() - startTime,
        };
      }

      if (goalBlocked && goalClarification) {
        return {
          result: finalResult || 'Task completed.',
          terminate_reason: AgentTerminateMode.NEEDS_CLARIFICATION,
          turn_count: turnCounter,
          duration_ms: Date.now() - startTime,
          clarificationRequest: goalClarification,
        };
      }

      // Non-GOAL exits: an escalation embedded in the final text is still a
      // clarification block (not an ordinary failure) when pending.
      const failureClarification = this.clarificationFromResult(
        finalResult,
        this.delegationIdFromInputs(inputs),
      );
      if (
        failureClarification &&
        isPendingClarification(failureClarification)
      ) {
        return {
          result:
            finalResult || 'Agent execution was terminated before completion.',
          terminate_reason: AgentTerminateMode.NEEDS_CLARIFICATION,
          turn_count: turnCounter,
          duration_ms: Date.now() - startTime,
          clarificationRequest: failureClarification,
        };
      }

      return {
        result:
          finalResult || 'Agent execution was terminated before completion.',
        terminate_reason: terminateReason,
        turn_count: turnCounter,
        duration_ms: Date.now() - startTime,
      };
    } catch (error) {
      // Check if the error is an AbortError caused by our internal timeout.
      if (
        error instanceof Error &&
        error.name === 'AbortError' &&
        deadlineTimer.signal.aborted &&
        !signal.aborted // Ensure the external signal was not the cause
      ) {
        terminateReason = AgentTerminateMode.TIMEOUT;

        // Also use the unified recovery logic here
        if (chat && tools) {
          const recoveryResult = await this.executeFinalWarningTurn(
            chat,
            turnCounter, // Use current turnCounter
            AgentTerminateMode.TIMEOUT,
            signal,
            onWaitingForConfirmation,
          );

          if (recoveryResult !== null) {
            // Recovery produced a completion result; a pending clarification
            // inside it is still blocked, not GOAL.
            finalResult = recoveryResult;
            const clarificationRequest = this.clarificationFromResult(
              finalResult,
              this.delegationIdFromInputs(inputs),
            );
            const blocked =
              clarificationRequest !== undefined &&
              isPendingClarification(clarificationRequest);
            terminateReason = blocked
              ? AgentTerminateMode.NEEDS_CLARIFICATION
              : AgentTerminateMode.GOAL;

            if (!blocked) {
              // Save the session summary upon successful recovery
              try {
                const summary = this.getTruncatedSummary(finalResult);
                chat.getChatRecordingService()?.saveSummary(summary);
              } catch (summaryError) {
                debugLogger.warn(
                  'Failed to save subagent session summary during recovery.',
                  summaryError,
                );
              }
            }

            return {
              result: finalResult,
              terminate_reason: terminateReason,
              turn_count: turnCounter,
              duration_ms: Date.now() - startTime,
              ...(clarificationRequest ? { clarificationRequest } : {}),
            };
          }
        }

        // Recovery failed or wasn't possible
        finalResult = `Agent timed out after ${maxTimeMinutes} minutes.`;
        this.emitActivity('ERROR', {
          error: finalResult,
          context: 'timeout',
          errorType: SubagentActivityErrorType.GENERIC,
        });
        finalResult += this.buildPartialFindingsSection();
        return {
          result: finalResult,
          terminate_reason: terminateReason,
          turn_count: turnCounter,
          duration_ms: Date.now() - startTime,
        };
      }

      this.emitActivity('ERROR', {
        error: String(error),
        errorType: SubagentActivityErrorType.GENERIC,
      });
      throw error; // Re-throw other errors or external aborts.
    } finally {
      this.compactionLifecycle.clear();
      try {
        this.context.config
          .getM31aClient?.()
          ?.getChatRecordingService?.()
          ?.recordSkillActivityTurnCompleted(
            this.agentId,
            this.definition.name,
          );
      } catch {
        // Skill activity recording must never change subagent completion.
      }
      deadlineTimer.abort();
      logAgentFinish(
        this.context.config,
        new AgentFinishEvent(
          this.agentId,
          this.definition.name,
          Date.now() - startTime,
          turnCounter,
          terminateReason,
        ),
      );
    }
  }

  private getProactiveCompactionKey(): string {
    return `subagent:${this.context.config.getSessionId()}:${this.agentId}`;
  }

  private resolveCompressionModel(): string {
    const configuredModel = this.definition.modelConfig.model;
    return !configuredModel || configuredModel === 'inherit'
      ? resolveInheritedAgentModel(this.context.config)
      : configuredModel;
  }

  private async scheduleProactiveCompaction(
    chat: M31aChat,
    promptId: string,
  ): Promise<void> {
    try {
      if (this.hasFailedCompressionAttempt) {
        return;
      }
      const model = this.resolveCompressionModel();
      const threshold =
        (await this.context.config.getCompressionThreshold()) ??
        DEFAULT_COMPRESSION_TOKEN_THRESHOLD;
      const contextOverride = this.context.config.getContextWindowOverride?.();
      const modelLimit =
        contextOverride !== undefined
          ? tokenLimit(model, contextOverride)
          : tokenLimit(model);
      const currentHistory = chat.getHistory(false) ?? [];
      const lastPromptTokenCount = chat.getLastPromptTokenCount?.() ?? 0;
      const tokenCount =
        lastPromptTokenCount > 0
          ? lastPromptTokenCount
          : estimateTokenCountSync(
              currentHistory.flatMap((c) => c.parts || []),
            );
      this.compactionLifecycle.schedule({
        key: this.getProactiveCompactionKey(),
        sessionId: this.context.config.getSessionId(),
        chat,
        config: this.context.config,
        model,
        promptId,
        tokenCount,
        modelLimit,
        compressionThreshold: threshold,
      });
    } catch (error) {
      debugLogger.debug(
        'Subagent proactive compaction scheduling failed:',
        error,
      );
    }
  }

  private async tryCompressChat(
    chat: M31aChat,
    prompt_id: string,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const model = this.resolveCompressionModel();
    const threshold =
      (await this.context.config.getCompressionThreshold()) ??
      DEFAULT_COMPRESSION_TOKEN_THRESHOLD;
    const contextOverride = this.context.config.getContextWindowOverride?.();
    const modelLimit =
      contextOverride !== undefined
        ? tokenLimit(model, contextOverride)
        : tokenLimit(model);

    const lastPromptTokenCount = chat.getLastPromptTokenCount();
    const currentHistory = chat.getHistory(false);
    const originalTokenCount =
      lastPromptTokenCount > 0
        ? lastPromptTokenCount
        : estimateTokenCountSync(currentHistory.flatMap((c) => c.parts || []));

    // Only collapse older function responses when under context or memory pressure
    if (
      originalTokenCount >= threshold * modelLimit ||
      calculateHistoryByteSize(currentHistory) >=
        COLLAPSE_HISTORY_BYTE_THRESHOLD
    ) {
      const collapsedHistory = collapseOlderFunctionResponses(currentHistory);
      if (collapsedHistory !== currentHistory) {
        const existingTurns = chat.getHistoryTurns?.(false) ?? [];
        const turns = collapsedHistory.map((c, idx) => ({
          id: existingTurns[idx]?.id ?? randomUUID(),
          content: c,
        }));
        chat.setHistory(turns);
      }
    }

    const sessionId = this.context.config.getSessionId();
    const compactionKey = this.getProactiveCompactionKey();
    const prepared = this.compactionLifecycle.takePrepared({
      key: compactionKey,
      sessionId,
      model,
      chat,
    });

    const { newHistory, info } = prepared
      ? await this.compressionService.compress(
          chat,
          prompt_id,
          false,
          model,
          this.context.config,
          this.hasFailedCompressionAttempt,
          abortSignal,
          prepared,
        )
      : await this.compressionService.compress(
          chat,
          prompt_id,
          false,
          model,
          this.context.config,
          this.hasFailedCompressionAttempt,
          abortSignal,
        );

    if (
      info.compressionStatus === CompressionStatus.COMPRESSED ||
      info.compressionStatus === CompressionStatus.CONTENT_TRUNCATED
    ) {
      this.compactionLifecycle.invalidate(compactionKey, 'compaction applied');
    }

    if (
      info.compressionStatus ===
      CompressionStatus.COMPRESSION_FAILED_INFLATED_TOKEN_COUNT
    ) {
      this.hasFailedCompressionAttempt = true;
    } else if (info.compressionStatus === CompressionStatus.COMPRESSED) {
      if (newHistory) {
        const existingTurns = chat.getHistoryTurns?.(false) ?? [];
        const turns = newHistory.map((c, idx) => ({
          id: existingTurns[idx]?.id ?? randomUUID(),
          content: c,
        }));
        chat.setHistory(turns);
        this.hasFailedCompressionAttempt = false;
      }
    } else if (info.compressionStatus === CompressionStatus.CONTENT_TRUNCATED) {
      if (newHistory) {
        const existingTurns = chat.getHistoryTurns?.(false) ?? [];
        const turns = newHistory.map((c, idx) => ({
          id: existingTurns[idx]?.id ?? randomUUID(),
          content: c,
        }));
        chat.setHistory(turns);
        // Do NOT reset hasFailedCompressionAttempt.
        // We only truncated content because summarization previously failed.
        // We want to keep avoiding expensive summarization calls.
      }
    }
  }

  /**
   * Calls the generative model with the current context and tools.
   *
   * @returns The model's response, including any tool calls or text.
   */
  private async callModel(
    chat: M31aChat,
    message: Content,
    signal: AbortSignal,
    promptId: string,
  ): Promise<{
    functionCalls: FunctionCall[];
    textResponse: string;
    modelToUse: string;
  }> {
    const modelConfigAlias = getModelConfigAlias(this.definition);

    // Resolve the model config early to get the concrete model string (which may be `auto`).
    const resolvedConfig =
      this.context.config.modelConfigService.getResolvedConfig({
        model: modelConfigAlias,
        overrideScope: this.definition.name,
      });
    const requestedModel = resolvedConfig.model;

    let modelToUse: string | undefined;
    if (isAutoModel(requestedModel)) {
      modelToUse = this.cache.get('modelToUse');

      // If not cached, fetch from the router and cache the result.
      if (!modelToUse) {
        try {
          const routingContext: RoutingContext = {
            history: chat.getHistory(/*curated=*/ true),
            request: message.parts || [],
            signal,
            requestedModel,
          };
          const router = this.context.config.getModelRouterService();
          const decision = await router.route(routingContext);
          modelToUse = decision.model;
        } catch (error) {
          debugLogger.warn(`Error during model routing: ${error}`);
          modelToUse = resolveInheritedAgentModel(this.context.config);
        }
        // Cache the result regardless of whether it succeeded or fell back
        this.cache.set('modelToUse', modelToUse);
      }
    } else {
      modelToUse = requestedModel;
    }

    const role = LlmRole.SUBAGENT;

    const responseStream = await chat.sendMessageStream(
      {
        model: modelToUse,
        overrideScope: this.definition.name,
      },
      message.parts || [],
      promptId,
      signal,
      role,
    );

    const functionCalls: FunctionCall[] = [];
    let textResponse = '';

    for await (const resp of responseStream) {
      if (signal.aborted) break;

      if (resp.type === StreamEventType.CHUNK) {
        const chunk = resp.value;
        const parts = chunk.candidates?.[0]?.content?.parts;

        // Extract and emit any subject "thought" content from the model.
        const { subject } = parseThought(
          parts?.find((p) => p.thought)?.text || '',
        );
        if (subject) {
          this.emitActivity('THOUGHT_CHUNK', { text: subject });
        }

        // Collect any function calls requested by the model.
        if (chunk.functionCalls) {
          functionCalls.push(...chunk.functionCalls);
        }

        // Handle text response (non-thought text)
        const text =
          parts
            ?.filter((p) => !p.thought && p.text)
            .map((p) => p.text)
            .join('') || '';

        if (text) {
          textResponse += text;
        }
      }
    }

    return { functionCalls, textResponse, modelToUse };
  }

  /** Initializes a `M31aChat` instance for the agent run. */
  private async createChatObject(
    inputs: AgentInputs,
    tools: FunctionDeclaration[],
  ): Promise<M31aChat> {
    const { promptConfig } = this.definition;

    if (!promptConfig.systemPrompt && !promptConfig.initialMessages) {
      throw new Error(
        'PromptConfig must define either `systemPrompt` or `initialMessages`.',
      );
    }

    const startHistory = this.applyTemplateToInitialMessages(
      promptConfig.initialMessages ?? [],
      inputs,
    );

    const inheritance = this.definition.promptInheritance ?? 'shared-core';

    // Build system instruction from the prompt config and inheritance mode so
    // shared-core agents always receive the canonical contract even when they
    // only supply initialMessages.
    const systemInstruction =
      promptConfig.systemPrompt || inheritance === 'shared-core'
        ? await this.buildSystemPrompt(inputs)
        : undefined;

    try {
      const chat = new M31aChat(
        this.executionContext,
        systemInstruction,
        [{ functionDeclarations: tools }],
        startHistory,
        undefined,
        undefined,
      );
      await chat.initialize(undefined, 'subagent');
      return chat;
    } catch (e: unknown) {
      await reportError(
        e,
        `Error initializing M31A chat for agent ${this.definition.name}.`,
        startHistory,
        'startChat',
      );
      // Re-throw as a more specific error after reporting.
      throw new Error(`Failed to create chat object: ${getErrorMessage(e)}`);
    }
  }

  /**
   * Executes function calls requested by the model and returns the results.
   *
   * @returns A new `Content` object for history, any submitted output, and completion status.
   */
  private async processFunctionCalls(
    chat: M31aChat,
    model: string,
    functionCalls: FunctionCall[],
    signal: AbortSignal,
    promptId: string,
    onWaitingForConfirmation?: (waiting: boolean) => void,
  ): Promise<{
    nextMessage: Content;
    submittedOutput: string | null;
    taskCompleted: boolean;
    aborted: boolean;
  }> {
    const allowedToolNames = new Set(this.toolRegistry.getAllToolNames());

    let submittedOutput: string | null = null;
    let taskCompleted = false;
    let aborted = false;

    const toolRequests: ToolCallRequestInfo[] = [];
    // Map to keep track of tool name by callId for activity emission
    const toolNameMap = new Map<string, string>();
    // Synchronous results (like unauthorized calls)
    const syncResults = new Map<string, Part[]>();

    // Completion exclusivity is enforced here in executor code, not only
    // via prompt text: when a model response contains complete_task, only
    // the first complete_task call may execute; every other call in the
    // batch (including duplicates) is refused without side effects.
    const hasCompletionCall = functionCalls.some(
      (fc) => fc.name === COMPLETE_TASK_TOOL_NAME,
    );
    let completionCallClaimed = false;

    const seenBatchCallIds = new Set<string>();
    for (const [index, functionCall] of functionCalls.entries()) {
      let callId = functionCall.id ?? `${promptId}-${index}`;
      if (seenBatchCallIds.has(callId)) {
        callId = `${callId}__dup_${index}`;
      }
      seenBatchCallIds.add(callId);
      const { args, error: parseError } = this.parseToolArguments(functionCall);

      if (parseError) {
        debugLogger.warn(`[LocalAgentExecutor] ${parseError}`);

        syncResults.set(callId, [
          {
            functionResponse: {
              name: functionCall.name,
              id: callId,
              response: { error: parseError },
            },
          },
        ]);

        this.emitActivity('ERROR', {
          context: 'tool_call',
          name: functionCall.name,
          callId,
          error: parseError,
          errorType: SubagentActivityErrorType.GENERIC,
        });
        continue;
      }

      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const toolName = functionCall.name as string;

      let displayName = toolName;
      let description: string | undefined = undefined;

      try {
        const tool = this.toolRegistry.getTool(toolName);
        if (tool) {
          displayName = tool.displayName ?? toolName;
          const invocation = tool.build(args);
          description = invocation.getDescription();
        }
      } catch {
        // Ignore errors during formatting for activity emission
      }

      this.emitActivity('TOOL_CALL_START', {
        name: toolName,
        displayName,
        description,
        args,
        callId,
      });

      // Handle unauthorized tools
      if (!allowedToolNames.has(toolName)) {
        const error = createUnauthorizedToolError(toolName);
        debugLogger.warn(`[LocalAgentExecutor] Blocked call: ${error}`);

        syncResults.set(callId, [
          {
            functionResponse: {
              name: toolName,
              id: callId,
              response: { error },
            },
          },
        ]);

        this.emitActivity('ERROR', {
          context: 'tool_call_unauthorized',
          name: toolName,
          callId,
          error,
          errorType: SubagentActivityErrorType.GENERIC,
        });

        continue;
      }

      if (hasCompletionCall) {
        const isCompletionCall = toolName === COMPLETE_TASK_TOOL_NAME;
        if (!isCompletionCall || completionCallClaimed) {
          const error = isCompletionCall
            ? `Refused: duplicate '${COMPLETE_TASK_TOOL_NAME}' calls in the same turn; only the first completion call is executed.`
            : `Refused: '${COMPLETE_TASK_TOOL_NAME}' must be the only tool call in its turn; '${toolName}' was not executed because the agent declared its mission complete in this response.`;
          debugLogger.warn(`[LocalAgentExecutor] Blocked call: ${error}`);

          syncResults.set(callId, [
            {
              functionResponse: {
                name: toolName,
                id: callId,
                response: { error },
              },
            },
          ]);

          this.emitActivity('ERROR', {
            context: 'tool_call_completion_exclusivity',
            name: toolName,
            callId,
            error,
            errorType: SubagentActivityErrorType.GENERIC,
          });

          continue;
        }
        completionCallClaimed = true;
      }

      toolRequests.push({
        callId,
        name: toolName,
        args,
        isClientInitiated: false, // These are coming from the subagent (the "model")
        prompt_id: promptId,
      });
      toolNameMap.set(callId, toolName);
    }

    // Execute standard tool calls using the new scheduler
    if (toolRequests.length > 0) {
      const completedCalls = await scheduleAgentTools(
        this.context.config,
        toolRequests,
        {
          schedulerId: promptId,
          subagent: this.definition.name,
          parentCallId: this.parentCallId,
          toolRegistry: this.toolRegistry,
          promptRegistry: this.promptRegistry,
          resourceRegistry: this.resourceRegistry,
          signal,
          onWaitingForConfirmation,
        },
      );

      // Truncate response parts and display results before recording to prevent unbounded memory growth
      for (const call of completedCalls) {
        const outputFile = call.response?.outputFile;
        if (call.response?.responseParts) {
          call.response.responseParts = call.response.responseParts.map((p) =>
            truncateFunctionResponsePart(
              p,
              MAX_STORED_TOOL_OUTPUT_BYTES,
              outputFile,
            ),
          );
        }
        if (
          typeof call.response?.resultDisplay === 'string' &&
          Buffer.byteLength(call.response.resultDisplay, 'utf8') >
            MAX_STORED_TOOL_OUTPUT_BYTES
        ) {
          call.response.resultDisplay = truncateToolOutput(
            call.response.resultDisplay,
            MAX_STORED_TOOL_OUTPUT_BYTES,
            outputFile,
          );
        }
      }

      // Record completed tool calls for persistent chat history
      chat.recordCompletedToolCalls(model, completedCalls);

      for (const call of completedCalls) {
        const toolName =
          toolNameMap.get(call.request.callId) || call.request.name;
        if (call.status === 'success') {
          if (call.request.name !== COMPLETE_TASK_TOOL_NAME) {
            this.recordPartialFinding(
              toolName,
              typeof call.response.resultDisplay === 'string'
                ? call.response.resultDisplay
                : extractResponsePartsText(call.response.responseParts),
            );
          }
          this.emitActivity('TOOL_CALL_END', {
            name: toolName,
            id: call.request.callId,
            output: call.response.resultDisplay,
            data: call.response.data,
          });

          // Check if this was a completion tool call
          const isCompletionTool =
            call.request.name === COMPLETE_TASK_TOOL_NAME;
          const data = call.response.data;
          if (
            isCompletionTool &&
            !taskCompleted &&
            data?.['taskCompleted'] === true
          ) {
            taskCompleted = true;
            const output = data['submittedOutput'];
            if (typeof output === 'string') {
              submittedOutput = output;
            }
          }
        } else if (call.status === 'error') {
          this.recordPartialFinding(
            toolName,
            `error: ${call.response.error?.message || 'Unknown error'}`,
          );
          this.emitActivity('ERROR', {
            context: 'tool_call',
            name: toolName,
            callId: call.request.callId,
            error: call.response.error?.message || 'Unknown error',
            errorType: SubagentActivityErrorType.GENERIC,
          });
        } else if (call.status === 'cancelled') {
          const isSoftRejection =
            call.outcome === ToolConfirmationOutcome.Cancel;

          if (isSoftRejection) {
            const error = `${SUBAGENT_REJECTED_ERROR_PREFIX} Please acknowledge this, rethink your strategy, and try a different approach. If you cannot proceed without the rejected operation, summarize the issue and use \`${COMPLETE_TASK_TOOL_NAME}\` to report your findings and the blocker.`;
            this.emitActivity('ERROR', {
              context: 'tool_call',
              name: toolName,
              callId: call.request.callId,
              error,
              errorType: SubagentActivityErrorType.REJECTED,
            });
            // Soft rejection: we do NOT set aborted=true, allowing the agent to rethink.

            // Provide the direct instruction to the model as the tool error response.
            syncResults.set(call.request.callId, [
              {
                functionResponse: {
                  name: toolName,
                  id: call.request.callId,
                  response: { error },
                },
              },
            ]);
            continue; // Skip the generic syncResults.set below
          } else {
            // Hard abort (Ctrl+C)
            this.emitActivity('ERROR', {
              context: 'tool_call',
              name: toolName,
              callId: call.request.callId,
              error: SUBAGENT_CANCELLED_ERROR_MESSAGE,
              errorType: SubagentActivityErrorType.CANCELLED,
            });
            aborted = true;
          }
        }

        // Add result to syncResults for other statuses (success, error, hard abort)
        syncResults.set(call.request.callId, call.response.responseParts);
      }
    }

    // Ensure at least one response per function call to satisfy the M31A API protocol.
    const toolResponseParts: Part[] = [];
    const seenRespCallIds = new Set<string>();
    for (const [index, functionCall] of functionCalls.entries()) {
      let callId = functionCall.id ?? `${promptId}-${index}`;
      if (seenRespCallIds.has(callId)) {
        callId = `${callId}__dup_${index}`;
      }
      seenRespCallIds.add(callId);
      const parts = syncResults.get(callId);

      if (parts && parts.length > 0) {
        for (const part of parts) {
          toolResponseParts.push(
            truncateFunctionResponsePart(part, MAX_STORED_TOOL_OUTPUT_BYTES),
          );
        }
        continue;
      }

      const isAborted = signal.aborted;
      const isTaskComplete =
        functionCall.name === COMPLETE_TASK_TOOL_NAME && taskCompleted;

      // Safely skip missing responses if the run was interrupted or the turn won't be sent back.
      if (isAborted || isTaskComplete) {
        continue;
      }

      throw new Error(
        `[LocalAgentExecutor] Critical System Failure: Tool execution result was lost/dropped by the scheduler for callId ${callId} (${functionCall.name}). This indicates an internal race condition or scheduler bug.`,
      );
    }

    return {
      nextMessage: { role: 'user', parts: toolResponseParts },
      submittedOutput,
      taskCompleted,
      aborted,
    };
  }

  /**
   * Prepares the list of tool function declarations to be sent to the model.
   */
  private prepareToolsList(): FunctionDeclaration[] {
    const toolsList: FunctionDeclaration[] = [];
    const { toolConfig } = this.definition;

    if (toolConfig) {
      for (const toolRef of toolConfig.tools) {
        if (typeof toolRef === 'object' && !('schema' in toolRef)) {
          // Raw `FunctionDeclaration` object.
          toolsList.push(toolRef);
        }
      }
    }
    // Add schemas from tools that were explicitly registered by name, wildcard, or instance.
    toolsList.push(
      ...this.toolRegistry.getFunctionDeclarations(
        this.definition.modelConfig.model,
      ),
    );

    return toolsList;
  }

  /** Builds the system prompt from the agent definition and inputs. */
  private async buildSystemPrompt(inputs: AgentInputs): Promise<string> {
    const { promptConfig } = this.definition;
    const inheritance = this.definition.promptInheritance ?? 'shared-core';
    if (!promptConfig.systemPrompt && inheritance !== 'shared-core') {
      return '';
    }

    // Inject user inputs into the prompt template.
    let finalPrompt = promptConfig.systemPrompt
      ? templateString(promptConfig.systemPrompt, inputs)
      : '';

    // Execution role is authoritative, not prompt inheritance: every agent
    // run by this executor is delegated, so any primary-form clarification
    // protocol embedded in its prompt (e.g. the Generalist's full-primary
    // prompt) is stripped and replaced below with exactly one specialist
    // escalation copy. A delegated Generalist therefore escalates to the
    // primary instead of asking the user or reporting a non-interactive
    // blocker as if it were the primary agent.
    finalPrompt = stripClarificationProtocol(finalPrompt);

    let hasClarificationProtocol = false;
    switch (inheritance) {
      case 'shared-core': {
        const coreContract = renderCoreAgentContract(
          this.context.config.isInteractive(),
          { role: 'specialist' },
        );
        finalPrompt = finalPrompt
          ? `${coreContract}\n\n${finalPrompt}`
          : coreContract;
        hasClarificationProtocol = true;
        break;
      }
      case 'full-primary':
        break;
      default: {
        const exhaustive: never = inheritance;
        throw new Error(
          `Unsupported prompt inheritance mode: ${String(exhaustive)}`,
        );
      }
    }

    if (!hasClarificationProtocol) {
      const clarificationProtocol = renderClarificationProtocol({
        interactive: this.context.config.isInteractive(),
        role: 'specialist',
      });
      finalPrompt = finalPrompt.trim()
        ? `${finalPrompt.trim()}\n\n${clarificationProtocol}`
        : clarificationProtocol;
    }

    // Continuation after clarification: the parent's answer is authoritative
    // context on the resumed invocation, associated by request/delegation ID.
    const clarificationAnswer =
      inputs['clarificationAnswer'] ?? inputs['clarification_answer'];
    if (typeof clarificationAnswer === 'string' && clarificationAnswer) {
      const requestId = inputs['clarificationRequestId'];
      finalPrompt = `${finalPrompt.trim()}\n\n${renderClarificationContinuationContext(
        {
          delegationId: this.delegationIdFromInputs(inputs),
          requestId: typeof requestId === 'string' ? requestId : undefined,
          answer: clarificationAnswer,
        },
      )}`;
    }

    const approvalMode = this.context.config.getApprovalMode();

    // Project profile (issue #192): same concise, sanitized summary the
    // primary agent receives, framed as data rather than instructions.
    const projectProfile = this.context.config.getProjectProfile?.();
    const profileSummary = projectProfile
      ? renderProjectProfileSummary(projectProfile)
      : '';
    if (profileSummary) {
      finalPrompt += `\n\n# Project Profile\n${profileSummary}`;
    }

    // Inject skill SI if ACTIVATE_SKILL_TOOL_NAME is available to this agent.
    // Advertisement is project/task-filtered (issue #192); activation by name
    // through the tool remains available for every enabled skill.
    if (this.toolRegistry.getTool(ACTIVATE_SKILL_TOOL_NAME) !== undefined) {
      const skills = this.context.config.getSkillManager().getSkills();
      if (skills.length > 0) {
        const taskText = promptConfig.query
          ? templateString(promptConfig.query, inputs)
          : undefined;
        const advertisedSkills = selectAdvertisedSkills(
          skills,
          this.context.config.getProjectProfile?.(),
          taskText,
        );
        if (advertisedSkills.length > 0) {
          const skillsPrompt = renderAgentSkills(
            advertisedSkills.map((s) => ({
              name: s.name,
              description: s.description,
              location: s.location,
            })),
          );
          finalPrompt += `\n\n${skillsPrompt}`;
          const recordingService = this.context.config
            .getM31aClient?.()
            ?.getChatRecordingService?.();
          for (const skill of advertisedSkills) {
            recordingService?.recordSkillActivity({
              skillName: skill.name,
              source: 'agent-activation',
              status: 'available',
              promptId: this.agentId,
              agentId: this.definition.name,
              parentCallId: this.parentCallId,
            });
          }
        }
      }
    }

    // Append memory context if available.
    const systemMemory = this.context.config.getSystemInstructionMemory();
    if (systemMemory) {
      finalPrompt += `\n\n${renderUserMemory(systemMemory)}`;
    }

    // Append environment context (CWD and folder structure).
    const dirContext = await getDirectoryContextString(this.context.config);
    finalPrompt += `\n\n# Environment Context\n${dirContext}`;

    if (approvalMode === ApprovalMode.PLAN) {
      const plansDir = this.context.config.storage.getPlansDir();
      finalPrompt += `\n\n# Execution Constraints\nYou are currently operating in Plan Mode. Your write tools are globally restricted to only modifying plan (.md) files in the plans directory: ${plansDir}/. Do not attempt to modify source code directly.`;
    }

    // Append standard rules for non-interactive execution.
    finalPrompt += `
Important Rules:
* You are running as a delegated subagent. \`ask_user\` is withheld from you: only the primary agent may question the user. Follow the Universal Clarification Protocol above — escalate a material decision as a structured clarification request in your completion result instead of asking directly or guessing.
* Work systematically using available tools to complete your task.
* Always use absolute paths for file operations. Construct them using the provided "Environment Context".
* If a tool call is rejected by the user, acknowledge the rejection, rethink your strategy, and try a different approach. Do not repeatedly attempt the same rejected operation.`;

    if (this.definition.outputConfig) {
      finalPrompt += `
* When you have completed your task, you MUST call the \`${COMPLETE_TASK_TOOL_NAME}\` tool with your structured output.
* Do not call any other tools in the same turn as \`${COMPLETE_TASK_TOOL_NAME}\`.
* This is the ONLY way to complete your mission. If you stop calling tools without calling this, you have failed.`;
    } else {
      finalPrompt += `
* When you have completed your task, you MUST call the \`${COMPLETE_TASK_TOOL_NAME}\` tool.
* You MUST include your final findings in the "result" parameter. This is how you return the necessary results for the task to be marked complete.
* Ensure your findings are comprehensive and follow any specific formatting requirements provided in your instructions.
* Do not call any other tools in the same turn as \`${COMPLETE_TASK_TOOL_NAME}\`.
* This is the ONLY way to complete your mission. If you stop calling tools without calling this, you have failed.`;
    }

    return finalPrompt;
  }

  /**
   * Applies template strings to initial messages.
   *
   * @param initialMessages The initial messages from the prompt config.
   * @param inputs The validated input parameters for this invocation.
   * @returns A new array of `Content` with templated strings.
   */
  private applyTemplateToInitialMessages(
    initialMessages: Content[],
    inputs: AgentInputs,
  ): Content[] {
    return initialMessages.map((content) => {
      const newParts = (content.parts ?? []).map((part) => {
        if ('text' in part && part.text !== undefined) {
          return { text: templateString(part.text, inputs) };
        }
        return part;
      });
      return { ...content, parts: newParts };
    });
  }

  /**
   * Checks if the agent should terminate due to exceeding configured limits.
   *
   * @returns The reason for termination, or `null` if execution can continue.
   */
  private checkTermination(
    turnCounter: number,
    maxTurns: number,
  ): AgentTerminateMode | null {
    if (turnCounter >= maxTurns) {
      return AgentTerminateMode.MAX_TURNS;
    }

    return null;
  }

  /** Emits an activity event to the configured callback. */
  private emitActivity(
    type: SubagentActivityEvent['type'],
    data: Record<string, unknown>,
  ): void {
    if (this.onActivity) {
      const event: SubagentActivityEvent = {
        isSubagentActivityEvent: true,
        agentName: this.definition.name,
        type,
        data,
      };
      this.onActivity(event);
    }
  }

  /**
   * Retains a tool output as partial evidence for failed runs, bounded in
   * count and size so termination never fails because of the evidence itself.
   */
  private recordPartialFinding(toolName: string, output?: string | null): void {
    const trimmed = output?.trim();
    if (!trimmed) return;
    this.partialToolFindings.push({
      toolName,
      output: truncateForPartialFinding(trimmed, MAX_PARTIAL_FINDING_CHARS),
    });
    while (this.partialToolFindings.length > MAX_PARTIAL_FINDINGS) {
      this.partialToolFindings.shift();
    }
  }

  /**
   * Formats retained tool outputs as a parent-readable findings section, or
   * an empty string when the run collected nothing.
   */
  private buildPartialFindingsSection(): string {
    if (this.partialToolFindings.length === 0) return '';
    const lines: string[] = [];
    let totalChars = 0;
    for (const finding of this.partialToolFindings) {
      const line = `- [${finding.toolName}] ${finding.output}`;
      totalChars += line.length;
      if (totalChars > MAX_PARTIAL_FINDINGS_TOTAL_CHARS) break;
      lines.push(line);
    }
    if (lines.length === 0) return '';
    return `\n\nPartial findings recovered before termination:\n${lines.join('\n')}`;
  }

  /**
   * Extracts a structured clarification escalation from a completion result,
   * when the agent stopped on a material decision for the primary agent to
   * put to the user. Returns undefined for ordinary results.
   */
  private clarificationFromResult(
    result: string | null,
    delegationId?: string,
  ): StructuredClarificationRequest | undefined {
    const parsed = parseClarificationPayload(result);
    if (!parsed) return undefined;
    return ensureClarificationIdentity(parsed, {
      agentName: this.definition.name,
      delegationId,
      parentSessionId: this.context.parentSessionId || this.context.promptId,
    });
  }

  private delegationIdFromInputs(inputs: AgentInputs): string | undefined {
    const value = inputs['delegationId'] ?? inputs['delegation_id'];
    return typeof value === 'string' && value.trim() ? value : undefined;
  }

  /**
   * Truncates a string to 200 characters in a Unicode-safe way for session summaries.
   */
  private getTruncatedSummary(text: string): string {
    const chars = Array.from(text);
    if (chars.length <= 200) {
      return text;
    }
    return chars.slice(0, 197).join('') + '...';
  }

  /**
   * Parses the arguments for a tool call, handling both JSON strings and objects.
   */
  private parseToolArguments(functionCall: FunctionCall): {
    args: Record<string, unknown>;
    error?: string;
  } {
    const args: Record<string, unknown> = {};
    if (typeof functionCall.args === 'string') {
      try {
        const parsed: unknown = JSON.parse(functionCall.args);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          Object.assign(args, parsed);
        }
        return { args };
      } catch {
        return {
          args: {},
          error: `Failed to parse JSON arguments for tool "${functionCall.name}": ${functionCall.args}. Ensure you provide a valid JSON object.`,
        };
      }
    } else if (functionCall.args) {
      return { args: functionCall.args };
    }
    return { args: {} };
  }
}
