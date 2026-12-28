import {
  BaseDeclarativeTool,
  Kind,
  type ToolInvocation,
  type ToolResult,
  BaseToolInvocation,
  type ToolCallConfirmationDetails,
  type ExecuteOptions,
  type ForcedToolDecision,
} from '../tools/tools.js';
import {
  MAX_SUBAGENT_DEPTH,
  type AgentLoopContext,
} from '../config/agent-loop-context.js';
import type { MessageBus } from '../confirmation-bus/message-bus.js';
import type { AgentDefinition, AgentInputs } from './types.js';
import { randomUUID } from 'node:crypto';
import {
  clarificationHandoffRegistry,
  type ClarificationHandoffEntry,
} from './clarification-handoff.js';
import {
  ensureClarificationIdentity,
  isPendingClarification,
  type StructuredClarificationRequest,
} from '../prompts/clarification.js';
import { LocalSubagentInvocation } from './local-invocation.js';
import { RemoteAgentInvocation } from './remote-invocation.js';
import { LocalSessionInvocation } from './local-session-invocation.js';
import { RemoteSessionInvocation } from './remote-session-invocation.js';
import { BROWSER_AGENT_NAME } from './browser/browserAgentDefinition.js';
import { BrowserAgentInvocation } from './browser/browserAgentInvocation.js';
import type { AgentEvent } from '../agent/types.js';
import { formatUserHintsForModel } from '../utils/fastAckHelper.js';
import { isRecord } from '../utils/markdownUtils.js';
import { runInDevTraceSpan } from '../telemetry/trace.js';
import {
  M31aCliOperation,
  GEN_AI_AGENT_DESCRIPTION,
  GEN_AI_AGENT_NAME,
} from '../telemetry/constants.js';
import { AGENT_TOOL_NAME } from '../tools/tool-names.js';

/**
 * A unified tool for invoking subagents.
 *
 * Handles looking up the subagent, validating its eligibility,
 * mapping the general 'prompt' parameter to the agent's specific schema,
 * and delegating execution.
 */
export interface AgentToolParams {
  agent_name: string;
  prompt: string;
  /**
   * Continuation only: delegation identity from a blocked subagent result.
   * Omit for a fresh delegation (one is generated and returned in the
   * result data when the child blocks on clarification).
   */
  delegation_id?: string;
  /** Continuation only: request identity from the blocked result. */
  clarification_request_id?: string;
  /**
   * Continuation only: the user's verbatim answer (from `ask_user`) for
   * that exact request. Requires delegation_id + clarification_request_id.
   */
  clarification_answer?: string;
}

export class AgentTool extends BaseDeclarativeTool<
  AgentToolParams,
  ToolResult
> {
  static readonly Name = AGENT_TOOL_NAME;

  constructor(
    private context: AgentLoopContext,
    messageBus: MessageBus,
    private readonly onAgentEvent?: (event: AgentEvent) => void,
  ) {
    super(
      AGENT_TOOL_NAME,
      'Invoke Subagent',
      'Invoke a subagent to perform a specific task or investigation.',
      Kind.Agent,
      {
        type: 'object',
        properties: {
          agent_name: {
            type: 'string',
            description: 'Name of the subagent to invoke',
          },
          prompt: {
            type: 'string',
            description:
              'The COMPLETE query to send the subagent. MUST be comprehensive and detailed. Include all context, background, questions, and expected output format. Do NOT send brief or incomplete instructions.',
          },
          delegation_id: {
            type: 'string',
            description:
              'Only when continuing a clarification-blocked delegation: the delegation_id from that blocked result. Omit for a fresh delegation.',
          },
          clarification_request_id: {
            type: 'string',
            description:
              'Only when continuing a clarification-blocked delegation: the clarification_request_id from that blocked result.',
          },
          clarification_answer: {
            type: 'string',
            description:
              "Only when continuing a clarification-blocked delegation: the user's verbatim answer from ask_user for that exact request. Requires delegation_id and clarification_request_id.",
          },
        },
        required: ['agent_name', 'prompt'],
      },
      messageBus,
      /* isOutputMarkdown */ true,
      /* canUpdateOutput */ true,
    );
  }

  /**
   * Rebinds a cloned agent tool to the current subagent's restricted registries.
   */
  setAgentLoopContext(context: AgentLoopContext): void {
    this.context = context;
  }

  protected createInvocation(
    params: AgentToolParams,
    messageBus: MessageBus,
    _toolName?: string,
    _toolDisplayName?: string,
  ): ToolInvocation<AgentToolParams, ToolResult> {
    if ((this.context.subagentDepth ?? 0) >= MAX_SUBAGENT_DEPTH) {
      throw new Error(
        `Maximum nested subagent depth (${MAX_SUBAGENT_DEPTH}) exceeded.`,
      );
    }

    const registry = this.context.config.getAgentRegistry();
    const definition = registry.getDefinition(params.agent_name);

    if (!definition) {
      throw new Error(`Subagent '${params.agent_name}' not found.`);
    }

    // Smart Parameter Mapping
    const mappedInputs = this.mapParams(
      params.prompt,
      definition.inputConfig.inputSchema,
    );

    return new DelegateInvocation(
      params,
      mappedInputs,
      messageBus,
      definition,
      this.context,
      _toolName,
      _toolDisplayName,
      this.onAgentEvent,
    );
  }

  private mapParams(prompt: string, schema: unknown): AgentInputs {
    const schemaObj: unknown = schema;
    if (!isRecord(schemaObj)) {
      return { prompt };
    }
    const properties = schemaObj['properties'];
    if (isRecord(properties)) {
      const keys = Object.keys(properties);
      if (keys.length === 1) {
        return { [keys[0]]: prompt };
      }
    }
    return { prompt };
  }
}

class DelegateInvocation extends BaseToolInvocation<
  AgentToolParams,
  ToolResult
> {
  private readonly startIndex: number;
  /** Stable delegation identity for this logical task (fresh or continued). */
  private readonly delegationId: string;
  private answeredEntry: ClarificationHandoffEntry | undefined;
  private continuationInputsCache: AgentInputs | undefined;

  constructor(
    params: AgentToolParams,
    private readonly mappedInputs: AgentInputs,
    messageBus: MessageBus,
    private readonly definition: AgentDefinition,
    private readonly context: AgentLoopContext,
    _toolName?: string,
    _toolDisplayName?: string,
    private readonly onAgentEvent?: (event: AgentEvent) => void,
  ) {
    super(
      params,
      messageBus,
      _toolName ?? AGENT_TOOL_NAME,
      _toolDisplayName ?? `Invoke ${definition.displayName ?? definition.name}`,
    );
    this.startIndex = context.config.injectionService.getLatestInjectionIndex();
    this.delegationId = params.delegation_id?.trim() || randomUUID();

    const hasAnswer = params.clarification_answer !== undefined;
    const hasRequestId = params.clarification_request_id !== undefined;
    if (params.delegation_id && !hasAnswer && !hasRequestId) {
      throw new Error(
        `Delegation ${this.delegationId} cannot be resumed without a clarification answer. Pass clarification_answer (the user's verbatim ask_user answer) together with clarification_request_id from the blocked result, or omit delegation_id to start a fresh delegation.`,
      );
    }
    if (hasAnswer !== hasRequestId) {
      throw new Error(
        'Clarification continuation requires both clarification_answer and clarification_request_id (plus delegation_id).',
      );
    }
    if (!params.delegation_id && hasAnswer) {
      throw new Error(
        'Clarification continuation requires delegation_id from the blocked subagent result.',
      );
    }
  }

  /**
   * Builds child inputs for a continuation without mutating registry state
   * (used for confirmation previews). `apply` answers for real at execute.
   */
  private buildContinuationInputs(
    entry: ClarificationHandoffEntry,
  ): AgentInputs {
    const continuationPrompt =
      clarificationHandoffRegistry.buildContinuationPrompt(
        entry,
        this.params.prompt,
      );
    // Re-map the rebuilt prompt onto the child's primary input key.
    const mapped = this.mapPrompt(continuationPrompt);
    return {
      ...mapped,
      delegationId: entry.delegationId,
      clarificationRequestId: entry.requestId,
      clarificationAnswer: entry.answer,
      clarificationQuestions: entry.request.questions,
    };
  }

  private mapPrompt(prompt: string): AgentInputs {
    const schemaObj: unknown = this.definition.inputConfig.inputSchema;
    if (!isRecord(schemaObj)) return { prompt };
    const properties = schemaObj['properties'];
    if (isRecord(properties)) {
      const keys = Object.keys(properties);
      if (keys.length === 1) return { [keys[0]]: prompt };
    }
    return { prompt };
  }

  private previewMappedInputs(): AgentInputs {
    if (!this.params.clarification_answer) {
      return { ...this.mappedInputs, delegationId: this.delegationId };
    }
    const entry = clarificationHandoffRegistry.get(
      this.delegationId,
      this.params.clarification_request_id ?? '',
    );
    if (!entry) {
      // execute() will raise the precise registry error; preview falls back
      // to the raw prompt so confirmation rendering never throws first.
      return { ...this.mappedInputs, delegationId: this.delegationId };
    }
    return this.buildContinuationInputs({
      ...entry,
      status: 'answered',
      answer: this.params.clarification_answer,
    });
  }

  private applyContinuationInputs(): AgentInputs {
    if (this.continuationInputsCache) return this.continuationInputsCache;
    if (!this.params.clarification_answer) {
      this.continuationInputsCache = {
        ...this.mappedInputs,
        delegationId: this.delegationId,
      };
      return this.continuationInputsCache;
    }
    const requestId = this.params.clarification_request_id ?? '';
    const pending = clarificationHandoffRegistry.get(
      this.delegationId,
      requestId,
    );
    if (pending && pending.agentName !== this.definition.name) {
      throw new Error(
        `Clarification request ${pending.requestId} belongs to agent '${pending.agentName}', not '${this.definition.name}'; refusing to deliver the answer to the wrong subagent.`,
      );
    }
    const entry = clarificationHandoffRegistry.answerPending({
      delegationId: this.delegationId,
      requestId,
      answer: this.params.clarification_answer,
    });
    if (entry.agentName !== this.definition.name) {
      throw new Error(
        `Clarification request ${entry.requestId} belongs to agent '${entry.agentName}', not '${this.definition.name}'; refusing to deliver the answer to the wrong subagent.`,
      );
    }
    this.answeredEntry = entry;
    this.continuationInputsCache = this.buildContinuationInputs(entry);
    return this.continuationInputsCache;
  }

  private registerClarificationResult(result: ToolResult): ToolResult {
    const raw = result.data?.['clarificationRequest'];
    if (!isRecord(raw) || !Array.isArray(raw['questions'])) {
      return result;
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const request = raw as unknown as StructuredClarificationRequest;
    if (!isPendingClarification(request)) return result;
    // The runtime delegation ID is authoritative: an identity embedded by
    // the child (in particular by an untrusted remote agent) never replaces
    // the delegation this invocation created or is continuing.
    const ensured = {
      ...ensureClarificationIdentity(request, {
        agentName: this.definition.name,
        delegationId: this.delegationId,
        parentSessionId: this.context.config.getSessionId(),
      }),
      delegationId: this.delegationId,
    };
    const entry = clarificationHandoffRegistry.registerPending({
      delegationId: ensured.delegationId,
      requestId: ensured.requestId,
      agentName: this.definition.name,
      parentSessionId: this.context.config.getSessionId(),
      request: ensured,
      originalPrompt: this.answeredEntry?.originalPrompt ?? this.params.prompt,
    });
    const canAskUser =
      (this.context.config.isInteractive?.() ?? true) &&
      this.context.config.resolveModelToolCallingCapability?.() !==
        'unsupported';
    const machineLine =
      `M31A_DELEGATION_CLARIFICATION: delegation_id=${entry.delegationId} ` +
      `clarification_request_id=${entry.requestId} agent_name=${entry.agentName} ` +
      (canAskUser
        ? 'status=pending (subagent blocked; ask the user once via ask_user, then re-invoke with delegation_id, clarification_request_id, and clarification_answer)'
        : 'status=pending (subagent blocked; interactive clarification is unavailable for the active model/mode — do not call ask_user or invent an answer; report a structured blocker preserving these IDs and leave the task blocked)');
    const llmContent = Array.isArray(result.llmContent)
      ? [...result.llmContent, { text: machineLine }]
      : typeof result.llmContent === 'string'
        ? [result.llmContent, machineLine]
        : result.llmContent;
    return {
      ...result,
      llmContent,
      data: {
        ...result.data,
        clarificationRequest: ensured,
        delegationId: entry.delegationId,
        clarificationRequestId: entry.requestId,
        needsClarification: true,
      },
    };
  }

  getDescription(): string {
    return `Delegating to agent '${this.definition.name}'`;
  }

  private buildChildInvocation(
    agentArgs: AgentInputs,
  ): ToolInvocation<AgentInputs, ToolResult> {
    if (this.definition.name === BROWSER_AGENT_NAME) {
      return new BrowserAgentInvocation(
        this.context,
        agentArgs,
        this.messageBus,
        this._toolName,
        this._toolDisplayName,
      );
    }

    const useSession = this.context.config.isAgentSessionSubagentEnabled();
    const options = this.onAgentEvent
      ? { onAgentEvent: this.onAgentEvent }
      : undefined;

    if (this.definition.kind === 'remote') {
      if (useSession) {
        return new RemoteSessionInvocation(
          this.definition,
          this.context,
          agentArgs,
          this.messageBus,
          options,
        );
      }
      return new RemoteAgentInvocation(
        this.definition,
        this.context,
        agentArgs,
        this.messageBus,
      );
    } else {
      if (useSession) {
        return new LocalSessionInvocation(
          this.definition,
          this.context,
          agentArgs,
          this.messageBus,
          options,
        );
      }
      return new LocalSubagentInvocation(
        this.definition,
        this.context,
        agentArgs,
        this.messageBus,
      );
    }
  }

  override async shouldConfirmExecute(
    abortSignal: AbortSignal,
    forcedDecision?: ForcedToolDecision,
  ): Promise<ToolCallConfirmationDetails | false> {
    const hintedParams = this.withUserHints(this.previewMappedInputs());
    const invocation = this.buildChildInvocation(hintedParams);
    // Evaluate policy against the original invoke_agent params (including
    // agent_name) before delegating to the child invocation, whose mapped
    // params replace prompt/agent_name with the child schema's fields.
    const parentDecision =
      forcedDecision ?? (await this.getMessageBusDecision(abortSignal));
    if (parentDecision === 'deny') {
      throw new Error(
        `Tool execution for "${this._toolDisplayName || this._toolName}" denied by policy.`,
      );
    }
    if (parentDecision === 'ask_user') {
      return invocation.shouldConfirmExecute(abortSignal, 'ask_user');
    }
    return invocation.shouldConfirmExecute(abortSignal, forcedDecision);
  }

  async execute(options: ExecuteOptions): Promise<ToolResult> {
    const { abortSignal: signal, updateOutput } = options;
    const hintedParams = this.withUserHints(this.applyContinuationInputs());
    const invocation = this.buildChildInvocation(hintedParams);

    return runInDevTraceSpan(
      {
        operation: M31aCliOperation.AgentCall,
        logPrompts: this.context.config.getTelemetryLogPromptsEnabled(),
        tracesEnabled: this.context.config.getTelemetryTracesEnabled(),
        sessionId: this.context.config.getSessionId(),
        attributes: {
          [GEN_AI_AGENT_NAME]: this.definition.name,
          [GEN_AI_AGENT_DESCRIPTION]: this.definition.description,
        },
      },
      async ({ metadata }) => {
        metadata.input = this.params;
        const result = await invocation.execute({
          abortSignal: signal,
          updateOutput,
        });
        const registered = this.registerClarificationResult(result);
        metadata.output = registered;
        return registered;
      },
    );
  }

  private withUserHints(agentArgs: AgentInputs): AgentInputs {
    if (this.definition.kind !== 'remote') {
      return agentArgs;
    }

    const userHints = this.context.config.injectionService.getInjectionsAfter(
      this.startIndex,
      'user_steering',
    );
    const formattedHints = formatUserHintsForModel(userHints);
    if (!formattedHints) {
      return agentArgs;
    }

    // Find the primary key to append hints to
    const schemaObj: unknown = this.definition.inputConfig.inputSchema;
    if (!isRecord(schemaObj)) {
      return agentArgs;
    }
    const properties = schemaObj['properties'];
    if (isRecord(properties)) {
      const keys = Object.keys(properties);
      const primaryKey = keys.length === 1 ? keys[0] : 'prompt';

      const value = agentArgs[primaryKey];
      if (typeof value !== 'string' || value.trim().length === 0) {
        return agentArgs;
      }

      return {
        ...agentArgs,
        [primaryKey]: `${formattedHints}\n\n${value}`,
      };
    }

    return agentArgs;
  }
}
