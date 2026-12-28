// Chat session management ensuring function responses are recorded and validated cleanly.

import {
  createUserContent,
  FinishReason,
  type GenerateContentResponse,
  type Content,
  type Part,
  type Tool,
  type PartListUnion,
  type GenerateContentConfig,
  type GenerateContentParameters,
  type FunctionCall,
} from '@m31a/genai';
export { AgentChatHistory, type HistoryTurn } from './agentChatHistory.js';
import { AgentChatHistory, type HistoryTurn } from './agentChatHistory.js';

import { randomUUID } from 'node:crypto';
import { safeJsonStringify } from '../utils/safeJsonStringify.js';
import { toParts } from '../utils/contentConversion.js';
import {
  retryWithBackoff,
  isRetryableError,
  getRetryErrorType,
  getConfigRetryContext,
} from '../utils/retry.js';
import { delay } from '../utils/delay.js';
import { classifyRetryError } from '../utils/retryErrorClassification.js';
import {
  boundedRequestAttempts,
  createRetryBudget,
  decideRecoveryNudge,
  hasVisibleContentInResponse,
  recoveryNudgeMessage,
  selectRetryLayer,
  type RecoveryNudgeKind,
  type RetryBudget,
} from '../utils/retryBudgets.js';
import { getErrorStatus } from '../utils/httpErrors.js';
import { resolveModel } from '../config/models.js';
import { hasCycleInSchema } from '../tools/tools.js';
import type { StructuredError } from './turn.js';
import { thinkingEffortToThinkingConfig } from './nvidiaNimProtocolHelpers.js';
import {
  CoreToolCallStatus,
  type CompletedToolCall,
} from '../scheduler/types.js';
import type { ToolCallRecord } from '../services/chatRecordingTypes.js';
import { isAbortError } from '../utils/errors.js';
import {
  logContentRetry,
  logContentRetryFailure,
  logNetworkRetryAttempt,
} from '../telemetry/loggers.js';
import {
  ChatRecordingService,
  type AssistantTurnHandle,
  type ResumedSessionData,
} from '../services/chatRecordingService.js';
import {
  ContentRetryEvent,
  ContentRetryFailureEvent,
  NetworkRetryAttemptEvent,
  LlmRole,
} from '../telemetry/types.js';
import { handleFallback } from '../fallback/handler.js';
import { isFunctionResponse } from '../utils/messageInspectors.js';
import {
  scrubHistory,
  scrubContents,
  INTERRUPTED_RESPONSE_PLACEHOLDER,
  formatInterruptedResponsePlaceholder,
  isInterruptedResponsePlaceholder,
  buildInterruptedAssistantText,
  isSyntheticBinaryAckTurn,
} from '../utils/historyHardening.js';
export { INTERRUPTED_RESPONSE_PLACEHOLDER };
import {
  partListUnionToString,
  ensureStableToolIds,
  convertSessionToClientHistory,
} from '../utils/sessionUtils.js';
import { BINARY_INJECTION_KEY } from '../utils/generateContentResponseUtilities.js';
import type { ModelConfigKey } from '../services/modelConfigService.js';
import {
  applyModelSelection,
  createAvailabilityContextProvider,
} from '../availability/policyHelpers.js';
import { coreEvents } from '../utils/events.js';
import type { AgentLoopContext } from '../config/agent-loop-context.js';
import { debugLogger } from '../utils/debugLogger.js';

export enum StreamEventType {
  /** A regular content chunk from the API. */
  CHUNK = 'chunk',
  /** A signal that a retry is about to happen. The UI should discard any partial
   * content from the attempt that just failed. */
  RETRY = 'retry',
  /** A signal that the agent execution has been stopped by a hook. */
  AGENT_EXECUTION_STOPPED = 'agent_execution_stopped',
  /** A signal that the agent execution has been blocked by a hook. */
  AGENT_EXECUTION_BLOCKED = 'agent_execution_blocked',
}

export type StreamEvent =
  | { type: StreamEventType.CHUNK; value: GenerateContentResponse }
  | { type: StreamEventType.RETRY }
  | { type: StreamEventType.AGENT_EXECUTION_STOPPED; reason: string }
  | { type: StreamEventType.AGENT_EXECUTION_BLOCKED; reason: string };

/**
 * Options for retrying mid-stream errors (e.g. invalid content or API disconnects).
 */
interface MidStreamRetryOptions {
  /** Total number of attempts to make (1 initial + N retries). */
  maxAttempts: number;
  /** The base delay in milliseconds for backoff. */
  initialDelayMs: number;
  /** Whether to use exponential backoff instead of linear. */
  useExponentialBackoff: boolean;
}

const MID_STREAM_RETRY_OPTIONS: MidStreamRetryOptions = {
  maxAttempts: 4, // 1 initial call + 3 retries mid-stream
  initialDelayMs: 1000,
  useExponentialBackoff: true,
};

export const SYNTHETIC_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';

/**
 * Error payload used for synthesized function responses that close a model
 * function call whose real response never arrived.
 */
export const INTERRUPTED_TOOL_RESPONSE_ERROR =
  'Response was lost or interrupted.';

/**
 * Text used for a synthesized user turn when the request would otherwise not
 * end with a user turn that carries content.
 */
export const CONTINUE_PROMPT_TEXT = 'Please continue.';

/**
 * Internal interface for parts that carry the magic 'callIndex' property
 * used during model response consolidation.
 */
interface IndexedPart extends Part {
  callIndex?: number;
}

function isIndexedPart(part: Part): part is IndexedPart {
  return 'callIndex' in part;
}

/**
 * Marker carried through `ModelConfigKey.lastStreamError` for nudges that do
 * not come from an `InvalidStreamError` (forced compaction for a context-window
 * overflow, or a conciseness nudge after an output-token cut-off). Using the
 * existing retry field avoids changing the shared config-key interface.
 */
interface RetryNudgeSignal {
  __m31aRetryNudge: string;
}

function isRetryNudgeSignal(value: unknown): value is RetryNudgeSignal {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__m31aRetryNudge' in value &&
    typeof value.__m31aRetryNudge === 'string'
  );
}

/**
 * Returns true if the response is valid, false otherwise.
 */
function isValidResponse(response: GenerateContentResponse): boolean {
  if (response.candidates === undefined || response.candidates.length === 0) {
    return false;
  }
  const content = response.candidates[0]?.content;
  if (content === undefined) {
    return false;
  }
  return isValidContent(content);
}

export function isValidNonThoughtTextPart(part: Part): boolean {
  return (
    typeof part.text === 'string' &&
    !part.thought &&
    // Technically, the model should never generate parts that have text and
    //  any of these but we don't trust them so check anyways.
    !part.functionCall &&
    !part.functionResponse &&
    !part.inlineData &&
    !part.fileData
  );
}

function isValidContent(content: Content): boolean {
  if (
    content.role === 'model' &&
    (content.parts === undefined || content.parts.length === 0)
  ) {
    return true;
  }
  if (content.parts === undefined || content.parts.length === 0) {
    return false;
  }
  for (const part of content.parts) {
    if (part === undefined || Object.keys(part).length === 0) {
      return false;
    }
    // Check if the part contains any keys other than 'text', 'thought', 'callIndex', or 'thoughtSignature'.
    // If it has other keys, it carries an active payload (such as tools, files, or code execution)
    // and must be preserved even if the text itself is empty, preventing history sequence corruption.
    const nonTextKeys = Object.keys(part).filter(
      (key) =>
        key !== 'text' &&
        key !== 'thought' &&
        key !== 'callIndex' &&
        key !== 'thoughtSignature',
    );
    if (
      !part.thought &&
      (part.text === undefined || part.text === '') &&
      nonTextKeys.length === 0 &&
      content.parts.every((p) => {
        if (!p) return true;
        const ntk = Object.keys(p).filter(
          (k) =>
            k !== 'text' &&
            k !== 'thought' &&
            k !== 'callIndex' &&
            k !== 'thoughtSignature',
        );
        return (
          !p.thought &&
          (p.text === undefined || p.text === '') &&
          ntk.length === 0
        );
      })
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Validates the history contains the correct roles.
 *
 * @throws Error if the history does not start with a user turn.
 * @throws Error if the history contains an invalid role.
 */
function validateHistory(history: Array<Content | HistoryTurn>) {
  for (const item of history) {
    const content = 'content' in item ? item.content : item;
    if (content.role !== 'user' && content.role !== 'model') {
      throw new Error(`Role must be user or model, but got ${content.role}.`);
    }
  }
}

function isToolResponseTurnAt(
  turns: readonly HistoryTurn[],
  idx: number,
): boolean {
  if (turns[idx]?.content?.role !== 'user') {
    return false;
  }
  for (let i = idx; i >= 0; i--) {
    const content = turns[i]?.content;
    if (!content) {
      return false;
    }
    if (content.role === 'user') {
      if (content.parts?.some((part) => !!part?.functionResponse)) {
        return true;
      }
      continue;
    }
    if (isSyntheticBinaryAckTurn(content)) {
      continue;
    }
    return false;
  }
  return false;
}

/**
 * Extracts the curated (valid) history from a comprehensive history.
 *
 * @remarks
 * The model may sometimes generate invalid or empty contents(e.g., due to safety
 * filters or recitation). Extracting valid turns from the history
 * ensures that subsequent requests could be accepted by the model.
 */
function extractCuratedHistory(
  comprehensiveHistory: readonly HistoryTurn[],
): HistoryTurn[] {
  if (comprehensiveHistory === undefined || comprehensiveHistory.length === 0) {
    return [];
  }
  const curatedHistory: HistoryTurn[] = [];
  const length = comprehensiveHistory.length;
  let i = 0;
  while (i < length) {
    if (comprehensiveHistory[i].content.role === 'user') {
      curatedHistory.push(comprehensiveHistory[i]);
      i++;
    } else {
      const modelOutput: HistoryTurn[] = [];
      let isValid = true;
      while (i < length && comprehensiveHistory[i].content.role === 'model') {
        modelOutput.push(comprehensiveHistory[i]);
        if (isValid && !isValidContent(comprehensiveHistory[i].content)) {
          isValid = false;
        }
        i++;
      }
      if (isValid) {
        curatedHistory.push(...modelOutput);
      } else if (
        !modelOutput.every((turn) => isSyntheticBinaryAckTurn(turn.content)) &&
        isToolResponseTurnAt(curatedHistory, curatedHistory.length - 1)
      ) {
        curatedHistory.push({
          ...modelOutput[0],
          content: {
            ...modelOutput[0].content,
            parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
          },
        });
      }
    }
  }
  return curatedHistory;
}

/**
 * Nudge message used during retry after an empty response with thoughts.
 */
export const THINKING_ONLY_NUDGE_MESSAGE =
  '[System: You previously generated thoughts but failed to provide a final user-facing response. Please ensure you provide your final answer or call a tool now.]';

/**
 * Nudge message used during retry after an empty response with no text or thoughts.
 */
export const NO_RESPONSE_TEXT_NUDGE_MESSAGE =
  '[System: You previously returned an empty response with no text or thoughts. Please ensure you provide your final answer or call a tool now.]';

/**
 * Appends an on-retry nudge message to the final user turn in contents (or adds a user turn)
 * so that the model observes it at the end of the context window without altering systemInstruction.
 */
export function applyRetryNudge(
  contents: Content[],
  nudgeMessage: string,
): Content[] {
  if (!nudgeMessage) {
    return contents;
  }
  const lastTurn = contents[contents.length - 1];
  const hasNudge = lastTurn?.parts?.some((p) => p.text?.includes(nudgeMessage));
  if (hasNudge) {
    return contents;
  }
  const cloned: Content[] = contents.map((c) => ({
    ...c,
    parts: c.parts ? [...c.parts] : [],
  }));

  const clonedLastTurn = cloned[cloned.length - 1];
  const hasFunctionResponse = clonedLastTurn?.parts?.some(
    (p) => p.functionResponse,
  );

  if (clonedLastTurn?.role === 'user' && hasFunctionResponse) {
    // Satisfy strict role alternation invariants of the M31A API by inserting
    // a neutral, synthetic model turn between the tool response and the nudge prompt.
    cloned.push({
      role: 'model',
      parts: [{ text: '[Tool execution completed.]' }],
    });
    cloned.push({
      role: 'user',
      parts: [{ text: nudgeMessage }],
    });
  } else if (clonedLastTurn?.role === 'user') {
    if (!clonedLastTurn.parts) {
      clonedLastTurn.parts = [];
    }
    clonedLastTurn.parts.push({ text: `\n${nudgeMessage}` });
  } else {
    cloned.push({
      role: 'user',
      parts: [{ text: nudgeMessage }],
    });
  }
  return cloned;
}

/**
 * Custom error to signal that a stream completed with invalid content,
 * which should trigger a retry.
 */
export class InvalidStreamError extends Error {
  readonly type:
    | 'NO_FINISH_REASON'
    | 'NO_RESPONSE_TEXT'
    | 'MALFORMED_FUNCTION_CALL'
    | 'UNEXPECTED_TOOL_CALL'
    | 'MAX_TOKENS_EXCEEDED'
    | 'SAFETY_BLOCKED'
    | 'RECITATION_BLOCKED'
    | 'OTHER_BLOCKED'
    | 'THINKING_ONLY_RESPONSE';

  constructor(
    message: string,
    type:
      | 'NO_FINISH_REASON'
      | 'NO_RESPONSE_TEXT'
      | 'MALFORMED_FUNCTION_CALL'
      | 'UNEXPECTED_TOOL_CALL'
      | 'MAX_TOKENS_EXCEEDED'
      | 'SAFETY_BLOCKED'
      | 'RECITATION_BLOCKED'
      | 'OTHER_BLOCKED'
      | 'THINKING_ONLY_RESPONSE',
  ) {
    super(message);
    this.name = 'InvalidStreamError';
    this.type = type;
  }
}

/**
 * Custom error to signal that agent execution has been stopped.
 */
export class AgentExecutionStoppedError extends Error {
  constructor(public reason: string) {
    super(reason);
    this.name = 'AgentExecutionStoppedError';
  }
}

/**
 * Custom error to signal that agent execution has been blocked.
 */
export class AgentExecutionBlockedError extends Error {
  constructor(
    public reason: string,
    public syntheticResponse?: GenerateContentResponse,
  ) {
    super(reason);
    this.name = 'AgentExecutionBlockedError';
  }
}

/**
 * Chat session that enables sending messages to the model with previous
 * conversation context.
 *
 * @remarks
 * The session maintains all the turns between user and model.
 */
function canonicalSerialize(value: unknown): string {
  const seen = new WeakSet<object>();
  const normalize = (v: unknown): unknown => {
    if (typeof v === 'bigint') return `__bigint__:${v.toString()}`;
    if (v === null || typeof v !== 'object') return v;
    if (seen.has(v)) return '[Circular]';
    seen.add(v);
    if (Array.isArray(v)) {
      return v.map(normalize);
    }
    const sorted: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(v).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (prop !== undefined) {
        sorted[key] = normalize(prop);
      }
    }
    return sorted;
  };
  return safeJsonStringify(normalize(value));
}

function isSameTurnParts(
  a: Part[] | undefined,
  b: Part[] | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  // Never deduplicate consecutive functionResponse or fileData turns because
  // distinct invocations can legitimately produce identical payloads.
  if (
    right.some(
      (p) =>
        typeof p === 'object' &&
        p !== null &&
        ('functionResponse' in p || 'fileData' in p),
    )
  ) {
    return false;
  }
  return canonicalSerialize(left) === canonicalSerialize(right);
}

export class M31aChat {
  // A promise to represent the current state of the message being sent to the
  // model.
  private sendPromise: Promise<void> = Promise.resolve();
  private readonly chatRecordingService: ChatRecordingService;
  private lastPromptTokenCount: number;
  private callCounter = 0;
  agentHistory: AgentChatHistory;
  /**
   * Terminal status + error of the most recent failed/cancelled stream
   * attempt, captured so the synthetic interrupted-response placeholder
   * inserted by `closeUnansweredToolResponseTurn` on the next send can carry
   * the cause into persisted history. Cleared on stream success and after
   * consumption.
   */
  private pendingInterruptionCause?: string;
  /**
   * Journal attempt whose interruption cause was already consumed into a
   * placeholder, so the recording-service fallback cannot resurrect the
   * same cause for a later, unrelated placeholder.
   */
  private consumedInterruptionAttemptId?: string;
  private curatedTurnsCache?: {
    version: number;
    contextManagementEnabled: boolean;
    turns: HistoryTurn[];
  };
  private comprehensiveTurnsCache?: {
    version: number;
    contextManagementEnabled: boolean;
    turns: HistoryTurn[];
  };

  constructor(
    readonly context: AgentLoopContext,
    private systemInstruction: string = '',
    private tools: Tool[] = [],
    history: Array<Content | HistoryTurn> = [],
    resumedSessionData?: ResumedSessionData,
    private readonly onModelChanged?: (modelId: string) => Promise<Tool[]>,
  ) {
    validateHistory(history);

    let initialHistory: HistoryTurn[];
    // If history is passed, it is the most up-to-date in-memory state and takes precedence.
    // This is critical for hot-restarts after operations like context compression.
    if (history.length > 0) {
      initialHistory = history.map((item) =>
        'id' in item && 'content' in item
          ? item
          : { id: randomUUID(), content: item },
      );
    } else if (resumedSessionData) {
      // Otherwise, if resuming from disk, build from the persisted record
      // using the canonical converter so toolCalls and thoughts are preserved.
      initialHistory = convertSessionToClientHistory(
        resumedSessionData.conversation?.messages ?? [],
      );
    } else {
      initialHistory = [];
    }

    this.agentHistory = new AgentChatHistory(initialHistory);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    ensureStableToolIds(this.agentHistory.get() as HistoryTurn[]);
    this.chatRecordingService = new ChatRecordingService(context);
    this.lastPromptTokenCount = this.agentHistory.getEstimatedTokenCount();
  }

  get loopContext(): AgentLoopContext {
    return this.context;
  }

  async initialize(
    resumedSessionData?: ResumedSessionData,
    kind: 'main' | 'subagent' = 'main',
    options?: { preserveCanonicalHistory?: boolean },
  ): Promise<void> {
    await this.chatRecordingService.initialize(resumedSessionData, kind);
    // Sync initial history with the recorder to ensure all turns (even bootstrapped ones)
    // are durable and coordinated. Compaction archives source messages first.
    this.chatRecordingService.updateMessagesFromHistory(
      this.agentHistory.get(),
      options,
    );
  }

  setSystemInstruction(sysInstr: string) {
    this.systemInstruction = sysInstr;
  }

  getSystemInstruction(): string {
    return this.systemInstruction;
  }

  /**
   * Sends a message to the model and returns the response in chunks.
   *
   * @remarks
   * This method will wait for the previous message to be processed before
   * sending the next message.
   *
   * @see {@link Chat#sendMessage} for non-streaming method.
   * @param modelConfigKey - The key for the model config.
   * @param message - The list of messages to send.
   * @param prompt_id - The ID of the prompt.
   * @param signal - An abort signal for this message.
   * @param displayContent - An optional user-friendly version of the message to record.
   * @return The model's response.
   *
   * @example
   * ```ts
   * const chat = ai.chats.create({model: 'nvidia/nemotron-3-ultra-550b-a55b'});
   * const response = await chat.sendMessageStream({
   * message: 'Why is the sky blue?'
   * });
   * for await (const chunk of response) {
   * console.log(chunk.text);
   * }
   * ```
   */
  async sendMessageStream(
    modelConfigKey: ModelConfigKey,
    message: PartListUnion,
    prompt_id: string,
    signal: AbortSignal,
    role: LlmRole,
    displayContent?: PartListUnion,
    apiHistoryOverride?: Content[],
  ): Promise<AsyncGenerator<StreamEvent>> {
    await this.sendPromise;

    let userContent = createUserContent(message);
    const isOriginalFunctionResponse = isFunctionResponse(userContent);

    // If history ended on an unanswered model tool call or an unanswered tool response
    // (e.g. cancelled tool call, interrupted stream, or user follow-up prompt), close it
    // with dedicated synthetic turns BEFORE this send's turn is recorded so durable
    // repairs of pre-existing broken history survive if the upcoming turn fails or aborts.
    if (!isOriginalFunctionResponse) {
      this.closeUnansweredToolCallsTurn();
      this.closeUnansweredToolResponseTurn();
    }

    const baselinePromptTokenCount = this.lastPromptTokenCount;

    let streamDoneResolver: () => void;
    const streamDonePromise = new Promise<void>((resolve) => {
      streamDoneResolver = resolve;
    });
    this.sendPromise = streamDonePromise;

    const { model } =
      this.context.config.modelConfigService.getResolvedConfig(modelConfigKey);

    const isContextManagementEnabled =
      this.context.config.isContextManagementEnabled();

    let recordedUserMessageId: string | undefined;

    // Record user input - capture complete message with all parts (text, files, images, etc.)
    // but skip recording function responses (tool call results) as they should be stored in tool call records
    if (!isOriginalFunctionResponse) {
      const userMessageParts = userContent.parts || [];
      const userMessageContent = partListUnionToString(userMessageParts);

      let finalDisplayContent: Part[] | undefined = undefined;
      if (displayContent !== undefined) {
        const displayParts = toParts(
          Array.isArray(displayContent) ? displayContent : [displayContent],
        );
        const displayContentString = partListUnionToString(displayParts);
        if (displayContentString !== userMessageContent) {
          finalDisplayContent = displayParts;
        }
      }

      if (!isContextManagementEnabled) {
        const id = this.chatRecordingService.recordMessage({
          model,
          type: 'user',
          content: userMessageParts,
          displayContent: finalDisplayContent,
        });
        recordedUserMessageId = id;
        this.agentHistory.push({ id, content: userContent });
      } else {
        // With Context Management, the client has already recorded the user message
        // and called setHistory to ensure the graph is in sync.
        // We just verify it's there.
        const history = this.agentHistory.get();
        const lastTurn = history[history.length - 1];
        if (
          !lastTurn ||
          lastTurn.content.role !== 'user' ||
          !isSameTurnParts(lastTurn.content.parts, userMessageParts)
        ) {
          const id = this.chatRecordingService.recordMessage({
            model,
            type: 'user',
            content: userMessageParts,
            displayContent: finalDisplayContent,
          });
          recordedUserMessageId = id;
          this.agentHistory.push({ id, content: userContent });
        } else {
          recordedUserMessageId = lastTurn.id;
        }
      }
    } else {
      const binaryParts = !isContextManagementEnabled
        ? this.extractBinaryInjections(userContent.parts)
        : null;

      // Record tool response as a message to ensure durable ID and linear history for resume.
      const id = this.chatRecordingService.recordSyntheticMessage(
        'user',
        userContent.parts || [],
      );
      recordedUserMessageId = id;

      if (!isContextManagementEnabled) {
        if (binaryParts) {
          // Turn 1: The original tool response (now cleaned)
          this.agentHistory.push({ id, content: userContent });

          // Turn 2: Synthetic Model Acknowledgment
          const modelId = this.chatRecordingService.recordSyntheticMessage(
            'm31a',
            [
              {
                text: 'Binary content received. Proceeding with analysis.',
                thought: true,
                thoughtSignature: SYNTHETIC_THOUGHT_SIGNATURE,
              },
            ],
          );
          this.agentHistory.push({
            id: modelId,
            content: {
              role: 'model',
              parts: [
                {
                  text: 'Binary content received. Proceeding with analysis.',
                  thought: true,
                  thoughtSignature: SYNTHETIC_THOUGHT_SIGNATURE,
                },
              ],
            },
          });

          // Turn 3: The actual binary data (becomes the current request message)
          const binaryId = this.chatRecordingService.recordSyntheticMessage(
            'info',
            binaryParts,
          );
          userContent = {
            role: 'user',
            parts: binaryParts,
          };
          this.agentHistory.push({ id: binaryId, content: userContent });
        } else {
          this.agentHistory.push({ id, content: userContent });
        }
      } else {
        // With Context Management, we just push it to the history if not already there.
        // (The client should have handled this, but we're defensive).
        const history = this.agentHistory.get();
        const lastTurn = history[history.length - 1];
        if (
          !lastTurn ||
          lastTurn.content.role !== 'user' ||
          !isSameTurnParts(lastTurn.content.parts, userContent.parts)
        ) {
          this.agentHistory.push({ id, content: userContent });
        }
      }
    }

    // Durable history repair runs once per send, outside the retry loop, so
    // retried attempts never append duplicate synthetic turns.
    this.replaceEmptyTrailingUserTurn();

    // Durable assistant-turn shell: created before model execution so that
    // visible text can be journaled incrementally during streaming and an
    // abrupt termination still recovers the partial response as interrupted.
    // (Created after the repair sync above, which reconciles the journal to
    // agentHistory and would otherwise remove the not-yet-in-history turn.)
    let assistantTurn: AssistantTurnHandle | undefined =
      this.chatRecordingService.beginAssistantTurn({
        model,
        promptId: prompt_id,
        userMessageId: recordedUserMessageId,
      });

    const requestHistory = this.getHistoryTurns(true);

    // One shared, additive retry budget per turn. The request, stream-recovery
    // and whole-turn layers all draw from it, so nested loops cannot multiply
    // into an unbounded number of model calls.
    const retryBudget = createRetryBudget();
    const appliedNudges = new Set<RecoveryNudgeKind>();

    const streamWithRetries = async function* (
      this: M31aChat,
    ): AsyncGenerator<StreamEvent, void, void> {
      let isSuccess = false;
      let caughtError: unknown = undefined;

      const markAttempt = (
        status: 'cancelled' | 'failed' | 'superseded',
        error?: unknown,
      ): void => {
        if (!assistantTurn) return;
        const message =
          error instanceof Error
            ? error.message.slice(0, 500)
            : error !== undefined
              ? String(error).slice(0, 500)
              : undefined;
        this.chatRecordingService.markAssistantAttemptTerminal(
          assistantTurn,
          status,
          message,
        );
        // Preserve the terminal cause for the interrupted-response
        // placeholder persisted on the next send. Superseded attempts are
        // intermediate retries, not interruptions, so they never set it.
        if (status === 'failed' || status === 'cancelled') {
          const errorKind =
            error instanceof InvalidStreamError
              ? error.type
              : error instanceof Error && error.name !== 'Error'
                ? error.name
                : undefined;
          this.pendingInterruptionCause =
            `${status}${errorKind ? ` (${errorKind})` : ''}` +
            (message ? `: ${message}` : '');
        }
      };

      try {
        const maxAttempts = this.context.config.getMaxAttempts();
        let lastStreamError: unknown = undefined;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          let isConnectionPhase = true;
          // Tracks content already streamed to the UI in *this* attempt. A
          // whole-turn retry is only allowed when this stays false.
          let hasVisibleContent = false;
          try {
            if (attempt > 0) {
              // Durably supersede the previous attempt (preserving its
              // visible text as inspectable attempt history) and start a
              // fresh attempt before the UI can overwrite presentation.
              if (assistantTurn) {
                assistantTurn = this.chatRecordingService.beginAssistantAttempt(
                  assistantTurn.turnId,
                );
              }
              yield { type: StreamEventType.RETRY };
            }

            // If this is a retry, update the key with the new context.
            const currentConfigKey =
              attempt > 0
                ? { ...modelConfigKey, isRetry: true, lastStreamError }
                : modelConfigKey;

            isConnectionPhase = true;
            const stream = await this.makeApiCallAndProcessStream(
              currentConfigKey,
              requestHistory,
              prompt_id,
              signal,
              role,
              apiHistoryOverride,
              isOriginalFunctionResponse,
              retryBudget,
              assistantTurn,
            );
            isConnectionPhase = false;
            for await (const chunk of stream) {
              if (hasVisibleContentInResponse(chunk)) {
                hasVisibleContent = true;
              }
              yield { type: StreamEventType.CHUNK, value: chunk };
            }

            // A completed stream supersedes any earlier interruption cause.
            this.pendingInterruptionCause = undefined;
            isSuccess = true;
            return;
          } catch (error) {
            if (error instanceof InvalidStreamError) {
              lastStreamError = error;
            }

            if (error instanceof AgentExecutionStoppedError) {
              markAttempt('cancelled', error);
              yield {
                type: StreamEventType.AGENT_EXECUTION_STOPPED,
                reason: error.reason,
              };
              isSuccess = true;
              return; // Stop the generator
            }

            if (error instanceof AgentExecutionBlockedError) {
              markAttempt('failed', error);
              yield {
                type: StreamEventType.AGENT_EXECUTION_BLOCKED,
                reason: error.reason,
              };
              if (error.syntheticResponse) {
                yield {
                  type: StreamEventType.CHUNK,
                  value: error.syntheticResponse,
                };
              }
              isSuccess = true;
              return; // Stop the generator
            }

            if (isConnectionPhase) {
              // Connection phase errors have already been retried by retryWithBackoff.
              // If they bubble up here, they are exhausted or fatal.
              markAttempt(signal.aborted ? 'cancelled' : 'failed', error);
              throw error;
            }

            // Typed classification decides *which* layer owns the retry; the
            // legacy predicate is kept as a compatibility guard so default
            // behavior (e.g. retryFetchErrors=false) does not change.
            const isContentError = error instanceof InvalidStreamError;
            const errorClass = classifyRetryError(error);
            const isRetryable = isRetryableError(
              error,
              this.context.config.getRetryFetchErrors(),
            );
            const errorType = isContentError
              ? error.type
              : getRetryErrorType(error);

            const selectedLayer = selectRetryLayer({
              errorClass,
              isInvalidStreamError: isContentError,
              hasVisibleContent,
            });
            const layer =
              selectedLayer !== undefined &&
              (isContentError || (errorClass === 'transient' && isRetryable))
                ? selectedLayer
                : undefined;
            const layerAvailable =
              layer !== undefined && retryBudget.canRetry(layer);

            // One-shot recovery nudges (forced compaction on context overflow,
            // conciseness on an output-token cut-off). Once a nudge has had its
            // chance it stands down, so it cannot multiply with other layers.
            const nudgeKind = decideRecoveryNudge({
              error,
              errorClass,
              isInvalidStreamError: isContentError,
              invalidStreamType: isContentError ? error.type : undefined,
              alreadyApplied: appliedNudges,
            });
            let nudgeSignal: RetryNudgeSignal | undefined;
            if (
              nudgeKind !== undefined &&
              retryBudget.canRetry('recovery_nudge')
            ) {
              appliedNudges.add(nudgeKind);
              retryBudget.recordRetry('recovery_nudge');
              retryBudget.standDown('whole_turn');
              nudgeSignal = {
                __m31aRetryNudge: recoveryNudgeMessage(nudgeKind),
              };
            }

            if (nudgeSignal) {
              lastStreamError = nudgeSignal;
            } else if (isRetryNudgeSignal(lastStreamError) && !isContentError) {
              // Do not let a stale nudge from an earlier attempt re-fire.
              lastStreamError = undefined;
            }

            // The issue requests exactly 3 retries (4 attempts) for API errors
            // during stream iteration. The shared budget further caps every
            // layer so nested retries cannot multiply.
            const maxMidStreamAttempts = MID_STREAM_RETRY_OPTIONS.maxAttempts;
            const canRetry =
              !signal.aborted &&
              attempt < maxAttempts - 1 &&
              attempt < maxMidStreamAttempts - 1 &&
              (layerAvailable || nudgeSignal !== undefined);

            if (canRetry) {
              // The failed attempt's received text stays inspectable as
              // superseded attempt history; it is not promoted to canonical.
              markAttempt('superseded', error);
              if (layer !== undefined && layerAvailable) {
                retryBudget.recordRetry(layer);
              }
              const delayMs = MID_STREAM_RETRY_OPTIONS.useExponentialBackoff
                ? MID_STREAM_RETRY_OPTIONS.initialDelayMs * Math.pow(2, attempt)
                : MID_STREAM_RETRY_OPTIONS.initialDelayMs * (attempt + 1);

              if (isContentError) {
                logContentRetry(
                  this.context.config,
                  new ContentRetryEvent(attempt, errorType, delayMs, model),
                );
              } else {
                logNetworkRetryAttempt(
                  this.context.config,
                  new NetworkRetryAttemptEvent(
                    attempt + 1,
                    maxAttempts,
                    errorType,
                    delayMs,
                    model,
                  ),
                );
              }
              coreEvents.emitRetryAttempt({
                attempt: attempt + 1,
                maxAttempts: Math.min(maxAttempts, maxMidStreamAttempts),
                delayMs,
                error: errorType,
                model,
                status: getErrorStatus(error),
                sessionId: this.context.config.getSessionId?.(),
                role,
                promptId: prompt_id,
              });
              await delay(delayMs, signal);
              continue;
            }

            // If we've aborted, we throw without logging a failure.
            if (signal.aborted) {
              markAttempt('cancelled', error);
              throw error;
            }

            logContentRetryFailure(
              this.context.config,
              new ContentRetryFailureEvent(attempt + 1, errorType, model),
            );

            markAttempt(isAbortError(error) ? 'cancelled' : 'failed', error);
            throw error;
          }
        }
      } catch (error) {
        caughtError = error;
        throw error;
      } finally {
        if (!isSuccess) {
          const isAborted =
            signal?.aborted ||
            isAbortError(caughtError) ||
            (caughtError instanceof Error &&
              (caughtError.name === 'CanceledError' ||
                caughtError.name === 'FatalCancellationError'));
          // Any attempt still marked streaming here (abrupt generator
          // termination, or an error path that did not mark it) is closed
          // durably before continuation preservation so received text is
          // not lost.
          if (
            assistantTurn &&
            this.chatRecordingService.getAssistantAttemptStatus(
              assistantTurn.attemptId,
            ) === 'streaming'
          ) {
            markAttempt(
              isAborted ? 'cancelled' : 'failed',
              caughtError ?? undefined,
            );
          }
          // The placeholder closing the previous tool response was inserted
          // before this attempt's cause was known; attach it now, before
          // the history sync below persists the preserved turns.
          this.attachInterruptionCauseToPlaceholder();
          const preserveIds = assistantTurn
            ? [recordedUserMessageId, assistantTurn.messageId].filter(
                (id): id is string => Boolean(id),
              )
            : undefined;
          const preserveOption = preserveIds?.length
            ? { preserveMessageIds: preserveIds }
            : undefined;
          // Preserve continuation context for the next send instead of
          // rolling history back: the user/tool-response turn recorded by
          // this send stays, and the interrupted assistant turn is
          // promoted into model-facing history as its received partial
          // text annexed with an interruption marker (or a placeholder
          // when nothing was received). Rolling back removed the original
          // task itself, so a follow-up "Continue" reached the model with
          // neither the task nor any progress. Recorder preservation in
          // the journal is not a substitute: it never reached the model.
          this.preserveInterruptedTurnForContinuation({ assistantTurn });
          this.chatRecordingService.updateMessagesFromHistory(
            this.agentHistory.get(),
            preserveOption,
          );
          this.lastPromptTokenCount = baselinePromptTokenCount;
        }
        streamDoneResolver!();
      }
    };

    return streamWithRetries.call(this);
  }

  /**
   * Appends a dedicated synthetic user turn with matching functionResponse
   * parts when history ends with an unclosed model functionCall. The
   * subsequent user prompt is then recorded as a clean turn of its own (after
   * `closeUnansweredToolResponseTurn` adds the closing model turn).
   */
  private closeUnansweredToolCallsTurn(): void {
    const turns = this.agentHistory.get();
    const last = turns[turns.length - 1];
    if (last?.content.role !== 'model') {
      return;
    }
    const missingResponses = buildInterruptedToolResponseParts(
      last.content.parts ?? [],
    );
    if (missingResponses.length === 0) {
      return;
    }
    const id = this.chatRecordingService.recordSyntheticMessage(
      'user',
      missingResponses,
    );
    this.agentHistory.push({
      id,
      content: { role: 'user', parts: missingResponses },
    });
  }

  /**
   * Replaces the parts of a trailing user turn that carries no content (e.g.
   * only empty text parts) with a continuation prompt, keeping the in-memory
   * history and the session log in sync. Runs once per send so that the
   * persisted history never keeps an empty user turn between model turns.
   */
  private replaceEmptyTrailingUserTurn(): void {
    const turns = this.agentHistory.get();
    const last = turns[turns.length - 1];
    if (last?.content.role !== 'user' || hasNonThoughtContent(last.content)) {
      return;
    }
    this.agentHistory.set([
      ...turns.slice(0, -1),
      {
        id: last.id,
        content: { ...last.content, parts: [{ text: CONTINUE_PROMPT_TEXT }] },
      },
    ]);
    this.chatRecordingService.updateMessagesFromHistory(
      this.agentHistory.get(),
    );
  }

  /**
   * Appends a closing model turn when history ends with an unanswered tool
   * response (including when followed by an empty or thought-only model turn),
   * so the next user message stays a turn of its own.
   */
  private closeUnansweredToolResponseTurn(): void {
    const turns = this.agentHistory.get();
    let targetIdx = turns.length - 1;
    let hadEmptyTrailingModelTurn = false;
    if (
      turns[targetIdx]?.content?.role === 'model' &&
      !isSyntheticBinaryAckTurn(turns[targetIdx].content) &&
      !hasNonThoughtContent(turns[targetIdx].content)
    ) {
      hadEmptyTrailingModelTurn = true;
      targetIdx = turns.length - 2;
    }
    if (!isToolResponseTurnAt(turns, targetIdx)) {
      return;
    }
    // Consume the captured interruption cause (if any) so the placeholder
    // persisted below explains why the previous turn never completed. On a
    // resumed session the cause comes from the recording journal instead.
    let interruptionCause = this.pendingInterruptionCause;
    if (!interruptionCause) {
      const journalCause = this.chatRecordingService.getLastInterruptionCause();
      if (
        journalCause &&
        journalCause.attemptId !== this.consumedInterruptionAttemptId
      ) {
        interruptionCause = journalCause.cause;
        this.consumedInterruptionAttemptId = journalCause.attemptId;
      }
    }
    const placeholderText =
      formatInterruptedResponsePlaceholder(interruptionCause);
    this.pendingInterruptionCause = undefined;
    if (hadEmptyTrailingModelTurn) {
      const lastTurn = turns[turns.length - 1];
      this.agentHistory.set([
        ...turns.slice(0, -1),
        {
          id: lastTurn.id,
          content: {
            ...lastTurn.content,
            parts: [{ text: placeholderText }],
          },
        },
      ]);
      this.chatRecordingService.updateMessagesFromHistory(
        this.agentHistory.get(),
      );
    } else {
      const placeholderParts: Part[] = [{ text: placeholderText }];
      const id = this.chatRecordingService.recordSyntheticMessage(
        'm31a',
        placeholderParts,
      );
      this.agentHistory.push({
        id,
        content: {
          role: 'model',
          parts: placeholderParts,
        },
      });
    }
  }

  /**
   * Rewrites a bare interrupted-response placeholder already inserted by
   * `closeUnansweredToolResponseTurn` at the start of the failing send to
   * carry the now-known terminal cause. The placeholder precedes this
   * send's user turn (when one was recorded), so at most one trailing user
   * turn is skipped. No-op when no placeholder/cause pair is present; the
   * cause then remains for the next `closeUnansweredToolResponseTurn`.
   */
  private attachInterruptionCauseToPlaceholder(): void {
    const cause = this.pendingInterruptionCause;
    if (!cause) return;
    const turns = this.agentHistory.get();
    let idx = turns.length - 1;
    if (turns[idx]?.content.role === 'user') idx--;
    const turn = turns[idx];
    if (!turn || turn.content.role !== 'model') return;
    const parts = turn.content.parts ?? [];
    const text = parts.length === 1 ? parts[0]?.text : undefined;
    if (
      !text ||
      !isInterruptedResponsePlaceholder(text) ||
      text.includes('(cause:')
    ) {
      return;
    }
    if (!isToolResponseTurnAt(turns, idx - 1)) return;
    const updatedTurn: HistoryTurn = {
      id: turn.id,
      content: {
        ...turn.content,
        parts: [{ text: formatInterruptedResponsePlaceholder(cause) }],
      },
    };
    this.agentHistory.set([
      ...turns.slice(0, idx),
      updatedTurn,
      ...turns.slice(idx + 1),
    ]);
    this.chatRecordingService.updateMessagesFromHistory(
      this.agentHistory.get(),
    );
    this.pendingInterruptionCause = undefined;
    const journalCause = this.chatRecordingService.getLastInterruptionCause();
    if (journalCause) {
      this.consumedInterruptionAttemptId = journalCause.attemptId;
    }
  }

  /**
   * Promotes the just-interrupted assistant turn into model-facing
   * history so the next send can resume from it. The turn recorded by
   * this send (user prompt or function responses) is already the
   * trailing turn; the appended model turn carries the received partial
   * text annexed with an interruption marker carrying the terminal
   * cause, or a placeholder when no text was received. Completed tool
   * rounds recorded by earlier sends of the same prompt series are
   * untouched — including them in history does not replay their
   * execution, which only ever happens for calls in a new stream.
   * No-op when history does not end with a content-bearing user turn.
   */
  private preserveInterruptedTurnForContinuation(options: {
    assistantTurn?: AssistantTurnHandle;
  }): void {
    const turns = this.agentHistory.get();
    const last = turns[turns.length - 1];
    if (
      !last ||
      last.content.role !== 'user' ||
      !hasNonThoughtContent(last.content)
    ) {
      return;
    }
    const handle = options.assistantTurn;
    let partialText = '';
    let cause = this.pendingInterruptionCause;
    if (handle) {
      const attempt = this.chatRecordingService
        .getAssistantAttempts(handle.messageId)
        .find((a) => a.attemptId === handle.attemptId);
      if (attempt?.status === 'completed') {
        return;
      }
      if (attempt) {
        partialText = attempt.content ?? '';
        cause ??= `${attempt.status}${attempt.error ? `: ${attempt.error}` : ''}`;
      }
    }
    const markerText = buildInterruptedAssistantText(partialText, cause);
    this.pendingInterruptionCause = undefined;
    const markerId =
      handle?.messageId ??
      this.chatRecordingService.recordSyntheticMessage('m31a', [
        { text: markerText },
      ]);
    this.agentHistory.push({
      id: markerId,
      content: { role: 'model', parts: [{ text: markerText }] },
    });
  }

  private extractBinaryInjections(
    parts: Part[] | undefined,
  ): Part[] | undefined {
    const binaryParts: Part[] = [];
    if (parts) {
      for (const part of parts) {
        const response = part.functionResponse?.response;
        if (response && BINARY_INJECTION_KEY in response) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
          const injected = response[BINARY_INJECTION_KEY] as Part[];
          delete response[BINARY_INJECTION_KEY];
          if (Array.isArray(injected)) {
            binaryParts.push(...injected);
          }
        }
      }
    }

    return binaryParts.length > 0 ? binaryParts : undefined;
  }

  private async makeApiCallAndProcessStream(
    modelConfigKey: ModelConfigKey,
    requestHistory: readonly HistoryTurn[],
    prompt_id: string,
    abortSignal: AbortSignal,
    role: LlmRole,
    apiHistoryOverride?: Content[],
    isOriginalFunctionResponse: boolean = false,
    retryBudget?: RetryBudget,
    assistantTurn?: AssistantTurnHandle,
  ): Promise<AsyncGenerator<GenerateContentResponse>> {
    // Last mile scrubbing to remove internal tracking properties (e.g. callIndex)
    // before sending to the M31A API. This whitelists only standard M31A fields.
    let scrubbedHistory = this.context.config.isContextManagementEnabled()
      ? scrubHistory([...requestHistory])
      : [...requestHistory];

    // Always coalesce consecutive roles to prevent 400 Bad Request errors
    scrubbedHistory = coalesceConsecutiveRoles(scrubbedHistory);

    const scrubbedContents = scrubbedHistory.map((h) => h.content);

    const requestContents = apiHistoryOverride
      ? scrubContents(apiHistoryOverride)
      : scrubbedContents;

    const contentsForPreviewModel =
      this.ensureActiveLoopHasThoughtSignatures(requestContents);

    // Track final request parameters for AfterModel hooks
    const {
      model: availabilityFinalModel,
      config: newAvailabilityConfig,
      maxAttempts: availabilityMaxAttempts,
    } = applyModelSelection(this.context.config, modelConfigKey);

    let lastModelToUse = availabilityFinalModel;
    let currentAvailabilityMaxAttempts = availabilityMaxAttempts;
    let currentGenerateContentConfig: GenerateContentConfig =
      newAvailabilityConfig;
    let lastConfig: GenerateContentConfig = currentGenerateContentConfig;
    let lastContentsToUse: Content[] = [...requestContents];

    const getAvailabilityContext = createAvailabilityContextProvider(
      this.context.config,
      () => lastModelToUse,
    );
    // Track initial active model to detect fallback changes
    let initialActiveModel = this.context.config.getActiveModel();
    let isFirstAttempt = true;

    const apiCall = async () => {
      const firstAttempt = isFirstAttempt;
      isFirstAttempt = false;
      // Default to the last used model (which respects arguments/availability selection)
      let modelToUse = resolveModel(lastModelToUse, this.context.config);

      // If the active model has changed (e.g. due to a fallback updating the config),
      // we switch to the new active model.
      if (this.context.config.getActiveModel() !== initialActiveModel) {
        initialActiveModel = this.context.config.getActiveModel();
        modelToUse = resolveModel(initialActiveModel, this.context.config);
        currentAvailabilityMaxAttempts = undefined;
      } else if (
        !firstAttempt &&
        (this.context.config
          .getModelAvailabilityService?.()
          ?.snapshot(modelToUse)?.available ?? true) === false
      ) {
        const {
          model: reselectedModel,
          config: reselectedConfig,
          maxAttempts: reselectedMaxAttempts,
        } = applyModelSelection(this.context.config, modelConfigKey);
        modelToUse = resolveModel(reselectedModel, this.context.config);
        if (reselectedConfig) {
          currentGenerateContentConfig = reselectedConfig;
        }
        currentAvailabilityMaxAttempts = reselectedMaxAttempts;
        initialActiveModel = this.context.config.getActiveModel();
      }

      if (modelToUse !== lastModelToUse) {
        const { generateContentConfig: newConfig } =
          this.context.config.modelConfigService.getResolvedConfig({
            ...modelConfigKey,
            model: modelToUse,
          });
        currentGenerateContentConfig = newConfig;
      }

      lastModelToUse = modelToUse;
      const config: GenerateContentConfig = {
        ...currentGenerateContentConfig,
        // TODO(12622): Ensure we don't overrwrite these when they are
        // passed via config.
        systemInstruction: this.systemInstruction,
        tools: this.tools,
        abortSignal,
      };
      const effortOverride = this.context.config.getThinkingEffort?.();
      if (
        role === LlmRole.MAIN &&
        effortOverride &&
        effortOverride !== 'default'
      ) {
        const mappedThinking = thinkingEffortToThinkingConfig(
          effortOverride,
          modelToUse,
        );
        if (mappedThinking) {
          config.thinkingConfig = mappedThinking;
        }
      }

      // Apply Context-Aware Retries (On-Retry Nudging) to guide the model out of silent loops.
      // The nudge message is appended to the contents array (end of conversation) rather than modifying
      // systemInstruction. This preserves the prefix cache and ensures the nudge is directly observed
      // by the model at the end of the context window.
      let nudgeMessage = '';
      if (
        modelConfigKey.isRetry &&
        modelConfigKey.lastStreamError instanceof InvalidStreamError
      ) {
        const lastError = modelConfigKey.lastStreamError;
        if (lastError.type === 'THINKING_ONLY_RESPONSE') {
          nudgeMessage = THINKING_ONLY_NUDGE_MESSAGE;
        } else if (lastError.type === 'NO_RESPONSE_TEXT') {
          nudgeMessage = NO_RESPONSE_TEXT_NUDGE_MESSAGE;
        }
      } else if (
        modelConfigKey.isRetry &&
        isRetryNudgeSignal(modelConfigKey.lastStreamError)
      ) {
        // Forced-compaction / output-token nudges are one-shot and stand down
        // after use; they never add retries to another layer.
        nudgeMessage = modelConfigKey.lastStreamError.__m31aRetryNudge;
      }

      let contentsToUse: Content[] = [...contentsForPreviewModel];

      if (nudgeMessage) {
        contentsToUse = applyRetryNudge(contentsToUse, nudgeMessage);
      }

      let toolsOverriddenByHook = false;
      const hookSystem = this.context.config.getHookSystem();
      if (hookSystem) {
        const beforeModelResult = await hookSystem.fireBeforeModelEvent({
          model: modelToUse,
          config,
          contents: contentsToUse,
        });

        if (beforeModelResult.stopped) {
          throw new AgentExecutionStoppedError(
            beforeModelResult.reason || 'Agent execution stopped by hook',
          );
        }

        if (beforeModelResult.blocked) {
          const syntheticResponse = beforeModelResult.syntheticResponse;

          for (const candidate of syntheticResponse?.candidates ?? []) {
            if (!candidate.finishReason) {
              candidate.finishReason = FinishReason.STOP;
            }
          }

          throw new AgentExecutionBlockedError(
            beforeModelResult.reason || 'Model call blocked by hook',
            syntheticResponse,
          );
        }

        if (beforeModelResult.modifiedModel) {
          modelToUse = resolveModel(
            beforeModelResult.modifiedModel,
            this.context.config,
          );
          lastModelToUse = modelToUse;
          contentsToUse = [...contentsForPreviewModel];
          if (nudgeMessage) {
            contentsToUse = applyRetryNudge(contentsToUse, nudgeMessage);
          }
        }
        if (beforeModelResult.modifiedConfig) {
          Object.assign(config, beforeModelResult.modifiedConfig);
          if ('tools' in beforeModelResult.modifiedConfig) {
            toolsOverriddenByHook = true;
          }
        }
        if (
          beforeModelResult.modifiedContents &&
          Array.isArray(beforeModelResult.modifiedContents)
        ) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
          contentsToUse = beforeModelResult.modifiedContents as Content[];
          if (nudgeMessage) {
            contentsToUse = applyRetryNudge(contentsToUse, nudgeMessage);
          }
        }

        const toolSelectionResult =
          await hookSystem.fireBeforeToolSelectionEvent({
            model: modelToUse,
            config,
            contents: contentsToUse,
          });

        if (toolSelectionResult.toolConfig) {
          config.toolConfig = toolSelectionResult.toolConfig;
        }
        if (
          toolSelectionResult.tools &&
          Array.isArray(toolSelectionResult.tools)
        ) {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
          config.tools = toolSelectionResult.tools as Tool[];
          toolsOverriddenByHook = true;
        }
      }

      if (this.onModelChanged) {
        this.tools = await this.onModelChanged(modelToUse);
        if (!toolsOverriddenByHook) {
          config.tools = this.tools;
        }
      }

      // Strip tool call ID prefixes and empty parts first, then normalize the
      // outbound payload so it always ends with a user turn that carries
      // content. This is a pure transformation: retries, per-call history
      // overrides and hook-modified contents never leak into the persistent
      // history or the session log.
      const strippedContents = stripToolCallIdPrefixes(contentsToUse);
      const finalContents = ensureTerminalUserTurn(strippedContents);
      if (finalContents !== strippedContents) {
        debugLogger.warn(
          'Final contents do not end with a valid user turn. Normalizing contents to satisfy M31A API invariant.',
        );
      }

      // Track final request parameters for AfterModel hooks
      lastModelToUse = modelToUse;
      lastConfig = config;
      lastContentsToUse = finalContents;

      return this.context.config.getContentGenerator().generateContentStream(
        {
          model: modelToUse,
          contents: finalContents,
          config,
        },
        prompt_id,
        role,
      );
    };

    const onPersistent429Callback = async (
      authType?: string,
      error?: unknown,
    ) => handleFallback(this.context.config, lastModelToUse, authType, error);

    const configuredRequestAttempts =
      availabilityMaxAttempts ?? this.context.config.getMaxAttempts();
    // The request layer draws from the same additive budget as the outer
    // layers; it can never re-spend attempts already used by a stream retry.
    const requestAttempts = retryBudget
      ? boundedRequestAttempts(configuredRequestAttempts, retryBudget)
      : configuredRequestAttempts;

    const streamResponse = await retryWithBackoff(apiCall, {
      ...getConfigRetryContext(this.context.config),
      onPersistent429: onPersistent429Callback,
      authType: this.context.config.getContentGeneratorConfig()?.authType,
      retryFetchErrors: this.context.config.getRetryFetchErrors(),
      signal: abortSignal,
      maxAttempts: requestAttempts,
      ...(retryBudget
        ? {
            shouldRetryOnError: (
              error: Error | unknown,
              retryFetchErrors?: boolean,
            ) =>
              retryBudget.canRetry('request') &&
              classifyRetryError(error) === 'transient' &&
              isRetryableError(error, retryFetchErrors),
          }
        : {}),
      getAvailabilityContext,
      onRetry: (attempt, error, delayMs) => {
        retryBudget?.recordRetry('request');
        const actualMaxAttempts =
          getAvailabilityContext()?.policy.maxAttempts ??
          currentAvailabilityMaxAttempts ??
          this.context.config.getMaxAttempts();
        coreEvents.emitRetryAttempt({
          attempt,
          maxAttempts: actualMaxAttempts,
          delayMs,
          error: error instanceof Error ? error.message : String(error),
          model: lastModelToUse,
          status: getErrorStatus(error),
          sessionId: this.context.config.getSessionId?.(),
          role,
          promptId: prompt_id,
        });
      },
    });

    // Store the original request for AfterModel hooks
    const originalRequest: GenerateContentParameters = {
      model: lastModelToUse,
      config: lastConfig,
      contents: lastContentsToUse,
    };

    return this.processStreamResponse(
      lastModelToUse,
      streamResponse,
      originalRequest,
      isOriginalFunctionResponse,
      assistantTurn,
    );
  }

  /**
   * Returns the chat history.
   *
   * @remarks
   * The history is a list of contents alternating between user and model.
   *
   * There are two types of history:
   * - The `curated history` contains only the valid turns between user and
   * model, which will be included in the subsequent requests sent to the model.
   * - The `comprehensive history` contains all turns, including invalid or
   * empty model outputs, providing a complete record of the history.
   *
   * The history is updated after receiving the response from the model,
   * for streaming response, it means receiving the last chunk of the response.
   *
   * The `comprehensive history` is returned by default. To get the `curated
   * history`, set the `curated` parameter to `true`.
   *
   * @param curated - whether to return the curated history or the comprehensive
   * history.
   * @return History contents alternating between user and model for the entire
   * chat session.
   */
  getHistory(curated: boolean = false): Content[] {
    return this.getHistoryTurns(curated).map((h) => h.content);
  }

  /**
   * Returns the chat history as HistoryTurns.
   */
  getHistoryTurns(curated: boolean = false): HistoryTurn[] {
    const version = this.agentHistory.getVersion();
    const contextManagementEnabled =
      this.context.config.isContextManagementEnabled();
    const cache = curated
      ? this.curatedTurnsCache
      : this.comprehensiveTurnsCache;
    if (
      cache &&
      cache.version === version &&
      cache.contextManagementEnabled === contextManagementEnabled
    ) {
      return [...cache.turns];
    }

    const history = curated
      ? extractCuratedHistory(this.agentHistory.get())
      : [...this.agentHistory.get()];

    const computed = contextManagementEnabled
      ? scrubHistory(history)
      : coalesceConsecutiveRoles(stripThoughts(history));

    const cacheEntry = {
      version,
      contextManagementEnabled,
      turns: computed,
    };
    if (curated) {
      this.curatedTurnsCache = cacheEntry;
    } else {
      this.comprehensiveTurnsCache = cacheEntry;
    }
    return [...computed];
  }

  /**
   * Clears the chat history.
   */
  clearHistory(): void {
    this.agentHistory.clear();
  }

  /**
   * Adds a new entry to the chat history.
   */
  addHistory(content: Content | HistoryTurn): void {
    const incomingContent =
      'id' in content && 'content' in content ? content.content : content;
    if (
      incomingContent.role === 'user' &&
      !(incomingContent.parts ?? []).some((part) => !!part?.functionResponse)
    ) {
      this.closeUnansweredToolCallsTurn();
      this.closeUnansweredToolResponseTurn();
    }
    if ('id' in content && 'content' in content) {
      this.agentHistory.push(content);
    } else {
      const id = this.chatRecordingService.recordSyntheticMessage(
        content.role === 'user' ? 'user' : 'm31a',
        content.parts || [],
      );
      this.agentHistory.push({ id, content });
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    ensureStableToolIds(this.agentHistory.get() as HistoryTurn[]);
    this.agentHistory.invalidateCache();
  }

  /**
   * Removes the trailing model turn when it holds function calls that were
   * never answered (e.g. every call in the batch was declined). Earlier
   * completed tool rounds and the originating user prompt are kept, and the
   * durable IDs of the remaining turns are preserved.
   *
   * @returns true when a turn was removed.
   */
  discardTrailingUnansweredToolCallTurn(): boolean {
    const turns = this.agentHistory.get();
    const last = turns[turns.length - 1];
    if (
      last?.content.role !== 'model' ||
      !last.content.parts?.some((part) => !!part.functionCall)
    ) {
      return false;
    }
    this.agentHistory.rollback(turns.length - 1);
    this.lastPromptTokenCount = this.agentHistory.getEstimatedTokenCount();
    this.chatRecordingService.updateMessagesFromHistory(
      this.agentHistory.get(),
    );
    return true;
  }

  setHistory(
    history: ReadonlyArray<Content | HistoryTurn>,
    options?: { preserveCanonicalHistory?: boolean },
  ): void {
    const wrappedHistory: HistoryTurn[] = history.map((item) => {
      if ('id' in item && 'content' in item) {
        return item;
      }
      return { id: randomUUID(), content: item };
    });
    ensureStableToolIds(wrappedHistory);

    // Persist and archive the new model-facing history before replacing the
    // in-memory source. If archival fails, the active conversation remains
    // unchanged and can continue using its original context.
    this.chatRecordingService.updateMessagesFromHistory(
      wrappedHistory,
      options,
    );
    this.agentHistory.set(wrappedHistory);
    this.lastPromptTokenCount = this.agentHistory.getEstimatedTokenCount();
  }

  stripThoughtsFromHistory(): void {
    const newHistory = this.agentHistory.map((turn) => {
      const newContent = { ...turn.content };
      if (newContent.parts) {
        newContent.parts = newContent.parts.map((part) => {
          if (part && typeof part === 'object' && 'thoughtSignature' in part) {
            const newPart = { ...part };
            delete (newPart as { thoughtSignature?: string }).thoughtSignature;
            return newPart;
          }
          return part;
        });
      }
      return { id: turn.id, content: newContent };
    });
    this.agentHistory.set(newHistory);
  }

  // To ensure our requests validate, the first function call in every model
  // turn across the conversation history must have a thoughtSignature property.
  // If we do not do this, the API rejects the request with a 400 Bad Request error.
  //
  // Rationale for using undocumented/internal SDK properties:
  // The thoughtSignature property is an internal/undocumented field in the M31A SDK/API.
  // It is required to bypass thought signature validation for historical turns to prevent
  // HTTP 400 Bad Request errors. Since there is no public API to manage these signatures
  // on historical turns, we must use this internal property directly.
  ensureActiveLoopHasThoughtSignatures(
    requestContents: readonly Content[],
  ): readonly Content[] {
    interface ThoughtPart extends Part {
      thoughtSignature?: string;
    }

    // Iterate through every message, ensuring that the first function call in
    // each model message's list of parts has a valid thoughtSignature property.
    // If it does not, we replace the function call with a copy that uses the
    // synthetic thought signature, allocating new arrays lazily only when needed.
    let newContents: Content[] | undefined = undefined;
    for (let i = 0; i < requestContents.length; i++) {
      const content = requestContents[i];
      if (content.role === 'model' && content.parts) {
        for (let j = 0; j < content.parts.length; j++) {
          const part = content.parts[j] as ThoughtPart | undefined;
          if (part?.functionCall) {
            if (!part.thoughtSignature) {
              if (!newContents) {
                newContents = requestContents.slice();
              }
              const newParts = content.parts.slice();
              newParts[j] = {
                ...part,
                thoughtSignature: SYNTHETIC_THOUGHT_SIGNATURE,
              };
              newContents[i] = {
                ...content,
                parts: newParts,
              };
            }
            break; // Only consider the first function call
          }
        }
      }
    }
    return newContents ?? requestContents;
  }

  setTools(tools: Tool[]): void {
    this.tools = tools;
  }

  getTools(): Tool[] {
    return this.tools;
  }

  async maybeIncludeSchemaDepthContext(error: StructuredError): Promise<void> {
    // Check for potentially problematic cyclic tools with cyclic schemas
    // and include a recommendation to remove potentially problematic tools.
    if (
      isSchemaDepthError(error.message) ||
      isInvalidArgumentError(error.message)
    ) {
      const tools = this.context.toolRegistry.getAllTools();
      const cyclicSchemaTools: string[] = [];
      for (const tool of tools) {
        if (
          (tool.schema.parametersJsonSchema &&
            hasCycleInSchema(tool.schema.parametersJsonSchema)) ||
          (tool.schema.parameters && hasCycleInSchema(tool.schema.parameters))
        ) {
          cyclicSchemaTools.push(tool.displayName);
        }
      }
      if (cyclicSchemaTools.length > 0) {
        const extraDetails =
          `\n\nThis error was probably caused by cyclic schema references in one of the following tools, try disabling them with excludeTools:\n\n - ` +
          cyclicSchemaTools.join(`\n - `) +
          `\n`;
        error.message += extraDetails;
      }
    }
  }

  private async *processStreamResponse(
    model: string,
    streamResponse: AsyncGenerator<GenerateContentResponse>,
    originalRequest: GenerateContentParameters,
    isOriginalFunctionResponse: boolean = false,
    assistantTurn?: AssistantTurnHandle,
  ): AsyncGenerator<GenerateContentResponse> {
    const modelResponseParts: Part[] = [];

    let hasToolCall = false;
    let hasThoughts = false;
    let finishReason: FinishReason | undefined;

    // Buffers to prevent failed stream attempts from polluting telemetry and logs
    const bufferedThoughts: Array<{ subject: string; description: string }> =
      [];
    let bufferedUsageMetadata:
      GenerateContentResponse['usageMetadata'] | undefined = undefined;

    // The SDK provides fully assembled FunctionCall objects in chunk.functionCalls
    // We use a Map to ensure we only keep the latest version of each call (by ID)
    const finalFunctionCallsMap = new Map<string, FunctionCall>();
    const legacyFunctionCalls: FunctionCall[] = [];

    // Map to track synthetic IDs assigned to each call index across chunks
    const callIndexToId = new Map<number, string>();
    let runningFunctionCallCounter = 0;

    for await (const chunk of streamResponse) {
      const currentChunkStartCounter = runningFunctionCallCounter;
      const candidateWithReason = chunk?.candidates?.find(
        (candidate) => candidate.finishReason,
      );
      if (candidateWithReason) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        finishReason = candidateWithReason.finishReason as FinishReason;
      }

      if (chunk.functionCalls && chunk.functionCalls.length > 0) {
        if (this.context.config.isContextManagementEnabled()) {
          for (let i = 0; i < chunk.functionCalls.length; i++) {
            const fnCall = chunk.functionCalls[i];
            const globalIndex = currentChunkStartCounter + i;
            if (!fnCall.id) {
              let id = callIndexToId.get(globalIndex);
              if (!id) {
                id = `synth_${this.context.promptId}_${Date.now()}_${this.callCounter++}`;
                callIndexToId.set(globalIndex, id);
              }
              fnCall.id = id;
            }
            const name = fnCall.name?.trim() || 'generic_tool';
            if (fnCall.id && !fnCall.id.startsWith(`${name}__`)) {
              fnCall.id = `${name}__${fnCall.id}`;
            }
            finalFunctionCallsMap.set(fnCall.id, fnCall);
          }
          runningFunctionCallCounter += chunk.functionCalls.length;
        } else {
          for (const fnCall of chunk.functionCalls) {
            const name = fnCall.name?.trim() || 'generic_tool';
            if (fnCall.id && !fnCall.id.startsWith(`${name}__`)) {
              fnCall.id = `${name}__${fnCall.id}`;
            }
          }
          legacyFunctionCalls.push(...chunk.functionCalls);
        }
      }
      if (isValidResponse(chunk)) {
        const content = chunk.candidates?.[0]?.content;
        if (content?.parts) {
          if (content.parts.some((part) => part.thought)) {
            // Record thoughts
            hasThoughts = true;
            const thought = this.extractThoughtFromContent(content);
            if (thought) {
              bufferedThoughts.push(thought);
            }
          }
          if (content.parts.some((part) => part.functionCall)) {
            hasToolCall = true;
          }

          let localFunctionCallCounter = 0;
          modelResponseParts.push(
            ...content.parts
              .filter((part) => !part.thought && !isEmptyTextPart(part))
              .map((part) => {
                if (!this.context.config.isContextManagementEnabled()) {
                  return part;
                }
                let callIndex: number | undefined;
                if (part.functionCall) {
                  callIndex =
                    currentChunkStartCounter + localFunctionCallCounter++;
                }
                return {
                  ...part,
                  callIndex,
                };
              }),
          );

          // Incremental durable persistence: journal visible (non-thought)
          // text as it arrives, batched by the recording service, so an
          // abrupt termination recovers everything received so far.
          if (assistantTurn) {
            for (const part of content.parts) {
              if (isValidNonThoughtTextPart(part) && part.text) {
                this.chatRecordingService.recordAssistantDelta(
                  assistantTurn,
                  part.text,
                );
              }
            }
          }
        }
      }

      // Buffer token usage if this chunk has usageMetadata
      if (chunk.usageMetadata) {
        bufferedUsageMetadata = chunk.usageMetadata;
      }

      const hookSystem = this.context.config.getHookSystem();
      if (originalRequest && chunk && hookSystem) {
        const hookResult = await hookSystem.fireAfterModelEvent(
          originalRequest,
          chunk,
        );

        if (hookResult.stopped) {
          throw new AgentExecutionStoppedError(
            hookResult.reason || 'Agent execution stopped by hook',
          );
        }

        if (hookResult.blocked) {
          throw new AgentExecutionBlockedError(
            hookResult.reason || 'Agent execution blocked by hook',
            hookResult.response,
          );
        }

        yield hookResult.response;
      } else {
        yield chunk;
      }
    }

    // String thoughts and consolidate text parts.
    const consolidatedParts: Part[] = [];

    let currentCallSourceIndex = -1;
    if (this.context.config.isContextManagementEnabled()) {
      const seenCallIds = new Set<string>();
      for (const part of modelResponseParts) {
        if (part.functionCall) {
          const callId = part.functionCall.id;
          if (callId) {
            if (!seenCallIds.has(callId)) {
              seenCallIds.add(callId);
              const assembled = finalFunctionCallsMap.get(callId);
              consolidatedParts.push({
                ...part,
                functionCall: assembled ?? part.functionCall,
              });
            }
          } else {
            const partIndex = isIndexedPart(part) ? part.callIndex : undefined;
            const isNewCall =
              partIndex !== undefined && partIndex > currentCallSourceIndex;
            if (isNewCall) {
              currentCallSourceIndex = partIndex;
              consolidatedParts.push({ ...part });
            }
          }
        } else {
          const lastPart = consolidatedParts[consolidatedParts.length - 1];
          if (
            lastPart?.text &&
            isValidNonThoughtTextPart(lastPart) &&
            isValidNonThoughtTextPart(part)
          ) {
            lastPart.text += part.text;
          } else {
            consolidatedParts.push(part);
          }
        }
      }
    } else {
      // Fallback to legacy consolidation for non-context-manager users
      const seenLegacyCallIds = new Set<string>();
      for (const part of modelResponseParts) {
        const legacyCallId = part.functionCall?.id;
        if (legacyCallId) {
          if (seenLegacyCallIds.has(legacyCallId)) {
            continue;
          }
          seenLegacyCallIds.add(legacyCallId);
        }
        const lastPart = consolidatedParts[consolidatedParts.length - 1];
        if (
          lastPart?.text &&
          isValidNonThoughtTextPart(lastPart) &&
          isValidNonThoughtTextPart(part)
        ) {
          lastPart.text += part.text;
        } else {
          consolidatedParts.push(part);
        }
      }
    }

    const rawResponseText = consolidatedParts
      .filter((part) => part.text)
      .map((part) => part.text)
      .join('');

    // Clean zero-width/invisible characters and HTML comments to determine actual printable/visible content
    let responseText = rawResponseText.replace(
      /[\u200B-\u200D\uFEFF\u200E\u200F]/g,
      '',
    );
    let previous: string;
    do {
      previous = responseText;
      responseText = responseText.replace(/<!--[\s\S]*?-->/g, '');
    } while (responseText !== previous);
    responseText = responseText.trim();

    // Stream validation logic: A stream is considered successful if:
    // 1. There's a tool call OR
    // 2. A not MALFORMED_FUNCTION_CALL finish reason and a non-mepty resp
    //
    // We throw an error only when there's no tool call AND:
    // - No finish reason, OR
    // - MALFORMED_FUNCTION_CALL finish reason OR
    // - Empty response text (e.g., only thoughts with no actual content)
    if (!hasToolCall) {
      if (!finishReason) {
        if (!isOriginalFunctionResponse) {
          throw new InvalidStreamError(
            'Model stream ended without a finish reason.',
            'NO_FINISH_REASON',
          );
        }
      }
      if (finishReason === FinishReason.MALFORMED_FUNCTION_CALL) {
        throw new InvalidStreamError(
          'Model stream ended with malformed function call.',
          'MALFORMED_FUNCTION_CALL',
        );
      }
      if (finishReason === FinishReason.UNEXPECTED_TOOL_CALL) {
        throw new InvalidStreamError(
          'Model stream ended with unexpected tool call.',
          'UNEXPECTED_TOOL_CALL',
        );
      }
      if (!responseText) {
        if (finishReason === FinishReason.MAX_TOKENS) {
          throw new InvalidStreamError(
            'Model stream ended due to token limit exhaustion (MAX_TOKENS) with empty response text.',
            'MAX_TOKENS_EXCEEDED',
          );
        }
        if (finishReason === FinishReason.SAFETY) {
          throw new InvalidStreamError(
            'Model stream ended due to safety settings (SAFETY) with empty response text.',
            'SAFETY_BLOCKED',
          );
        }
        if (finishReason === FinishReason.RECITATION) {
          throw new InvalidStreamError(
            'Model stream ended due to recitation settings (RECITATION) with empty response text.',
            'RECITATION_BLOCKED',
          );
        }
        if (finishReason === FinishReason.OTHER) {
          throw new InvalidStreamError(
            'Model stream ended due to other settings (OTHER) with empty response text.',
            'OTHER_BLOCKED',
          );
        }
        if (hasThoughts) {
          throw new InvalidStreamError(
            'Model stream ended with empty response text but contained reasoning thoughts.',
            'THINKING_ONLY_RESPONSE',
          );
        }
        if (!isOriginalFunctionResponse) {
          throw new InvalidStreamError(
            'Model stream ended with empty response text.',
            'NO_RESPONSE_TEXT',
          );
        }
      }
    }

    // Flush buffered thoughts from the successful attempt
    for (const thought of bufferedThoughts) {
      this.chatRecordingService.recordThought(thought);
    }

    // Flush buffered usage metadata and token counts from the successful attempt
    if (bufferedUsageMetadata) {
      this.chatRecordingService.recordMessageTokens(bufferedUsageMetadata);
      if (bufferedUsageMetadata.promptTokenCount !== undefined) {
        this.lastPromptTokenCount = bufferedUsageMetadata.promptTokenCount;
      }
    }

    // Record model response text from the collected parts.
    // Also flush when there are thoughts or a tool call (even with no text)
    // so that BeforeTool hooks always see the latest transcript state.
    let id: string;
    if (assistantTurn) {
      // Commit the pre-created durable turn with the final consolidated
      // content (same content rule as the legacy recordMessage path) and
      // mark the attempt completed. Deltas were already journaled above.
      id = this.chatRecordingService.completeAssistantTurn(assistantTurn, {
        model,
        content:
          responseText || hasThoughts || hasToolCall
            ? responseText
            : consolidatedParts,
      });
    } else if (responseText || hasThoughts || hasToolCall) {
      id = this.chatRecordingService.recordMessage({
        model,
        type: 'm31a',
        content: responseText,
      });
    } else {
      // Still need a durable ID even if response is empty (e.g. only tool calls)
      id = this.chatRecordingService.recordSyntheticMessage(
        'm31a',
        consolidatedParts,
      );
    }

    // Persist scheduled tool calls immediately so the session retains a record
    // if the process is terminated while tool execution is in flight.
    if (hasToolCall) {
      const scheduledToolCalls: ToolCallRecord[] = [];
      let fallbackIndex = 0;
      for (const part of consolidatedParts) {
        if (part.functionCall) {
          const fc = part.functionCall;
          if (!fc.id) {
            fc.id = `call_${Date.now()}_${fallbackIndex++}`;
          }
          scheduledToolCalls.push({
            id: fc.id,
            name: fc.name?.trim() || 'generic_tool',
            args:
              typeof fc.args === 'object' &&
              fc.args !== null &&
              !Array.isArray(fc.args)
                ? fc.args
                : {},
            status: CoreToolCallStatus.Scheduled,
            timestamp: new Date().toISOString(),
          });
        }
      }
      if (scheduledToolCalls.length > 0) {
        this.chatRecordingService.recordToolCalls(model, scheduledToolCalls);
      }
    }

    this.agentHistory.push({
      id,
      content: { role: 'model', parts: consolidatedParts },
    });
  }

  getLastPromptTokenCount(): number {
    return this.lastPromptTokenCount;
  }

  /**
   * Gets the chat recording service instance.
   */
  getChatRecordingService(): ChatRecordingService {
    return this.chatRecordingService;
  }

  /**
   * Flushes buffered streaming deltas for every assistant attempt, in
   * journal order. Shutdown owners call this during orderly termination;
   * lifecycle transitions also flush. Returns false when any pending
   * output could not be persisted.
   */
  flushAssistantTurn(): boolean {
    return this.chatRecordingService.flushAllAssistantTurns();
  }

  /**
   * Records completed tool calls with full metadata.
   * This is called by external components when tool calls complete, before sending responses to M31A.
   */
  recordCompletedToolCalls(
    model: string,
    toolCalls: CompletedToolCall[],
  ): void {
    const toolCallRecords = toolCalls.map((call) => {
      const resultDisplayRaw = call.response?.resultDisplay;
      const resultDisplay =
        typeof resultDisplayRaw === 'string' ||
        (typeof resultDisplayRaw === 'object' && resultDisplayRaw !== null)
          ? resultDisplayRaw
          : undefined;

      return {
        id: call.request.callId,
        name: call.request.originalRequestName ?? call.request.name,
        args: call.request.originalRequestArgs ?? call.request.args,
        result: call.response?.responseParts || null,
        status: call.status,
        timestamp: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        agentId:
          typeof call.response?.data?.['agentId'] === 'string'
            ? call.response.data['agentId']
            : undefined,
        resultDisplay,
        description:
          'invocation' in call ? call.invocation?.getDescription() : undefined,
      };
    });

    this.chatRecordingService.recordToolCalls(model, toolCallRecords);
  }

  /**
   * Extracts thought from thought content.
   */
  private extractThoughtFromContent(
    content: Content,
  ): { subject: string; description: string } | undefined {
    if (!content.parts || content.parts.length === 0) {
      return undefined;
    }

    const thoughtPart = content.parts[0];
    if (thoughtPart.text) {
      // Extract subject and description using the same logic as turn.ts
      const rawText = thoughtPart.text;
      const subjectStringMatches = rawText.match(/\*\*(.*?)\*\*/s);
      const subject = subjectStringMatches
        ? subjectStringMatches[1].trim()
        : '';
      const description = rawText.replace(/\*\*(.*?)\*\*/s, '').trim();

      return {
        subject,
        description,
      };
    }
    return undefined;
  }
}

/** Visible for Testing */
export function isSchemaDepthError(errorMessage: string): boolean {
  return errorMessage.includes('maximum schema depth exceeded');
}

export function isInvalidArgumentError(errorMessage: string): boolean {
  return errorMessage.includes('Request contains an invalid argument');
}

/**
 * Returns true for a part that only holds an empty `text` value (optionally
 * alongside bookkeeping keys) and no other payload.
 */
function isEmptyTextPart(part: Part): boolean {
  if (!part) {
    return true;
  }
  if (part.text !== undefined && part.text !== '') {
    return false;
  }
  return !Object.keys(part).some(
    (key) =>
      key !== 'text' &&
      key !== 'thought' &&
      key !== 'callIndex' &&
      key !== 'thoughtSignature',
  );
}

/**
 * Returns true when the content has at least one part that survives both
 * thought stripping and `stripToolCallIdPrefixes` (i.e. neither an internal
 * `thought: true` part nor an empty text part).
 */
function hasNonThoughtContent(content: Content): boolean {
  return (content.parts ?? []).some(
    (part) => part && !part.thought && !isEmptyTextPart(part),
  );
}

/**
 * Builds functionResponse parts that close every functionCall in `parts`
 * whose real response was lost or interrupted.
 */
export function buildInterruptedToolResponseParts(
  parts: readonly Part[],
): Part[] {
  return parts
    .filter((part) => !!part?.functionCall)
    .map((part) => ({
      functionResponse: {
        name: part.functionCall!.name?.trim() || 'generic_tool',
        id: part.functionCall!.id,
        response: { error: INTERRUPTED_TOOL_RESPONSE_ERROR },
      },
    }));
}

/**
 * Ensures the request contents end with a user turn that carries content, as
 * required by the M31A API. Pure: returns the same array when no change is
 * needed, otherwise a new array; the input is never mutated.
 *
 * - A trailing user turn without non-thought content gets a continuation prompt.
 * - A trailing model turn with function calls gets matching responses.
 * - Any other trailing turn (or no turn at all) gets a continuation prompt.
 */
export function ensureTerminalUserTurn(contents: Content[]): Content[] {
  const last = contents.at(-1);
  if (last?.role === 'user' && hasNonThoughtContent(last)) {
    return contents;
  }
  if (last?.role === 'user') {
    return [
      ...contents.slice(0, -1),
      { ...last, parts: [{ text: CONTINUE_PROMPT_TEXT }] },
    ];
  }
  const missingResponses = buildInterruptedToolResponseParts(last?.parts ?? []);
  const parts =
    missingResponses.length > 0
      ? missingResponses
      : [{ text: CONTINUE_PROMPT_TEXT }];
  return [...contents, { role: 'user', parts }];
}

export function stripToolCallIdPrefixes(contents: Content[]): Content[] {
  const stripped: Content[] = [];
  for (const content of contents) {
    const parts = (content.parts || [])
      .map((part) => {
        const newPart = { ...part };
        if (newPart.functionCall) {
          const fc = newPart.functionCall;
          const name = fc.name?.trim() || 'generic_tool';
          if (fc.id && fc.id.startsWith(`${name}__`)) {
            newPart.functionCall = {
              ...fc,
              id: fc.id.substring(name.length + 2),
            };
          }
        }
        if (newPart.functionResponse) {
          const fr = newPart.functionResponse;
          const name = fr.name?.trim() || 'generic_tool';
          if (fr.id && fr.id.startsWith(`${name}__`)) {
            newPart.functionResponse = {
              // History parts are plain JSON objects, not class instances.

              ...fr,
              id: fr.id.substring(name.length + 2),
            };
          }
        }

        // If there's an empty text key alongside other active properties, remove the empty text key
        // so it doesn't trigger "contains empty parts" validation errors on the M31A API.
        const hasOtherKeys = Object.keys(newPart).some(
          (key) =>
            key !== 'text' &&
            key !== 'thought' &&
            key !== 'callIndex' &&
            key !== 'thoughtSignature',
        );
        if (newPart.text !== undefined && newPart.text === '' && hasOtherKeys) {
          delete newPart.text;
        }

        return newPart;
      })
      // Filter out truly empty parts that have only text: '' and no payload
      .filter((part) => !isEmptyTextPart(part));

    if (parts.length === 0) {
      let hasToolResponseUserTurn = false;
      for (let i = stripped.length - 1; i >= 0; i--) {
        const prev = stripped[i];
        if (prev.role !== 'user') {
          break;
        }
        if (prev.parts?.some((part) => !!part.functionResponse)) {
          hasToolResponseUserTurn = true;
          break;
        }
      }
      if (content.role === 'model' && hasToolResponseUserTurn) {
        stripped.push({
          ...content,
          parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
        });
      }
      continue;
    }

    stripped.push({
      ...content,
      parts,
    });
  }

  return coalesceConsecutiveContents(stripped);
}

export function coalesceConsecutiveContents(contents: Content[]): Content[] {
  const result: Content[] = [];
  for (const item of contents) {
    const lastIdx = result.length - 1;
    const last = result[lastIdx];
    if (last && last.role && last.role === item.role) {
      const hasParts = last.parts || item.parts;
      result[lastIdx] = {
        ...last,
        parts: hasParts
          ? [...(last.parts || []), ...(item.parts || [])]
          : undefined,
      };
    } else {
      result.push({ ...item });
    }
  }
  return result;
}

export function coalesceConsecutiveRoles(
  history: HistoryTurn[],
): HistoryTurn[] {
  const result: HistoryTurn[] = [];
  for (const turn of history) {
    const lastIdx = result.length - 1;
    const last = result[lastIdx];
    if (last && last.content.role && last.content.role === turn.content.role) {
      const hasParts = last.content.parts || turn.content.parts;
      result[lastIdx] = {
        id: last.id,
        content: {
          ...last.content,
          parts: hasParts
            ? [...(last.content.parts || []), ...(turn.content.parts || [])]
            : undefined,
        },
      };
    } else {
      result.push({
        id: turn.id,
        content: { ...turn.content },
      });
    }
  }
  return result;
}

export function stripThoughts(history: HistoryTurn[]): HistoryTurn[] {
  const result: HistoryTurn[] = [];
  for (const turn of history) {
    if (!turn.content.parts) {
      result.push(turn);
      continue;
    }
    const hasThought = turn.content.parts.some((p) => p && p.thought);
    if (!hasThought && hasNonThoughtContent(turn.content)) {
      result.push(turn);
      continue;
    }

    const nonThoughtParts = turn.content.parts.filter(
      (p) => p && !p.thought && !isEmptyTextPart(p),
    );

    if (nonThoughtParts.length === 0) {
      if (
        turn.content.role === 'model' &&
        !isSyntheticBinaryAckTurn(turn.content) &&
        isToolResponseTurnAt(result, result.length - 1)
      ) {
        result.push({
          ...turn,
          content: {
            ...turn.content,
            parts: [{ text: INTERRUPTED_RESPONSE_PLACEHOLDER }],
          },
        });
      }
      continue;
    }

    // The thoughtSignature the API requires on the first functionCall of a
    // model turn is sometimes only carried by the thought part we just
    // removed, not by the functionCall part itself. Without it, replaying
    // this turn in a later request gets rejected with a 400 "missing
    // thought_signature" error, so inject a synthetic one if needed.
    let patchedFirstCall = false;
    const finalParts =
      turn.content.role === 'model'
        ? nonThoughtParts.map((p) => {
            if (!patchedFirstCall && p.functionCall) {
              patchedFirstCall = true;
              if (!p.thoughtSignature) {
                return {
                  ...p,
                  thoughtSignature: SYNTHETIC_THOUGHT_SIGNATURE,
                };
              }
            }
            return p;
          })
        : nonThoughtParts;

    result.push({
      ...turn,
      content: {
        ...turn.content,
        parts: finalParts,
      },
    });
  }
  return result;
}
