import type {
  Candidate,
  Content,
  CountTokensParameters,
  CountTokensResponse,
  EmbedContentParameters,
  EmbedContentResponse,
  GenerateContentConfig,
  GenerateContentParameters,
  GenerateContentResponseUsageMetadata,
  GenerateContentResponse,
  Part,
} from '@m31a/genai';
import {
  ApiRequestEvent,
  ApiResponseEvent,
  ApiErrorEvent,
  type ServerDetails,
  type ContextBreakdown,
} from '../telemetry/types.js';
import type { LlmRole } from '../telemetry/llmRole.js';
import type { Config } from '../config/config.js';
import {
  logApiError,
  logApiRequest,
  logApiResponse,
} from '../telemetry/loggers.js';
import { AuthType, type ContentGenerator } from './contentGenerator.js';
import {
  NVIDIA_NIM_PROVIDER_ID,
  getProviderMetadata,
} from '../providers/types.js';
import { toContents } from '../utils/contentConversion.js';
import { isStructuredError } from '../utils/quotaErrorDetection.js';
import { runInDevTraceSpan, type SpanMetadata } from '../telemetry/trace.js';
import { isAbortError, getErrorType } from '../utils/errors.js';
import {
  M31aCliOperation,
  GEN_AI_PROMPT_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
} from '../telemetry/constants.js';
import { safeJsonStringify } from '../utils/safeJsonStringify.js';
import { isMcpToolName } from '../tools/mcp-tool.js';
import {
  estimateTokenCountSync,
  DEFAULT_CHARS_PER_TOKEN,
} from '../utils/tokenCalculation.js';

function resolveCharsPerToken(charsPerToken?: number): number {
  return typeof charsPerToken === 'number' &&
    Number.isFinite(charsPerToken) &&
    charsPerToken > 0
    ? charsPerToken
    : DEFAULT_CHARS_PER_TOKEN;
}

interface StructuredError {
  status: number;
}

const funcJsonLengthCache = new WeakMap<object, number>();
const JSON_EMPTY_FUNC_DECLS_WRAPPER_LEN = '{"functionDeclarations":[]}'.length;

function getObjectJsonLengthCached(obj: object): number {
  let len = funcJsonLengthCache.get(obj);
  if (len === undefined) {
    len = JSON.stringify(obj).length;
    funcJsonLengthCache.set(obj, len);
  }
  return len;
}

/**
 * Rough token estimate for non-Part config objects (tool definitions, etc.)
 * where estimateTokenCountSync cannot be used directly.
 */
function estimateConfigTokens(value: unknown, charsPerToken?: number): number {
  const divisor = resolveCharsPerToken(charsPerToken);
  return Math.floor(JSON.stringify(value).length / divisor);
}

function estimateSingleToolTokens(
  tool: unknown,
  charsPerToken?: number,
): {
  toolTokens: number;
  mcpTokens: number;
} {
  const divisor = resolveCharsPerToken(charsPerToken);
  if (
    tool &&
    typeof tool === 'object' &&
    'functionDeclarations' in tool &&
    Array.isArray(tool.functionDeclarations)
  ) {
    const funcs = tool.functionDeclarations;
    // Fast path when tool only contains functionDeclarations (standard wrapper)
    const keys = Object.keys(tool);
    if (keys.length === 1) {
      let totalChars = JSON_EMPTY_FUNC_DECLS_WRAPPER_LEN;
      let mcpTokens = 0;
      for (let i = 0; i < funcs.length; i++) {
        const rawFunc: unknown = funcs[i];
        if (!rawFunc || typeof rawFunc !== 'object') {
          return {
            toolTokens: estimateConfigTokens(tool, divisor),
            mcpTokens: 0,
          };
        }
        const funcLen = getObjectJsonLengthCached(rawFunc);
        totalChars += funcLen + (i > 0 ? 1 : 0);
        if (
          'name' in rawFunc &&
          typeof rawFunc.name === 'string' &&
          rawFunc.name &&
          isMcpToolName(rawFunc.name)
        ) {
          mcpTokens += Math.floor(funcLen / divisor);
        }
      }
      return {
        toolTokens: Math.floor(totalChars / divisor),
        mcpTokens,
      };
    }

    const toolTokens = estimateConfigTokens(tool, divisor);
    let mcpTokens = 0;
    for (const func of funcs) {
      if (
        func &&
        typeof func === 'object' &&
        func.name &&
        isMcpToolName(func.name)
      ) {
        mcpTokens += Math.floor(getObjectJsonLengthCached(func) / divisor);
      }
    }
    return { toolTokens, mcpTokens };
  }

  return { toolTokens: estimateConfigTokens(tool, divisor), mcpTokens: 0 };
}

/**
 * Estimates the context breakdown for telemetry. All returned fields are
 * additive (non-overlapping), so their sum approximates the total context size.
 *
 * - system_instructions: tokens from system instruction config
 * - tool_definitions: tokens from non-MCP tool definitions
 * - history: tokens from conversation history, excluding tool call/response parts
 * - tool_calls: per-tool token counts for non-MCP function call + response parts
 * - mcp_servers: tokens from MCP tool definitions + MCP tool call/response parts
 *
 * MCP tool calls are excluded from tool_calls and counted only in mcp_servers
 * to keep fields non-overlapping and avoid leaking MCP server names in telemetry.
 */
export function estimateContextBreakdown(
  contents: Content[],
  config?: GenerateContentConfig,
  charsPerToken?: number,
): ContextBreakdown {
  const divisor = resolveCharsPerToken(charsPerToken);
  let systemInstructions = 0;
  let toolDefinitions = 0;
  let history = 0;
  let mcpServers = 0;
  const toolCalls: Record<string, number> = {};

  if (config?.systemInstruction) {
    systemInstructions +=
      typeof config.systemInstruction === 'object'
        ? Math.floor(
            getObjectJsonLengthCached(config.systemInstruction) / divisor,
          )
        : estimateConfigTokens(config.systemInstruction, divisor);
  }

  if (config?.tools) {
    for (const tool of config.tools) {
      const { toolTokens, mcpTokens } = estimateSingleToolTokens(tool, divisor);
      mcpServers += mcpTokens;
      toolDefinitions += toolTokens - mcpTokens;
    }
  }

  const singlePart: [Part] = [{}];
  for (const content of contents) {
    const parts = content.parts;
    if (!parts) continue;
    for (let j = 0; j < parts.length; j++) {
      const part = parts[j];
      singlePart[0] = part;
      const tokens = estimateTokenCountSync(singlePart, 0, divisor);
      if (part.functionCall) {
        const name = part.functionCall.name || 'unknown';
        if (isMcpToolName(name)) {
          mcpServers += tokens;
        } else {
          toolCalls[name] = (toolCalls[name] || 0) + tokens;
        }
      } else if (part.functionResponse) {
        const name = part.functionResponse.name || 'unknown';
        if (isMcpToolName(name)) {
          mcpServers += tokens;
        } else {
          toolCalls[name] = (toolCalls[name] || 0) + tokens;
        }
      } else {
        history += tokens;
      }
    }
  }

  return {
    system_instructions: systemInstructions,
    tool_definitions: toolDefinitions,
    history,
    tool_calls: toolCalls,
    mcp_servers: mcpServers,
  };
}

export class LoggingContentGenerator implements ContentGenerator {
  constructor(
    private readonly wrapped: ContentGenerator,
    private readonly config: Config,
  ) {}

  getWrapped(): ContentGenerator {
    return this.wrapped;
  }

  private shouldRecordPromptPayloads(): boolean {
    return (
      Boolean(this.config.getTelemetryLogPromptsEnabled?.()) &&
      Boolean(this.config.getTelemetryTracesEnabled?.())
    );
  }

  private logApiRequest(
    contents: Content[],
    model: string,
    promptId: string,
    role: LlmRole,
    generationConfig?: GenerateContentConfig,
    serverDetails?: ServerDetails,
  ): void {
    const requestText = this.config.getTelemetryLogPromptsEnabled?.()
      ? safeJsonStringify(contents)
      : undefined;
    logApiRequest(
      this.config,
      new ApiRequestEvent(
        model,
        {
          prompt_id: promptId,
          contents: this.shouldRecordPromptPayloads() ? contents : [],
          generate_content_config: generationConfig,
          server: serverDetails,
        },
        requestText,
        role,
      ),
    );
  }

  private _getEndpointUrl(
    _req: GenerateContentParameters,
    _method: 'generateContent' | 'generateContentStream',
  ): ServerDetails {
    const genConfig = this.config.getContentGeneratorConfig();
    // Attribute the request to the resolved provider's endpoint. The legacy
    // NIM auth marker maps to the NIM provider only when no provider id was
    // recorded; otherwise the endpoint is unknown rather than misattributed.
    const providerId =
      genConfig?.provider ??
      (genConfig?.authType === AuthType.USE_NVIDIA_NIM
        ? NVIDIA_NIM_PROVIDER_ID
        : undefined);
    const candidateUrl =
      genConfig?.baseUrl ||
      genConfig?.providerConfig?.baseUrl ||
      (providerId
        ? getProviderMetadata(providerId)?.defaultBaseUrl
        : undefined);
    if (candidateUrl) {
      try {
        const url = new URL(candidateUrl);
        const port = url.port
          ? parseInt(url.port, 10)
          : url.protocol === 'https:'
            ? 443
            : 80;
        return { address: url.hostname, port };
      } catch {
        // fall through to unknown endpoint
      }
    }
    return { address: 'unknown', port: 0 };
  }

  private _logApiResponse(
    requestContents: Content[],
    durationMs: number,
    model: string,
    prompt_id: string,
    role: LlmRole,
    responseId: string | undefined,
    responseCandidates?: Candidate[],
    usageMetadata?: GenerateContentResponseUsageMetadata,
    responseText?: string,
    generationConfig?: GenerateContentConfig,
    serverDetails?: ServerDetails,
  ): void {
    const event = new ApiResponseEvent(
      model,
      durationMs,
      {
        prompt_id,
        contents: this.shouldRecordPromptPayloads() ? requestContents : [],
        generate_content_config: generationConfig,
        server: serverDetails,
      },
      {
        candidates: responseCandidates,
        response_id: responseId,
      },
      this.config.getContentGeneratorConfig()?.provider ??
        this.config.getContentGeneratorConfig()?.authType,
      usageMetadata,
      responseText,
      role,
    );

    // Only compute context breakdown for turn-ending responses (when the user
    // gets back control to type). If the response contains function calls, the
    // model is in a tool-use loop and will make more API calls — skip to avoid
    // emitting redundant cumulative snapshots for every intermediate step.
    const hasToolCalls = responseCandidates?.some((c) =>
      c.content?.parts?.some((p) => p.functionCall),
    );
    if (!hasToolCalls) {
      event.usage.context_breakdown = estimateContextBreakdown(
        requestContents,
        generationConfig,
      );
    }

    logApiResponse(this.config, event);
  }

  private _logApiError(
    durationMs: number,
    error: unknown,
    model: string,
    prompt_id: string,
    requestContents: Content[],
    role: LlmRole,
    generationConfig?: GenerateContentConfig,
    serverDetails?: ServerDetails,
  ): void {
    if (isAbortError(error)) {
      // Don't log aborted requests (e.g., user cancellation, internal timeouts) as API errors.
      return;
    }
    const errorMessage = error instanceof Error ? error.message : String(error);
    const errorType = getErrorType(error);

    logApiError(
      this.config,
      new ApiErrorEvent(
        model,
        errorMessage,
        durationMs,
        {
          prompt_id,
          contents: this.shouldRecordPromptPayloads() ? requestContents : [],
          generate_content_config: generationConfig,
          server: serverDetails,
        },
        this.config.getContentGeneratorConfig()?.provider ??
          this.config.getContentGeneratorConfig()?.authType,
        errorType,
        isStructuredError(error)
          ? // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
            (error as StructuredError).status
          : undefined,
        role,
      ),
    );
  }

  async generateContent(
    req: GenerateContentParameters,
    userPromptId: string,
    role: LlmRole,
  ): Promise<GenerateContentResponse> {
    return runInDevTraceSpan(
      {
        operation: M31aCliOperation.LLMCall,
        logPrompts: this.config.getTelemetryLogPromptsEnabled(),
        tracesEnabled: this.config.getTelemetryTracesEnabled(),
        sessionId: this.config.getSessionId(),
        attributes: {
          [GEN_AI_REQUEST_MODEL]: req.model,
          [GEN_AI_PROMPT_NAME]: userPromptId,
          [GEN_AI_SYSTEM_INSTRUCTIONS]: safeJsonStringify(
            req.config?.systemInstruction ?? [],
          ),
          [GEN_AI_TOOL_DEFINITIONS]: safeJsonStringify(req.config?.tools ?? []),
        },
      },
      async ({ metadata: spanMetadata }) => {
        spanMetadata.input = req.contents;

        const startTime = Date.now();
        const contents: Content[] = toContents(req.contents);
        const serverDetails = this._getEndpointUrl(req, 'generateContent');
        this.logApiRequest(
          contents,
          req.model,
          userPromptId,
          role,
          req.config,
          serverDetails,
        );

        try {
          const response = await this.wrapped.generateContent(
            req,
            userPromptId,
            role,
          );
          spanMetadata.output = response.candidates?.[0]?.content ?? null;
          spanMetadata.attributes[GEN_AI_USAGE_INPUT_TOKENS] =
            response.usageMetadata?.promptTokenCount ?? 0;
          spanMetadata.attributes[GEN_AI_USAGE_OUTPUT_TOKENS] =
            response.usageMetadata?.candidatesTokenCount ?? 0;
          const durationMs = Date.now() - startTime;
          this._logApiResponse(
            contents,
            durationMs,
            response.modelVersion || req.model,
            userPromptId,
            role,
            response.responseId,
            response.candidates,
            response.usageMetadata,
            this.config.getTelemetryLogPromptsEnabled?.()
              ? safeJsonStringify({
                  candidates: response.candidates,
                  usageMetadata: response.usageMetadata,
                  responseId: response.responseId,
                  modelVersion: response.modelVersion,
                  promptFeedback: response.promptFeedback,
                })
              : undefined,
            req.config,
            serverDetails,
          );
          return response;
        } catch (error) {
          spanMetadata.error = error;
          const durationMs = Date.now() - startTime;

          this._logApiError(
            durationMs,
            error,
            req.model,
            userPromptId,
            contents,
            role,
            req.config,
            serverDetails,
          );
          throw error;
        }
      },
    );
  }

  async generateContentStream(
    req: GenerateContentParameters,
    userPromptId: string,
    role: LlmRole,
  ): Promise<AsyncGenerator<GenerateContentResponse>> {
    return runInDevTraceSpan(
      {
        operation: M31aCliOperation.LLMCall,
        logPrompts: this.config.getTelemetryLogPromptsEnabled(),
        tracesEnabled: this.config.getTelemetryTracesEnabled(),
        sessionId: this.config.getSessionId(),
        attributes: {
          [GEN_AI_REQUEST_MODEL]: req.model,
          [GEN_AI_PROMPT_NAME]: userPromptId,
          [GEN_AI_SYSTEM_INSTRUCTIONS]: safeJsonStringify(
            req.config?.systemInstruction ?? [],
          ),
          [GEN_AI_TOOL_DEFINITIONS]: safeJsonStringify(req.config?.tools ?? []),
        },
      },
      async ({ metadata: spanMetadata }) => {
        spanMetadata.input = req.contents;

        const startTime = Date.now();
        const serverDetails = this._getEndpointUrl(
          req,
          'generateContentStream',
        );

        // For debugging: Capture the latest main agent request payload.
        // Main agent prompt IDs end with exactly 8 hashes and a turn counter (e.g. "...########1")
        if (/########\d+$/.test(userPromptId)) {
          this.config.setLatestApiRequest(req);
        }

        this.logApiRequest(
          toContents(req.contents),
          req.model,
          userPromptId,
          role,
          req.config,
          serverDetails,
        );

        let stream: AsyncGenerator<GenerateContentResponse>;
        try {
          stream = await this.wrapped.generateContentStream(
            req,
            userPromptId,
            role,
          );
        } catch (error) {
          const durationMs = Date.now() - startTime;

          this._logApiError(
            durationMs,
            error,
            req.model,
            userPromptId,
            toContents(req.contents),
            role,
            req.config,
            serverDetails,
          );
          throw error;
        }

        return this.loggingStreamWrapper(
          req,
          stream,
          startTime,
          userPromptId,
          role,
          spanMetadata,
        );
      },
    );
  }

  private async *loggingStreamWrapper(
    req: GenerateContentParameters,
    stream: AsyncGenerator<GenerateContentResponse>,
    startTime: number,
    userPromptId: string,
    role: LlmRole,
    spanMetadata: SpanMetadata,
  ): AsyncGenerator<GenerateContentResponse> {
    const responses: GenerateContentResponse[] = [];

    let lastUsageMetadata: GenerateContentResponseUsageMetadata | undefined;
    const serverDetails = this._getEndpointUrl(req, 'generateContentStream');
    const requestContents: Content[] = toContents(req.contents);
    try {
      for await (const response of stream) {
        responses.push(response);
        if (response.usageMetadata) {
          lastUsageMetadata = response.usageMetadata;
        }
        yield response;
      }
      // Only log successful API response if no error occurred
      const durationMs = Date.now() - startTime;
      this._logApiResponse(
        requestContents,
        durationMs,
        responses[0]?.modelVersion || req.model,
        userPromptId,
        role,
        responses[0]?.responseId,
        responses.flatMap((response) => response.candidates || []),
        lastUsageMetadata,
        this.config.getTelemetryLogPromptsEnabled?.()
          ? safeJsonStringify(
              responses.map((r) => ({
                candidates: r.candidates,
                usageMetadata: r.usageMetadata,
                responseId: r.responseId,
                modelVersion: r.modelVersion,
                promptFeedback: r.promptFeedback,
              })),
            )
          : undefined,
        req.config,
        serverDetails,
      );
      spanMetadata.output = responses.map(
        (response) => response.candidates?.[0]?.content ?? null,
      );
      if (lastUsageMetadata) {
        spanMetadata.attributes[GEN_AI_USAGE_INPUT_TOKENS] =
          lastUsageMetadata.promptTokenCount ?? 0;
        spanMetadata.attributes[GEN_AI_USAGE_OUTPUT_TOKENS] =
          lastUsageMetadata.candidatesTokenCount ?? 0;
      }
    } catch (error) {
      spanMetadata.error = error;
      const durationMs = Date.now() - startTime;
      this._logApiError(
        durationMs,
        error,
        responses[0]?.modelVersion || req.model,
        userPromptId,
        requestContents,
        role,
        req.config,
        serverDetails,
      );
      throw error;
    }
  }

  async countTokens(req: CountTokensParameters): Promise<CountTokensResponse> {
    return this.wrapped.countTokens(req);
  }

  async embedContent(
    req: EmbedContentParameters,
  ): Promise<EmbedContentResponse> {
    return runInDevTraceSpan(
      {
        operation: M31aCliOperation.LLMCall,
        logPrompts: this.config.getTelemetryLogPromptsEnabled(),
        tracesEnabled: this.config.getTelemetryTracesEnabled(),
        sessionId: this.config.getSessionId(),
        attributes: {
          [GEN_AI_REQUEST_MODEL]: req.model,
        },
      },
      async ({ metadata: spanMetadata }) => {
        spanMetadata.input = req.contents;
        const output = await this.wrapped.embedContent(req);
        spanMetadata.output = output;
        return output;
      },
    );
  }
}
