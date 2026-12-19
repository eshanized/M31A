import {
  BaseToolInvocation,
  type ToolConfirmationOutcome,
  type ToolResult,
  type ToolCallConfirmationDetails,
  type ExecuteOptions,
} from '../tools/tools.js';
import {
  DEFAULT_QUERY_STRING,
  type RemoteAgentInputs,
  type RemoteAgentDefinition,
  type AgentInputs,
  type SubagentProgress,
  type SubagentActivityItem,
  SubagentState,
  getRemoteAgentTargetUrl,
} from './types.js';
import { type AgentLoopContext } from '../config/agent-loop-context.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import { RemoteSubagentSession } from './remote-subagent-protocol.js';
import {
  KeyedAsyncLock,
  formatRemoteExecutionError,
  stopRunningActivities,
} from './subagent-invocation-utils.js';
import type { AgentEvent } from '../agent/types.js';
import {
  containsClarificationMarker,
  describeClarificationEscalation,
  ensureClarificationIdentity,
  isPendingClarification,
  parseClarificationPayload,
} from '../prompts/clarification.js';

/** Optional configuration for remote agent invocations. */
export interface SubagentInvocationOptions {
  toolName?: string;
  toolDisplayName?: string;
  onAgentEvent?: (event: AgentEvent) => void;
}

/**
 * Session-based remote agent invocation.
 *
 * This implementation delegates execution to {@link RemoteSubagentSession},
 * which wraps the A2A client streaming behind the AgentProtocol interface.
 *
 * Cross-invocation A2A session state (contextId/taskId) is persisted via a
 * static map keyed by a composite of owning M31A session id, agent name,
 * and target URL. Independent parent sessions never share an A2A
 * conversation, and overlapping calls for one scoped key are serialized.
 */
export class RemoteSessionInvocation extends BaseToolInvocation<
  RemoteAgentInputs,
  ToolResult
> {
  // Persist A2A conversation state across ephemeral invocation instances.
  // Keyed by parent M31A session + agent name + target URL so independent
  // parent sessions never share state, and same-name agents at different
  // endpoints stay independent.
  private static readonly sessionState = new Map<
    string,
    { contextId?: string; taskId?: string }
  >();
  // Serializes load/persist per scoped key (see KeyedAsyncLock).
  private static readonly sessionLock = new KeyedAsyncLock();

  /**
   * Builds a composite key for the sessionState map.
   * Format: `parentSessionId::name::targetUrl`.
   */
  private static sessionKey(
    definition: RemoteAgentDefinition,
    parentSessionId: string,
  ): string {
    const url = getRemoteAgentTargetUrl(definition);
    return `${parentSessionId}::${definition.name}::${url ?? ''}`;
  }

  private parentSessionId(): string {
    return this.context.config.getSessionId?.() ?? 'unknown-session';
  }

  private readonly _onAgentEvent?: (event: AgentEvent) => void;
  private readonly _delegationId: string | undefined;

  constructor(
    private readonly definition: RemoteAgentDefinition,
    private readonly context: AgentLoopContext,
    params: AgentInputs,
    messageBus: MessageBus,
    options?: SubagentInvocationOptions,
  ) {
    const query = params['query'] ?? DEFAULT_QUERY_STRING;
    if (typeof query !== 'string') {
      throw new Error(
        `Remote agent '${definition.name}' requires a string 'query' input.`,
      );
    }
    const delegationIdParam = params['delegationId'];
    // Safe to pass strict object to super
    super(
      { query },
      messageBus,
      options?.toolName ?? definition.name,
      options?.toolDisplayName ?? definition.displayName,
    );
    this._onAgentEvent = options?.onAgentEvent;
    this._delegationId =
      typeof delegationIdParam === 'string' && delegationIdParam.trim()
        ? delegationIdParam
        : undefined;

    // Validate that A2AClientManager is available at construction time
    if (!this.context.config.getA2AClientManager()) {
      throw new Error(
        `Failed to initialize RemoteSessionInvocation for '${definition.name}': A2AClientManager is not available.`,
      );
    }
  }

  getDescription(): string {
    return `Calling remote agent ${this.definition.displayName ?? this.definition.name}`;
  }

  protected override async getConfirmationDetails(
    _abortSignal: AbortSignal,
  ): Promise<ToolCallConfirmationDetails | false> {
    return {
      type: 'info',
      title: `Call Remote Agent: ${this.definition.displayName ?? this.definition.name}`,
      prompt: `Calling remote agent: "${this.params.query}"`,
      onConfirm: async (_outcome: ToolConfirmationOutcome) => {
        // Policy updates are now handled centrally by the scheduler
      },
    };
  }

  async execute(options: ExecuteOptions): Promise<ToolResult> {
    const release = await RemoteSessionInvocation.sessionLock.acquire(
      RemoteSessionInvocation.sessionKey(
        this.definition,
        this.parentSessionId(),
      ),
    );
    try {
      return await this.executeLocked(options);
    } finally {
      release();
    }
  }

  private async executeLocked(options: ExecuteOptions): Promise<ToolResult> {
    const { abortSignal: _signal, updateOutput } = options;
    const agentName = this.definition.displayName ?? this.definition.name;
    const emptyActivity: SubagentActivityItem[] = [];

    // Seed session with prior A2A conversation state
    const stateKey = RemoteSessionInvocation.sessionKey(
      this.definition,
      this.parentSessionId(),
    );
    const priorState = RemoteSessionInvocation.sessionState.get(stateKey);
    const session = new RemoteSubagentSession(
      this.definition,
      this.context,
      this.messageBus,
      priorState,
      _signal,
      this._delegationId,
    );

    // Wire external abort signal to session abort
    const abortListener = () => void session.abort();
    if (_signal?.aborted) {
      void session.abort();
    } else {
      _signal?.addEventListener('abort', abortListener, { once: true });
    }

    // Subscribe for parent session observability
    let unsubscribeParent: (() => void) | undefined;
    if (this._onAgentEvent) {
      unsubscribeParent = session.subscribe(this._onAgentEvent);
    }

    // Subscribe to message events for live SubagentProgress updates
    const unsubscribeProgress = session.subscribe((event: AgentEvent) => {
      if (event.type === 'message' && updateOutput) {
        const currentProgress = session.getLatestProgress();
        if (currentProgress) updateOutput(currentProgress);
      }
    });

    try {
      if (updateOutput) {
        updateOutput({
          isSubagentProgress: true,
          agentName,
          state: SubagentState.RUNNING,
          recentActivity: [
            {
              id: 'pending',
              type: 'thought',
              content: 'Working...',
              status: SubagentState.RUNNING,
            },
          ],
        });
      }

      await session.send({
        message: { content: [{ type: 'text', text: this.params.query }] },
      });

      const result = await session.getResult();

      // The protocol resolves aborts with an empty result rather than
      // rejecting. Detect this and surface proper error state.
      if (_signal?.aborted) {
        const partialProgress = session.getLatestProgress();
        const recentActivity = stopRunningActivities(
          partialProgress?.recentActivity ?? emptyActivity,
          SubagentState.CANCELLED,
        );
        const errorProgress: SubagentProgress = {
          isSubagentProgress: true,
          agentName,
          state: SubagentState.CANCELLED,
          result:
            typeof partialProgress?.result === 'string'
              ? partialProgress.result
              : '',
          recentActivity,
        };
        if (updateOutput) updateOutput(errorProgress);
        return {
          llmContent: [{ text: 'Operation cancelled by user' }],
          returnDisplay: errorProgress,
        };
      }

      // Emit final completed progress
      if (updateOutput) {
        const finalProgress = session.getLatestProgress();
        if (finalProgress) updateOutput(finalProgress);
      }

      // Surface a validated structured clarification escalation from the
      // remote agent's final text so the primary agent can ask the user
      // once. The protocol already set NEEDS_CLARIFICATION progress/state;
      // re-validate defensively here (remote text is untrusted).
      const progressResult = session.getLatestProgress()?.result;
      const progressText =
        typeof progressResult === 'string' ? progressResult : undefined;
      const parsedClarification = parseClarificationPayload(progressText);
      const clarificationRequest = parsedClarification
        ? ensureClarificationIdentity(parsedClarification, {
            agentName: this.definition.name,
            delegationId: this._delegationId,
            parentSessionId: this.context.config.getSessionId?.(),
          })
        : undefined;
      const needsClarification =
        clarificationRequest !== undefined &&
        isPendingClarification(clarificationRequest);
      if (!needsClarification) {
        if (progressText && containsClarificationMarker(progressText)) {
          const notice =
            '[Local runtime notice, not remote-agent text: the remote agent emitted a malformed or unsupported clarification payload. It was treated as ordinary untrusted text and created no clarification state, granted no permission, and marked nothing verified.]';
          const existingContent = result.llmContent;
          const llmContent = Array.isArray(existingContent)
            ? [...existingContent, { text: notice }]
            : typeof existingContent === 'string'
              ? [existingContent, notice]
              : [{ text: notice }];
          return { ...result, llmContent };
        }
        return result;
      }
      const escalation =
        `${describeClarificationEscalation(clarificationRequest, this.definition.name, this.context.config.isInteractive?.() ?? true)}\n` +
        `Questions:\n${JSON.stringify(clarificationRequest.questions)}`;
      const existingContent = result.llmContent;
      const llmContent = Array.isArray(existingContent)
        ? [...existingContent, { text: escalation }]
        : typeof existingContent === 'string'
          ? [existingContent, escalation]
          : [{ text: escalation }];
      return {
        ...result,
        llmContent,
        returnDisplay:
          result.returnDisplay && typeof result.returnDisplay === 'object'
            ? {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
                ...(result.returnDisplay as SubagentProgress),
                state: SubagentState.NEEDS_CLARIFICATION,
                clarificationRequest,
              }
            : result.returnDisplay,
        data: {
          ...result.data,
          clarificationRequest,
          delegationId: clarificationRequest.delegationId,
          clarificationRequestId: clarificationRequest.requestId,
          needsClarification: true,
          subagentState: SubagentState.NEEDS_CLARIFICATION,
        },
      };
    } catch (error: unknown) {
      const partialProgress = session.getLatestProgress();
      const partialOutput =
        typeof partialProgress?.result === 'string'
          ? partialProgress.result
          : '';
      const errorMessage = formatRemoteExecutionError(error);
      const fullDisplay = partialOutput
        ? `${partialOutput}\n\n${errorMessage}`
        : errorMessage;

      const isAbort =
        (error instanceof Error && error.name === 'AbortError') ||
        errorMessage.includes('Aborted');

      const status = isAbort ? SubagentState.CANCELLED : SubagentState.ERROR;
      const recentActivity = stopRunningActivities(
        partialProgress?.recentActivity ?? emptyActivity,
        status,
      );

      const errorProgress: SubagentProgress = {
        isSubagentProgress: true,
        agentName,
        state: status,
        result: fullDisplay,
        recentActivity,
      };

      if (updateOutput) {
        updateOutput(errorProgress);
      }

      return {
        llmContent: [{ text: fullDisplay }],
        returnDisplay: errorProgress,
      };
    } finally {
      // Persist A2A state for next invocation — even on abort/error
      RemoteSessionInvocation.sessionState.set(
        stateKey,
        session.getSessionState(),
      );
      _signal?.removeEventListener('abort', abortListener);
      unsubscribeProgress();
      unsubscribeParent?.();
    }
  }
}
