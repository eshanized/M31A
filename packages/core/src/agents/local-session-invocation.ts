import { type AgentLoopContext } from '../config/agent-loop-context.js';
import {
  BaseToolInvocation,
  type ToolResult,
  type ExecuteOptions,
} from '../tools/tools.js';
import {
  type LocalAgentDefinition,
  type AgentInputs,
  AgentTerminateMode,
  SubagentState,
  getSubagentStateForOutput,
} from './types.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { LocalSubagentSession } from './local-subagent-protocol.js';
import { SubagentActivityTracker } from './subagent-invocation-utils.js';
import type { AgentEvent } from '../agent/types.js';
import { describeClarificationEscalation } from '../prompts/clarification.js';

const MAX_RECENT_ACTIVITY = 3;

/** Optional configuration for subagent invocations. */
export interface SubagentInvocationOptions {
  toolName?: string;
  toolDisplayName?: string;
  onAgentEvent?: (event: AgentEvent) => void;
}

/**
 * Session-based local subagent invocation.
 *
 * This class orchestrates the execution of a defined agent by:
 * 1. Using {@link LocalSubagentSession} as the execution engine.
 * 2. Bridging the agent's streaming activity (e.g., thoughts) to the tool's
 *    live output stream via the session's rawActivityCallback.
 * 3. Formatting the final result into a {@link ToolResult}.
 */
export class LocalSessionInvocation extends BaseToolInvocation<
  AgentInputs,
  ToolResult
> {
  private readonly _onAgentEvent?: (event: AgentEvent) => void;

  /**
   * @param definition The definition object that configures the agent.
   * @param context The agent loop context.
   * @param params The validated input parameters for the agent.
   * @param messageBus Message bus for policy enforcement.
   * @param options Optional overrides for tool name, display name, and event callback.
   */
  constructor(
    private readonly definition: LocalAgentDefinition,
    private readonly context: AgentLoopContext,
    params: AgentInputs,
    messageBus: MessageBus,
    options?: SubagentInvocationOptions,
  ) {
    super(
      params,
      messageBus,
      options?.toolName ?? definition.name,
      options?.toolDisplayName ?? definition.displayName,
    );
    this._onAgentEvent = options?.onAgentEvent;
  }

  /**
   * Returns a concise, human-readable description of the invocation.
   * Used for logging and display purposes.
   */
  getDescription(): string {
    const inputSummary = Object.entries(this.params)
      .map(([key, value]) => `${key}: ${String(value)}`)
      .join(', ');

    return `Running subagent '${this.definition.name}' with inputs: { ${inputSummary} }`;
  }

  async execute(options: ExecuteOptions): Promise<ToolResult> {
    const { abortSignal: signal, updateOutput } = options;
    const tracker = new SubagentActivityTracker({
      agentName: this.definition.name,
      displayName: this.definition.displayName,
      messageBus: this.messageBus,
      updateOutput,
      maxRecentActivity: MAX_RECENT_ACTIVITY,
      trimToolNames: true,
    });

    // Create session with the raw activity callback for rich progress display
    const session = new LocalSubagentSession(
      this.definition,
      this.context,
      this.messageBus,
      (activity) => tracker.handleActivity(activity),
      signal,
    );

    // Subscribe for parent session observability
    let unsubscribeParent: (() => void) | undefined;
    if (this._onAgentEvent) {
      unsubscribeParent = session.subscribe(this._onAgentEvent);
    }

    // Wire external abort signal to session abort
    const abortListener = () => void session.abort();
    if (signal.aborted) {
      void session.abort();
    } else {
      signal.addEventListener('abort', abortListener, { once: true });
    }

    try {
      if (updateOutput) {
        updateOutput(tracker.buildProgress(SubagentState.RUNNING));
      }

      // Buffer non-query params, then send query as message to start execution
      const query = String(this.params['query'] ?? '');
      const otherParams = { ...this.params } as Record<string, unknown>;
      delete otherParams['query'];
      if (Object.keys(otherParams).length > 0) {
        await session.send({ update: { config: otherParams } });
      }
      await session.send({
        message: { content: [{ type: 'text', text: query }] },
      });

      const output = await session.getResult();

      if (
        signal.aborted ||
        output.terminate_reason === AgentTerminateMode.ABORTED
      ) {
        if (updateOutput) {
          updateOutput(tracker.buildProgress(SubagentState.CANCELLED));
        }

        const cancelError = new Error('Operation cancelled by user');
        cancelError.name = 'AbortError';
        throw cancelError;
      }

      const progressState = getSubagentStateForOutput(output);
      const completed = progressState === SubagentState.COMPLETED;
      const needsClarification =
        progressState === SubagentState.NEEDS_CLARIFICATION;
      const progress = tracker.buildProgress(progressState, {
        result: output.result,
        terminateReason: output.terminate_reason,
        ...(output.clarificationRequest
          ? { clarificationRequest: output.clarificationRequest }
          : {}),
      });

      if (updateOutput) {
        updateOutput(progress);
      }

      const clarificationRequest = output.clarificationRequest;
      const escalation = clarificationRequest
        ? `\n\n${describeClarificationEscalation(clarificationRequest, this.definition.name, this.context.config.isInteractive?.() ?? true)}\nQuestions:\n${JSON.stringify(clarificationRequest.questions)}`
        : '';
      const resultContent = completed
        ? `Subagent '${this.definition.name}' completed successfully.
Termination Reason: ${output.terminate_reason}
Result:
${output.result}${escalation}`
        : needsClarification
          ? `Subagent '${this.definition.name}' is BLOCKED pending user clarification — it has not completed.
Termination Reason: ${output.terminate_reason}
Blocked result:
${output.result}${escalation}`
          : `Subagent '${this.definition.name}' did not complete successfully.
Termination Reason: ${output.terminate_reason}
Partial result:
${output.result}${escalation}`;

      return {
        llmContent: [{ text: resultContent }],
        returnDisplay: progress,
        data: {
          subagentState: progressState,
          terminateReason: output.terminate_reason,
          completed,
          ...(needsClarification ? { needsClarification: true } : {}),
          ...(clarificationRequest ? { clarificationRequest } : {}),
        },
      };
    } catch (error) {
      const { isAbort, errorMessage, progress } = tracker.finalizeError(error);

      if (isAbort) {
        throw error;
      }

      return {
        llmContent: `Subagent '${this.definition.name}' failed. Error: ${errorMessage}`,
        returnDisplay: progress,
      };
    } finally {
      signal.removeEventListener('abort', abortListener);
      unsubscribeParent?.();
    }
  }
}
