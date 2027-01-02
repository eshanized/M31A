/**
 * Provider-independent OpenAI Chat Completions (`POST /chat/completions`) generator.
 *
 * Implements standard OpenAI-compatible message mapping, tool-call handling,
 * SSE streaming delta reconstruction, usage mapping, and proxy/abort support
 * without injecting NVIDIA NIM-specific parameters (`chat_template_kwargs`,
 * `reasoning_budget`, `top_k`, or NIM model-family quirks).
 *
 * Provider-specific differences are controlled explicitly via
 * `OpenAIChatProviderBehavior`.
 */

import {
  ApiError,
  EmbedContentResponse,
  type FinishReason,
  FunctionCallingConfigMode,
  GenerateContentResponse,
  ThinkingLevel,
  Type,
  type CallableTool,
  type Content,
  type ContentUnion,
  type CountTokensParameters,
  type CountTokensResponse,
  type EmbedContentParameters,
  type FunctionCall,
  type GenerateContentParameters,
  type GenerateContentResponseUsageMetadata,
  type Part,
  type Schema,
  type Tool,
  type ToolConfig,
} from '@m31a/genai';
import { ProxyAgent } from 'undici';
import type { ContentGenerator } from '../core/contentGenerator.js';
import { redactSecret } from '../core/apiKeyCredentialStorage.js';
import {
  extractNimReasoningText,
  getNimModelCompatibility,
  mapNimFinishReason,
  mapNimUsageMetadata,
  normalizeNimToolCallId,
  resolveNimThinkingBodyPatch,
  type NimModelCompatibility,
} from '../core/nvidiaNimProtocolHelpers.js';
import type { LlmRole } from '../telemetry/llmRole.js';
import { extractSafeRateLimitHeaders } from '../utils/retryPolicy.js';
import { partTextForTokenEstimation } from '../utils/tokenCalculation.js';
import { coreEvents, CoreEvent } from '../utils/events.js';
import {
  GROQ_PROVIDER_ID,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_PROVIDER_ID,
  RAPIDROUTER_PROVIDER_ID,
  FREEAI_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
  buildProviderEndpointUrl,
  mergeHeadersCaseInsensitive,
  type ProviderCompatibilityConfig,
} from './types.js';

export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type OpenAIMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | OpenAIContentPart[] }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: OpenAIToolCall[];
      reasoning_content?: string;
      reasoning?: string;
      reasoning_text?: string;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface OpenAIChatProviderBehavior {
  providerId: string;
  providerLabel: string;
  supportsTopK: boolean;
  /** Whether to send `stream_options: { include_usage: true }` when streaming. Defaults to `true`. */
  supportsStreamOptions?: boolean;
  /** Whether the endpoint accepts `seed`. Defaults to `true`. */
  supportsSeed?: boolean;
  /** Whether the endpoint accepts `stop`. Defaults to `true`. */
  supportsStop?: boolean;
  /** Whether the endpoint accepts `response_format`. Defaults to `true`. */
  supportsResponseFormat?: boolean;
  /** Whether the endpoint accepts `tool_choice`. Defaults to `true`. */
  supportsToolChoice?: boolean;
  /** Custom Chat Completions path override (defaults to `/chat/completions`). */
  chatCompletionsPath?: string;
  /** Custom embeddings path override (defaults to `/embeddings`). */
  embeddingsPath?: string;
  thinkingStyle: 'nim' | 'openai-effort' | 'openrouter-reasoning' | 'none';
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
  /** Send `reasoning_effort` only when the model explicitly advertises that parameter. */
  requireExplicitReasoningEffortSupport?: boolean;
  /** Omit tool declarations unless the selected model explicitly supports them. */
  requireExplicitToolCallingSupport?: boolean;
  wrapInlineSystemAsUserReminder: boolean;
  enableNimModelQuirks: boolean;
  includeEmptyToolsOnHistory: boolean;
  modelCapabilities?: {
    reasoning?: boolean;
    toolCalling?: boolean;
    vision?: boolean;
    supportedParameters?: readonly string[];
  };
}

export interface OpenAICompatibleChatGeneratorConfig {
  apiKey?: string;
  baseUrl: string;
  model: string;
  embedModel?: string;
  customHeaders?: Record<string, string>;
  proxy?: string;
  fetchImpl?: typeof fetch;
  compatibility?: ProviderCompatibilityConfig;
  behavior?: Partial<OpenAIChatProviderBehavior>;
}

const VIRTUAL_MODEL_ALIASES = new Set([
  'auto',
  'pro',
  'flash',
  'flash-lite',
  'classifier',
  'summarizer-default',
  'web-search',
  'web-fetch',
  'web-fetch-fallback',
  'loop-detection',
  'loop-detection-double-check',
  'chat-compression-3-pro',
  'chat-compression-3-flash',
]);

export function resolveBehaviorForProvider(
  providerId: string,
  modelCapabilities?: OpenAIChatProviderBehavior['modelCapabilities'],
): OpenAIChatProviderBehavior {
  const normalized = providerId.trim().toLowerCase();
  if (normalized === NVIDIA_NIM_PROVIDER_ID) {
    return {
      providerId: NVIDIA_NIM_PROVIDER_ID,
      providerLabel: 'NVIDIA NIM',
      supportsTopK: true,
      thinkingStyle: 'nim',
      maxTokensField: 'max_tokens',
      wrapInlineSystemAsUserReminder: true,
      enableNimModelQuirks: true,
      includeEmptyToolsOnHistory: true,
      modelCapabilities,
    };
  }
  if (normalized === GROQ_PROVIDER_ID) {
    return {
      providerId: GROQ_PROVIDER_ID,
      providerLabel: 'Groq',
      supportsTopK: false,
      thinkingStyle: 'openai-effort',
      maxTokensField: 'max_completion_tokens',
      wrapInlineSystemAsUserReminder: false,
      enableNimModelQuirks: false,
      includeEmptyToolsOnHistory: false,
      modelCapabilities,
    };
  }
  if (normalized === OPENROUTER_PROVIDER_ID) {
    const supportedParams = modelCapabilities?.supportedParameters;
    return {
      providerId: OPENROUTER_PROVIDER_ID,
      providerLabel: 'OpenRouter',
      supportsTopK: Boolean(supportedParams?.includes('top_k')),
      thinkingStyle: 'openrouter-reasoning',
      maxTokensField: 'max_tokens',
      wrapInlineSystemAsUserReminder: false,
      enableNimModelQuirks: false,
      includeEmptyToolsOnHistory: false,
      modelCapabilities,
    };
  }
  if (normalized === TOKENROUTER_PROVIDER_ID) {
    const supportedParams = modelCapabilities?.supportedParameters;
    return {
      providerId: TOKENROUTER_PROVIDER_ID,
      providerLabel: 'TokenRouter',
      supportsTopK: Boolean(supportedParams?.includes('top_k')),
      thinkingStyle: 'openai-effort',
      maxTokensField: 'max_tokens',
      wrapInlineSystemAsUserReminder: false,
      enableNimModelQuirks: false,
      includeEmptyToolsOnHistory: false,
      modelCapabilities,
    };
  }
  if (normalized === CLOUDFLARE_WORKERS_AI_PROVIDER_ID) {
    return {
      providerId: CLOUDFLARE_WORKERS_AI_PROVIDER_ID,
      providerLabel: 'Cloudflare Workers AI',
      supportsTopK: Boolean(
        modelCapabilities?.supportedParameters?.includes('top_k'),
      ),
      thinkingStyle: 'none',
      maxTokensField: 'max_completion_tokens',
      requireExplicitToolCallingSupport: true,
      wrapInlineSystemAsUserReminder: false,
      enableNimModelQuirks: false,
      includeEmptyToolsOnHistory: false,
      modelCapabilities,
    };
  }
  if (normalized === ORCAROUTER_PROVIDER_ID) {
    // OrcaRouter speaks OpenAI Chat Completions natively. `reasoning_effort`
    // is only sent to models that explicitly advertise that parameter;
    // generic `reasoning`, `thinking`, or `include_reasoning` metadata is not
    // equivalent. Its docs prefer `max_completion_tokens` for reasoning
    // models; otherwise `max_tokens` remains the documented default.
    const supportedParams = modelCapabilities?.supportedParameters;
    const supportsReasoningEffort = Boolean(
      supportedParams?.includes('reasoning_effort'),
    );
    return {
      providerId: ORCAROUTER_PROVIDER_ID,
      providerLabel: 'OrcaRouter',
      supportsTopK: Boolean(supportedParams?.includes('top_k')),
      thinkingStyle: 'openai-effort',
      maxTokensField:
        supportsReasoningEffort ||
        Boolean(supportedParams?.includes('max_completion_tokens'))
          ? 'max_completion_tokens'
          : 'max_tokens',
      requireExplicitReasoningEffortSupport: true,
      wrapInlineSystemAsUserReminder: false,
      enableNimModelQuirks: false,
      includeEmptyToolsOnHistory: false,
      modelCapabilities,
    };
  }
  if (normalized === RAPIDROUTER_PROVIDER_ID) {
    return {
      providerId: RAPIDROUTER_PROVIDER_ID,
      providerLabel: 'RapidRouter',
      supportsTopK: Boolean(
        modelCapabilities?.supportedParameters?.includes('top_k'),
      ),
      thinkingStyle: 'none',
      maxTokensField: 'max_tokens',
      wrapInlineSystemAsUserReminder: false,
      enableNimModelQuirks: false,
      includeEmptyToolsOnHistory: false,
      modelCapabilities,
    };
  }
  if (normalized === FREEAI_PROVIDER_ID) {
    // FreeAI's OpenAPI ChatRequest has no stream_options/seed/stop/top_k
    // fields; reasoning_effort is only sent when discovery advertises
    // reasoning support for the selected model.
    return {
      providerId: FREEAI_PROVIDER_ID,
      providerLabel: 'FreeAI',
      supportsTopK: false,
      supportsStreamOptions: false,
      supportsSeed: false,
      supportsStop: false,
      thinkingStyle: 'openai-effort',
      maxTokensField: 'max_tokens',
      // Omit tools only when discovery explicitly advertises tool_calling:
      // false; unknown support keeps the generic send-tools behavior.
      requireExplicitToolCallingSupport:
        modelCapabilities?.toolCalling === false,
      wrapInlineSystemAsUserReminder: false,
      enableNimModelQuirks: false,
      includeEmptyToolsOnHistory: false,
      modelCapabilities,
    };
  }
  return {
    providerId: normalized || 'custom',
    providerLabel: providerId || 'OpenAI-Compatible',
    supportsTopK: false,
    thinkingStyle: 'none',
    maxTokensField: 'max_tokens',
    wrapInlineSystemAsUserReminder: false,
    enableNimModelQuirks: false,
    includeEmptyToolsOnHistory: false,
    modelCapabilities,
  };
}

function isContent(item: unknown): item is Content {
  return typeof item === 'object' && item !== null && 'parts' in item;
}

function isPart(item: unknown): item is Part {
  return typeof item === 'object' && item !== null && !('parts' in item);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function mapOpenAIUsageMetadata(
  rawUsage: Record<string, unknown> | undefined,
  upstreamProvider?: string,
): GenerateContentResponseUsageMetadata | undefined {
  const usage = mapNimUsageMetadata(rawUsage);
  const cost = asNumber(rawUsage?.['cost']);
  if (!usage && cost === undefined && !upstreamProvider) {
    return undefined;
  }
  return {
    ...(usage ?? {}),
    ...(cost !== undefined ? { cost } : {}),
    ...(upstreamProvider ? { provider: upstreamProvider } : {}),
  };
}

function isOpenAIToolCall(value: unknown): value is OpenAIToolCall {
  if (!isPlainRecord(value)) return false;
  if (!asString(value['id']) || value['type'] !== 'function') {
    return false;
  }
  const fn = value['function'];
  return (
    isPlainRecord(fn) &&
    asString(fn['name']) !== undefined &&
    asString(fn['arguments']) !== undefined
  );
}

export function contentUnionToContents(
  union: ContentUnion | Content[] | undefined,
): Content[] {
  if (!union) return [];
  if (typeof union === 'string') {
    return [{ role: 'user', parts: [{ text: union }] }];
  }
  if (Array.isArray(union)) {
    const contents: Content[] = [];
    const looseParts: Part[] = [];
    for (const item of union) {
      if (typeof item === 'string') {
        looseParts.push({ text: item });
      } else if (isContent(item)) {
        contents.push(item);
      } else if (isPart(item)) {
        looseParts.push(item);
      }
    }
    if (looseParts.length > 0) {
      contents.push({ role: 'user', parts: looseParts });
    }
    return contents;
  }
  if (isContent(union)) return [union];
  if (isPart(union)) return [{ role: 'user', parts: [union] }];
  return [];
}

function normalizeSchemaType(type: unknown): string | undefined {
  if (!type) return undefined;
  const t = String(type).toLowerCase();
  switch (t) {
    case 'object':
    case 'array':
    case 'string':
    case 'number':
    case 'integer':
    case 'boolean':
    case 'null':
      return t;
    default:
      return undefined;
  }
}

export function m31aSchemaToJsonSchema(
  schema: Schema | undefined,
): Record<string, unknown> | undefined {
  if (!schema) return undefined;
  const out: Record<string, unknown> = {};
  const rawType = 'type' in schema ? schema.type : undefined;
  const hasCombinator = Boolean(schema.anyOf);
  const jsonType = normalizeSchemaType(
    rawType ?? (hasCombinator ? undefined : Type.OBJECT),
  );
  const isNullable = Boolean('nullable' in schema && schema.nullable);

  if (jsonType) {
    out['type'] =
      isNullable && jsonType !== 'null' ? [jsonType, 'null'] : jsonType;
  }
  if (schema.description) out['description'] = schema.description;
  if (schema.title) out['title'] = schema.title;
  if (schema.default !== undefined) out['default'] = schema.default;
  if (schema.example !== undefined) out['example'] = schema.example;
  if (schema.enum) {
    out['enum'] =
      isNullable && !schema.enum.some((v) => v === null)
        ? [...schema.enum, null]
        : schema.enum;
  }
  if (schema.required) out['required'] = schema.required;
  if (schema.format) out['format'] = schema.format;
  if (schema.minimum !== undefined) out['minimum'] = schema.minimum;
  if (schema.maximum !== undefined) out['maximum'] = schema.maximum;
  if (schema.minItems !== undefined) out['minItems'] = schema.minItems;
  if (schema.maxItems !== undefined) out['maxItems'] = schema.maxItems;
  if (schema.minLength !== undefined) out['minLength'] = schema.minLength;
  if (schema.maxLength !== undefined) out['maxLength'] = schema.maxLength;
  if (schema.pattern !== undefined) out['pattern'] = schema.pattern;
  if (schema.items) out['items'] = m31aSchemaToJsonSchema(schema.items) ?? {};
  if (schema.properties) {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema.properties)) {
      props[k] = m31aSchemaToJsonSchema(v) ?? {};
    }
    out['properties'] = props;
  }
  if (schema.anyOf) {
    out['anyOf'] = schema.anyOf.map((s) => m31aSchemaToJsonSchema(s) ?? {});
  }
  return out;
}

function sanitizeJsonSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'propertyOrdering' || key === 'nullable') continue;
    if (key === 'type' && typeof value === 'string') {
      const normalized = normalizeSchemaType(value);
      if (normalized && normalized !== 'type_unspecified') {
        out['type'] = normalized;
      } else if (!normalized && value.toLowerCase() !== 'type_unspecified') {
        out['type'] = value;
      }
    } else if (key === 'type' && Array.isArray(value)) {
      const normalized = (value as unknown[])
        .map((item) =>
          typeof item === 'string' ? (normalizeSchemaType(item) ?? item) : item,
        )
        .filter(
          (item) =>
            !(
              typeof item === 'string' &&
              item.toLowerCase() === 'type_unspecified'
            ),
        );
      if (normalized.length > 0) {
        out['type'] = normalized;
      }
    } else if (
      (key === 'properties' || key === '$defs' || key === 'definitions') &&
      isPlainRecord(value)
    ) {
      const mapOut: Record<string, unknown> = {};
      for (const [propKey, propVal] of Object.entries(value)) {
        mapOut[propKey] = isPlainRecord(propVal)
          ? sanitizeJsonSchema(propVal)
          : propVal;
      }
      out[key] = mapOut;
    } else if (
      (key === 'items' ||
        key === 'not' ||
        key === 'if' ||
        key === 'then' ||
        key === 'else') &&
      isPlainRecord(value)
    ) {
      out[key] = sanitizeJsonSchema(value);
    } else if (
      (key === 'anyOf' ||
        key === 'oneOf' ||
        key === 'allOf' ||
        key === 'prefixItems') &&
      Array.isArray(value)
    ) {
      out[key] = (value as unknown[]).map((item) =>
        isPlainRecord(item) ? sanitizeJsonSchema(item) : item,
      );
    } else {
      out[key] = value;
    }
  }
  const outType = out['type'];
  if (schema['nullable'] === true && typeof outType === 'string') {
    if (outType !== 'null') {
      out['type'] = [outType, 'null'];
    }
  }
  if (!out['type'] && out['properties'] && !out['anyOf']) {
    out['type'] = 'object';
  }
  return out;
}

function m31aToolsToOpenAI(
  tools: Array<Tool | CallableTool> | undefined,
  allowedFunctionNames?: readonly string[],
): OpenAITool[] | undefined {
  const out: OpenAITool[] = [];
  if (tools) {
    for (const tool of tools) {
      if (!('functionDeclarations' in tool)) continue;
      for (const fn of tool.functionDeclarations ?? []) {
        if (!fn.name) continue;
        const hasParameters =
          isPlainRecord(fn.parameters) && Object.keys(fn.parameters).length > 0;
        const rawJsonSchema =
          'parametersJsonSchema' in fn && isPlainRecord(fn.parametersJsonSchema)
            ? sanitizeJsonSchema(fn.parametersJsonSchema)
            : undefined;
        out.push({
          type: 'function',
          function: {
            name: fn.name,
            description: fn.description,
            parameters: (hasParameters
              ? m31aSchemaToJsonSchema(fn.parameters)
              : undefined) ??
              rawJsonSchema ?? {
                type: 'object',
                properties: {},
              },
          },
        });
      }
    }
  }

  // Omitted or empty allowlists preserve the unrestricted M31A contract.
  if (!allowedFunctionNames || allowedFunctionNames.length === 0) {
    return out.length ? out : undefined;
  }

  const declaredNames = new Set(out.map((tool) => tool.function.name));
  const missingNames = Array.from(new Set(allowedFunctionNames)).filter(
    (name) => !declaredNames.has(name),
  );
  if (missingNames.length > 0) {
    const declaredText = Array.from(declaredNames)
      .filter(Boolean)
      .map((name) => JSON.stringify(name))
      .join(', ');
    const missingText = missingNames
      .map((name) => JSON.stringify(name))
      .join(', ');
    throw new ApiError({
      message:
        `toolConfig.functionCallingConfig.allowedFunctionNames references undeclared function(s): ${missingText}. ` +
        `Declared function(s): ${declaredText || 'none'}.`,
      status: 400,
    });
  }

  const allowedNames = new Set(allowedFunctionNames);
  const filtered = out.filter((tool) => allowedNames.has(tool.function.name));
  return filtered.length ? filtered : undefined;
}

function partToOpenAIContent(part: Part): OpenAIContentPart | null {
  if (typeof part === 'string') return { type: 'text', text: part };
  if ('text' in part && part.text != null)
    return { type: 'text', text: part.text };
  if ('inlineData' in part && part.inlineData?.data) {
    const mime = part.inlineData.mimeType ?? 'image/png';
    if (!mime.startsWith('image/')) {
      return {
        type: 'text',
        text: `[Attached ${mime} data (${part.inlineData.data.length} base64 chars)]`,
      };
    }
    return {
      type: 'image_url',
      image_url: { url: `data:${mime};base64,${part.inlineData.data}` },
    };
  }
  if ('fileData' in part && part.fileData?.fileUri) {
    const mime = part.fileData.mimeType;
    if (mime && !mime.startsWith('image/')) {
      return {
        type: 'text',
        text: `[Attached file: ${part.fileData.fileUri} (${mime})]`,
      };
    }
    return { type: 'image_url', image_url: { url: part.fileData.fileUri } };
  }
  return null;
}

function hasToolHistory(messages: readonly OpenAIMessage[]): boolean {
  return messages.some(
    (msg) =>
      msg.role === 'tool' ||
      (msg.role === 'assistant' &&
        Array.isArray(msg.tool_calls) &&
        msg.tool_calls.length > 0),
  );
}

function parseToolArguments(raw: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainRecord(parsed)) {
      return Object.fromEntries(Object.entries(parsed));
    }
    return { _raw: raw };
  } catch {
    return { _raw: raw };
  }
}

function mapToolChoice(
  toolConfig: ToolConfig | undefined,
): string | { type: 'function'; function: { name: string } } {
  const fc = toolConfig?.functionCallingConfig;
  if (!fc?.mode) {
    return 'auto';
  }
  switch (fc.mode) {
    case FunctionCallingConfigMode.NONE:
      return 'none';
    case FunctionCallingConfigMode.ANY:
    case FunctionCallingConfigMode.VALIDATED:
      if (fc.allowedFunctionNames?.length === 1) {
        return {
          type: 'function',
          function: { name: fc.allowedFunctionNames[0] },
        };
      }
      return 'required';
    case FunctionCallingConfigMode.AUTO:
    case FunctionCallingConfigMode.MODE_UNSPECIFIED:
    default:
      return 'auto';
  }
}

function extractReasoningDetailsText(
  record: Record<string, unknown>,
): string | undefined {
  const details = record['reasoning_details'];
  if (!Array.isArray(details)) {
    return undefined;
  }
  const chunks: string[] = [];
  for (const item of details) {
    if (!isPlainRecord(item)) continue;
    const text = asString(item['text']) ?? asString(item['summary']);
    if (text) {
      chunks.push(text);
    }
  }
  return chunks.length > 0 ? chunks.join('') : undefined;
}

function mapThinkingLevelToStandardEffort(
  level: ThinkingLevel | undefined,
): 'low' | 'medium' | 'high' | undefined {
  switch (level) {
    case ThinkingLevel.MINIMAL:
    case ThinkingLevel.LOW:
      return 'low';
    case ThinkingLevel.MEDIUM:
      return 'medium';
    case ThinkingLevel.HIGH:
      return 'high';
    default:
      return undefined;
  }
}

const DEFAULT_NEUTRAL_COMPAT: NimModelCompatibility = {
  reasoningField: undefined,
  requireReasoning: false,
  toolCallIdFormat: 'default',
  requireAssistantAfterTool: false,
  supportsClearThinkingFalse: false,
};

let toolCallCounter = 0;

function openAIMessageToM31aResponse(
  message: {
    content?: string | null;
    reasoningText?: string;
    tool_calls?: OpenAIToolCall[];
  },
  finishReason: string | null | undefined,
  usageMetadata?: GenerateContentResponseUsageMetadata,
): GenerateContentResponse {
  const parts: Part[] = [];
  if (message.reasoningText) {
    parts.push({ text: message.reasoningText, thought: true });
  }
  if (message.content) {
    parts.push({ text: message.content });
  }
  const functionCalls: FunctionCall[] = [];
  for (const tc of message.tool_calls ?? []) {
    const args = parseToolArguments(tc.function.arguments);
    const fc: FunctionCall = { id: tc.id, name: tc.function.name, args };
    functionCalls.push(fc);
    parts.push({ functionCall: fc });
  }
  if (parts.length === 0) {
    parts.push({ text: '' });
  }

  const mappedFinishReason: FinishReason | undefined = finishReason
    ? mapNimFinishReason(finishReason)
    : undefined;

  const response = new GenerateContentResponse();
  response.candidates = [
    {
      content: { role: 'model', parts },
      ...(mappedFinishReason ? { finishReason: mappedFinishReason } : {}),
      index: 0,
    },
  ];
  response.functionCalls = functionCalls.length ? functionCalls : undefined;
  response.text = message.content ?? '';
  response.usageMetadata = usageMetadata;
  return response;
}

export class OpenAICompatibleChatGenerator implements ContentGenerator {
  protected readonly apiKey: string;
  protected readonly baseUrl: string;
  protected readonly model: string;
  protected readonly embedModel: string;
  protected readonly customHeaders: Record<string, string>;
  protected readonly fetchImpl: typeof fetch;
  protected readonly dispatcher?: ProxyAgent;
  protected readonly behavior: OpenAIChatProviderBehavior;

  constructor(config: OpenAICompatibleChatGeneratorConfig) {
    this.apiKey = config.apiKey ?? '';
    let baseEnd = config.baseUrl.length;
    while (baseEnd > 0 && config.baseUrl[baseEnd - 1] === '/') {
      baseEnd--;
    }
    this.baseUrl =
      baseEnd === config.baseUrl.length
        ? config.baseUrl
        : config.baseUrl.slice(0, baseEnd);
    this.model = config.model;
    this.embedModel = config.embedModel ?? '';
    this.customHeaders = config.customHeaders ?? {};
    this.fetchImpl = config.fetchImpl ?? fetch;
    if (config.proxy && !config.fetchImpl) {
      this.dispatcher = new ProxyAgent(config.proxy);
    }
    const baseBehavior = resolveBehaviorForProvider(
      config.behavior?.providerId ?? 'custom',
      config.behavior?.modelCapabilities,
    );
    const compatOverrides = config.compatibility;
    this.behavior = {
      ...baseBehavior,
      ...config.behavior,
      ...(compatOverrides?.supportsTopK !== undefined
        ? { supportsTopK: compatOverrides.supportsTopK }
        : {}),
      ...(compatOverrides?.supportsStreamOptions !== undefined
        ? { supportsStreamOptions: compatOverrides.supportsStreamOptions }
        : {}),
      ...(compatOverrides?.supportsSeed !== undefined
        ? { supportsSeed: compatOverrides.supportsSeed }
        : {}),
      ...(compatOverrides?.supportsStop !== undefined
        ? { supportsStop: compatOverrides.supportsStop }
        : {}),
      ...(compatOverrides?.supportsResponseFormat !== undefined
        ? { supportsResponseFormat: compatOverrides.supportsResponseFormat }
        : {}),
      ...(compatOverrides?.supportsToolChoice !== undefined
        ? { supportsToolChoice: compatOverrides.supportsToolChoice }
        : {}),
      ...(compatOverrides?.maxTokensField !== undefined
        ? { maxTokensField: compatOverrides.maxTokensField }
        : {}),
      ...(compatOverrides?.chatCompletionsPath !== undefined
        ? { chatCompletionsPath: compatOverrides.chatCompletionsPath }
        : {}),
      ...(compatOverrides?.embeddingsPath !== undefined
        ? { embeddingsPath: compatOverrides.embeddingsPath }
        : {}),
    };
  }

  protected headers(): Record<string, string> {
    return mergeHeadersCaseInsensitive(
      { 'Content-Type': 'application/json' },
      this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : undefined,
      this.customHeaders,
    );
  }

  protected buildFetchInit(
    method: 'GET' | 'POST',
    headers: Record<string, string>,
    body?: string,
    signal?: AbortSignal,
  ): RequestInit {
    const init: RequestInit & { dispatcher?: ProxyAgent } = {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      ...(signal ? { signal } : {}),
      ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
    };
    return init;
  }

  protected resolveEffectiveModel(requestModel: string | undefined): string {
    if (!requestModel) {
      return this.model;
    }
    const trimmed = requestModel.trim();
    if (
      !trimmed ||
      VIRTUAL_MODEL_ALIASES.has(trimmed) ||
      trimmed.endsWith('-config')
    ) {
      return this.model;
    }
    return trimmed;
  }

  protected async throwHttpError(
    res: Response,
    prefix: string,
  ): Promise<never> {
    const detail = await res.text().catch(() => '');
    let messageDetail = detail;
    let upstreamSharedPoolRateLimited = false;
    try {
      const parsed: unknown = JSON.parse(detail);
      if (isPlainRecord(parsed) && isPlainRecord(parsed['error'])) {
        const errRecord = parsed['error'];
        const errMsg = asString(errRecord['message']);
        // Gateways such as OpenRouter return a generic top-level message
        // ("Provider returned error") and put the actionable cause in
        // error.metadata.raw. Surface it instead of failing opaque.
        const metadata = isPlainRecord(errRecord['metadata'])
          ? errRecord['metadata']
          : undefined;
        const rawDetail = metadata ? asString(metadata['raw']) : undefined;
        if (errMsg && rawDetail && rawDetail !== errMsg) {
          messageDetail = `${errMsg}: ${rawDetail}`;
        } else if (rawDetail) {
          messageDetail = rawDetail;
        } else if (errMsg) {
          messageDetail = errMsg;
        }
        // An upstream provider's shared (e.g. free-tier) pool being
        // rate-limited will not clear by re-issuing the identical request
        // seconds later; fail fast so callers can switch model/provider.
        upstreamSharedPoolRateLimited =
          res.status === 429 &&
          metadata?.['limit_source'] === 'upstream_provider_shared_pool';
      }
    } catch {
      // Keep raw text body when error response is not JSON.
    }
    const safeDetail = redactSecret(messageDetail, this.apiKey);
    const safeHeaders = extractSafeRateLimitHeaders(res.headers);
    if (
      res.status === 429 &&
      this.behavior.providerId === OPENROUTER_PROVIDER_ID
    ) {
      const limitHeader = res.headers.get('x-ratelimit-limit');
      const remainingHeader = res.headers.get('x-ratelimit-remaining');
      // These headers identify an OpenRouter platform limit. A bare upstream
      // provider 429 must not be reported as exhaustion of the OpenRouter key.
      if (limitHeader !== null || remainingHeader !== null) {
        const limit = Number(limitHeader);
        const remaining = Number(remainingHeader);
        const reset = res.headers.get('x-ratelimit-reset');
        const retryAfter = res.headers.get('retry-after');
        coreEvents.emit(CoreEvent.OpenRouterRateLimit, {
          ...(Number.isFinite(limit) && limit >= 0 ? { limit } : {}),
          ...(Number.isFinite(remaining) && remaining >= 0
            ? { remaining }
            : {}),
          ...(reset ? { reset } : {}),
          ...(retryAfter ? { retryAfter } : {}),
        });
      }
    }
    const errorMessage =
      this.behavior.providerId === RAPIDROUTER_PROVIDER_ID && res.status === 402
        ? 'RapidRouter has insufficient credits or budget (HTTP 402).'
        : `${prefix} ${res.status}: ${safeDetail}`;
    throw new ApiError({
      message: errorMessage,
      status: res.status,
      ...(safeHeaders ? { headers: safeHeaders } : {}),
      ...(upstreamSharedPoolRateLimited ? { retryable: false } : {}),
    });
  }

  private contentsToOpenAIMessages(
    contents: Content[],
    compat: NimModelCompatibility,
  ): OpenAIMessage[] {
    const messages: OpenAIMessage[] = [];
    let toolCallCounter = 0;
    const pendingSyntheticIdsByName = new Map<string, string[]>();
    const pendingSyntheticIds: string[] = [];
    const bridgeMistralTools = () => {
      if (
        compat.requireAssistantAfterTool &&
        messages[messages.length - 1]?.role === 'tool'
      ) {
        messages.push({ role: 'assistant', content: 'Done.' });
      }
    };

    for (const content of contents) {
      if (content.role === 'system') {
        const sysText = (content.parts ?? [])
          .map((p) =>
            typeof p === 'string' ? p : 'text' in p ? (p.text ?? '') : '',
          )
          .filter(Boolean)
          .join('\n');
        if (sysText) {
          if (this.behavior.wrapInlineSystemAsUserReminder) {
            bridgeMistralTools();
            const wrappedText = `<system-reminder>\n${sysText}\n</system-reminder>`;
            const prev = messages[messages.length - 1];
            if (prev?.role === 'user' && typeof prev.content === 'string') {
              messages[messages.length - 1] = {
                role: 'user',
                content: `${prev.content}\n${wrappedText}`,
              };
            } else if (prev?.role === 'user' && Array.isArray(prev.content)) {
              messages[messages.length - 1] = {
                role: 'user',
                content: [...prev.content, { type: 'text', text: wrappedText }],
              };
            } else {
              messages.push({ role: 'user', content: wrappedText });
            }
          } else {
            messages.push({ role: 'system', content: sysText });
          }
        }
        continue;
      }

      const role = content.role === 'model' ? 'assistant' : 'user';
      const parts = content.parts ?? [];
      const textParts: OpenAIContentPart[] = [];
      const reasoningParts: string[] = [];
      const toolCalls: OpenAIToolCall[] = [];
      const toolResults: OpenAIMessage[] = [];

      for (const part of parts) {
        if (typeof part === 'string') {
          textParts.push({ type: 'text', text: part });
          continue;
        }
        if ('thought' in part && part.thought) {
          if ('text' in part && typeof part.text === 'string' && part.text) {
            reasoningParts.push(part.text);
          }
          continue;
        }
        if ('functionCall' in part && part.functionCall) {
          const fc: FunctionCall = part.functionCall;
          const rawId = fc.id || `call_${++toolCallCounter}`;
          if (!fc.id) {
            pendingSyntheticIds.push(rawId);
            if (fc.name) {
              const queue = pendingSyntheticIdsByName.get(fc.name) ?? [];
              queue.push(rawId);
              pendingSyntheticIdsByName.set(fc.name, queue);
            }
          }
          toolCalls.push({
            id:
              compat.toolCallIdFormat !== 'default'
                ? normalizeNimToolCallId(rawId, compat.toolCallIdFormat)
                : rawId,
            type: 'function',
            function: {
              name: fc.name ?? '',
              arguments: JSON.stringify(fc.args ?? {}),
            },
          });
          continue;
        }
        if ('functionResponse' in part && part.functionResponse) {
          const fr = part.functionResponse;
          const matchedSynthetic = fr.name
            ? pendingSyntheticIdsByName.get(fr.name)?.shift()
            : undefined;
          const rawId =
            fr.id ||
            matchedSynthetic ||
            pendingSyntheticIds.shift() ||
            fr.name ||
            `call_${toolCallCounter}`;
          toolResults.push({
            role: 'tool',
            tool_call_id:
              compat.toolCallIdFormat !== 'default'
                ? normalizeNimToolCallId(rawId, compat.toolCallIdFormat)
                : rawId,
            content: JSON.stringify(fr.response ?? {}),
          });
          if (Array.isArray(fr.parts) && fr.parts.length > 0) {
            for (const subPart of fr.parts) {
              const converted = partToOpenAIContent(subPart as Part);
              if (converted) {
                textParts.push(converted);
              }
            }
          }
          continue;
        }
        const c = partToOpenAIContent(part);
        if (c) textParts.push(c);
      }

      if (role === 'assistant') {
        const text = textParts
          .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
          .map((p) => p.text)
          .join('');
        const reasoningText = reasoningParts.join('');
        const hasVisibleText = text.trim().length > 0;
        const hasTools = toolCalls.length > 0;
        const hasReasoning = reasoningText.length > 0;

        if (hasVisibleText || hasTools || hasReasoning) {
          const assistantMsg: OpenAIMessage = {
            role: 'assistant',
            content: text.length > 0 ? text : hasTools ? null : '',
            ...(hasTools ? { tool_calls: toolCalls } : {}),
          };
          const replayField = compat.reasoningField ?? 'reasoning_content';
          if (hasReasoning) {
            assistantMsg[replayField] = reasoningText;
          } else if (compat.requireReasoning && hasTools) {
            assistantMsg[replayField] = '';
          }
          messages.push(assistantMsg);
        }
      }
      // Tool result messages MUST immediately follow the assistant turn with
      // tool_calls on OpenAI-compatible APIs. Emit them before any sibling user
      // text/media parts (e.g. watchdog nudges or multimodal tool outputs).
      messages.push(...toolResults);
      if (role !== 'assistant' && textParts.length) {
        bridgeMistralTools();
        const firstPart = textParts[0];
        messages.push({
          role: 'user',
          content:
            textParts.length === 1 && firstPart?.type === 'text'
              ? firstPart.text
              : textParts,
        });
      }
    }
    return messages;
  }

  protected buildBody(request: GenerateContentParameters, stream: boolean) {
    const effectiveModel = this.resolveEffectiveModel(request.model);
    const compat = this.behavior.enableNimModelQuirks
      ? getNimModelCompatibility(effectiveModel)
      : DEFAULT_NEUTRAL_COMPAT;

    const contents = contentUnionToContents(request.contents);
    if (this.behavior.modelCapabilities?.vision === false) {
      const hasImagePart = contents.some((c) =>
        (c.parts ?? []).some(
          (p) =>
            typeof p !== 'string' &&
            (('inlineData' in p &&
              Boolean(p.inlineData?.data) &&
              (p.inlineData?.mimeType ?? 'image/png').startsWith('image/')) ||
              ('fileData' in p && Boolean(p.fileData?.fileUri))),
        ),
      );
      if (hasImagePart) {
        throw new ApiError({
          message: `Model "${effectiveModel}" on provider "${this.behavior.providerLabel}" does not support image/vision inputs.`,
          status: 400,
        });
      }
    }
    const messages: OpenAIMessage[] = [];
    const sys = request.config?.systemInstruction;
    if (sys) {
      const sysContents = contentUnionToContents(sys);
      const sysText = sysContents
        .flatMap((c) => c.parts ?? [])
        .map((p) =>
          typeof p === 'string' ? p : 'text' in p ? (p.text ?? '') : '',
        )
        .join('\n');
      if (sysText) messages.push({ role: 'system', content: sysText });
    }
    messages.push(...this.contentsToOpenAIMessages(contents, compat));

    const cfg = request.config ?? {};
    const tools =
      this.behavior.requireExplicitToolCallingSupport &&
      this.behavior.modelCapabilities?.toolCalling !== true
        ? undefined
        : m31aToolsToOpenAI(
            cfg.tools,
            cfg.toolConfig?.functionCallingConfig?.allowedFunctionNames,
          );
    const includeEmptyTools =
      this.behavior.includeEmptyToolsOnHistory &&
      !tools &&
      hasToolHistory(messages);

    const thinkingFields: Record<string, unknown> = {};
    if (this.behavior.thinkingStyle === 'nim') {
      const thinkingPatch = resolveNimThinkingBodyPatch(
        effectiveModel,
        cfg.thinkingConfig,
      );
      if (thinkingPatch?.reasoningEffort !== undefined) {
        thinkingFields['reasoning_effort'] = thinkingPatch.reasoningEffort;
      }
      if (thinkingPatch?.reasoningBudget !== undefined) {
        thinkingFields['reasoning_budget'] = thinkingPatch.reasoningBudget;
      }
      if (thinkingPatch?.chatTemplateKwargs) {
        thinkingFields['chat_template_kwargs'] =
          thinkingPatch.chatTemplateKwargs;
      }
    } else if (
      this.behavior.thinkingStyle === 'openai-effort' &&
      this.behavior.modelCapabilities?.reasoning === true &&
      (!this.behavior.requireExplicitReasoningEffortSupport ||
        this.behavior.modelCapabilities?.supportedParameters?.includes(
          'reasoning_effort',
        ))
    ) {
      // Only send reasoning_effort when the model advertises that exact
      // parameter. Generic reasoning metadata does not imply OpenAI-style
      // effort support for providers that require the explicit declaration.
      const effort = mapThinkingLevelToStandardEffort(
        cfg.thinkingConfig?.thinkingLevel,
      );
      if (effort) {
        thinkingFields['reasoning_effort'] = effort;
      }
    } else if (
      this.behavior.thinkingStyle === 'openrouter-reasoning' &&
      this.behavior.modelCapabilities?.reasoning === true
    ) {
      // Only send reasoning when explicitly supported AND the model supports the parameter
      const supportedParams =
        this.behavior.modelCapabilities?.supportedParameters;
      const supportsReasoningParam =
        Array.isArray(supportedParams) &&
        (supportedParams.includes('reasoning') ||
          supportedParams.includes('include_reasoning'));
      const effort = mapThinkingLevelToStandardEffort(
        cfg.thinkingConfig?.thinkingLevel,
      );
      if (supportsReasoningParam && effort) {
        thinkingFields['reasoning'] = { effort };
      }
    }

    const shouldIncludeStreamOptions =
      stream && this.behavior.supportsStreamOptions !== false;
    const includeStop =
      this.behavior.supportsStop !== false &&
      Boolean(cfg.stopSequences?.length);
    const includeSeed =
      this.behavior.supportsSeed !== false && cfg.seed != null;
    const includeToolChoice = this.behavior.supportsToolChoice !== false;

    const body: Record<string, unknown> = {
      model: effectiveModel,
      messages,
      stream,
      ...(shouldIncludeStreamOptions
        ? { stream_options: { include_usage: true } }
        : {}),
      ...(cfg.temperature != null ? { temperature: cfg.temperature } : {}),
      ...(cfg.topP != null ? { top_p: cfg.topP } : {}),
      ...(this.behavior.supportsTopK && cfg.topK != null
        ? { top_k: cfg.topK }
        : {}),
      ...(cfg.maxOutputTokens != null
        ? { [this.behavior.maxTokensField]: cfg.maxOutputTokens }
        : {}),
      ...(includeStop ? { stop: cfg.stopSequences } : {}),
      ...(includeSeed ? { seed: cfg.seed } : {}),
      ...(tools
        ? includeToolChoice
          ? { tools, tool_choice: mapToolChoice(cfg.toolConfig) }
          : { tools }
        : includeEmptyTools
          ? { tools: [] }
          : {}),
      ...thinkingFields,
    };

    const jsonSchema = isPlainRecord(cfg.responseJsonSchema)
      ? sanitizeJsonSchema(cfg.responseJsonSchema)
      : isPlainRecord(cfg.responseSchema)
        ? m31aSchemaToJsonSchema(cfg.responseSchema)
        : undefined;
    if (jsonSchema || cfg.responseMimeType === 'application/json') {
      if (this.behavior.supportsResponseFormat === false) {
        throw new ApiError({
          message: `Provider "${this.behavior.providerLabel}" is configured as not supporting response_format / structured output.`,
          status: 400,
        });
      }
      if (jsonSchema) {
        body['response_format'] = {
          type: 'json_schema',
          json_schema: {
            name: 'response',
            schema: jsonSchema,
          },
        };
      } else {
        body['response_format'] = { type: 'json_object' };
      }
    }
    return { body, compat };
  }

  async generateContent(
    request: GenerateContentParameters,
    _userPromptId: string,
    _role: LlmRole,
  ): Promise<GenerateContentResponse> {
    const { body, compat } = this.buildBody(request, false);
    const label = this.behavior.providerLabel;
    const chatUrl = buildProviderEndpointUrl(
      this.baseUrl,
      this.behavior.chatCompletionsPath ?? '/chat/completions',
    );
    const res = await this.fetchImpl(
      chatUrl,
      this.buildFetchInit(
        'POST',
        this.headers(),
        JSON.stringify(body),
        request.config?.abortSignal,
      ),
    );
    if (!res.ok) {
      await this.throwHttpError(res, `${label} error`);
    }
    const raw: unknown = await res.json();
    const json = isPlainRecord(raw) ? raw : {};
    if (isPlainRecord(json['error'])) {
      const msg =
        asString(json['error']['message']) ?? JSON.stringify(json['error']);
      const errStatus = asNumber(json['error']['code']) ?? 500;
      throw new ApiError({
        message: `${label} error: ${redactSecret(msg, this.apiKey)}`,
        status: errStatus,
      });
    }
    const choices = Array.isArray(json['choices']) ? json['choices'] : [];
    const first = isPlainRecord(choices[0]) ? choices[0] : {};
    const rawMsg = isPlainRecord(first['message']) ? first['message'] : {};
    const rawToolCalls = Array.isArray(rawMsg['tool_calls'])
      ? rawMsg['tool_calls'].filter(isOpenAIToolCall)
      : undefined;
    const reasoning =
      extractNimReasoningText(rawMsg, compat.reasoningField) ??
      (() => {
        const detailText = extractReasoningDetailsText(rawMsg);
        return detailText
          ? { field: 'reasoning_details', text: detailText }
          : undefined;
      })();
    const message = {
      content: asString(rawMsg['content']) ?? null,
      reasoningText: reasoning?.text,
      tool_calls: rawToolCalls,
    };
    const finishReason =
      asString(first['finish_reason']) ??
      (rawToolCalls?.length ? 'tool_calls' : 'stop');
    const rawUsage = isPlainRecord(json['usage'])
      ? json['usage']
      : isPlainRecord(first['usage'])
        ? first['usage']
        : undefined;
    const usage = mapOpenAIUsageMetadata(rawUsage, asString(json['provider']));
    return openAIMessageToM31aResponse(message, finishReason, usage);
  }

  async generateContentStream(
    request: GenerateContentParameters,
    _userPromptId: string,
    _role: LlmRole,
  ): Promise<AsyncGenerator<GenerateContentResponse>> {
    const url = buildProviderEndpointUrl(
      this.baseUrl,
      this.behavior.chatCompletionsPath ?? '/chat/completions',
    );
    const abortSignal = request.config?.abortSignal;
    const { body, compat } = this.buildBody(request, true);
    const label = this.behavior.providerLabel;
    const apiKeyForRedaction = this.apiKey;
    const init = this.buildFetchInit(
      'POST',
      this.headers(),
      JSON.stringify(body),
      abortSignal,
    );
    const res = await this.fetchImpl(url, init);
    if (!res.ok) {
      await this.throwHttpError(res, `${label} stream error`);
    }
    if (!res.body) {
      const safeHeaders = extractSafeRateLimitHeaders(res.headers);
      throw new ApiError({
        message: `${label} stream error ${res.status}: empty response body`,
        status: res.status,
        ...(safeHeaders ? { headers: safeHeaders } : {}),
      });
    }
    const responseBody = res.body;

    async function* gen(): AsyncGenerator<GenerateContentResponse> {
      const reader = responseBody.getReader();
      const onAbort = () => {
        void reader.cancel();
      };
      abortSignal?.addEventListener('abort', onAbort, { once: true });
      const decoder = new TextDecoder();
      let buffer = '';
      const toolAcc = new Map<
        number,
        { id: string; name: string; args: string }
      >();
      const indexToSlot = new Map<number, number>();
      const idToSlot = new Map<string, number>();
      let latestToolIndex: number | undefined;
      let nextToolIndex = 0;
      let finishReason: string | null = null;
      let latestUsage: GenerateContentResponseUsageMetadata | undefined;
      let observedReasoningField: string | undefined = compat.reasoningField;

      const nextToolCallId = (): string => {
        let id: string;
        do {
          id = `call_${++toolCallCounter}`;
        } while (idToSlot.has(id));
        return id;
      };

      const processLine = function* (
        rawLine: string,
      ): Generator<GenerateContentResponse> {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) return;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          return;
        }
        if (!isPlainRecord(parsed)) return;
        if (isPlainRecord(parsed['error'])) {
          const errMsg =
            asString(parsed['error']['message']) ??
            JSON.stringify(parsed['error']);
          const errStatus = asNumber(parsed['error']['code']) ?? 500;
          throw new ApiError({
            message: `${label} stream error: ${redactSecret(errMsg, apiKeyForRedaction)}`,
            status: errStatus,
          });
        }
        const choices = Array.isArray(parsed['choices'])
          ? parsed['choices']
          : [];
        const choice = isPlainRecord(choices[0]) ? choices[0] : undefined;
        const rawUsage = isPlainRecord(parsed['usage'])
          ? parsed['usage']
          : choice && isPlainRecord(choice['usage'])
            ? choice['usage']
            : undefined;
        if (rawUsage) {
          latestUsage =
            mapOpenAIUsageMetadata(rawUsage, asString(parsed['provider'])) ??
            latestUsage;
        }
        if (!choice) return;

        const choiceFinishReason = asString(choice['finish_reason']);
        if (choiceFinishReason) {
          finishReason = choiceFinishReason;
        }

        const delta = isPlainRecord(choice['delta']) ? choice['delta'] : {};
        const reasoning =
          extractNimReasoningText(delta, observedReasoningField) ??
          (() => {
            const detailText = extractReasoningDetailsText(delta);
            return detailText
              ? { field: 'reasoning_details', text: detailText }
              : undefined;
          })();
        if (reasoning) {
          observedReasoningField = reasoning.field;
          yield openAIMessageToM31aResponse(
            { reasoningText: reasoning.text },
            null,
          );
        }

        const deltaContent = asString(delta['content']);
        if (deltaContent) {
          yield openAIMessageToM31aResponse({ content: deltaContent }, null);
        }

        const deltaToolCalls = Array.isArray(delta['tool_calls'])
          ? delta['tool_calls']
          : [];
        for (const [position, rawTc] of deltaToolCalls.entries()) {
          if (!isPlainRecord(rawTc)) continue;
          const tcId = asString(rawTc['id']);
          const matchedById = tcId ? idToSlot.get(tcId) : undefined;
          const explicitIndex = asNumber(rawTc['index']);
          const fallback =
            deltaToolCalls.length > 1
              ? position
              : (latestToolIndex ?? position);

          let slot: number;
          if (matchedById !== undefined) {
            slot = matchedById;
            if (explicitIndex !== undefined) {
              indexToSlot.set(explicitIndex, slot);
            }
          } else if (explicitIndex !== undefined) {
            const mapped = indexToSlot.get(explicitIndex);
            const candidateSlot = mapped ?? explicitIndex;
            const existingCandidate = toolAcc.get(candidateSlot);
            if (
              tcId &&
              existingCandidate?.id &&
              existingCandidate.id !== tcId
            ) {
              // Provider reused an explicit index for a distinct tool call ID.
              slot = nextToolIndex;
            } else {
              slot = candidateSlot;
            }
            indexToSlot.set(explicitIndex, slot);
          } else {
            const existing = toolAcc.get(fallback);
            // An unindexed call can already have a name or arguments but no ID.
            const occupied =
              existing && (existing.id || existing.name || existing.args);
            slot = tcId && occupied ? nextToolIndex : fallback;
          }

          const cur = toolAcc.get(slot) ?? { id: '', name: '', args: '' };
          if (tcId) {
            cur.id = tcId;
            idToSlot.set(tcId, slot);
          }
          const fn = isPlainRecord(rawTc['function'])
            ? rawTc['function']
            : undefined;
          const fnName = fn ? asString(fn['name']) : undefined;
          if (fnName) {
            cur.name = fnName;
          }
          const fnArgs = fn ? asString(fn['arguments']) : undefined;
          if (fnArgs) {
            cur.args += fnArgs;
          }
          toolAcc.set(slot, cur);
          latestToolIndex = slot;
          nextToolIndex = Math.max(nextToolIndex, slot + 1);
        }
      };

      try {
        if (abortSignal?.aborted) {
          await reader.cancel().catch(() => undefined);
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          throw err;
        }
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let start = 0;
          let idx: number;
          while ((idx = buffer.indexOf('\n', start)) >= 0) {
            const line = buffer.slice(start, idx);
            start = idx + 1;
            yield* processLine(line);
          }
          if (start > 0) {
            buffer = buffer.slice(start);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          yield* processLine(buffer);
        }
      } finally {
        abortSignal?.removeEventListener('abort', onAbort);
        reader.releaseLock();
      }

      if (toolAcc.size > 0) {
        const toolCalls: OpenAIToolCall[] = [...toolAcc.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, v]) => ({
            id: v.id || nextToolCallId(),
            type: 'function',
            function: { name: v.name, arguments: v.args || '{}' },
          }));
        yield openAIMessageToM31aResponse(
          { content: null, tool_calls: toolCalls },
          finishReason ?? 'tool_calls',
          latestUsage,
        );
      } else {
        yield openAIMessageToM31aResponse(
          { content: null },
          finishReason ?? 'stop',
          latestUsage,
        );
      }
    }
    return gen();
  }

  async countTokens(
    request: CountTokensParameters,
  ): Promise<CountTokensResponse> {
    const contents = contentUnionToContents(request.contents);
    let charCount = 0;
    let partCount = 0;
    for (const c of contents) {
      const parts = c.parts;
      if (!parts) continue;
      for (const p of parts) {
        // Media parts contribute only their MIME type, never their serialized
        // base64 payload (#167); see partTextForTokenEstimation.
        const partText =
          typeof p === 'string' ? p : partTextForTokenEstimation(p);
        charCount += partText.length;
        partCount++;
      }
    }
    if (partCount > 1) {
      charCount += partCount - 1;
    }
    const totalTokens = Math.ceil(charCount / 4);
    return { totalTokens };
  }

  async embedContent(
    request: EmbedContentParameters,
  ): Promise<EmbedContentResponse> {
    const contents = contentUnionToContents(request.contents);
    const input = contents
      .flatMap((c) => c.parts ?? [])
      .map((p) =>
        typeof p === 'string' ? p : 'text' in p ? (p.text ?? '') : '',
      )
      .join('\n');
    const cfg = request.config;
    const outputDimensionality = cfg
      ? asNumber(cfg['outputDimensionality'])
      : undefined;
    const inputType = cfg
      ? asString(cfg['inputType'] ?? cfg['input_type'])
      : undefined;
    const truncate = cfg ? asString(cfg['truncate']) : undefined;
    const encodingFormat = cfg
      ? asString(cfg['encodingFormat'] ?? cfg['encoding_format'])
      : undefined;
    const embedSignal =
      cfg?.['abortSignal'] instanceof AbortSignal
        ? cfg['abortSignal']
        : undefined;
    const targetModel =
      this.resolveEffectiveModel(request.model) === this.model && !request.model
        ? this.embedModel
        : (request.model ?? this.embedModel);

    if (!targetModel) {
      throw new ApiError({
        message: `${this.behavior.providerLabel} embeddings error: no embedding model configured.`,
        status: 400,
      });
    }

    const res = await this.fetchImpl(
      buildProviderEndpointUrl(
        this.baseUrl,
        this.behavior.embeddingsPath ?? '/embeddings',
      ),
      this.buildFetchInit(
        'POST',
        this.headers(),
        JSON.stringify({
          model: targetModel,
          input,
          ...(outputDimensionality ? { dimensions: outputDimensionality } : {}),
          ...(inputType ? { input_type: inputType } : {}),
          ...(truncate ? { truncate } : {}),
          ...(encodingFormat ? { encoding_format: encodingFormat } : {}),
        }),
        embedSignal,
      ),
    );
    if (!res.ok) {
      await this.throwHttpError(
        res,
        `${this.behavior.providerLabel} embeddings error`,
      );
    }
    const raw: unknown = await res.json();
    const json = isPlainRecord(raw) ? raw : {};
    const data = Array.isArray(json['data']) ? json['data'] : [];
    const first = isPlainRecord(data[0]) ? data[0] : {};
    const values = Array.isArray(first['embedding'])
      ? first['embedding'].filter((v): v is number => typeof v === 'number')
      : [];
    const resp = new EmbedContentResponse();
    resp.embeddings = [{ values }];
    return resp;
  }
}
