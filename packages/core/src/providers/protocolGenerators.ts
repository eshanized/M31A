/**
 * Protocol adapters beyond OpenAI `/chat/completions`:
 * - `AnthropicContentGenerator`: Anthropic Messages API (`/v1/messages`)
 * - `OpenAIResponsesContentGenerator`: OpenAI Responses API (`/v1/responses`)
 */
import {
  ApiError,
  FinishReason,
  FunctionCallingConfigMode,
  GenerateContentResponse,
  type Content,
  type ContentUnion,
  type CountTokensParameters,
  type CountTokensResponse,
  type EmbedContentParameters,
  type EmbedContentResponse,
  type FunctionCall,
  type GenerateContentParameters,
  type Part,
  type Schema,
  type Tool,
  type ToolConfig,
  type CallableTool,
  Type,
} from '@m31a/genai';
import { ProxyAgent } from 'undici';
import type { ContentGenerator } from '../core/contentGenerator.js';
import { redactSecret } from '../core/apiKeyCredentialStorage.js';
import type { LlmRole } from '../telemetry/llmRole.js';
import { extractSafeRateLimitHeaders } from '../utils/retryPolicy.js';
import { partTextForTokenEstimation } from '../utils/tokenCalculation.js';
import {
  buildProviderEndpointUrl,
  mergeHeadersCaseInsensitive,
} from './types.js';

export interface ProtocolGeneratorOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  headers?: Record<string, string>;
  proxy?: string;
  fetchImpl?: typeof fetch;
}

const VIRTUAL_ALIASES = new Set([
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
]);

function resolveModelName(
  requested: string | undefined,
  fallback: string,
): string {
  const trimmed = requested?.trim();
  if (!trimmed || VIRTUAL_ALIASES.has(trimmed) || trimmed.endsWith('-config')) {
    return fallback;
  }
  return trimmed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getString(
  obj: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = obj[key];
  return typeof val === 'string' ? val : undefined;
}

function getNumber(
  obj: Record<string, unknown>,
  key: string,
): number | undefined {
  const val = obj[key];
  return typeof val === 'number' ? val : undefined;
}

function getRecord(
  obj: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const val = obj[key];
  return isPlainRecord(val) ? val : undefined;
}

function getArray(obj: Record<string, unknown>, key: string): unknown[] {
  const val = obj[key];
  return Array.isArray(val) ? val : [];
}

function normalizePart(p: unknown): Part {
  if (typeof p === 'string') return { text: p };
  if (isPlainRecord(p)) return p as Part;
  return { text: String(p) };
}

function toContents(
  union: ContentUnion | ContentUnion[] | undefined,
): Content[] {
  if (!union) return [];
  const items = Array.isArray(union) ? union : [union];
  const out: Content[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      out.push({ role: 'user', parts: [{ text: item }] });
    } else if (Array.isArray(item)) {
      out.push({ role: 'user', parts: item.map(normalizePart) });
    } else if (isPlainRecord(item) && 'parts' in item) {
      const rawParts = getArray(item, 'parts');
      out.push({
        role: getString(item, 'role') ?? 'user',
        parts: rawParts.map(normalizePart),
      });
    } else {
      out.push({ role: 'user', parts: [normalizePart(item)] });
    }
  }
  return out;
}

function extractSystemText(
  systemInstruction: ContentUnion | ContentUnion[] | undefined,
): string {
  if (!systemInstruction) return '';
  return toContents(systemInstruction)
    .flatMap((c) => c.parts ?? [])
    .map((p) => (typeof p === 'string' ? p : 'text' in p ? (p.text ?? '') : ''))
    .filter(Boolean)
    .join('\n');
}

function mapAnthropicStopReason(
  stopReason: string | undefined,
): FinishReason | undefined {
  switch (stopReason) {
    case 'max_tokens':
      return FinishReason.MAX_TOKENS;
    case 'refusal':
      return FinishReason.SAFETY;
    case 'end_turn':
    case 'stop_sequence':
    case 'tool_use':
      return FinishReason.STOP;
    default:
      return undefined;
  }
}

function schemaToPlainJson(
  schema: Schema | undefined,
): Record<string, unknown> {
  if (!schema) return { type: 'object', properties: {} };
  const out: Record<string, unknown> = {};
  const isNullable = Boolean('nullable' in schema && schema.nullable);
  if ('type' in schema && schema.type !== undefined) {
    const lowered = String(schema.type).toLowerCase();
    if (lowered && lowered !== 'type_unspecified') {
      out['type'] =
        isNullable && lowered !== 'null' ? [lowered, 'null'] : lowered;
    }
  }
  if (schema.description) out['description'] = schema.description;
  if (schema.title) out['title'] = schema.title;
  if (schema.default !== undefined) out['default'] = schema.default;
  if (schema.example !== undefined) out['example'] = schema.example;
  if (schema.format) out['format'] = schema.format;
  if (schema.minimum !== undefined) out['minimum'] = schema.minimum;
  if (schema.maximum !== undefined) out['maximum'] = schema.maximum;
  if (schema.minItems !== undefined) out['minItems'] = schema.minItems;
  if (schema.maxItems !== undefined) out['maxItems'] = schema.maxItems;
  if (schema.minLength !== undefined) out['minLength'] = schema.minLength;
  if (schema.maxLength !== undefined) out['maxLength'] = schema.maxLength;
  if (schema.pattern !== undefined) out['pattern'] = schema.pattern;
  if (schema.enum) {
    out['enum'] =
      isNullable && !schema.enum.some((v) => v === null)
        ? [...schema.enum, null]
        : schema.enum;
  }
  if (schema.required) out['required'] = schema.required;
  if (schema.items) out['items'] = schemaToPlainJson(schema.items);
  if (schema.properties) {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema.properties)) {
      props[k] = schemaToPlainJson(v);
    }
    out['properties'] = props;
  }
  if (schema.anyOf) {
    out['anyOf'] = schema.anyOf.map((s) => schemaToPlainJson(s));
  }
  if (!out['type'] && out['properties'] && !out['anyOf']) {
    out['type'] = isNullable ? ['object', 'null'] : 'object';
  }
  return out;
}

function sanitizePlainJsonSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'propertyOrdering' || key === 'nullable') continue;
    if (key === 'type' && typeof value === 'string') {
      const lowered = value.toLowerCase();
      if (lowered && lowered !== 'type_unspecified') {
        out['type'] = lowered;
      }
    } else if (key === 'type' && Array.isArray(value)) {
      const normalized = (value as unknown[])
        .map((item) => (typeof item === 'string' ? item.toLowerCase() : item))
        .filter((item) => item !== 'type_unspecified');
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
          ? sanitizePlainJsonSchema(propVal)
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
      out[key] = sanitizePlainJsonSchema(value);
    } else if (
      (key === 'anyOf' ||
        key === 'oneOf' ||
        key === 'allOf' ||
        key === 'prefixItems') &&
      Array.isArray(value)
    ) {
      out[key] = (value as unknown[]).map((item) =>
        isPlainRecord(item) ? sanitizePlainJsonSchema(item) : item,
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

function extractFunctionDeclarations(
  tools: Array<Tool | CallableTool> | undefined,
  allowedFunctionNames?: readonly string[],
): Array<{
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
}> {
  const out: Array<{
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  }> = [];
  if (tools?.length) {
    for (const tool of tools) {
      if (!('functionDeclarations' in tool)) continue;
      for (const fn of tool.functionDeclarations ?? []) {
        if (!fn.name) continue;
        const hasPopulatedParams =
          isPlainRecord(fn.parameters) && Object.keys(fn.parameters).length > 0;
        const parameters = hasPopulatedParams
          ? schemaToPlainJson(fn.parameters)
          : isPlainRecord(fn.parametersJsonSchema)
            ? sanitizePlainJsonSchema(fn.parametersJsonSchema)
            : isPlainRecord(fn.parameters)
              ? schemaToPlainJson(fn.parameters)
              : schemaToPlainJson({ type: Type.OBJECT });
        out.push({
          name: fn.name,
          ...(fn.description ? { description: fn.description } : {}),
          parameters,
        });
      }
    }
  }

  if (!allowedFunctionNames || allowedFunctionNames.length === 0) {
    return out;
  }

  const declaredNames = new Set(out.map((fn) => fn.name));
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
  return out.filter((fn) => allowedNames.has(fn.name));
}

function mapAnthropicToolChoice(
  toolConfig: ToolConfig | undefined,
): Record<string, unknown> | undefined {
  const fc = toolConfig?.functionCallingConfig;
  if (!fc?.mode) {
    return undefined;
  }
  switch (fc.mode) {
    case FunctionCallingConfigMode.NONE:
      return { type: 'none' };
    case FunctionCallingConfigMode.ANY:
    case FunctionCallingConfigMode.VALIDATED:
      if (fc.allowedFunctionNames?.length === 1) {
        return { type: 'tool', name: fc.allowedFunctionNames[0] };
      }
      return { type: 'any' };
    case FunctionCallingConfigMode.AUTO:
      return { type: 'auto' };
    case FunctionCallingConfigMode.MODE_UNSPECIFIED:
    default:
      return undefined;
  }
}

function mapOpenAIResponsesToolChoice(
  toolConfig: ToolConfig | undefined,
): string | { type: 'function'; name: string } | undefined {
  const fc = toolConfig?.functionCallingConfig;
  if (!fc?.mode) {
    return undefined;
  }
  switch (fc.mode) {
    case FunctionCallingConfigMode.NONE:
      return 'none';
    case FunctionCallingConfigMode.ANY:
    case FunctionCallingConfigMode.VALIDATED:
      if (fc.allowedFunctionNames?.length === 1) {
        return { type: 'function', name: fc.allowedFunctionNames[0] };
      }
      return 'required';
    case FunctionCallingConfigMode.AUTO:
      return 'auto';
    case FunctionCallingConfigMode.MODE_UNSPECIFIED:
    default:
      return undefined;
  }
}

function isOpenAIResponsesReasoningModel(model: string): boolean {
  const lower = model.trim().toLowerCase();
  const shortName = lower.split('/').pop() ?? lower;
  return (
    /^o[134](?:$|[-._])/.test(shortName) || /^gpt-5(?:$|[-._])/.test(shortName)
  );
}

function consumeSyntheticToolId(
  name: string | undefined,
  byName: Map<string, string[]>,
  allPending: string[],
): string | undefined {
  if (name) {
    const matched = byName.get(name)?.shift();
    if (matched) {
      const globalIdx = allPending.indexOf(matched);
      if (globalIdx !== -1) {
        allPending.splice(globalIdx, 1);
      }
      return matched;
    }
  }
  const fallback = allPending.shift();
  if (fallback) {
    for (const queue of byName.values()) {
      const idx = queue.indexOf(fallback);
      if (idx !== -1) {
        queue.splice(idx, 1);
        break;
      }
    }
  }
  return fallback;
}

function estimateTokenCount(
  request: CountTokensParameters,
): CountTokensResponse {
  const text = toContents(request.contents)
    .flatMap((c) => c.parts ?? [])
    // Media parts contribute only their MIME type, never their serialized
    // base64 payload (#167); see partTextForTokenEstimation.
    .map((p) => (typeof p === 'string' ? p : partTextForTokenEstimation(p)))
    .join(' ');
  return { totalTokens: Math.ceil(text.length / 4) };
}

async function throwProtocolError(
  res: Response,
  label: string,
  apiKey?: string,
): Promise<never> {
  const text = await res.text().catch(() => '');
  const safeText = redactSecret(text, apiKey);
  const safeHeaders = extractSafeRateLimitHeaders(res.headers);
  throw new ApiError({
    message: `${label} error ${res.status}: ${safeText}`,
    status: res.status,
    ...(safeHeaders ? { headers: safeHeaders } : {}),
  });
}

function makeResponse(
  parts: Part[],
  finishReason?: FinishReason,
  usage?: { input?: number; output?: number },
): GenerateContentResponse {
  const resp = new GenerateContentResponse();
  resp.candidates = [
    {
      content: { role: 'model', parts },
      ...(finishReason !== undefined ? { finishReason } : {}),
      index: 0,
    },
  ];
  const calls = parts
    .map((p) => ('functionCall' in p ? p.functionCall : undefined))
    .filter((c): c is FunctionCall => Boolean(c));
  if (calls.length > 0) {
    resp.functionCalls = calls;
  }
  const text = parts
    .filter((p) => 'text' in p && !('thought' in p && p.thought))
    .map((p) => ('text' in p ? (p.text ?? '') : ''))
    .join('');
  resp.text = text;
  if (usage && (usage.input !== undefined || usage.output !== undefined)) {
    const prompt = usage.input ?? 0;
    const candidates = usage.output ?? 0;
    resp.usageMetadata = {
      promptTokenCount: prompt,
      candidatesTokenCount: candidates,
      totalTokenCount: prompt + candidates,
    };
  }
  return resp;
}

/** Anthropic Messages API adapter (`/messages`). */
export class AnthropicContentGenerator implements ContentGenerator {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly customHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly dispatcher?: ProxyAgent;

  constructor(options: ProtocolGeneratorOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.customHeaders = options.headers ?? {};
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (options.proxy && !options.fetchImpl) {
      this.dispatcher = new ProxyAgent(options.proxy);
    }
  }

  private buildHeaders(): Record<string, string> {
    return mergeHeadersCaseInsensitive(
      {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
      },
      this.apiKey ? { 'x-api-key': this.apiKey } : undefined,
      this.customHeaders,
    );
  }

  private buildBody(
    request: GenerateContentParameters,
    stream: boolean,
  ): Record<string, unknown> {
    const cfg = request.config ?? {};
    const sys = extractSystemText(cfg.systemInstruction);
    const messages: Array<{
      role: 'user' | 'assistant';
      content: Array<Record<string, unknown>>;
    }> = [];
    let fallbackToolIdx = 0;
    const pendingSyntheticIdsByName = new Map<string, string[]>();
    const pendingSyntheticIds: string[] = [];
    for (const c of toContents(request.contents)) {
      const role = c.role === 'model' ? 'assistant' : 'user';
      const blocks: Array<Record<string, unknown>> = [];
      for (const p of c.parts ?? []) {
        if (typeof p === 'string') {
          blocks.push({ type: 'text', text: p });
        } else if ('text' in p && p.text !== undefined) {
          if (p.thought) {
            const sig =
              'thoughtSignature' in p &&
              typeof p.thoughtSignature === 'string' &&
              p.thoughtSignature
                ? p.thoughtSignature
                : undefined;
            // Anthropic /v1/messages requires signature on replayed thinking blocks.
            if (sig) {
              blocks.push({
                type: 'thinking',
                thinking: p.text,
                signature: sig,
              });
            }
          } else {
            blocks.push({ type: 'text', text: p.text });
          }
        } else if ('functionCall' in p && p.functionCall) {
          const toolId = p.functionCall.id || `tool_${fallbackToolIdx++}`;
          if (!p.functionCall.id) {
            pendingSyntheticIds.push(toolId);
            if (p.functionCall.name) {
              const queue =
                pendingSyntheticIdsByName.get(p.functionCall.name) ?? [];
              queue.push(toolId);
              pendingSyntheticIdsByName.set(p.functionCall.name, queue);
            }
          }
          blocks.push({
            type: 'tool_use',
            id: toolId,
            name: p.functionCall.name ?? '',
            input: p.functionCall.args ?? {},
          });
        } else if ('inlineData' in p && p.inlineData?.data) {
          const mime = p.inlineData.mimeType || 'image/png';
          if (mime.startsWith('image/')) {
            blocks.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: mime,
                data: p.inlineData.data,
              },
            });
          } else {
            blocks.push({
              type: 'text',
              text: `[Attached ${mime} data (${p.inlineData.data.length} base64 chars)]`,
            });
          }
        } else if ('fileData' in p && p.fileData?.fileUri) {
          blocks.push({
            type: 'text',
            text: `[Attached file: ${p.fileData.fileUri}${p.fileData.mimeType ? ` (${p.fileData.mimeType})` : ''}]`,
          });
        } else if ('functionResponse' in p && p.functionResponse) {
          const toolUseId =
            p.functionResponse.id ||
            consumeSyntheticToolId(
              p.functionResponse.name,
              pendingSyntheticIdsByName,
              pendingSyntheticIds,
            ) ||
            `tool_${fallbackToolIdx++}`;
          const nestedParts = p.functionResponse.parts;
          if (Array.isArray(nestedParts) && nestedParts.length > 0) {
            const contentBlocks: Array<Record<string, unknown>> = [
              {
                type: 'text',
                text: JSON.stringify(p.functionResponse.response ?? {}),
              },
            ];
            for (const np of nestedParts) {
              if (np.text !== undefined) {
                contentBlocks.push({ type: 'text', text: np.text });
              } else if (np.inlineData?.data) {
                const mime = np.inlineData.mimeType || 'image/png';
                if (mime.startsWith('image/')) {
                  contentBlocks.push({
                    type: 'image',
                    source: {
                      type: 'base64',
                      media_type: mime,
                      data: np.inlineData.data,
                    },
                  });
                } else {
                  contentBlocks.push({
                    type: 'text',
                    text: `[Attached ${mime} data (${np.inlineData.data.length} base64 chars)]`,
                  });
                }
              }
            }
            blocks.push({
              type: 'tool_result',
              tool_use_id: toolUseId,
              content: contentBlocks,
            });
          } else {
            blocks.push({
              type: 'tool_result',
              tool_use_id: toolUseId,
              content: JSON.stringify(p.functionResponse.response ?? {}),
            });
          }
        }
      }
      if (blocks.length > 0) {
        const orderedBlocks =
          role === 'user'
            ? [
                ...blocks.filter((b) => b['type'] === 'tool_result'),
                ...blocks.filter((b) => b['type'] !== 'tool_result'),
              ]
            : blocks;
        const prev = messages[messages.length - 1];
        if (prev && prev.role === role) {
          if (role === 'user') {
            const combined = [...prev.content, ...orderedBlocks];
            prev.content = [
              ...combined.filter((b) => b['type'] === 'tool_result'),
              ...combined.filter((b) => b['type'] !== 'tool_result'),
            ];
          } else {
            prev.content.push(...orderedBlocks);
          }
        } else {
          messages.push({ role, content: orderedBlocks });
        }
      }
    }
    const tools = extractFunctionDeclarations(
      cfg.tools,
      cfg.toolConfig?.functionCallingConfig?.allowedFunctionNames,
    ).map((fn) => ({
      name: fn.name,
      ...(fn.description ? { description: fn.description } : {}),
      input_schema: fn.parameters,
    }));
    const toolChoice =
      tools.length > 0 ? mapAnthropicToolChoice(cfg.toolConfig) : undefined;
    return {
      model: resolveModelName(request.model, this.model),
      max_tokens: cfg.maxOutputTokens ?? 8192,
      messages,
      stream,
      ...(sys ? { system: sys } : {}),
      ...(cfg.temperature !== undefined
        ? { temperature: cfg.temperature }
        : {}),
      ...(cfg.topP !== undefined ? { top_p: cfg.topP } : {}),
      ...(cfg.stopSequences?.length
        ? { stop_sequences: cfg.stopSequences }
        : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(toolChoice ? { tool_choice: toolChoice } : {}),
    };
  }

  async generateContent(
    request: GenerateContentParameters,
    _userPromptId: string,
    _role: LlmRole,
  ): Promise<GenerateContentResponse> {
    const init: RequestInit & { dispatcher?: ProxyAgent } = {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(this.buildBody(request, false)),
      ...(request.config?.abortSignal
        ? { signal: request.config.abortSignal }
        : {}),
      ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
    };
    const res = await this.fetchImpl(
      buildProviderEndpointUrl(this.baseUrl, '/messages'),
      init,
    );
    if (!res.ok) {
      await throwProtocolError(res, 'Anthropic', this.apiKey);
    }
    const raw: unknown = await res.json();
    const json = isPlainRecord(raw) ? raw : {};
    const blocks = getArray(json, 'content');
    const parts: Part[] = [];
    for (const block of blocks) {
      if (!isPlainRecord(block)) continue;
      const blockType = getString(block, 'type');
      const textVal = getString(block, 'text');
      const thinkingVal = getString(block, 'thinking');
      const nameVal = getString(block, 'name');
      if (blockType === 'text' && textVal !== undefined) {
        parts.push({ text: textVal });
      } else if (blockType === 'thinking' && thinkingVal !== undefined) {
        const sig = getString(block, 'signature');
        parts.push({
          text: thinkingVal,
          thought: true,
          ...(sig ? { thoughtSignature: sig } : {}),
        });
      } else if (blockType === 'tool_use' && nameVal !== undefined) {
        const rawInput = block['input'];
        const args = isPlainRecord(rawInput)
          ? rawInput
          : rawInput === undefined
            ? {}
            : { _raw: JSON.stringify(rawInput) };
        parts.push({
          functionCall: {
            id: getString(block, 'id'),
            name: nameVal,
            args,
          },
        });
      }
    }
    const usageObj = getRecord(json, 'usage');
    const finish =
      mapAnthropicStopReason(getString(json, 'stop_reason')) ??
      FinishReason.STOP;
    return makeResponse(parts, finish, {
      input: usageObj ? getNumber(usageObj, 'input_tokens') : undefined,
      output: usageObj ? getNumber(usageObj, 'output_tokens') : undefined,
    });
  }

  async generateContentStream(
    request: GenerateContentParameters,
    _userPromptId: string,
    _role: LlmRole,
  ): Promise<AsyncGenerator<GenerateContentResponse>> {
    const url = buildProviderEndpointUrl(this.baseUrl, '/messages');
    const abortSignal = request.config?.abortSignal;
    const apiKeyForRedaction = this.apiKey;
    const init: RequestInit & { dispatcher?: ProxyAgent } = {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(this.buildBody(request, true)),
      ...(abortSignal ? { signal: abortSignal } : {}),
      ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
    };
    const res = await this.fetchImpl(url, init);
    if (!res.ok) {
      await throwProtocolError(res, 'Anthropic stream', this.apiKey);
    }
    if (!res.body) {
      const safeHeaders = extractSafeRateLimitHeaders(res.headers);
      throw new ApiError({
        message: `Anthropic stream error ${res.status}: empty body`,
        status: res.status,
        ...(safeHeaders ? { headers: safeHeaders } : {}),
      });
    }
    const responseBody = res.body;

    async function* gen(): AsyncGenerator<GenerateContentResponse> {
      const reader = responseBody.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const toolBlocks = new Map<
        number,
        { id: string; name: string; inputJson: string; closed: boolean }
      >();
      const thinkingBlocks = new Map<
        number,
        { text: string; signature: string }
      >();
      let inputTokens = 0;
      let outputTokens = 0;
      let finish: FinishReason | undefined = undefined;

      const processLine = function* (
        line: string,
      ): Generator<GenerateContentResponse> {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          return;
        }
        if (!isPlainRecord(parsed)) return;
        const eventType = getString(parsed, 'type');
        const msg = getRecord(parsed, 'message');
        const idxVal = getNumber(parsed, 'index');
        const delta = getRecord(parsed, 'delta');
        if (eventType === 'error') {
          const errObj = getRecord(parsed, 'error');
          const errMsg =
            (errObj ? getString(errObj, 'message') : undefined) ??
            getString(parsed, 'message') ??
            data;
          throw new ApiError({
            message: `Anthropic stream error: ${redactSecret(errMsg, apiKeyForRedaction)}`,
            status: 500,
          });
        }
        if (eventType === 'message_start' && msg) {
          const u = getRecord(msg, 'usage');
          const inp = u ? getNumber(u, 'input_tokens') : undefined;
          if (inp !== undefined) inputTokens = inp;
        } else if (
          eventType === 'content_block_start' &&
          idxVal !== undefined
        ) {
          const cb = getRecord(parsed, 'content_block');
          const cbType = cb ? getString(cb, 'type') : undefined;
          const cbName = cb ? getString(cb, 'name') : undefined;
          if (cb && cbType === 'tool_use' && cbName !== undefined) {
            toolBlocks.set(idxVal, {
              id: getString(cb, 'id') ?? `tool_${idxVal}`,
              name: cbName,
              inputJson: '',
              closed: false,
            });
          } else if (cb && cbType === 'thinking') {
            thinkingBlocks.set(idxVal, {
              text: getString(cb, 'thinking') ?? '',
              signature: getString(cb, 'signature') ?? '',
            });
          }
        } else if (eventType === 'content_block_stop' && idxVal !== undefined) {
          const entry = toolBlocks.get(idxVal);
          if (entry) entry.closed = true;
          const thinking = thinkingBlocks.get(idxVal);
          if (thinking) {
            thinkingBlocks.delete(idxVal);
            if (thinking.text || thinking.signature) {
              yield makeResponse(
                [
                  {
                    text: thinking.text,
                    thought: true,
                    ...(thinking.signature
                      ? { thoughtSignature: thinking.signature }
                      : {}),
                  },
                ],
                undefined,
              );
            }
          }
        } else if (eventType === 'content_block_delta' && delta) {
          const deltaType = getString(delta, 'type');
          const deltaText = getString(delta, 'text');
          const deltaThinking = getString(delta, 'thinking');
          const deltaSignature = getString(delta, 'signature');
          const partialJson = getString(delta, 'partial_json');
          if (deltaType === 'text_delta' && deltaText !== undefined) {
            yield makeResponse([{ text: deltaText }], undefined);
          } else if (
            deltaType === 'thinking_delta' &&
            deltaThinking !== undefined
          ) {
            if (idxVal !== undefined) {
              const entry = thinkingBlocks.get(idxVal) ?? {
                text: '',
                signature: '',
              };
              entry.text += deltaThinking;
              thinkingBlocks.set(idxVal, entry);
            } else {
              yield makeResponse(
                [{ text: deltaThinking, thought: true }],
                undefined,
              );
            }
          } else if (
            deltaType === 'signature_delta' &&
            deltaSignature !== undefined &&
            idxVal !== undefined
          ) {
            const entry = thinkingBlocks.get(idxVal) ?? {
              text: '',
              signature: '',
            };
            entry.signature += deltaSignature;
            thinkingBlocks.set(idxVal, entry);
          } else if (
            deltaType === 'input_json_delta' &&
            partialJson !== undefined &&
            idxVal !== undefined
          ) {
            const entry = toolBlocks.get(idxVal);
            if (entry) entry.inputJson += partialJson;
          }
        } else if (eventType === 'message_delta') {
          if (delta) {
            const mapped = mapAnthropicStopReason(
              getString(delta, 'stop_reason'),
            );
            if (mapped) {
              finish = mapped;
            }
          }
          const u = getRecord(parsed, 'usage');
          const outTok = u ? getNumber(u, 'output_tokens') : undefined;
          if (outTok !== undefined) outputTokens = outTok;
        }
      };

      const onAbort = () => {
        void reader.cancel();
      };
      abortSignal?.addEventListener('abort', onAbort, { once: true });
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

      for (const [, thinking] of [...thinkingBlocks.entries()].sort(
        (a, b) => a[0] - b[0],
      )) {
        if (thinking.text || thinking.signature) {
          yield makeResponse(
            [
              {
                text: thinking.text,
                thought: true,
                ...(thinking.signature
                  ? { thoughtSignature: thinking.signature }
                  : {}),
              },
            ],
            undefined,
          );
        }
      }
      const toolParts: Part[] = [...toolBlocks.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, tb]) => {
          let args: Record<string, unknown> = {};
          try {
            const parsedArgs: unknown = JSON.parse(tb.inputJson || '{}');
            if (isPlainRecord(parsedArgs)) {
              args = tb.closed
                ? parsedArgs
                : { ...parsedArgs, _incomplete: true };
            } else {
              args = tb.closed
                ? { _raw: tb.inputJson }
                : { _raw: tb.inputJson, _incomplete: true };
            }
          } catch {
            args = tb.closed
              ? { _raw: tb.inputJson }
              : { _raw: tb.inputJson, _incomplete: true };
          }
          return {
            functionCall: { id: tb.id, name: tb.name, args },
          };
        });
      yield makeResponse(toolParts, finish ?? FinishReason.STOP, {
        input: inputTokens,
        output: outputTokens,
      });
    }

    return gen();
  }

  async countTokens(
    request: CountTokensParameters,
  ): Promise<CountTokensResponse> {
    return estimateTokenCount(request);
  }

  async embedContent(
    _request: EmbedContentParameters,
  ): Promise<EmbedContentResponse> {
    throw new ApiError({
      message: 'Anthropic protocol does not expose an embeddings endpoint.',
      status: 501,
    });
  }
}

/** OpenAI Responses API adapter (`/responses`). */
export class OpenAIResponsesContentGenerator implements ContentGenerator {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly customHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly dispatcher?: ProxyAgent;

  constructor(options: ProtocolGeneratorOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.customHeaders = options.headers ?? {};
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (options.proxy && !options.fetchImpl) {
      this.dispatcher = new ProxyAgent(options.proxy);
    }
  }

  private buildHeaders(): Record<string, string> {
    return mergeHeadersCaseInsensitive(
      { 'Content-Type': 'application/json' },
      this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : undefined,
      this.customHeaders,
    );
  }

  private buildBody(
    request: GenerateContentParameters,
    stream: boolean,
  ): Record<string, unknown> {
    const cfg = request.config ?? {};
    const instructions = extractSystemText(cfg.systemInstruction);
    const input: Array<Record<string, unknown>> = [];
    let fallbackCallIdx = 0;
    const pendingCallIdsByName = new Map<string, string[]>();
    const pendingCallIds: string[] = [];
    for (const c of toContents(request.contents)) {
      const role = c.role === 'model' ? 'assistant' : 'user';
      for (const p of c.parts ?? []) {
        if (typeof p === 'string') {
          input.push({ role, content: p });
        } else if ('text' in p && p.text !== undefined && !p.thought) {
          input.push({ role, content: p.text });
        } else if ('functionCall' in p && p.functionCall) {
          const callId = p.functionCall.id || `call_${fallbackCallIdx++}`;
          if (!p.functionCall.id) {
            pendingCallIds.push(callId);
            if (p.functionCall.name) {
              const queue = pendingCallIdsByName.get(p.functionCall.name) ?? [];
              queue.push(callId);
              pendingCallIdsByName.set(p.functionCall.name, queue);
            }
          }
          input.push({
            type: 'function_call',
            call_id: callId,
            name: p.functionCall.name ?? '',
            arguments: JSON.stringify(p.functionCall.args ?? {}),
          });
        } else if ('inlineData' in p && p.inlineData?.data) {
          const mime = p.inlineData.mimeType || 'image/png';
          if (mime.startsWith('image/')) {
            input.push({
              role,
              content: [
                {
                  type: 'input_image',
                  image_url: `data:${mime};base64,${p.inlineData.data}`,
                },
              ],
            });
          } else {
            input.push({
              role,
              content: `[Attached ${mime} data (${p.inlineData.data.length} base64 chars)]`,
            });
          }
        } else if ('fileData' in p && p.fileData?.fileUri) {
          const mime = p.fileData.mimeType;
          if (mime && mime.startsWith('image/')) {
            input.push({
              role,
              content: [
                {
                  type: 'input_image',
                  image_url: p.fileData.fileUri,
                },
              ],
            });
          } else {
            input.push({
              role,
              content: `[Attached file: ${p.fileData.fileUri}${mime ? ` (${mime})` : ''}]`,
            });
          }
        } else if ('functionResponse' in p && p.functionResponse) {
          const callId =
            p.functionResponse.id ||
            consumeSyntheticToolId(
              p.functionResponse.name,
              pendingCallIdsByName,
              pendingCallIds,
            ) ||
            `call_${fallbackCallIdx++}`;
          const nestedParts = p.functionResponse.parts;
          const basePayload = p.functionResponse.response ?? {};
          const output =
            Array.isArray(nestedParts) && nestedParts.length > 0
              ? JSON.stringify({
                  ...basePayload,
                  _parts: nestedParts.map((np) =>
                    np.text !== undefined
                      ? { text: np.text }
                      : np.inlineData?.data
                        ? {
                            inlineData: np.inlineData.mimeType || 'binary',
                            size: np.inlineData.data.length,
                          }
                        : { part: 'attached' },
                  ),
                })
              : JSON.stringify(basePayload);
          input.push({
            type: 'function_call_output',
            call_id: callId,
            output,
          });
        }
      }
    }
    const effectiveModel = resolveModelName(request.model, this.model);
    const tools = extractFunctionDeclarations(
      cfg.tools,
      cfg.toolConfig?.functionCallingConfig?.allowedFunctionNames,
    ).map((fn) => ({
      type: 'function',
      name: fn.name,
      ...(fn.description ? { description: fn.description } : {}),
      parameters: fn.parameters,
    }));
    const toolChoice =
      tools.length > 0
        ? mapOpenAIResponsesToolChoice(cfg.toolConfig)
        : undefined;
    const includeTemperature =
      cfg.temperature !== undefined &&
      !isOpenAIResponsesReasoningModel(effectiveModel);
    return {
      model: effectiveModel,
      input,
      stream,
      ...(instructions ? { instructions } : {}),
      ...(cfg.maxOutputTokens !== undefined
        ? { max_output_tokens: cfg.maxOutputTokens }
        : {}),
      ...(includeTemperature ? { temperature: cfg.temperature } : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(toolChoice ? { tool_choice: toolChoice } : {}),
    };
  }

  async generateContent(
    request: GenerateContentParameters,
    _userPromptId: string,
    _role: LlmRole,
  ): Promise<GenerateContentResponse> {
    const init: RequestInit & { dispatcher?: ProxyAgent } = {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(this.buildBody(request, false)),
      ...(request.config?.abortSignal
        ? { signal: request.config.abortSignal }
        : {}),
      ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
    };
    const res = await this.fetchImpl(
      buildProviderEndpointUrl(this.baseUrl, '/responses'),
      init,
    );
    if (!res.ok) {
      await throwProtocolError(res, 'OpenAI Responses', this.apiKey);
    }
    const raw: unknown = await res.json();
    const json = isPlainRecord(raw) ? raw : {};
    const outputs = getArray(json, 'output');
    const parts: Part[] = [];
    for (const item of outputs) {
      if (!isPlainRecord(item)) continue;
      const itemType = getString(item, 'type');
      const itemName = getString(item, 'name');
      if (itemType === 'message') {
        for (const c of getArray(item, 'content')) {
          const cText = isPlainRecord(c) ? getString(c, 'text') : undefined;
          if (cText !== undefined) {
            parts.push({ text: cText });
          }
        }
      } else if (itemType === 'function_call' && itemName !== undefined) {
        let args: Record<string, unknown> = {};
        const rawArgs = getString(item, 'arguments');
        if (rawArgs !== undefined) {
          try {
            const parsed: unknown = JSON.parse(rawArgs);
            if (isPlainRecord(parsed)) {
              args = parsed;
            } else {
              args = { _raw: rawArgs };
            }
          } catch {
            args = { _raw: rawArgs };
          }
        }
        parts.push({
          functionCall: {
            id: getString(item, 'call_id'),
            name: itemName,
            args,
          },
        });
      }
    }
    const usageObj = getRecord(json, 'usage');
    const respStatus = getString(json, 'status');
    const finish =
      respStatus === 'incomplete'
        ? FinishReason.MAX_TOKENS
        : respStatus === 'failed'
          ? FinishReason.OTHER
          : FinishReason.STOP;
    return makeResponse(parts, finish, {
      input: usageObj ? getNumber(usageObj, 'input_tokens') : undefined,
      output: usageObj ? getNumber(usageObj, 'output_tokens') : undefined,
    });
  }

  async generateContentStream(
    request: GenerateContentParameters,
    _userPromptId: string,
    _role: LlmRole,
  ): Promise<AsyncGenerator<GenerateContentResponse>> {
    const url = buildProviderEndpointUrl(this.baseUrl, '/responses');
    const abortSignal = request.config?.abortSignal;
    const apiKeyForRedaction = this.apiKey;
    const init: RequestInit & { dispatcher?: ProxyAgent } = {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(this.buildBody(request, true)),
      ...(abortSignal ? { signal: abortSignal } : {}),
      ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
    };
    const res = await this.fetchImpl(url, init);
    if (!res.ok) {
      await throwProtocolError(res, 'OpenAI Responses stream', this.apiKey);
    }
    if (!res.body) {
      const safeHeaders = extractSafeRateLimitHeaders(res.headers);
      throw new ApiError({
        message: `OpenAI Responses stream error ${res.status}: empty body`,
        status: res.status,
        ...(safeHeaders ? { headers: safeHeaders } : {}),
      });
    }
    const responseBody = res.body;

    async function* gen(): AsyncGenerator<GenerateContentResponse> {
      const reader = responseBody.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const fnCalls = new Map<
        string,
        { callId: string; name: string; args: string; closed: boolean }
      >();
      let usage: { input?: number; output?: number } | undefined;
      let finish: FinishReason | undefined = undefined;

      const processLine = function* (
        line: string,
      ): Generator<GenerateContentResponse> {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          return;
        }
        if (!isPlainRecord(parsed)) return;
        const type = getString(parsed, 'type');
        const deltaStr = getString(parsed, 'delta');
        const item = getRecord(parsed, 'item');
        const itemId = getString(parsed, 'item_id');
        const responseObj = getRecord(parsed, 'response');
        if (type === 'error' || getRecord(parsed, 'error')) {
          const errObj = getRecord(parsed, 'error');
          const errMsg =
            (errObj ? getString(errObj, 'message') : undefined) ??
            getString(parsed, 'message') ??
            data;
          throw new ApiError({
            message: `OpenAI Responses stream error: ${redactSecret(errMsg, apiKeyForRedaction)}`,
            status: (errObj ? getNumber(errObj, 'code') : undefined) ?? 500,
          });
        }
        if (type === 'response.failed') {
          const errObj = responseObj
            ? getRecord(responseObj, 'error')
            : undefined;
          const errMsg =
            (errObj ? getString(errObj, 'message') : undefined) ??
            (responseObj ? getString(responseObj, 'status') : undefined) ??
            data;
          throw new ApiError({
            message: `OpenAI Responses stream failed: ${redactSecret(errMsg, apiKeyForRedaction)}`,
            status: (errObj ? getNumber(errObj, 'code') : undefined) ?? 500,
          });
        }
        if (type === 'response.output_text.delta' && deltaStr !== undefined) {
          yield makeResponse([{ text: deltaStr }], undefined);
        } else if (type === 'response.output_item.added' && item) {
          const addedId = getString(item, 'id');
          if (
            getString(item, 'type') === 'function_call' &&
            addedId !== undefined
          ) {
            fnCalls.set(addedId, {
              callId: getString(item, 'call_id') ?? addedId,
              name: getString(item, 'name') ?? '',
              args: '',
              closed: false,
            });
          }
        } else if (
          type === 'response.function_call_arguments.delta' &&
          itemId !== undefined &&
          deltaStr !== undefined
        ) {
          const entry = fnCalls.get(itemId);
          if (entry) entry.args += deltaStr;
        } else if (
          type === 'response.function_call_arguments.done' &&
          itemId !== undefined
        ) {
          const entry = fnCalls.get(itemId);
          const doneArgs = getString(parsed, 'arguments');
          if (entry) {
            if (doneArgs !== undefined) entry.args = doneArgs;
            entry.closed = true;
          }
        } else if (type === 'response.output_item.done' && item) {
          const doneId = getString(item, 'id');
          if (doneId !== undefined) {
            const entry = fnCalls.get(doneId);
            if (entry) {
              const doneArgs = getString(item, 'arguments');
              if (doneArgs !== undefined && !entry.args) {
                entry.args = doneArgs;
              }
              entry.closed = true;
            } else if (getString(item, 'type') === 'function_call') {
              fnCalls.set(doneId, {
                callId: getString(item, 'call_id') ?? doneId,
                name: getString(item, 'name') ?? '',
                args: getString(item, 'arguments') ?? '',
                closed: true,
              });
            }
          }
        } else if (type === 'response.incomplete') {
          finish = FinishReason.MAX_TOKENS;
          if (responseObj) {
            const u = getRecord(responseObj, 'usage');
            if (u) {
              usage = {
                input: getNumber(u, 'input_tokens'),
                output: getNumber(u, 'output_tokens'),
              };
            }
          }
        } else if (type === 'response.completed' && responseObj) {
          const respStatus = getString(responseObj, 'status');
          finish =
            respStatus === 'incomplete'
              ? FinishReason.MAX_TOKENS
              : FinishReason.STOP;
          const u = getRecord(responseObj, 'usage');
          if (u) {
            usage = {
              input: getNumber(u, 'input_tokens'),
              output: getNumber(u, 'output_tokens'),
            };
          }
        }
      };

      const onAbort = () => {
        void reader.cancel();
      };
      abortSignal?.addEventListener('abort', onAbort, { once: true });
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

      const toolParts: Part[] = [...fnCalls.values()].map((fc) => {
        let args: Record<string, unknown> = {};
        try {
          const parsed: unknown = JSON.parse(fc.args || '{}');
          if (isPlainRecord(parsed)) {
            args = fc.closed ? parsed : { ...parsed, _incomplete: true };
          } else {
            args = fc.closed
              ? { _raw: fc.args }
              : { _raw: fc.args, _incomplete: true };
          }
        } catch {
          args = fc.closed
            ? { _raw: fc.args }
            : { _raw: fc.args, _incomplete: true };
        }
        return { functionCall: { id: fc.callId, name: fc.name, args } };
      });
      yield makeResponse(toolParts, finish ?? FinishReason.STOP, usage);
    }

    return gen();
  }

  async countTokens(
    request: CountTokensParameters,
  ): Promise<CountTokensResponse> {
    return estimateTokenCount(request);
  }

  async embedContent(
    _request: EmbedContentParameters,
  ): Promise<EmbedContentResponse> {
    throw new ApiError({
      message:
        'OpenAI Responses protocol does not expose an embeddings endpoint.',
      status: 501,
    });
  }
}
