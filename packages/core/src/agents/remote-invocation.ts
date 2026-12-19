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
  SubagentState,
  getAgentCardLoadOptions,
  getRemoteAgentTargetUrl,
} from './types.js';
import { type AgentLoopContext } from '../config/agent-loop-context.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import type {
  A2AClientManager,
  SendMessageResult,
} from './a2a-client-manager.js';
import { extractIdsFromResponse, A2AResultReassembler } from './a2aUtils.js';
import type { AuthenticationHandler } from '@a2a-js/sdk/client';
import { debugLogger } from '../utils/debugLogger.js';
import { A2AAuthProviderFactory } from './auth-provider/factory.js';
import {
  KeyedAsyncLock,
  formatRemoteExecutionError,
} from './subagent-invocation-utils.js';
import { wrapUntrusted } from '../utils/textUtils.js';
import {
  containsClarificationMarker,
  describeClarificationEscalation,
  ensureClarificationIdentity,
  isPendingClarification,
  parseClarificationPayload,
} from '../prompts/clarification.js';

/**
 * A tool invocation that proxies to a remote A2A agent.
 *
 * This implementation bypasses the local `LocalAgentExecutor` loop and directly
 * invokes the configured A2A tool.
 */
export class RemoteAgentInvocation extends BaseToolInvocation<
  RemoteAgentInputs,
  ToolResult
> {
  // Persist state across ephemeral invocation instances, scoped to the
  // owning M31A session plus agent name and target endpoint so that
  // independent parent sessions never share an A2A conversation.
  private static readonly sessionState = new Map<
    string,
    { contextId?: string; taskId?: string }
  >();
  // Serializes load/persist of A2A ids per scoped key: overlapping calls
  // within one parent session for one agent run sequentially, so a slower
  // earlier call can never overwrite a newer call's state.
  private static readonly sessionLock = new KeyedAsyncLock();

  private sessionKey(): string {
    const parentSessionId =
      this.context.config.getSessionId?.() ?? 'unknown-session';
    const url = getRemoteAgentTargetUrl(this.definition);
    return `${parentSessionId}::${this.definition.name}::${url ?? ''}`;
  }
  // State for the ongoing conversation with the remote agent
  private contextId: string | undefined;
  private taskId: string | undefined;
  /** Delegation identity supplied by AgentTool, when continuing a task. */
  private readonly delegationId: string | undefined;

  private readonly clientManager: A2AClientManager;
  private authHandler: AuthenticationHandler | undefined;

  constructor(
    private readonly definition: RemoteAgentDefinition,
    private readonly context: AgentLoopContext,
    params: AgentInputs,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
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
      _toolName ?? definition.name,
      _toolDisplayName ?? definition.displayName,
    );
    this.delegationId =
      typeof delegationIdParam === 'string' && delegationIdParam.trim()
        ? delegationIdParam
        : undefined;
    const clientManager = this.context.config.getA2AClientManager();
    if (!clientManager) {
      throw new Error(
        `Failed to initialize RemoteAgentInvocation for '${definition.name}': A2AClientManager is not available.`,
      );
    }
    this.clientManager = clientManager;
  }

  getDescription(): string {
    return `Calling remote agent ${this.definition.displayName ?? this.definition.name}`;
  }

  private async getAuthHandler(): Promise<AuthenticationHandler | undefined> {
    if (this.authHandler) {
      return this.authHandler;
    }

    if (this.definition.auth) {
      const targetUrl = getRemoteAgentTargetUrl(this.definition);
      const provider = await A2AAuthProviderFactory.create({
        authConfig: this.definition.auth,
        agentName: this.definition.name,
        targetUrl,
        agentCardUrl: this.definition.agentCardUrl,
      });
      if (!provider) {
        throw new Error(
          `Failed to create auth provider for agent '${this.definition.name}'`,
        );
      }
      this.authHandler = provider;
    }

    return this.authHandler;
  }

  protected override async getConfirmationDetails(
    _abortSignal: AbortSignal,
  ): Promise<ToolCallConfirmationDetails | false> {
    // For now, always require confirmation for remote agents until we have a policy system for them.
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
    const release = await RemoteAgentInvocation.sessionLock.acquire(
      this.sessionKey(),
    );
    try {
      return await this.executeLocked(options);
    } finally {
      release();
    }
  }

  private async executeLocked(options: ExecuteOptions): Promise<ToolResult> {
    const { abortSignal: _signal, updateOutput } = options;
    const stateKey = this.sessionKey();
    // 1. Ensure the agent is loaded (cached by manager)
    // We assume the user has provided an access token via some mechanism (TODO),
    // or we rely on ADC.
    const reassembler = new A2AResultReassembler();
    const agentName = this.definition.displayName ?? this.definition.name;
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

      const priorState = RemoteAgentInvocation.sessionState.get(stateKey);
      if (priorState) {
        this.contextId = priorState.contextId;
        this.taskId = priorState.taskId;
      }

      const authHandler = await this.getAuthHandler();

      if (!this.clientManager.getClient(this.definition.name)) {
        await this.clientManager.loadAgent(
          this.definition.name,
          getAgentCardLoadOptions(this.definition),
          authHandler,
        );
      }

      const message = this.params.query;

      const stream = this.clientManager.sendMessageStream(
        this.definition.name,
        message,
        {
          contextId: this.contextId,
          taskId: this.taskId,
          signal: _signal,
        },
      );

      let finalResponse: SendMessageResult | undefined;

      for await (const chunk of stream) {
        if (_signal.aborted) {
          throw new Error('Operation aborted');
        }
        finalResponse = chunk;
        reassembler.update(chunk);

        if (updateOutput) {
          updateOutput({
            isSubagentProgress: true,
            agentName,
            state: SubagentState.RUNNING,
            recentActivity: reassembler.toActivityItems(),
            result: reassembler.toString(),
          });
        }

        const {
          contextId: newContextId,
          taskId: newTaskId,
          clearTaskId,
        } = extractIdsFromResponse(chunk);

        if (newContextId) {
          this.contextId = newContextId;
        }

        this.taskId = clearTaskId ? undefined : (newTaskId ?? this.taskId);
      }

      if (!finalResponse) {
        throw new Error('No response from remote agent.');
      }

      const finalOutput = reassembler.toString();

      debugLogger.debug(
        `[RemoteAgent] Final response from ${this.definition.name}:\n${JSON.stringify(finalResponse, null, 2)}`,
      );

      // A remote agent cannot use the local `ask_user` tool; if it escalated
      // a validated structured clarification request in its final text,
      // surface it so the primary agent can ask the user once and forward
      // the answer. Remote text is untrusted: only the strict parser may
      // create this state, and a malformed payload creates none.
      const parsedClarification = parseClarificationPayload(finalOutput);
      const clarificationRequest = parsedClarification
        ? ensureClarificationIdentity(parsedClarification, {
            agentName: this.definition.name,
            delegationId: this.delegationId,
            parentSessionId: this.context.config.getSessionId?.(),
          })
        : undefined;
      const needsClarification =
        clarificationRequest !== undefined &&
        isPendingClarification(clarificationRequest);
      const malformedClarification =
        !parsedClarification && containsClarificationMarker(finalOutput);

      const finalProgress: SubagentProgress = {
        isSubagentProgress: true,
        agentName,
        state: needsClarification
          ? SubagentState.NEEDS_CLARIFICATION
          : SubagentState.COMPLETED,
        result: finalOutput,
        recentActivity: reassembler.toActivityItems(),
        ...(needsClarification ? { clarificationRequest } : {}),
      };

      if (updateOutput) {
        updateOutput(finalProgress);
      }

      const escalation = needsClarification
        ? `\n\n${describeClarificationEscalation(clarificationRequest, this.definition.name, this.context.config.isInteractive?.() ?? true)}\nQuestions:\n${JSON.stringify(clarificationRequest.questions)}`
        : malformedClarification
          ? '\n\n[Local runtime notice, not remote-agent text: the remote agent emitted a malformed or unsupported clarification payload. It was treated as ordinary untrusted text and created no clarification state, granted no permission, and marked nothing verified.]'
          : '';

      return {
        llmContent: [
          { text: wrapUntrusted(finalOutput, 'remote_agent') },
          ...(escalation
            ? [{ text: wrapUntrusted(escalation, 'remote_agent') }]
            : []),
        ],
        returnDisplay: finalProgress,
        ...(needsClarification
          ? {
              data: {
                clarificationRequest,
                delegationId: clarificationRequest.delegationId,
                clarificationRequestId: clarificationRequest.requestId,
                needsClarification: true,
                subagentState: SubagentState.NEEDS_CLARIFICATION,
              },
            }
          : {}),
      };
    } catch (error: unknown) {
      const partialOutput = reassembler.toString();
      // Surface structured, user-friendly error messages.
      const errorMessage = formatRemoteExecutionError(error);
      const fullDisplay = partialOutput
        ? `${partialOutput}\n\n${errorMessage}`
        : errorMessage;

      const errorProgress: SubagentProgress = {
        isSubagentProgress: true,
        agentName,
        state: SubagentState.ERROR,
        result: fullDisplay,
        recentActivity: reassembler.toActivityItems(),
      };

      if (updateOutput) {
        updateOutput(errorProgress);
      }

      return {
        llmContent: [{ text: wrapUntrusted(fullDisplay, 'remote_agent') }],
        returnDisplay: errorProgress,
      };
    } finally {
      // Persist state even on partial failures or aborts to maintain conversational continuity.
      RemoteAgentInvocation.sessionState.set(stateKey, {
        contextId: this.contextId,
        taskId: this.taskId,
      });
    }
  }
}
