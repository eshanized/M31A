import {
  createUserContent,
  type GenerateContentConfig,
  type PartListUnion,
  type Content,
  type Tool,
  type GenerateContentResponse,
} from '@m31a/genai';
import { partListUnionToString } from './m31aRequest.js';
import {
  getDirectoryContextString,
  getInitialChatHistory,
} from '../utils/environmentContext.js';
import {
  CompressionStatus,
  Turn,
  M31aEventType,
  type ServerM31aStreamEvent,
  type ChatCompressionInfo,
} from './turn.js';
import type { Config } from '../config/config.js';
import { type AgentLoopContext } from '../config/agent-loop-context.js';
import { getCoreSystemPrompt } from './prompts.js';
import { checkNextSpeaker } from '../utils/nextSpeakerChecker.js';
import { reportError } from '../utils/errorReporting.js';
import { M31aChat } from './m31aChat.js';
import {
  retryWithBackoff,
  getConfigRetryContext,
  type RetryAvailabilityContext,
} from '../utils/retry.js';
import { getErrorStatus } from '../utils/httpErrors.js';
import { getErrorMessage, isAbortError } from '../utils/errors.js';
import { tokenLimit } from './tokenLimits.js';
import type {
  ChatRecordingService,
  ResumedSessionData,
} from '../services/chatRecordingService.js';
import type { ContentGenerator } from './contentGenerator.js';
import { LoopDetectionService } from '../services/loopDetectionService.js';
import {
  TaskExecutionController,
  appendTaskStatePreservation,
} from '../services/taskExecutionController.js';
import {
  extractLatestUserIntentFromContents,
  extractUserIntentText,
  tagPartSource,
} from '../prompts/user-request.js';
import { ApprovalMode } from '../policy/types.js';
import {
  ChatCompressionService,
  DEFAULT_COMPRESSION_TOKEN_THRESHOLD,
  ProactiveCompactionLifecycle,
} from '../context/chatCompressionService.js';
import { AgentHistoryProvider } from '../context/agentHistoryProvider.js';
import type { ContextManager } from '../context/contextManager.js';
import type { HistoryTurn } from './agentChatHistory.js';
import { logLoopDetected, logNextSpeakerCheck } from '../telemetry/loggers.js';
import type {
  DefaultHookOutput,
  AfterAgentHookOutput,
} from '../hooks/types.js';
import {
  LoopDetectedEvent,
  LoopType,
  NextSpeakerCheckEvent,
  LlmRole,
} from '../telemetry/types.js';
import { uiTelemetryService } from '../telemetry/uiTelemetry.js';
import { handleFallback } from '../fallback/handler.js';
import type { RoutingContext } from '../routing/routingStrategy.js';
import { debugLogger } from '../utils/debugLogger.js';
import type { ModelConfigKey } from '../services/modelConfigService.js';
import { ToolOutputMaskingService } from '../context/toolOutputMaskingService.js';
import {
  calculateRequestTokenCount,
  estimateTokenCountSync,
} from '../utils/tokenCalculation.js';
import {
  applyModelSelection,
  createAvailabilityContextProvider,
} from '../availability/policyHelpers.js';
import { getDisplayString, resolveModel } from '../config/models.js';
import { partToString } from '../utils/partUtils.js';
import { randomUUID } from 'node:crypto';
import {
  coreEvents,
  CoreEvent,
  type ApprovalModeChangedPayload,
} from '../utils/events.js';
import { promptIdContext } from '../utils/promptIdContext.js';
import { initializeContextManager } from '../context/initializer.js';

const MAX_TURNS = 100;

// Thinking budget for turns the classifier routed as 'flash' (simple,
// everyday tasks): a quarter of the chat-base default (8192), so simple
// prompts do not pay full reasoning latency while difficult tasks the
// classifier routes as 'pro' keep the default. Only the classifier's
// explicit flash verdict triggers this — explicit model choices and
// pro/classifier-less turns are unchanged — and an explicit user
// `model.thinkingEffort` setting still overrides it in M31aChat. (#167)
const FLASH_CLASSIFIED_THINKING_BUDGET = 2048;

/** Reminder used by the explicit completion policy instead of an extra LLM call. */
export const COMPLETION_POLICY_REMINDER =
  'Your task is not complete yet. Call submit_and_exit with a self-contained final answer (set verified=true only if you checked the outcome).';

type BeforeAgentHookReturn =
  | {
      type: M31aEventType.AgentExecutionStopped;
      value: { reason: string; systemMessage?: string };
    }
  | {
      type: M31aEventType.AgentExecutionBlocked;
      value: { reason: string; systemMessage?: string };
    }
  | { additionalContext: string | undefined }
  | undefined;

/**
 * Extract the latest authoritative user intent text from request contents,
 * for task-aware skill advertisement (issue #192) and task classification.
 * Excludes attached skill instructions, `<system_note>`, `<hook_context>`, and
 * referenced file/MCP payloads so long skills cannot truncate user intent.
 */
export function extractLatestUserText(contents: Content[]): string | undefined {
  return extractLatestUserIntentFromContents(contents, 4000);
}

function extractShellExitCode(
  respObj: Record<string, unknown> | undefined,
  resultText: string | undefined,
): number | undefined {
  if (respObj) {
    const direct = respObj['exitCode'];
    if (typeof direct === 'number' && Number.isFinite(direct)) {
      return direct;
    }
    const data = respObj['data'];
    if (typeof data === 'object' && data !== null && 'exitCode' in data) {
      const nested: unknown = data.exitCode;
      if (typeof nested === 'number' && Number.isFinite(nested)) {
        return nested;
      }
    }
  }
  if (resultText) {
    const match = /^Exit Code:\s*(-?\d+)\s*$/m.exec(resultText);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

interface ParsedVerifyMeta {
  command?: string;
  categories?: Array<'test' | 'build' | 'typecheck' | 'lint' | 'check'>;
  scope?: 'targeted' | 'full';
  mutationEpoch?: number;
  failureCount?: number;
  failureFingerprint?: string;
  exitCode?: number | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asOptionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function extractVerificationMeta(
  resultText: string | undefined,
): ParsedVerifyMeta | undefined {
  if (!resultText) return undefined;
  const openMarker = '<!-- verification_meta: ';
  const closeMarker = ' -->';
  const startIdx = resultText.indexOf(openMarker);
  if (startIdx === -1) return undefined;
  const jsonStart = startIdx + openMarker.length;
  const lineEnd = resultText.indexOf('\n', jsonStart);
  const searchLimit = lineEnd === -1 ? resultText.length : lineEnd;
  const closeIdx = resultText.indexOf(closeMarker, jsonStart);
  if (closeIdx === -1 || closeIdx >= searchLimit) return undefined;
  const jsonText = resultText.slice(jsonStart, closeIdx);
  if (!jsonText.startsWith('{') || !jsonText.endsWith('}')) return undefined;
  try {
    const raw: unknown = JSON.parse(jsonText);
    if (!isPlainObject(raw)) {
      return undefined;
    }
    const validCats = new Map<
      string,
      'test' | 'build' | 'typecheck' | 'lint' | 'check'
    >([
      ['test', 'test'],
      ['build', 'build'],
      ['typecheck', 'typecheck'],
      ['lint', 'lint'],
      ['check', 'check'],
    ]);
    const rawCats = raw['categories'];
    const categories = Array.isArray(rawCats)
      ? rawCats
          .map((c) => (typeof c === 'string' ? validCats.get(c) : undefined))
          .filter(
            (c): c is 'test' | 'build' | 'typecheck' | 'lint' | 'check' =>
              c !== undefined,
          )
      : undefined;
    const rawScope = raw['scope'];
    const rawExitCode = raw['exitCode'];
    return {
      command: asOptionalString(raw['command']),
      categories: categories && categories.length > 0 ? categories : undefined,
      scope:
        rawScope === 'targeted' || rawScope === 'full' ? rawScope : undefined,
      mutationEpoch: asOptionalFiniteNumber(raw['mutationEpoch']),
      failureCount: asOptionalFiniteNumber(raw['failureCount']),
      failureFingerprint: asOptionalString(raw['failureFingerprint']),
      exitCode:
        rawExitCode === null ? null : asOptionalFiniteNumber(rawExitCode),
    };
  } catch {
    return undefined;
  }
}

/**
 * Extracts skill names from the `<available_skills>` section rendered into a
 * system instruction by `renderAgentSkills`. Recording availability from the
 * prompt actually sent (rather than recomputing selection) keeps the journal
 * truthful when the prompt is custom-built or updated mid-session.
 */
function extractAdvertisedSkillNames(systemInstruction: string): string[] {
  const sectionStart = systemInstruction.indexOf('<available_skills>');
  if (sectionStart === -1) return [];
  const sectionEnd = systemInstruction.indexOf(
    '</available_skills>',
    sectionStart,
  );
  const section =
    sectionEnd === -1
      ? systemInstruction.slice(sectionStart)
      : systemInstruction.slice(sectionStart, sectionEnd);
  const names: string[] = [];
  for (const match of section.matchAll(/<name>([^<]+)<\/name>/g)) {
    const name = match[1].trim();
    if (name) names.push(name);
  }
  return names;
}

export class M31aClient {
  private chat?: M31aChat;
  private sessionTurnCount = 0;

  private readonly loopDetector: LoopDetectionService;
  private readonly taskController: TaskExecutionController;
  private readonly pendingAuthoritativeRequests = new Map<string, string>();
  private readonly compressionService: ChatCompressionService;
  private readonly compactionLifecycle: ProactiveCompactionLifecycle;
  private readonly agentHistoryProvider: AgentHistoryProvider;
  private readonly toolOutputMaskingService: ToolOutputMaskingService;
  private contextManager?: ContextManager;
  private lastPromptId: string;
  private currentSequenceModel: string | null = null;
  // Thinking budget captured at routing time for the current sequence
  // (see FLASH_CLASSIFIED_THINKING_BUDGET); cleared together with
  // currentSequenceModel via clearCurrentSequenceModel(). (#167)
  private currentSequenceThinkingBudget: number | undefined = undefined;
  // Wall-clock time the last ToolCallRequest was yielded to the caller.
  // The next processTurn logs the gap as the tool-execution span: tool
  // execution itself happens caller-side between turns (including any
  // confirmation wait), so this is an honest wall-clock attribution, not
  // pure execution CPU. (#167)
  private lastToolCallRequestAtMs: number | undefined = undefined;

  /**
   * At any point in this conversation, was compression triggered without
   * being forced and did it fail?
   */
  private hasFailedCompressionAttempt = false;

  constructor(private readonly context: AgentLoopContext) {
    this.loopDetector = new LoopDetectionService(this.config);
    this.taskController = new TaskExecutionController();
    this.compressionService = new ChatCompressionService();
    this.compactionLifecycle = new ProactiveCompactionLifecycle(
      this.compressionService,
    );
    this.agentHistoryProvider = new AgentHistoryProvider(
      this.config.agentHistoryProviderConfig,
      this.config,
    );
    this.toolOutputMaskingService = new ToolOutputMaskingService();
    this.lastPromptId = this.config.getSessionId();

    coreEvents.on(CoreEvent.ModelChanged, this.handleModelChanged);
    coreEvents.on(CoreEvent.MemoryChanged, this.handleMemoryChanged);
    coreEvents.on(
      CoreEvent.ApprovalModeChanged,
      this.handleApprovalModeChanged,
    );
  }

  private get config(): Config {
    return this.context.config;
  }

  private handleModelChanged = () => {
    this.clearCurrentSequenceModel();
  };

  private handleMemoryChanged = () => {
    this.updateSystemInstruction();
  };

  private handleApprovalModeChanged = (payload: ApprovalModeChangedPayload) => {
    if (payload.sessionId === this.config.getSessionId()) {
      this.taskController.syncApprovalMode(payload.mode);
      this.updateSystemInstruction();
    }
  };

  clearCurrentSequenceModel(): void {
    this.currentSequenceModel = null;
    this.currentSequenceThinkingBudget = undefined;
  }

  // Hook state to deduplicate BeforeAgent calls and track response for
  // AfterAgent
  private hookStateMap = new Map<
    string,
    {
      hasFiredBeforeAgent: boolean;
      cumulativeResponse: string;
      activeCalls: number;
      originalRequest: PartListUnion;
    }
  >();

  private async fireBeforeAgentHookSafe(
    request: PartListUnion,
    prompt_id: string,
  ): Promise<BeforeAgentHookReturn> {
    let hookState = this.hookStateMap.get(prompt_id);
    if (!hookState) {
      hookState = {
        hasFiredBeforeAgent: false,
        cumulativeResponse: '',
        activeCalls: 0,
        originalRequest: request,
      };
      this.hookStateMap.set(prompt_id, hookState);
    }

    // Increment active calls for this prompt_id
    // This is called at the start of sendMessageStream, so it acts as an entry
    // counter. We increment here, assuming this helper is ALWAYS called at
    // entry.
    hookState.activeCalls++;

    if (hookState.hasFiredBeforeAgent) {
      return undefined;
    }

    const hookOutput = await this.config
      .getHookSystem()
      ?.fireBeforeAgentEvent(partToString(request));
    hookState.hasFiredBeforeAgent = true;

    if (hookOutput?.shouldStopExecution()) {
      return {
        type: M31aEventType.AgentExecutionStopped,
        value: {
          reason: hookOutput.getEffectiveReason(),
          systemMessage: hookOutput.systemMessage,
        },
      };
    }

    if (hookOutput?.isBlockingDecision()) {
      return {
        type: M31aEventType.AgentExecutionBlocked,
        value: {
          reason: hookOutput.getEffectiveReason(),
          systemMessage: hookOutput.systemMessage,
        },
      };
    }

    const additionalContext = hookOutput?.getAdditionalContext();
    if (additionalContext) {
      return { additionalContext };
    }
    return undefined;
  }

  private async fireAfterAgentHookSafe(
    currentRequest: PartListUnion,
    prompt_id: string,
    turn?: Turn,
    stopHookActive: boolean = false,
  ): Promise<DefaultHookOutput | undefined> {
    const hookState = this.hookStateMap.get(prompt_id);
    // Only fire on the outermost call (when activeCalls is 1)
    if (!hookState || (hookState.activeCalls !== 1 && !stopHookActive)) {
      return undefined;
    }

    if (turn && turn.pendingToolCalls.length > 0) {
      return undefined;
    }

    const finalResponseText =
      hookState.cumulativeResponse ||
      turn?.getResponseText() ||
      '[no response text]';
    const finalRequest = hookState.originalRequest || currentRequest;

    const hookOutput = await this.config
      .getHookSystem()
      ?.fireAfterAgentEvent(
        partToString(finalRequest),
        finalResponseText,
        stopHookActive,
      );

    return hookOutput;
  }

  private updateTelemetryTokenCount() {
    if (this.chat) {
      uiTelemetryService.setLastPromptTokenCount(
        this.chat.getLastPromptTokenCount(),
      );
    }
  }

  async initialize() {
    this.chat = await this.startChat();
    this.updateTelemetryTokenCount();
  }

  private getContentGeneratorOrFail(): ContentGenerator {
    if (!this.config.getContentGenerator()) {
      throw new Error('Content generator not initialized');
    }
    return this.config.getContentGenerator();
  }

  async addHistory(content: Content) {
    this.getChat().addHistory(content);
  }

  getChat(): M31aChat {
    if (!this.chat) {
      throw new Error('Chat not initialized');
    }
    return this.chat;
  }

  isInitialized(): boolean {
    return this.chat !== undefined;
  }

  getHistory(): readonly Content[] {
    return this.getChat().getHistory();
  }

  stripThoughtsFromHistory() {
    this.getChat().stripThoughtsFromHistory();
  }

  setHistory(history: ReadonlyArray<Content | HistoryTurn>) {
    this.getChat().setHistory(history);
    this.updateTelemetryTokenCount();
    this.clearCurrentSequenceModel();
  }

  /**
   * Removes the trailing model turn when it only holds unanswered function
   * calls. See {@link M31aChat.discardTrailingUnansweredToolCallTurn}.
   * Returns false without side effects when the chat is not initialized.
   */
  discardTrailingUnansweredToolCallTurn(): boolean {
    if (!this.isInitialized()) {
      return false;
    }
    const removed = this.getChat().discardTrailingUnansweredToolCallTurn();
    if (removed) {
      this.updateTelemetryTokenCount();
    }
    return removed;
  }

  private lastUsedModelId?: string;

  async setTools(modelId?: string): Promise<void> {
    if (!this.chat) {
      return;
    }

    // Key on model + resolved tool-calling capability so a catalogue or
    // fallback change for the same model id cannot leave stale tool
    // declarations (e.g. a now-unsupported ask_user) in effect.
    const capability =
      typeof this.context.toolRegistry.getToolCallingCapabilityForModel ===
      'function'
        ? this.context.toolRegistry.getToolCallingCapabilityForModel(modelId)
        : 'unknown';
    const cacheKey = `${modelId ?? ''}::${capability}`;
    if (modelId && cacheKey === this.lastUsedModelId) {
      return;
    }
    this.lastUsedModelId = cacheKey;

    const toolRegistry = this.context.toolRegistry;
    const toolDeclarations = toolRegistry.getFunctionDeclarations(modelId);
    const tools: Tool[] = [{ functionDeclarations: toolDeclarations }];
    this.getChat().setTools(tools);
  }

  /**
   * Best-effort flush of the current chat's pending assistant output
   * before the chat is discarded or the client is disposed. Returns
   * false (and warns) when buffered output could not be persisted.
   */
  private flushPendingAssistantOutput(context: string): boolean {
    if (!this.isInitialized()) {
      return true;
    }
    try {
      const flushed = this.getChat().flushAssistantTurn();
      if (!flushed) {
        debugLogger.warn(
          `Pending assistant output could not be fully persisted (${context}); ` +
            'the affected text remains only in memory and may be lost.',
        );
      }
      return flushed;
    } catch (error) {
      debugLogger.warn(
        `Failed to flush pending assistant output (${context}).`,
        error,
      );
      return false;
    }
  }

  async resetChat(): Promise<void> {
    this.compactionLifecycle.clear();
    this.taskController.reset();
    this.flushPendingAssistantOutput('chat reset');
    this.chat = await this.startChat();
    this.updateTelemetryTokenCount();
    // Reset JIT context loaded paths so subdirectory context can be
    // re-discovered in the new session.
    await this.config.getMemoryContextManager()?.refresh();
  }

  dispose() {
    this.compactionLifecycle.clear();
    this.flushPendingAssistantOutput('client dispose');
    coreEvents.off(CoreEvent.ModelChanged, this.handleModelChanged);
    coreEvents.off(CoreEvent.MemoryChanged, this.handleMemoryChanged);
    coreEvents.off(
      CoreEvent.ApprovalModeChanged,
      this.handleApprovalModeChanged,
    );
  }

  async resumeChat(
    history: ReadonlyArray<Content | HistoryTurn>,
    resumedSessionData?: ResumedSessionData,
  ): Promise<void> {
    this.compactionLifecycle.clear();
    if (resumedSessionData?.filePath) {
      const previousRecordingService = this.chat?.getChatRecordingService?.();
      if (
        previousRecordingService &&
        previousRecordingService.getConversationFilePath?.() !==
          resumedSessionData.filePath
      ) {
        // Flush before the resumability check below so pending assistant
        // output counts toward preserving the previous session.
        this.flushPendingAssistantOutput('session resume');
        try {
          await previousRecordingService.deleteCurrentSessionIfNotResumableAsync?.();
        } catch {
          // Best-effort cleanup of abandoned startup-only session file
        }
      }
    }
    this.chat = await this.startChat(history, resumedSessionData);
    this.updateTelemetryTokenCount();
  }

  getChatRecordingService(): ChatRecordingService | undefined {
    return this.chat?.getChatRecordingService();
  }

  getLoopDetectionService(): LoopDetectionService {
    return this.loopDetector;
  }

  getTaskExecutionController(): TaskExecutionController {
    return this.taskController;
  }

  /**
   * Registers the original user-authored request text for `promptId` before
   * `@` command expansion or hook context injection. Consumed once when the
   * prompt starts, ensuring untrusted context can never hijack task intent.
   */
  setPendingAuthoritativeUserRequest(promptId: string, text: string): void {
    const trimmed = text.trim();
    if (trimmed) {
      this.pendingAuthoritativeRequests.set(promptId, trimmed);
    }
  }

  /**
   * Notifies both the loop detector and task controller that a tool call
   * started executing (prevents false stall flags on long-running commands).
   */
  recordToolExecutionStart(
    callId: string,
    toolName: string,
    args?: Record<string, unknown>,
    options?: {
      capability?: string;
      toolKind?: import('../tools/tools.js').Kind;
      toolAnnotations?: {
        readOnlyHint?: boolean;
        trustedReadOnly?: boolean;
      } | null;
      isMcpTool?: boolean;
      isDiscoveredTool?: boolean;
      trustedReadOnly?: boolean;
      operationKey?: string;
    },
  ): void {
    this.loopDetector.markToolCallActive(callId);
    this.taskController.recordToolStart(callId, toolName, args, options);
  }

  /**
   * Notifies both the loop detector and task controller that a tool call
   * completed with an observable outcome.
   */
  recordToolExecutionResult(input: {
    callId?: string;
    toolName: string;
    args?: Record<string, unknown>;
    success: boolean;
    error?: string;
    resultText?: string;
    exitCode?: number | null;
    cwd?: string;
    capability?: string;
    toolKind?: import('../tools/tools.js').Kind;
    toolAnnotations?: {
      readOnlyHint?: boolean;
      trustedReadOnly?: boolean;
    } | null;
    isMcpTool?: boolean;
    isDiscoveredTool?: boolean;
    trustedReadOnly?: boolean;
    status?:
      | 'succeeded'
      | 'failed'
      | 'rejected'
      | 'cancelled'
      | 'timeout'
      | 'pending'
      | 'indeterminate';
    operationKey?: string;
  }): void {
    if (input.callId) {
      this.loopDetector.markToolCallCompleted(input.callId);
    }
    this.taskController.recordToolOutcome(input);
  }

  getCurrentSequenceModel(): string | null {
    return this.currentSequenceModel;
  }

  async addDirectoryContext(): Promise<void> {
    if (!this.chat) {
      return;
    }

    this.getChat().addHistory({
      role: 'user',
      parts: [{ text: await getDirectoryContextString(this.config) }],
    });
  }

  updateSystemInstruction(): void {
    if (!this.isInitialized()) {
      return;
    }
    const chat = this.getChat();
    if (typeof chat.setSystemInstruction !== 'function') {
      return;
    }

    const systemMemory = this.config.getSystemInstructionMemory();
    const taskStateSummary = this.taskController.formatContextSummary();
    const systemInstruction = taskStateSummary
      ? getCoreSystemPrompt(this.config, systemMemory, undefined, undefined, {
          taskStateSummary,
        })
      : getCoreSystemPrompt(this.config, systemMemory);
    chat.setSystemInstruction(systemInstruction);
  }

  async startChat(
    extraHistory?: ReadonlyArray<Content | HistoryTurn>,
    resumedSessionData?: ResumedSessionData,
    options?: { preserveCanonicalHistory?: boolean },
  ): Promise<M31aChat> {
    this.hasFailedCompressionAttempt = false;
    this.lastUsedModelId = undefined;

    const toolRegistry = this.context.toolRegistry;
    const toolDeclarations = toolRegistry.getFunctionDeclarations();
    const tools: Tool[] = [{ functionDeclarations: toolDeclarations }];

    const history = await getInitialChatHistory(this.config, extraHistory);

    // Restore active task execution state if present in compressed/resumed history.
    if (extraHistory && extraHistory.length > 0) {
      const currentApprovalMode =
        this.config.getApprovalMode?.() ?? ApprovalMode.DEFAULT;
      for (let i = extraHistory.length - 1; i >= 0; i--) {
        const entry = extraHistory[i];
        const content = 'content' in entry ? entry.content : entry;
        const text = (content?.parts ?? [])
          .map((p) => p.text ?? '')
          .filter(Boolean)
          .join('\n');
        if (
          text &&
          this.taskController.restoreFromText(text, currentApprovalMode)
        ) {
          break;
        }
      }
    }

    try {
      const systemMemory = this.config.getSystemInstructionMemory();
      const taskStateSummary = this.taskController.formatContextSummary();
      const systemInstruction = taskStateSummary
        ? getCoreSystemPrompt(this.config, systemMemory, undefined, undefined, {
            taskStateSummary,
          })
        : getCoreSystemPrompt(this.config, systemMemory);
      const chat = new M31aChat(
        this.config,
        systemInstruction,
        tools,
        [...history],
        resumedSessionData,
        async (modelId: string) => {
          const toolRegistry = this.context.toolRegistry;
          const capability =
            typeof toolRegistry.getToolCallingCapabilityForModel === 'function'
              ? toolRegistry.getToolCallingCapabilityForModel(modelId)
              : 'unknown';
          this.lastUsedModelId = `${modelId}::${capability}`;
          const toolDeclarations =
            toolRegistry.getFunctionDeclarations(modelId);
          return [{ functionDeclarations: toolDeclarations }];
        },
      );
      await chat.initialize(resumedSessionData, 'main', options);
      this.contextManager = await initializeContextManager(
        this.config,
        chat,
        this.lastPromptId,
      );
      return chat;
    } catch (error) {
      await reportError(
        error,
        'Error initializing M31A chat session.',
        [...history],
        'startChat',
      );
      throw new Error(`Failed to initialize chat: ${getErrorMessage(error)}`);
    }
  }

  private _getActiveModelForCurrentTurn(): string {
    if (this.currentSequenceModel) {
      return this.currentSequenceModel;
    }

    // Availability logic: The configured model is the source of truth,
    // including any permanent fallbacks (config.setModel) or manual overrides.
    return resolveModel(this.config.getActiveModel(), this.config);
  }

  private async *processTurn(
    request: PartListUnion,
    signal: AbortSignal,
    prompt_id: string,
    boundedTurns: number,
    displayContent?: PartListUnion,
  ): AsyncGenerator<ServerM31aStreamEvent, Turn> {
    // Re-initialize turn (it was empty before if in loop, or new instance)
    let turn = new Turn(this.getChat(), prompt_id);

    this.sessionTurnCount++;
    if (
      this.config.getMaxSessionTurns() > 0 &&
      this.sessionTurnCount > this.config.getMaxSessionTurns()
    ) {
      yield { type: M31aEventType.MaxSessionTurns };
      return turn;
    }

    if (!boundedTurns) {
      return turn;
    }

    // Check for context window overflow
    const modelForLimitCheck = this._getActiveModelForCurrentTurn();

    let currentBaseUnits = 0;
    let apiHistoryOverride: Content[] | undefined = undefined;

    // Phase timings for the pre-generation path, reported via debug log once
    // per turn (durations only — no prompt content). Compression time is
    // split out of contextPrepMs and additionally reported, with its
    // summary/verification breakdown, on its telemetry event. A second
    // [Perf] line after streaming reports time-to-first-token (first
    // content/thought/tool-call event), total generation time, and retries.
    const turnPhaseStartMs = Date.now();
    // Tool-execution span (#167): if the previous turn yielded a tool-call
    // request, report the wall-clock gap until this follow-up turn as the
    // caller-side execution+confirmation time. Durations only.
    if (this.lastToolCallRequestAtMs !== undefined) {
      debugLogger.debug(
        `[Perf] processTurn tool gap (ms): toolGap=${Date.now() - this.lastToolCallRequestAtMs} promptId=${prompt_id}`,
      );
      this.lastToolCallRequestAtMs = undefined;
    }
    let phaseStartMs = turnPhaseStartMs;
    let contextPrepMs = 0;
    let compressionMs = 0;
    let maskingMs = 0;
    let tokenCountMs = 0;
    let routingMs = 0;

    if (this.config.getContextManagementConfig().enabled) {
      if (this.contextManager) {
        const rawPendingRequest = createUserContent(request);
        const pendingRequest = {
          id: randomUUID(),
          content: rawPendingRequest,
        };
        const {
          history: newHistory,
          apiHistory,
          pendingApiHistory,
          baseUnits,
        } = await this.contextManager.renderHistory(
          pendingRequest,
          undefined,
          signal,
        );

        currentBaseUnits = baseUnits;

        // Use the PROCESSED pending content if available (e.g. if cleaned or distilled)
        const finalPendingContent =
          pendingApiHistory.length > 0
            ? pendingApiHistory[0]
            : rawPendingRequest;

        // Late-bind the prompt: Append all hardened pending turns (including any
        // trailing sentinel user turn) to the managed history for the API call.
        apiHistoryOverride =
          pendingApiHistory.length > 0
            ? [...apiHistory, ...pendingApiHistory]
            : [...apiHistory, finalPendingContent];

        this.getChat().setHistory(newHistory, {
          preserveCanonicalHistory: true,
        });

        // Use the original request for display/recording,
        // but the processed one for the API and durable history.
        displayContent = rawPendingRequest.parts || [];
        request = finalPendingContent.parts || [];
      } else {
        const currentHistory = this.getHistory();
        const newHistory = await this.agentHistoryProvider.manageHistory(
          currentHistory,
          signal,
        );
        if (newHistory !== currentHistory) {
          this.getChat().setHistory(newHistory, {
            preserveCanonicalHistory: true,
          });
        }
      }
    } else {
      await this.scheduleProactiveCompaction(prompt_id);
      const compressionStartMs = Date.now();
      const compressed = await this.tryCompressChat(prompt_id, false, signal);
      compressionMs = Date.now() - compressionStartMs;

      if (compressed.compressionStatus === CompressionStatus.COMPRESSED) {
        yield { type: M31aEventType.ChatCompressed, value: compressed };
      }
    }
    contextPrepMs = Date.now() - phaseStartMs;
    phaseStartMs = Date.now();

    const contextOverride = this.config.getContextWindowOverride?.();
    const remainingTokenCount =
      (contextOverride !== undefined
        ? tokenLimit(modelForLimitCheck, contextOverride)
        : tokenLimit(modelForLimitCheck)) -
      this.getChat().getLastPromptTokenCount();

    await this.tryMaskToolOutputs(this.getHistory());
    maskingMs = Date.now() - phaseStartMs;
    phaseStartMs = Date.now();

    // Estimate tokens locally. Images/PDFs use fixed local estimates; the
    // provider's countTokens() is only consulted for media without a safe
    // local estimate (see calculateRequestTokenCount).
    const estimatedRequestTokenCount = await calculateRequestTokenCount(
      request,
      this.getContentGeneratorOrFail(),
      modelForLimitCheck,
    );
    tokenCountMs = Date.now() - phaseStartMs;
    phaseStartMs = Date.now();

    if (estimatedRequestTokenCount > remainingTokenCount) {
      debugLogger.debug(
        `[Perf] processTurn pre-generation phases (ms): contextPrep=${contextPrepMs} compression=${compressionMs} masking=${maskingMs} tokenCount=${tokenCountMs} routing=0 thinkingBudgetOverride=-1 total=${Date.now() - turnPhaseStartMs} outcome=context-overflow promptId=${prompt_id}`,
      );
      yield {
        type: M31aEventType.ContextWindowWillOverflow,
        value: { estimatedRequestTokenCount, remainingTokenCount },
      };
      return turn;
    }

    // Ingest observable tool outcomes from incoming functionResponse parts
    // before evaluating semantic progress or loop detection.
    this.ingestToolResponsesFromRequest(request, prompt_id);

    // Re-initialize turn with fresh history
    turn = new Turn(this.getChat(), prompt_id);

    const loopResult = await this.loopDetector.turnStarted(signal);
    if (loopResult.count > 1) {
      yield { type: M31aEventType.LoopDetected };
      return turn;
    } else if (loopResult.count === 1) {
      if (boundedTurns <= 1) {
        yield { type: M31aEventType.MaxSessionTurns };
        return turn;
      }
      return yield* this._recoverFromLoop(
        loopResult,
        signal,
        prompt_id,
        boundedTurns,
        displayContent,
      );
    }

    // Evaluate semantic progress watchdog (bounded research, stagnation,
    // repeated write failures). Never fires while tool execution is active.
    const watchdogAction = this.taskController.evaluateProgress(prompt_id);
    if (watchdogAction.kind === 'block') {
      const activeTask = this.taskController.getTask(prompt_id);
      logLoopDetected(
        this.config,
        new LoopDetectedEvent(
          LoopType.SEMANTIC_STALL,
          prompt_id,
          activeTask?.watchdogInterventions ?? 1,
          undefined,
          watchdogAction.reason,
        ),
      );
      yield {
        type: M31aEventType.AgentExecutionStopped,
        value: { reason: watchdogAction.message },
      };
      return turn;
    } else if (watchdogAction.kind === 'nudge') {
      const activeTask = this.taskController.getTask(prompt_id);
      logLoopDetected(
        this.config,
        new LoopDetectedEvent(
          LoopType.SEMANTIC_STALL,
          prompt_id,
          activeTask?.watchdogInterventions ?? 1,
          undefined,
          watchdogAction.reason,
        ),
      );
      // Append corrective guidance without breaking functionCall/functionResponse pairing.
      if (Array.isArray(request)) {
        request = [...request, { text: watchdogAction.message }];
      } else if (typeof request === 'string') {
        request = [{ text: request }, { text: watchdogAction.message }];
      } else {
        request = [request, { text: watchdogAction.message }];
      }
      this.updateSystemInstruction();
    }

    const routingContext: RoutingContext = {
      history: this.getChat().getHistory(/*curated=*/ true),
      request,
      signal,
      requestedModel: this.config.getModel(),
    };

    let modelToUse: string;

    // Determine Model (Stickiness vs. Routing)
    if (this.currentSequenceModel) {
      modelToUse = this.currentSequenceModel;
    } else {
      const router = this.config.getModelRouterService();
      const routingStartMs = Date.now();
      const decision = await router.route(routingContext);
      routingMs = Date.now() - routingStartMs;
      modelToUse = decision.model;
      // Task-sensitive thinking budget (#167): a classifier 'flash'
      // verdict means a simple task, so cap reasoning at a quarter of
      // the chat-base default for this sequence. 'pro' verdicts and
      // non-classifier decisions keep the alias-configured budget.
      this.currentSequenceThinkingBudget =
        decision.metadata?.modelChoice === 'flash'
          ? FLASH_CLASSIFIED_THINKING_BUDGET
          : undefined;
    }

    // availability logic
    const modelConfigKey: ModelConfigKey = {
      model: modelToUse,
      isChatModel: true,
    };
    if (this.currentSequenceThinkingBudget !== undefined) {
      modelConfigKey.thinkingBudgetOverride =
        this.currentSequenceThinkingBudget;
    }
    const { model: finalModel } = applyModelSelection(
      this.config,
      modelConfigKey,
      { consumeAttempt: false },
    );
    modelToUse = finalModel;
    modelConfigKey.model = finalModel;

    if (!signal.aborted && !this.currentSequenceModel) {
      yield { type: M31aEventType.ModelInfo, value: modelToUse };
    }
    this.currentSequenceModel = modelToUse;

    debugLogger.debug(
      `[Perf] processTurn pre-generation phases (ms): contextPrep=${contextPrepMs} compression=${compressionMs} masking=${maskingMs} tokenCount=${tokenCountMs} routing=${routingMs} thinkingBudgetOverride=${this.currentSequenceThinkingBudget ?? -1} total=${Date.now() - turnPhaseStartMs} promptId=${prompt_id}`,
    );

    // Update tools with the final modelId to ensure model-dependent descriptions are used.
    await this.setTools(modelToUse);

    const resultStream = turn.run(modelConfigKey, request, signal, {
      displayContent,
      role: LlmRole.MAIN,
      apiHistoryOverride,
    });
    // Generation span, measured from just before the provider stream is
    // consumed. ttftMs stays undefined (-1 in the log) when the stream ends
    // without any content/thought/tool-call event (e.g. error or cancel).
    const generationStartMs = Date.now();
    let firstTokenMs: number | undefined = undefined;
    let retryCount = 0;
    let isError = false;

    let loopDetectedAbort = false;
    let loopRecoverResult: { detail?: string } | undefined;
    for await (const event of resultStream) {
      if (event.type === M31aEventType.Retry) {
        retryCount++;
      }
      if (event.type === M31aEventType.ToolCallRequest) {
        this.lastToolCallRequestAtMs = Date.now();
        this.loopDetector.markToolCallActive(event.value.callId);
        // Resolve trusted registry metadata (kind/annotations/discovered
        // identity) so capability classification and operation-outcome
        // tracking cover MCP/discovered/external tools, not only shell.
        let toolMeta:
          | {
              toolKind?: import('../tools/tools.js').Kind;
              toolAnnotations?: {
                readOnlyHint?: boolean;
                trustedReadOnly?: boolean;
              } | null;
              isMcpTool?: boolean;
              isDiscoveredTool?: boolean;
              trustedReadOnly?: boolean;
            }
          | undefined;
        try {
          const tool = this.context.toolRegistry?.getTool?.(event.value.name);
          if (tool) {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
            const toolAny = tool as unknown as {
              isDiscoveredTool?: boolean;
              serverName?: string;
            };
            toolMeta = {
              toolKind: tool.kind,
              toolAnnotations: tool.toolAnnotations as
                | { readOnlyHint?: boolean; trustedReadOnly?: boolean }
                | undefined,
              isMcpTool:
                toolAny.serverName !== undefined ||
                tool.constructor.name.replace(/^_+/, '') ===
                  'DiscoveredMCPTool',
              isDiscoveredTool: tool.isDiscoveredTool,
              trustedReadOnly:
                tool.toolAnnotations?.['trustedReadOnly'] === true,
            };
          }
        } catch {
          toolMeta = undefined;
        }
        this.taskController.recordToolStart(
          event.value.callId,
          event.value.name,
          event.value.args,
          toolMeta,
        );
      }
      if (
        firstTokenMs === undefined &&
        (event.type === M31aEventType.Content ||
          event.type === M31aEventType.Thought ||
          event.type === M31aEventType.ToolCallRequest)
      ) {
        firstTokenMs = Date.now() - generationStartMs;
      }
      const loopResult = this.loopDetector.addAndCheck(event);
      if (loopResult.count > 1) {
        yield { type: M31aEventType.LoopDetected };
        loopDetectedAbort = true;
        break;
      } else if (loopResult.count === 1) {
        if (boundedTurns <= 1) {
          yield { type: M31aEventType.MaxSessionTurns };
          loopDetectedAbort = true;
          break;
        }
        loopRecoverResult = loopResult;
        break;
      }
      yield event;

      if (event.type === M31aEventType.Finished && this.contextManager) {
        const usageMetadata = event.value.usageMetadata;
        if (usageMetadata && usageMetadata.promptTokenCount !== undefined) {
          this.contextManager.getEnvironment().eventBus.emitTokenGroundTruth({
            actualTokens: usageMetadata.promptTokenCount,
            promptBaseUnits: currentBaseUnits,
          });
        }
      }
      this.updateTelemetryTokenCount();
      if (event.type === M31aEventType.Error) {
        isError = true;
      }
    }

    debugLogger.debug(
      `[Perf] processTurn generation (ms): ttft=${firstTokenMs ?? -1} generation=${Date.now() - generationStartMs} retries=${retryCount} promptId=${prompt_id}`,
    );

    if (loopDetectedAbort) {
      return turn;
    }

    if (loopRecoverResult) {
      return yield* this._recoverFromLoop(
        loopRecoverResult,
        signal,
        prompt_id,
        boundedTurns,
        displayContent,
      );
    }
    if (isError) {
      return turn;
    }

    // Update cumulative response in hook state
    // We do this immediately after the stream finishes for THIS turn.
    const hooksEnabled = this.config.getEnableHooks();
    if (hooksEnabled) {
      const responseText = turn.getResponseText() || '';
      const hookState = this.hookStateMap.get(prompt_id);
      if (hookState && responseText) {
        // Append with newline if not empty
        hookState.cumulativeResponse = hookState.cumulativeResponse
          ? `${hookState.cumulativeResponse}\n${responseText}`
          : responseText;
      }
    }

    if (!turn.pendingToolCalls.length && signal && !signal.aborted) {
      if (this.config.getUseCompletionTool?.()) {
        // Explicit completion contract: instead of spending another LLM call
        // asking whether the model is done, nudge it to call submit_and_exit.
        turn = yield* this.sendMessageStream(
          [{ text: COMPLETION_POLICY_REMINDER }],
          signal,
          prompt_id,
          boundedTurns - 1,
          displayContent,
        );
        return turn;
      }
      if (
        !this.config.getQuotaErrorOccurred() &&
        !this.config.getSkipNextSpeakerCheck()
      ) {
        const activeTask = this.taskController.getTask(prompt_id);
        if (
          activeTask &&
          (activeTask.phase === 'blocked' || activeTask.phase === 'completed')
        ) {
          return turn;
        }
        const nextSpeakerCheck = await checkNextSpeaker(
          this.getChat(),
          this.config.getBaseLlmClient(),
          signal,
          prompt_id,
        );
        logNextSpeakerCheck(
          this.config,
          new NextSpeakerCheckEvent(
            prompt_id,
            turn.finishReason?.toString() || '',
            nextSpeakerCheck?.next_speaker || '',
          ),
        );
        if (nextSpeakerCheck?.next_speaker === 'model') {
          this.taskController.recordContinuationWithoutProgress(prompt_id);
          const nextRequest = [{ text: 'Please continue.' }];
          turn = yield* this.sendMessageStream(
            nextRequest,
            signal,
            prompt_id,
            boundedTurns - 1,
            displayContent,
          );
          return turn;
        }
      }
      // Final response delivered with no outstanding tool calls: transition
      // the task to 'completed' when lifecycle completion rules are satisfied.
      const completionResult =
        this.taskController.completeTaskIfReady(prompt_id);
      if (completionResult.ok) {
        this.updateSystemInstruction();
      }
    }
    return turn;
  }

  async *sendMessageStream(
    request: PartListUnion,
    signal: AbortSignal,
    prompt_id: string,
    turns: number = MAX_TURNS,
    displayContent?: PartListUnion,
    stopHookActive: boolean = false,
    options?: { authoritativeUserRequest?: string },
  ): AsyncGenerator<ServerM31aStreamEvent, Turn> {
    this.config.resetTurn();

    const hooksEnabled = this.config.getEnableHooks();
    const messageBus = this.context.messageBus;

    const isNewPrompt = this.lastPromptId !== prompt_id;
    if (isNewPrompt) {
      const pendingExplicit = this.pendingAuthoritativeRequests.get(prompt_id);
      this.pendingAuthoritativeRequests.delete(prompt_id);
      const explicitUserText =
        options?.authoritativeUserRequest?.trim() || pendingExplicit;
      const authoritativeIntent =
        explicitUserText || extractUserIntentText(request);
      const fallbackText = partListUnionToString(request);
      const effectiveObjective = authoritativeIntent ?? fallbackText;
      this.loopDetector.reset(prompt_id, effectiveObjective);
      this.hookStateMap.delete(this.lastPromptId);
      this.lastPromptId = prompt_id;
      this.clearCurrentSequenceModel();

      if (
        effectiveObjective.trim() &&
        !this.isFunctionResponseOnlyRequest(request)
      ) {
        this.taskController.startTask({
          promptId: prompt_id,
          objective: effectiveObjective,
          approvalMode: this.config.getApprovalMode?.() ?? ApprovalMode.DEFAULT,
        });
        this.updateSystemInstruction();
      }
    }

    if (hooksEnabled && messageBus) {
      const hookResult = await this.fireBeforeAgentHookSafe(request, prompt_id);
      if (hookResult) {
        if (
          'type' in hookResult &&
          hookResult.type === M31aEventType.AgentExecutionStopped
        ) {
          // Add user message to history before returning so it's kept in the transcript
          this.getChat().addHistory(createUserContent(request));
          yield hookResult;
          return new Turn(this.getChat(), prompt_id);
        } else if (
          'type' in hookResult &&
          hookResult.type === M31aEventType.AgentExecutionBlocked
        ) {
          yield hookResult;
          return new Turn(this.getChat(), prompt_id);
        } else if ('additionalContext' in hookResult) {
          const additionalContext = hookResult.additionalContext;
          if (additionalContext) {
            const requestArray = Array.isArray(request) ? request : [request];
            request = [
              ...requestArray,
              tagPartSource(
                { text: `<hook_context>${additionalContext}</hook_context>` },
                'hook',
              ),
            ];
          }
        }
      }
    }

    // Record which skills the main agent was actually offered for this turn.
    // The conversational path sends the chat's system instruction directly,
    // so availability is derived from that prompt, once per new prompt_id;
    // continuations and model retries reuse the same prompt_id.
    if (isNewPrompt) {
      try {
        const recordingService = this.getChatRecordingService();
        const advertisedSkillNames = extractAdvertisedSkillNames(
          this.getChat().getSystemInstruction(),
        );
        for (const skillName of advertisedSkillNames) {
          recordingService?.recordSkillActivity({
            skillName,
            source: 'agent-activation',
            status: 'available',
            promptId: prompt_id,
            agentId: 'main',
          });
        }
      } catch {
        // Skill activity recording must never change turn execution.
      }
    }

    const boundedTurns = Math.min(turns, MAX_TURNS);
    let turn = new Turn(this.getChat(), prompt_id);
    let continuationHandled = false;

    try {
      turn = yield* this.processTurn(
        request,
        signal,
        prompt_id,
        boundedTurns,
        displayContent,
      );

      // Fire AfterAgent hook if we have a turn and no pending tools
      if (hooksEnabled && messageBus) {
        const hookOutput = await this.fireAfterAgentHookSafe(
          request,
          prompt_id,
          turn,
          stopHookActive,
        );

        // Cast to AfterAgentHookOutput for access to shouldClearContext()
        const afterAgentOutput = hookOutput as AfterAgentHookOutput | undefined;

        if (afterAgentOutput?.shouldStopExecution()) {
          const contextCleared = afterAgentOutput.shouldClearContext();
          yield {
            type: M31aEventType.AgentExecutionStopped,
            value: {
              reason: afterAgentOutput.getEffectiveReason(),
              systemMessage: afterAgentOutput.systemMessage,
              contextCleared,
            },
          };
          // Clear context if requested (honor both stop + clear)
          if (contextCleared) {
            await this.resetChat();
          }
          return turn;
        }

        if (afterAgentOutput?.isBlockingDecision()) {
          const continueReason = afterAgentOutput.getEffectiveReason();
          const contextCleared = afterAgentOutput.shouldClearContext();
          yield {
            type: M31aEventType.AgentExecutionBlocked,
            value: {
              reason: continueReason,
              systemMessage: afterAgentOutput.systemMessage,
              contextCleared,
            },
          };
          // Clear context if requested
          if (contextCleared) {
            await this.resetChat();
          }
          const continueRequest = [{ text: continueReason }];
          // Reset hook state so the continuation fires BeforeAgent fresh
          // and fireAfterAgentHookSafe sees activeCalls=1, not 2.
          const contHookState = this.hookStateMap.get(prompt_id);
          if (contHookState) {
            contHookState.hasFiredBeforeAgent = false;
            contHookState.activeCalls--;
          }
          continuationHandled = true;
          turn = yield* this.sendMessageStream(
            continueRequest,
            signal,
            prompt_id,
            boundedTurns - 1,
            displayContent,
            true, // stopHookActive: signal retry to AfterAgent hooks
          );
        }
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        debugLogger.warn(
          `Stream aborted before completion (${error instanceof Error ? error.name : typeof error}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        this.clearCurrentSequenceModel();
        this.config.resetTurn();
        yield { type: M31aEventType.UserCancelled };
        return turn;
      }
      throw error;
    } finally {
      if (!continuationHandled) {
        if (signal?.aborted) {
          this.clearCurrentSequenceModel();
          this.config.resetTurn();
        }
        const hookState = this.hookStateMap.get(prompt_id);
        if (hookState) {
          hookState.activeCalls--;
          const isPendingTools =
            turn?.pendingToolCalls && turn.pendingToolCalls.length > 0;
          const isAborted = signal?.aborted;

          if (hookState.activeCalls <= 0) {
            if (!isPendingTools || isAborted) {
              this.hookStateMap.delete(prompt_id);
            }
          }
        }
      }
    }

    return turn;
  }

  async generateContent(
    modelConfigKey: ModelConfigKey,
    contents: Content[],
    abortSignal: AbortSignal,
    role: LlmRole,
  ): Promise<GenerateContentResponse> {
    const requestPromptId = promptIdContext.getStore() ?? this.lastPromptId;
    const requestRole = role;
    const desiredModelConfig =
      this.config.modelConfigService.getResolvedConfig(modelConfigKey);
    let {
      model: currentAttemptModel,
      generateContentConfig: currentAttemptGenerateContentConfig,
    } = desiredModelConfig;

    try {
      const userMemory = this.config.getSystemInstructionMemory();
      const taskStateSummary = this.taskController.formatContextSummary();
      const systemInstruction = getCoreSystemPrompt(
        this.config,
        userMemory,
        undefined,
        undefined,
        {
          taskText: extractLatestUserText(contents),
          ...(taskStateSummary ? { taskStateSummary } : {}),
        },
      );
      const {
        model,
        config: newConfig,
        maxAttempts: availabilityMaxAttempts,
      } = applyModelSelection(this.config, modelConfigKey);
      currentAttemptModel = model;
      if (newConfig) {
        currentAttemptGenerateContentConfig = newConfig;
      }
      let currentAvailabilityMaxAttempts = availabilityMaxAttempts;

      // Define callback to refresh context based on currentAttemptModel which might be updated by fallback handler
      const getAvailabilityContext: () => RetryAvailabilityContext | undefined =
        createAvailabilityContextProvider(
          this.config,
          () => currentAttemptModel,
        );

      let initialActiveModel = this.config.getActiveModel();
      let isFirstAttempt = true;

      const apiCall = () => {
        const firstAttempt = isFirstAttempt;
        isFirstAttempt = false;
        // AvailabilityService
        const active = this.config.getActiveModel();
        if (active !== initialActiveModel) {
          initialActiveModel = active;
          // Re-resolve config if model changed
          const { model: resolvedModel, generateContentConfig } =
            this.config.modelConfigService.getResolvedConfig({
              ...modelConfigKey,
              model: active,
            });
          currentAttemptModel = resolvedModel;
          currentAttemptGenerateContentConfig = generateContentConfig;
          currentAvailabilityMaxAttempts = undefined;
        } else if (
          !firstAttempt &&
          (this.config
            .getModelAvailabilityService?.()
            ?.snapshot(currentAttemptModel)?.available ?? true) === false
        ) {
          const {
            model: reselectedModel,
            config: reselectedConfig,
            maxAttempts: reselectedMaxAttempts,
          } = applyModelSelection(this.config, modelConfigKey);
          currentAttemptModel = reselectedModel;
          if (reselectedConfig) {
            currentAttemptGenerateContentConfig = reselectedConfig;
          }
          currentAvailabilityMaxAttempts = reselectedMaxAttempts;
          initialActiveModel = this.config.getActiveModel();
        }

        const requestConfig: GenerateContentConfig = {
          ...currentAttemptGenerateContentConfig,
          abortSignal,
          systemInstruction,
        };

        return this.getContentGeneratorOrFail().generateContent(
          {
            model: currentAttemptModel,
            config: requestConfig,
            contents,
          },
          requestPromptId,
          requestRole,
        );
      };
      const onPersistent429Callback = async (
        authType?: string,
        error?: unknown,
      ) =>
        // Pass the captured model to the centralized handler.
        handleFallback(this.config, currentAttemptModel, authType, error);

      const result = await retryWithBackoff(apiCall, {
        ...getConfigRetryContext(this.config),
        onPersistent429: onPersistent429Callback,
        authType: this.config.getContentGeneratorConfig()?.authType,
        maxAttempts: availabilityMaxAttempts,
        retryFetchErrors: this.config.getRetryFetchErrors(),
        signal: abortSignal,
        getAvailabilityContext,
        onRetry: (attempt, error, delayMs) => {
          const actualMaxAttempts =
            getAvailabilityContext()?.policy.maxAttempts ??
            currentAvailabilityMaxAttempts ??
            this.config.getMaxAttempts();
          coreEvents.emitRetryAttempt({
            attempt,
            maxAttempts: actualMaxAttempts,
            delayMs,
            error: error instanceof Error ? error.message : String(error),
            model: getDisplayString(currentAttemptModel),
            status: getErrorStatus(error),
            sessionId: this.config.getSessionId?.(),
            role: requestRole,
            promptId: requestPromptId,
          });
        },
      });

      return result;
    } catch (error: unknown) {
      if (abortSignal.aborted) {
        throw error;
      }

      await reportError(
        error,
        `Error generating content via API with model ${currentAttemptModel}.`,
        {
          requestContents: contents,
          requestConfig: currentAttemptGenerateContentConfig,
        },
        'generateContent-api',
      );
      throw new Error(
        `Failed to generate content with model ${currentAttemptModel}: ${getErrorMessage(error)}`,
      );
    }
  }

  private getProactiveCompactionKey(): string {
    return `main:${this.config.getSessionId()}`;
  }

  /**
   * Starts background compaction preparation when the active conversation is
   * inside the pre-compaction lead window. Never blocks the current turn or
   * mutates live history.
   */
  private async scheduleProactiveCompaction(promptId: string): Promise<void> {
    try {
      if (!this.chat || this.hasFailedCompressionAttempt) {
        return;
      }
      const chat = this.chat;
      const model = this._getActiveModelForCurrentTurn();
      const threshold =
        (await this.config.getCompressionThreshold()) ??
        DEFAULT_COMPRESSION_TOKEN_THRESHOLD;
      const contextOverride = this.config.getContextWindowOverride?.();
      const modelLimit =
        contextOverride !== undefined
          ? tokenLimit(model, contextOverride)
          : tokenLimit(model);
      const currentHistory = chat.getHistory(true) ?? [];
      const lastPromptTokenCount = chat.getLastPromptTokenCount();
      const tokenCount =
        lastPromptTokenCount > 0
          ? lastPromptTokenCount
          : estimateTokenCountSync(
              currentHistory.flatMap((c) => c.parts || []),
            );
      this.compactionLifecycle.schedule({
        key: this.getProactiveCompactionKey(),
        sessionId: this.config.getSessionId(),
        chat,
        config: this.config,
        model,
        promptId,
        tokenCount,
        modelLimit,
        compressionThreshold: threshold,
      });
    } catch (error) {
      debugLogger.debug('Proactive compaction scheduling failed:', error);
    }
  }

  async tryCompressChat(
    prompt_id: string,
    force: boolean = false,
    abortSignal?: AbortSignal,
  ): Promise<ChatCompressionInfo> {
    // If the model is 'auto', we will use a placeholder model to check.
    // Compression occurs before we choose a model, so calling `count_tokens`
    // before the model is chosen would result in an error.
    const model = this._getActiveModelForCurrentTurn();
    const sessionId = this.config.getSessionId();
    const compactionKey = this.getProactiveCompactionKey();
    const taskStateBlock = this.taskController.serializeStateBlock();
    const prepared = force
      ? undefined
      : this.compactionLifecycle.takePrepared({
          key: compactionKey,
          sessionId,
          model,
          chat: this.getChat(),
        });

    const { newHistory, info } = prepared
      ? await this.compressionService.compress(
          this.getChat(),
          prompt_id,
          force,
          model,
          this.config,
          this.hasFailedCompressionAttempt,
          abortSignal,
          prepared,
        )
      : await this.compressionService.compress(
          this.getChat(),
          prompt_id,
          force,
          model,
          this.config,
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
      this.hasFailedCompressionAttempt =
        this.hasFailedCompressionAttempt || !force;
    } else if (info.compressionStatus === CompressionStatus.COMPRESSED) {
      if (newHistory) {
        // Deterministically preserve active task execution state across compression.
        const historyWithTaskState = this.attachTaskStateToCompressedHistory(
          newHistory,
          taskStateBlock,
        );
        // capture current session data before resetting using non-blocking async I/O
        const currentRecordingService =
          this.getChat().getChatRecordingService();
        const conversation = await (currentRecordingService.getConversationAsync
          ? currentRecordingService.getConversationAsync()
          : currentRecordingService.getConversation());
        const filePath = currentRecordingService.getConversationFilePath();

        let resumedData: ResumedSessionData | undefined;

        if (conversation && filePath) {
          resumedData = { conversation, filePath };
        }

        this.chat = await this.startChat(historyWithTaskState, resumedData, {
          preserveCanonicalHistory: true,
        });
        this.updateTelemetryTokenCount();
      }
    } else if (info.compressionStatus === CompressionStatus.CONTENT_TRUNCATED) {
      if (newHistory) {
        // We truncated content to save space, but summarization is still "failed".
        // We update the chat context directly without resetting the failure flag.
        this.getChat().setHistory(newHistory, {
          preserveCanonicalHistory: true,
        });
        this.updateTelemetryTokenCount();
        // We don't reset the chat session fully like in COMPRESSED because
        // this is a lighter-weight intervention.
      }
    }

    return info;
  }

  /**
   * Masks bulky tool outputs to save context window space.
   */
  private async tryMaskToolOutputs(history: readonly Content[]): Promise<void> {
    const chat = this.getChat();
    // Hot path: use mask() rather than maskAndMeasure() — the caller never
    // reads historyByteSize, so skip computing total history bytes on every
    // turn. Per-part measurements themselves are cached in
    // measureFunctionResponsePart, but the byte accounting was pure overhead here.
    const result = await this.toolOutputMaskingService.mask(
      history,
      this.config,
    );
    const updatedHistory: readonly Content[] =
      result.maskedCount > 0 ? result.newHistory : history;
    if (updatedHistory !== history) {
      const existingTurns = chat.getHistoryTurns?.(false);
      if (existingTurns) {
        const turns = updatedHistory.map((c, idx) => ({
          id: existingTurns[idx]?.id ?? randomUUID(),
          content: c,
        }));
        chat.setHistory(turns, { preserveCanonicalHistory: true });
      } else {
        chat.setHistory([...updatedHistory], {
          preserveCanonicalHistory: true,
        });
      }
    }
  }

  /**
   * Handles loop recovery by providing feedback to the model and initiating a new turn.
   */
  private _recoverFromLoop(
    loopResult: { detail?: string },
    signal: AbortSignal,
    prompt_id: string,
    boundedTurns: number,
    displayContent?: PartListUnion,
  ): AsyncGenerator<ServerM31aStreamEvent, Turn> {
    // Clear the detection flag so the recursive turn can proceed, but the count remains 1.
    this.loopDetector.clearDetection();

    const feedbackText = `System: Potential loop detected. Details: ${loopResult.detail || 'Repetitive patterns identified'}. Please take a step back and confirm you're making forward progress. If not, take a step back, analyze your previous actions and rethink how you're approaching the problem. Avoid repeating the same tool calls or responses without new results.`;

    if (this.config.getDebugMode()) {
      debugLogger.warn(
        'Iterative Loop Recovery: Injecting feedback message to model.',
      );
    }

    const feedback = [{ text: feedbackText }];

    // Recursive call with feedback
    return this.sendMessageStream(
      feedback,
      signal,
      prompt_id,
      boundedTurns - 1,
      displayContent,
    );
  }

  private isFunctionResponseOnlyRequest(request: PartListUnion): boolean {
    if (!Array.isArray(request) || request.length === 0) return false;
    return request.every(
      (part) =>
        typeof part === 'object' &&
        part !== null &&
        'functionResponse' in part &&
        Boolean(part.functionResponse),
    );
  }

  private ingestToolResponsesFromRequest(
    request: PartListUnion,
    prompt_id: string,
  ): void {
    const parts = Array.isArray(request) ? request : [request];
    let recordedAnyOutcome = false;
    for (const part of parts) {
      if (
        typeof part !== 'object' ||
        part === null ||
        !('functionResponse' in part) ||
        !part.functionResponse
      ) {
        continue;
      }
      const fr = part.functionResponse;
      const callId = typeof fr.id === 'string' ? fr.id : undefined;
      if (callId) {
        this.loopDetector.markToolCallCompleted(callId);
      }
      const pending = callId
        ? this.taskController.consumePendingToolCall(callId)
        : undefined;
      const toolName = pending?.toolName ?? fr.name ?? 'unknown_tool';
      const respObj =
        typeof fr.response === 'object' && fr.response !== null
          ? (fr.response as Record<string, unknown>)
          : undefined;
      const errorVal = respObj?.['error'];
      const errorText =
        typeof errorVal === 'string'
          ? errorVal
          : errorVal !== undefined
            ? JSON.stringify(errorVal)
            : undefined;
      const outputVal = respObj?.['output'];
      let resultText: string | undefined;
      if (typeof outputVal === 'string') {
        resultText = outputVal;
      } else if (Array.isArray(outputVal)) {
        const texts = outputVal
          .map((item) => {
            if (typeof item === 'string') return item;
            if (typeof item === 'object' && item !== null && 'text' in item) {
              const maybeText: unknown = item.text;
              return typeof maybeText === 'string' ? maybeText : '';
            }
            return '';
          })
          .filter(Boolean);
        resultText = texts.length > 0 ? texts.join('\n') : undefined;
      } else if (outputVal !== undefined) {
        resultText = JSON.stringify(outputVal);
      }
      if (!resultText && Array.isArray(fr.parts)) {
        const nestedTexts = fr.parts
          .map((p) => (typeof p?.text === 'string' ? p.text : ''))
          .filter(Boolean);
        if (nestedTexts.length > 0) {
          resultText = nestedTexts.join('\n');
        }
      }
      const verifyMeta = extractVerificationMeta(resultText);
      const exitCode =
        verifyMeta?.exitCode !== undefined && verifyMeta.exitCode !== null
          ? verifyMeta.exitCode
          : extractShellExitCode(respObj, resultText);
      const pendingDirPath = pending?.args?.['dir_path'];
      this.taskController.recordToolOutcome(
        {
          callId,
          toolName,
          args: pending?.args,
          success:
            errorText === undefined &&
            (exitCode === undefined || exitCode === 0),
          exitCode,
          cwd:
            typeof pendingDirPath === 'string'
              ? pendingDirPath
              : this.config.getTargetDir?.(),
          error: errorText,
          resultText,
          verificationCommand: verifyMeta?.command,
          verificationCategories: verifyMeta?.categories,
          verificationScope: verifyMeta?.scope,
          verificationMutationEpoch: verifyMeta?.mutationEpoch,
          verificationFailureCount: verifyMeta?.failureCount,
          verificationFailureFingerprint: verifyMeta?.failureFingerprint,
          capability: pending?.capability,
          toolKind: pending?.toolKind,
          toolAnnotations: pending?.toolAnnotations,
          isMcpTool: pending?.isMcpTool,
          isDiscoveredTool: pending?.isDiscoveredTool,
          trustedReadOnly: pending?.trustedReadOnly,
          operationKey: pending?.operationKey,
          startedAtMs: pending?.startedAtMs,
        },
        prompt_id,
      );
      recordedAnyOutcome = true;
    }
    if (recordedAnyOutcome) {
      this.updateSystemInstruction();
    }
  }

  private attachTaskStateToCompressedHistory(
    history: Content[],
    taskStateBlock: string,
  ): Content[] {
    if (!taskStateBlock || history.length === 0) return history;
    const firstUserIdx = history.findIndex((c) => c.role === 'user');
    if (firstUserIdx === -1) return history;
    return history.map((entry, idx) => {
      if (idx !== firstUserIdx) return entry;
      const parts = [...(entry.parts ?? [])];
      const textIdx = parts.findIndex((p) => typeof p.text === 'string');
      if (textIdx >= 0 && typeof parts[textIdx].text === 'string') {
        parts[textIdx] = {
          ...parts[textIdx],
          text: appendTaskStatePreservation(
            parts[textIdx].text,
            taskStateBlock,
          ),
        };
      } else {
        parts.push({ text: taskStateBlock });
      }
      return { ...entry, parts };
    });
  }
}
