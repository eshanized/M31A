import {
  createUserContent,
  type Content,
  type PartListUnion,
  type GenerateContentResponse,
  type FunctionCall,
  type FunctionDeclaration,
  type FinishReason,
  type GenerateContentResponseUsageMetadata,
} from '@m31a/genai';
import type {
  ToolCallConfirmationDetails,
  ToolResult,
} from '../tools/tools.js';
import { getResponseText } from '../utils/partUtils.js';
import { reportError } from '../utils/errorReporting.js';
import { ragLogger, type RagSnippet } from '../utils/ragLogger.js';
import {
  getErrorMessage,
  UnauthorizedError,
  toFriendlyError,
} from '../utils/errors.js';
import { InvalidStreamError, type M31aChat } from './m31aChat.js';
import {
  IncrementalThoughtParser,
  type ThoughtSummary,
} from '../utils/thoughtUtils.js';
import type { ModelConfigKey } from '../services/modelConfigService.js';
import { getCitations } from '../utils/generateContentResponseUtilities.js';
import { LlmRole } from '../telemetry/types.js';
import { populateToolDisplay } from '../agent/tool-display-utils.js';

import {
  type ToolCallRequestInfo,
  type ToolCallResponseInfo,
} from '../scheduler/types.js';

export interface ServerTool {
  name: string;
  schema: FunctionDeclaration;
  // The execute method signature might differ slightly or be wrapped
  execute(
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ToolResult>;
  shouldConfirmExecute(
    params: Record<string, unknown>,
    abortSignal: AbortSignal,
  ): Promise<ToolCallConfirmationDetails | false>;
}

export enum M31aEventType {
  Content = 'content',
  ToolCallRequest = 'tool_call_request',
  ToolCallResponse = 'tool_call_response',
  ToolCallConfirmation = 'tool_call_confirmation',
  UserCancelled = 'user_cancelled',
  Error = 'error',
  ChatCompressed = 'chat_compressed',
  Thought = 'thought',
  MaxSessionTurns = 'max_session_turns',
  Finished = 'finished',
  LoopDetected = 'loop_detected',
  Citation = 'citation',
  Retry = 'retry',
  ContextWindowWillOverflow = 'context_window_will_overflow',
  InvalidStream = 'invalid_stream',
  ModelInfo = 'model_info',
  AgentExecutionStopped = 'agent_execution_stopped',
  AgentExecutionBlocked = 'agent_execution_blocked',
}

export type ServerM31aRetryEvent = {
  type: M31aEventType.Retry;
};

export type ServerM31aAgentExecutionStoppedEvent = {
  type: M31aEventType.AgentExecutionStopped;
  value: {
    reason: string;
    systemMessage?: string;
    contextCleared?: boolean;
  };
};

export type ServerM31aAgentExecutionBlockedEvent = {
  type: M31aEventType.AgentExecutionBlocked;
  value: {
    reason: string;
    systemMessage?: string;
    contextCleared?: boolean;
  };
};

export type ServerM31aContextWindowWillOverflowEvent = {
  type: M31aEventType.ContextWindowWillOverflow;
  value: {
    estimatedRequestTokenCount: number;
    remainingTokenCount: number;
  };
};

export type ServerM31aInvalidStreamEvent = {
  type: M31aEventType.InvalidStream;
  value: {
    type:
      | 'NO_FINISH_REASON'
      | 'NO_RESPONSE_TEXT'
      | 'MALFORMED_FUNCTION_CALL'
      | 'UNEXPECTED_TOOL_CALL'
      | 'MAX_TOKENS_EXCEEDED'
      | 'SAFETY_BLOCKED'
      | 'RECITATION_BLOCKED'
      | 'OTHER_BLOCKED'
      | 'THINKING_ONLY_RESPONSE';
    message: string;
  };
};

export type ServerM31aModelInfoEvent = {
  type: M31aEventType.ModelInfo;
  value: string;
};

export interface StructuredError {
  message: string;
  status?: number;
}

export interface M31aErrorEventValue {
  error: unknown;
}

export interface M31aFinishedEventValue {
  reason: FinishReason | undefined;
  usageMetadata: GenerateContentResponseUsageMetadata | undefined;
}

export interface ServerToolCallConfirmationDetails {
  request: ToolCallRequestInfo;
  details: ToolCallConfirmationDetails;
}

export type ServerM31aContentEvent = {
  type: M31aEventType.Content;
  value: string;
  traceId?: string;
};

export type ServerM31aThoughtEvent = {
  type: M31aEventType.Thought;
  value: ThoughtSummary;
  traceId?: string;
};

export type ServerM31aToolCallRequestEvent = {
  type: M31aEventType.ToolCallRequest;
  value: ToolCallRequestInfo;
};

export type ServerM31aToolCallResponseEvent = {
  type: M31aEventType.ToolCallResponse;
  value: ToolCallResponseInfo;
};

export type ServerM31aToolCallConfirmationEvent = {
  type: M31aEventType.ToolCallConfirmation;
  value: ServerToolCallConfirmationDetails;
};

export type ServerM31aUserCancelledEvent = {
  type: M31aEventType.UserCancelled;
};

export type ServerM31aErrorEvent = {
  type: M31aEventType.Error;
  value: M31aErrorEventValue;
};

export enum CompressionStatus {
  /** The compression was successful */
  COMPRESSED = 1,

  /** The compression failed due to the compression inflating the token count */
  COMPRESSION_FAILED_INFLATED_TOKEN_COUNT,

  /** The compression failed due to an error counting tokens */
  COMPRESSION_FAILED_TOKEN_COUNT_ERROR,

  /** The compression failed because the summary was empty */
  COMPRESSION_FAILED_EMPTY_SUMMARY,

  /** The compression was not necessary and no action was taken */
  NOOP,

  /** The compression was skipped due to previous failure, but content was truncated to budget */
  CONTENT_TRUNCATED,
}

export interface ChatCompressionInfo {
  originalTokenCount: number;
  newTokenCount: number;
  compressionStatus: CompressionStatus;
}

export type ServerM31aChatCompressedEvent = {
  type: M31aEventType.ChatCompressed;
  value: ChatCompressionInfo | null;
};

export type ServerM31aMaxSessionTurnsEvent = {
  type: M31aEventType.MaxSessionTurns;
};

export type ServerM31aFinishedEvent = {
  type: M31aEventType.Finished;
  value: M31aFinishedEventValue;
};

export type ServerM31aLoopDetectedEvent = {
  type: M31aEventType.LoopDetected;
};

export type ServerM31aCitationEvent = {
  type: M31aEventType.Citation;
  value: string;
};

// The original union type, now composed of the individual types
export type ServerM31aStreamEvent =
  | ServerM31aChatCompressedEvent
  | ServerM31aCitationEvent
  | ServerM31aContentEvent
  | ServerM31aErrorEvent
  | ServerM31aFinishedEvent
  | ServerM31aLoopDetectedEvent
  | ServerM31aMaxSessionTurnsEvent
  | ServerM31aThoughtEvent
  | ServerM31aToolCallConfirmationEvent
  | ServerM31aToolCallRequestEvent
  | ServerM31aToolCallResponseEvent
  | ServerM31aUserCancelledEvent
  | ServerM31aRetryEvent
  | ServerM31aContextWindowWillOverflowEvent
  | ServerM31aInvalidStreamEvent
  | ServerM31aModelInfoEvent
  | ServerM31aAgentExecutionStoppedEvent
  | ServerM31aAgentExecutionBlockedEvent;

// A turn manages the agentic loop turn within the server context.
export class Turn {
  private callCounter = 0;

  readonly pendingToolCalls: ToolCallRequestInfo[] = [];
  private debugResponses: GenerateContentResponse[] = [];
  private pendingCitations = new Set<string>();
  private cachedResponseText: string | undefined = undefined;
  finishReason: FinishReason | undefined = undefined;
  private hasLoggedRagTrace = false;

  constructor(
    private readonly chat: M31aChat,
    private readonly prompt_id: string,
  ) {}

  // The run method yields simpler events suitable for server logic
  async *run(
    modelConfigKey: ModelConfigKey,
    req: PartListUnion,
    signal: AbortSignal,
    options: {
      displayContent?: PartListUnion;
      role?: LlmRole;
      apiHistoryOverride?: Content[];
    } = {},
  ): AsyncGenerator<ServerM31aStreamEvent> {
    const { displayContent, role = LlmRole.MAIN, apiHistoryOverride } = options;
    const thoughtParser = new IncrementalThoughtParser();
    try {
      // Note: This assumes `sendMessageStream` yields events like
      // { type: StreamEventType.RETRY } or { type: StreamEventType.CHUNK, value: GenerateContentResponse }
      const responseStream = await this.chat.sendMessageStream(
        modelConfigKey,
        req,
        this.prompt_id,
        signal,
        role,
        displayContent,
        apiHistoryOverride,
      );

      for await (const streamEvent of responseStream) {
        if (signal?.aborted) {
          yield { type: M31aEventType.UserCancelled };
          return;
        }

        // Handle the new RETRY event
        if (streamEvent.type === 'retry') {
          this.debugResponses = [];
          this.cachedResponseText = undefined;
          this.pendingToolCalls.length = 0;
          this.pendingCitations.clear();
          this.finishReason = undefined;
          this.hasLoggedRagTrace = false;
          thoughtParser.reset();
          yield { type: M31aEventType.Retry };
          continue; // Skip to the next event in the stream
        }

        if (streamEvent.type === 'agent_execution_stopped') {
          yield {
            type: M31aEventType.AgentExecutionStopped,
            value: { reason: streamEvent.reason },
          };
          return;
        }

        if (streamEvent.type === 'agent_execution_blocked') {
          yield {
            type: M31aEventType.AgentExecutionBlocked,
            value: { reason: streamEvent.reason },
          };
          continue;
        }

        // Assuming other events are chunks with a `value` property
        const resp = streamEvent.value;
        if (!resp) continue; // Skip if there's no response body

        // Log RAG trace if enabled (only once per turn to avoid log bloat on streams)
        if (
          !this.hasLoggedRagTrace &&
          this.chat.context.config.getLogRagSnippets?.()
        ) {
          let ragStatus: string | undefined;
          let snippets: RagSnippet[] | undefined;

          if (
            typeof resp === 'object' &&
            resp !== null &&
            'metadata' in resp &&
            typeof resp.metadata === 'object' &&
            resp.metadata !== null
          ) {
            const metadata = resp.metadata as {
              ragStatus?: string;
              snippets?: RagSnippet[];
            };
            ragStatus = metadata.ragStatus;
            snippets = metadata.snippets;
          }

          if (ragStatus || snippets) {
            ragLogger.log({
              sessionId: this.chat.context.config.getSessionId(),
              ragStatus: ragStatus ?? 'UNKNOWN',
              snippets: snippets ?? [],
            });
            this.hasLoggedRagTrace = true;
          }
        }

        this.debugResponses.push(resp);

        const traceId = resp.responseId;

        const parts = resp.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (part.thought) {
            const parsedThoughts = thoughtParser.push(part.text ?? '');
            for (const thought of parsedThoughts) {
              yield {
                type: M31aEventType.Thought,
                value: thought,
                traceId,
              };
            }
          }
        }

        const text = getResponseText(resp);
        const functionCalls = resp.functionCalls ?? [];
        const finishReason = resp.candidates?.[0]?.finishReason;
        if (text || functionCalls.length > 0 || finishReason) {
          const flushedThought = thoughtParser.flush();
          if (flushedThought) {
            yield {
              type: M31aEventType.Thought,
              value: flushedThought,
              traceId,
            };
          }
        }

        if (text) {
          yield { type: M31aEventType.Content, value: text, traceId };
        }

        // Handle function calls (requesting tool execution)
        for (const fnCall of functionCalls) {
          const event = this.handlePendingFunctionCall(fnCall, traceId);
          if (event) {
            yield event;
          }
        }

        for (const citation of getCitations(resp)) {
          this.pendingCitations.add(citation);
        }

        // This is the key change: Only yield 'Finished' if there is a finishReason.
        if (finishReason) {
          if (this.pendingCitations.size > 0) {
            yield {
              type: M31aEventType.Citation,
              value: `Citations:\n${[...this.pendingCitations].sort().join('\n')}`,
            };
            this.pendingCitations.clear();
          }

          this.finishReason = finishReason;
          yield {
            type: M31aEventType.Finished,
            value: {
              reason: finishReason,
              usageMetadata: resp.usageMetadata,
            },
          };
        }
      }
      const trailingThought = thoughtParser.flush();
      if (trailingThought) {
        yield {
          type: M31aEventType.Thought,
          value: trailingThought,
        };
      }
    } catch (e) {
      if (signal.aborted) {
        yield { type: M31aEventType.UserCancelled };
        // Regular cancellation error, fail gracefully.
        return;
      }

      if (e instanceof InvalidStreamError) {
        yield {
          type: M31aEventType.InvalidStream,
          value: {
            type: e.type,
            message: e.message,
          },
        };
        return;
      }

      const error = toFriendlyError(e);
      if (error instanceof UnauthorizedError) {
        throw error;
      }

      const contextForReport = [
        ...this.chat.getHistory(/*curated*/ true),
        createUserContent(req),
      ];
      await reportError(
        error,
        'Error when talking to M31A API',
        contextForReport,
        'Turn.run-sendMessageStream',
      );
      const status =
        typeof error === 'object' &&
        error !== null &&
        'status' in error &&
        typeof (error as { status: unknown }).status === 'number'
          ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
            (error as { status: number }).status
          : undefined;
      const structuredError: StructuredError = {
        message: getErrorMessage(error),
        status,
      };
      await this.chat.maybeIncludeSchemaDepthContext(structuredError);
      yield { type: M31aEventType.Error, value: { error: structuredError } };
      return;
    }
  }

  private handlePendingFunctionCall(
    fnCall: FunctionCall,
    traceId?: string,
  ): ServerM31aStreamEvent | null {
    const name = fnCall.name?.trim() || 'generic_tool';
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const args = (fnCall.args as Record<string, unknown>) || {};
    const rawCallId =
      fnCall.id ??
      (this.chat.context.config.isContextManagementEnabled()
        ? `synth_${this.prompt_id}_${Date.now()}_${this.callCounter++}`
        : `${name}_${Date.now()}_${this.callCounter++}`);

    const callId = rawCallId.startsWith(`${name}__`)
      ? rawCallId
      : `${name}__${rawCallId}`;

    // Mutate the function call object ID so that history consolidation inherits it
    fnCall.id = callId;

    const tool = this.chat.loopContext.toolRegistry.getTool(name);
    let display;
    if (tool) {
      let invocation;
      try {
        invocation = tool.build(args);
      } catch {
        // Ignore build errors for request display purposes
      }
      display = populateToolDisplay({
        name,
        invocation,
        displayName: tool.displayName,
      });

      // Fallback to static description if invocation failed or didn't provide one
      if (!display.description) {
        display.description = tool.description;
      }
    }

    const toolCallRequest: ToolCallRequestInfo = {
      callId,
      name,
      args,
      display,
      isClientInitiated: false,
      prompt_id: this.prompt_id,
      traceId,
    };

    this.pendingToolCalls.push(toolCallRequest);

    // Yield a request for the tool call, not the pending/confirming status
    return { type: M31aEventType.ToolCallRequest, value: toolCallRequest };
  }

  getDebugResponses(): GenerateContentResponse[] {
    return this.debugResponses;
  }

  /**
   * Get the concatenated response text from all responses in this turn.
   * This extracts and joins all text content from the model's responses.
   * The result is cached since this is called multiple times per turn.
   */
  getResponseText(): string {
    if (this.cachedResponseText === undefined) {
      this.cachedResponseText = this.debugResponses
        .map((response) => getResponseText(response))
        .filter((text): text is string => text !== null)
        .join(' ');
    }
    return this.cachedResponseText;
  }
}
