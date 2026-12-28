import type { Content, Part } from '@m31a/genai';
import { createHash } from 'node:crypto';
import type { Config } from '../config/config.js';
import type { M31aChat } from '../core/m31aChat.js';
import { type ChatCompressionInfo, CompressionStatus } from '../core/turn.js';
import { tokenLimit } from '../core/tokenLimits.js';
import { getCompressionPrompt } from '../core/prompts.js';
import { getResponseText } from '../utils/partUtils.js';
import { logChatCompression } from '../telemetry/loggers.js';
import { makeChatCompressionEvent, LlmRole } from '../telemetry/types.js';
import {
  saveTruncatedToolOutput,
  formatTruncatedToolOutput,
} from '../utils/fileUtils.js';
import { debugLogger } from '../utils/debugLogger.js';
import { getInitialChatHistory } from '../utils/environmentContext.js';
import {
  calculateRequestTokenCount,
  estimateTokenCountFloatSync,
  estimateTokenCountSync,
} from '../utils/tokenCalculation.js';
import { PreCompressTrigger } from '../hooks/types.js';
import { appendClarificationPreservation } from '../prompts/clarification.js';
import {
  appendTaskStatePreservation,
  extractLatestTaskStateBlockFromHistory,
} from '../services/taskExecutionController.js';

/**
 * Default threshold for compression token count as a fraction of the model's
 * token limit. If the chat history exceeds this threshold, it will be compressed.
 */
export const DEFAULT_COMPRESSION_TOKEN_THRESHOLD = 0.5;

/**
 * Number of recent tool response turns that must be preserved at full fidelity.
 */
export const RECENT_TURNS_PROTECTED = 3;

/**
 * Tools that retrieve file content, documentation, or search results whose outputs
 * are essential for multi-step reasoning and must be exempted from collapsing into snippets.
 * `ask_user` is exempt for a different reason: its answers are authoritative
 * user decisions (full question + verbatim answer), not bulk tool output.
 */
export const RETRIEVAL_TOOL_NAMES_EXEMPT_FROM_COLLAPSE: ReadonlySet<string> =
  new Set([
    'ask_user',
    'read_file',
    'read_many_files',
    'get_internal_docs',
    'read_mcp_resource',
    'grep',
    'grep_search',
    'rip_grep',
    'glob',
    'search_file_content',
    'find_files',
  ]);

export function isExemptRetrievalTool(
  toolName?: string,
  exemptTools: ReadonlySet<string> = RETRIEVAL_TOOL_NAMES_EXEMPT_FROM_COLLAPSE,
): boolean {
  if (!toolName) {
    return false;
  }
  const normalized = toolName.toLowerCase();
  if (exemptTools.has(normalized)) {
    return true;
  }
  return (
    normalized.endsWith('read_file') ||
    normalized.endsWith('read_files') ||
    normalized.endsWith('read_many_files') ||
    normalized.endsWith('read_resource')
  );
}

export const COLLAPSED_FUNCTION_RESPONSE_MAX_BYTES = 2048; // 2 KB

/**
 * Maximum cumulative bytes of older retrieval tool outputs (beyond the recent protected
 * turns) that may remain uncollapsed before older retrieval turns are also collapsed.
 */
export const MAX_EXEMPT_RETRIEVAL_HISTORY_BYTES = 64 * 1024; // 64 KB

/**
 * History byte size threshold at which older function responses are collapsed
 * even if estimated token counts have not yet reached the model compression threshold.
 */
export const COLLAPSE_HISTORY_BYTE_THRESHOLD = 256 * 1024; // 256 KB

const OMITTED_BINARY_MESSAGE =
  '[Binary content omitted from previous turn to conserve memory]';

export const MAX_STATE_SNAPSHOT_BYTES = 256 * 1024;

/**
 * Exact verifier output meaning "the first-pass snapshot needs no changes".
 * Letting the verifier emit this sentinel instead of repeating the full
 * snapshot keeps the no-change path (the common case) to a handful of
 * output tokens rather than a second full-snapshot generation.
 */
export const COMPRESSION_VERIFIED_NO_CHANGES = 'VERIFIED_NO_CHANGES';
const REQUIRED_STATE_SNAPSHOT_SECTIONS = [
  'overall_goal',
  'active_constraints',
  'key_knowledge',
  'artifact_trail',
  'file_system_state',
  'recent_actions',
  'task_state',
] as const;

/**
 * Validate the legacy snapshot envelope before replacing any source history.
 * This is a deterministic structural check, not a claim that model output is
 * semantically faithful to its source transcript.
 */
export function isValidStateSnapshot(snapshot: string): boolean {
  const source = snapshot.trim();
  if (!source || Buffer.byteLength(source, 'utf8') > MAX_STATE_SNAPSHOT_BYTES) {
    return false;
  }

  const xml = source.replace(/<!--[\s\S]*?-->/g, '');
  if (xml.includes('<!--')) return false;

  const tagPattern = /<(\/)?([A-Za-z_][A-Za-z0-9_.:-]*)(?:\s[^<>]*?)?(\/?)>/g;
  const stack: string[] = [];
  const seenSections = new Set<string>();
  let rootCount = 0;
  let rootClosed = false;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagPattern.exec(xml)) !== null) {
    const textBeforeTag = xml.slice(lastIndex, match.index);
    if (textBeforeTag.includes('<')) return false;
    if (stack.length === 0 && textBeforeTag.trim()) return false;

    const isClosing = Boolean(match[1]);
    const tagName = match[2];
    const isSelfClosing = Boolean(match[3]);

    if (isClosing) {
      if (isSelfClosing || stack.at(-1) !== tagName) return false;
      stack.pop();
      if (tagName === 'state_snapshot' && stack.length === 0) {
        rootClosed = true;
      }
    } else {
      if (stack.length === 0) {
        if (tagName !== 'state_snapshot' || rootCount > 0 || rootClosed) {
          return false;
        }
        rootCount++;
      } else if (stack.length === 1) {
        if (
          !(REQUIRED_STATE_SNAPSHOT_SECTIONS as readonly string[]).includes(
            tagName,
          ) ||
          seenSections.has(tagName)
        ) {
          return false;
        }
        seenSections.add(tagName);
      }

      if (!isSelfClosing) {
        stack.push(tagName);
      } else if (stack.length === 0 && tagName === 'state_snapshot') {
        rootClosed = true;
      }
    }

    lastIndex = tagPattern.lastIndex;
  }

  const trailingText = xml.slice(lastIndex);
  if (trailingText.includes('<') || trailingText.trim()) return false;
  if (rootCount !== 1 || !rootClosed || stack.length !== 0) return false;
  if (
    REQUIRED_STATE_SNAPSHOT_SECTIONS.some(
      (section) => !seenSections.has(section),
    )
  ) {
    return false;
  }

  const goal = source.match(
    /<overall_goal\b[^>]*>([\s\S]*?)<\/overall_goal>/,
  )?.[1];
  return Boolean(goal && goal.replace(/<[^>]+>/g, '').trim());
}

/**
 * Computes the total byte size of text and payload content across all turns in history.
 */
export function calculateHistoryByteSize(history: readonly Content[]): number {
  let bytes = 0;
  for (const turn of history) {
    if (turn.parts) {
      for (const part of turn.parts) {
        if (part.text) {
          bytes += Buffer.byteLength(part.text, 'utf8');
        }
        if (part.functionResponse?.response) {
          const resp = part.functionResponse.response;
          if (typeof resp === 'string') {
            bytes += Buffer.byteLength(resp, 'utf8');
          } else if (typeof resp === 'object' && resp !== null) {
            try {
              bytes += Buffer.byteLength(JSON.stringify(resp), 'utf8');
            } catch {
              // ignore JSON errors
            }
          }
        }
        if (part.functionResponse?.parts) {
          for (const nestedPart of part.functionResponse.parts) {
            if (nestedPart && typeof nestedPart === 'object') {
              if (
                'text' in nestedPart &&
                typeof nestedPart.text === 'string' &&
                nestedPart.text
              ) {
                bytes += Buffer.byteLength(nestedPart.text, 'utf8');
              }
              if (nestedPart.inlineData?.data) {
                bytes += Buffer.byteLength(nestedPart.inlineData.data, 'utf8');
              }
            }
          }
        }
        if (part.inlineData?.data) {
          bytes += Buffer.byteLength(part.inlineData.data, 'utf8');
        }
      }
    }
  }
  return bytes;
}

const defaultGraphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: 'grapheme',
});

/**
 * Collapses detailed logs in older functionResponse payloads from completed previous turns.
 * The most recent N tool response turns (default 3) and recent retrieval tools (within
 * MAX_EXEMPT_RETRIEVAL_HISTORY_BYTES) are preserved intact for immediate context fidelity
 * and multi-step reasoning.
 */
export function collapseOlderFunctionResponses(
  history: Content[],
  maxBytesPerOldResponse?: number,
  segmenter?: Intl.Segmenter,
  protectedTurns?: number,
  exemptTools?: ReadonlySet<string>,
): Content[];
export function collapseOlderFunctionResponses(
  history: readonly Content[],
  maxBytesPerOldResponse?: number,
  segmenter?: Intl.Segmenter,
  protectedTurns?: number,
  exemptTools?: ReadonlySet<string>,
): readonly Content[];
export function collapseOlderFunctionResponses(
  history: readonly Content[],
  maxBytesPerOldResponse: number = COLLAPSED_FUNCTION_RESPONSE_MAX_BYTES,
  segmenter: Intl.Segmenter = defaultGraphemeSegmenter,
  protectedTurns: number = RECENT_TURNS_PROTECTED,
  exemptTools: ReadonlySet<string> = RETRIEVAL_TOOL_NAMES_EXEMPT_FROM_COLLAPSE,
): readonly Content[] {
  // Find all indices of user messages that contain functionResponse
  const toolIndices: number[] = [];
  for (let i = 0; i < history.length; i++) {
    if (
      history[i].role === 'user' &&
      history[i].parts?.some((p) => !!p.functionResponse)
    ) {
      toolIndices.push(i);
    }
  }

  if (toolIndices.length <= protectedTurns) {
    return history;
  }

  // The last N tool indices represent recent tool turns that must be protected.
  // Only prior tool indices are older completed turns eligible for collapsing.
  const cutoffToolIndex = toolIndices[toolIndices.length - protectedTurns];

  // Prioritize preserving the most recent older retrieval tool turns up to MAX_EXEMPT_RETRIEVAL_HISTORY_BYTES.
  let remainingExemptBytes = MAX_EXEMPT_RETRIEVAL_HISTORY_BYTES;
  const preservedExemptTurns = new Set<number>();
  for (let i = cutoffToolIndex - 1; i >= 0; i--) {
    if (remainingExemptBytes <= 0) {
      break;
    }
    const turn = history[i];
    if (turn.role !== 'user' || !turn.parts) {
      continue;
    }
    const hasExemptPart = turn.parts.some(
      (p) =>
        p.functionResponse &&
        isExemptRetrievalTool(p.functionResponse.name, exemptTools),
    );
    if (!hasExemptPart) {
      continue;
    }
    const turnBytes = calculateHistoryByteSize([turn]);
    if (turnBytes <= remainingExemptBytes) {
      preservedExemptTurns.add(i);
      remainingExemptBytes -= turnBytes;
    } else {
      remainingExemptBytes = 0;
      break;
    }
  }

  const collapseString = (str: string): string => {
    const totalBytes = Buffer.byteLength(str, 'utf8');
    if (totalBytes <= maxBytesPerOldResponse) {
      return str;
    }

    const previewBytes = maxBytesPerOldResponse;
    // Fast-path pure ASCII: byte offset equals character offset (O(1) slice)
    if (totalBytes === str.length) {
      const preview = str.slice(0, previewBytes);
      const omittedBytes = totalBytes - preview.length;
      return `${preview}\n... [Tool output collapsed from previous turn: ${omittedBytes} bytes omitted to conserve memory] ...`;
    }

    const previewParts: string[] = [];
    let currentBytes = 0;

    for (const { segment } of segmenter.segment(str)) {
      const segmentBytes = Buffer.byteLength(segment, 'utf8');
      if (currentBytes + segmentBytes > previewBytes) {
        break;
      }
      previewParts.push(segment);
      currentBytes += segmentBytes;
    }

    const omittedBytes = totalBytes - currentBytes;
    return `${previewParts.join('')}\n... [Tool output collapsed from previous turn: ${omittedBytes} bytes omitted to conserve memory] ...`;
  };

  const collapseValue = (val: unknown): unknown => {
    if (typeof val === 'string') {
      return collapseString(val);
    }

    if (Array.isArray(val)) {
      let arrayModified = false;
      const newVal = val.map((item) => {
        const collapsed = collapseValue(item);
        if (collapsed !== item) {
          arrayModified = true;
        }
        return collapsed;
      });
      return arrayModified ? newVal : val;
    }

    if (typeof val === 'object' && val !== null) {
      const proto: unknown = Object.getPrototypeOf(val);
      if (proto !== Object.prototype && proto !== null) {
        return val;
      }

      let objModified = false;
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) {
        const collapsed = collapseValue(v);
        if (collapsed !== v) {
          objModified = true;
        }
        copy[k] = collapsed;
      }
      return objModified ? copy : val;
    }

    return val;
  };

  let modified = false;
  const newHistory = history.map((content, idx) => {
    // Only process older tool response turns before the protected recent window
    if (idx >= cutoffToolIndex || content.role !== 'user' || !content.parts) {
      return content;
    }

    let partsModified = false;
    const newParts = content.parts.map((part) => {
      if (part.inlineData) {
        partsModified = true;
        return {
          text: OMITTED_BINARY_MESSAGE,
        };
      }

      if (!part.functionResponse?.response) {
        return part;
      }

      const hasNestedParts = Boolean(part.functionResponse.parts?.length);

      // Exempt retrieval and file reading tools from text collapsing while within the exempt byte budget,
      // but still strip any nested multimodal inlineData parts from older turns.
      if (
        isExemptRetrievalTool(part.functionResponse.name, exemptTools) &&
        preservedExemptTurns.has(idx)
      ) {
        if (hasNestedParts) {
          partsModified = true;
          const { parts: _parts, ...cleanFunctionResponse } =
            part.functionResponse;
          return {
            ...part,
            functionResponse: cleanFunctionResponse,
          };
        }
        return part;
      }

      const resp: unknown = part.functionResponse.response;
      const newResp = collapseValue(resp);

      if (newResp !== resp || hasNestedParts) {
        partsModified = true;
        const { parts: _parts, ...cleanFunctionResponse } =
          part.functionResponse;
        return {
          ...part,
          functionResponse: {
            ...cleanFunctionResponse,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
            response: newResp as Record<string, unknown>,
          },
        };
      }

      return part;
    });

    if (partsModified) {
      modified = true;
      return { ...content, parts: newParts };
    }
    return content;
  });

  return modified ? newHistory : history;
}

/**
 * The fraction of the latest chat history to keep. A value of 0.3
 * means that only the last 30% of the chat history will be kept after compression.
 */
const COMPRESSION_PRESERVE_THRESHOLD = 0.3;

/**
 * The budget for function response tokens in the preserved history.
 */
const COMPRESSION_FUNCTION_RESPONSE_TOKEN_BUDGET = 50_000;

/**
 * Returns the index of the oldest item to keep when compressing. May return
 * contents.length which indicates that everything should be compressed.
 *
 * Exported for testing purposes.
 */
export function findCompressSplitPoint(
  contents: Content[],
  fraction: number,
): number {
  if (!Number.isFinite(fraction) || fraction <= 0 || fraction >= 1) {
    throw new Error('Fraction must be between 0 and 1');
  }

  // Weight turns by estimated tokens (not JSON/character length) so the
  // preserved suffix holds the requested token fraction across scripts and
  // content shapes.
  const tokenCounts = contents.map((content) =>
    estimateTokenCountFloatSync(content.parts ?? []),
  );
  const totalTokenCount = tokenCounts.reduce((a, b) => a + b, 0);
  const targetTokenCount = totalTokenCount * fraction;

  let lastSplitPoint = 0; // 0 is always valid (compress nothing)
  let cumulativeTokenCount = 0;
  for (let i = 0; i < contents.length; i++) {
    const content = contents[i];
    if (
      content.role === 'user' &&
      !content.parts?.some((part) => !!part.functionResponse)
    ) {
      if (cumulativeTokenCount >= targetTokenCount) {
        return i;
      }
      lastSplitPoint = i;
    }
    cumulativeTokenCount += tokenCounts[i] ?? 0;
  }

  // We found no split points after targetCharCount.
  // Check if it's safe to compress everything.
  const lastContent = contents[contents.length - 1];
  if (
    lastContent?.role === 'model' &&
    !lastContent?.parts?.some((part) => part.functionCall)
  ) {
    return contents.length;
  }

  // Can't compress everything so just compress at last splitpoint.
  return lastSplitPoint;
}

export function modelStringToModelConfigAlias(_model: string): string {
  return 'chat-compression-default';
}

/**
 * Processes the chat history to ensure function responses don't exceed a specific token budget.
 *
 * This function implements a "Reverse Token Budget" strategy:
 * 1. It iterates through the history from the most recent turn to the oldest.
 * 2. It keeps a running tally of tokens used by function responses.
 * 3. Recent tool outputs are preserved in full to maintain high-fidelity context for the current turn.
 * 4. Once the budget (COMPRESSION_FUNCTION_RESPONSE_TOKEN_BUDGET) is exceeded, any older large
 *    tool responses are truncated to their last 30 lines and saved to a temporary file.
 *
 * This ensures that compression effectively reduces context size even when recent turns
 * contain massive tool outputs (like large grep results or logs).
 */
async function truncateHistoryToBudget(
  history: readonly Content[],
  config: Config,
): Promise<Content[]> {
  let functionResponseTokenCounter = 0;
  const truncatedHistory: Content[] = [];

  // Iterate backwards: newest messages first to prioritize their context.
  for (let i = history.length - 1; i >= 0; i--) {
    const content = history[i];
    const newParts = [];

    if (content.parts) {
      // Process parts of the message backwards as well.
      for (let j = content.parts.length - 1; j >= 0; j--) {
        const part = content.parts[j];

        if (part.functionResponse) {
          const responseObj = part.functionResponse.response;
          // Ensure we have a string representation to truncate.
          // If the response is an object, we try to extract a primary string field (output or content).
          let contentStr: string;
          if (typeof responseObj === 'string') {
            contentStr = responseObj;
          } else if (responseObj && typeof responseObj === 'object') {
            if (
              'output' in responseObj &&
              // eslint-disable-next-line no-restricted-syntax
              typeof responseObj['output'] === 'string'
            ) {
              contentStr = responseObj['output'];
            } else if (
              'content' in responseObj &&
              // eslint-disable-next-line no-restricted-syntax
              typeof responseObj['content'] === 'string'
            ) {
              contentStr = responseObj['content'];
            } else {
              contentStr = JSON.stringify(responseObj, null, 2);
            }
          } else {
            contentStr = JSON.stringify(responseObj, null, 2);
          }

          contentStr = contentStr ?? '';
          const nestedParts: Part[] = part.functionResponse.parts ?? [];
          if (!contentStr && nestedParts.length > 0) {
            contentStr =
              nestedParts
                .map(
                  (p) =>
                    p.text ||
                    (p.inlineData
                      ? `[Inline Data: ${p.inlineData.mimeType}]`
                      : ''),
                )
                .filter(Boolean)
                .join('\n') || JSON.stringify(nestedParts, null, 2);
          }
          const nestedTokens =
            nestedParts.length > 0 ? estimateTokenCountSync(nestedParts) : 0;
          const textTokens = estimateTokenCountSync([{ text: contentStr }]);
          const tokens = textTokens + nestedTokens;

          if (
            functionResponseTokenCounter + tokens >
            COMPRESSION_FUNCTION_RESPONSE_TOKEN_BUDGET
          ) {
            const toolName =
              part.functionResponse.name?.trim() || 'generic_tool';
            // ask_user answers are authoritative requirements: never
            // truncate them to a budget placeholder, whatever the pressure.
            if (
              toolName.toLowerCase() === 'ask_user' ||
              toolName.toLowerCase() === 'ask user'
            ) {
              newParts.unshift(part);
              functionResponseTokenCounter += tokens;
              continue;
            }
            // Nested parts may contain PDFs, images, or structured output.
            // Archive the complete response before replacing it with a pointer.
            if (nestedParts.length > 0) {
              try {
                const archiveContent = JSON.stringify(
                  { functionResponse: part.functionResponse },
                  null,
                  2,
                );
                const { outputFile } = await saveTruncatedToolOutput(
                  archiveContent,
                  toolName,
                  config.getNextCompressionTruncationId(),
                  config.storage.getProjectTempDir(),
                );
                const archiveSha256 = createHash('sha256')
                  .update(archiveContent)
                  .digest('hex');
                const archiveReference = `Tool response archived for recovery. Full response: ${outputFile}\nSHA-256: ${archiveSha256}`;
                const archivedPart: Part = {
                  functionResponse: {
                    id: part.functionResponse.id,
                    name: toolName,
                    response: { output: archiveReference },
                  },
                };
                newParts.unshift(archivedPart);
                functionResponseTokenCounter += estimateTokenCountSync([
                  { text: archiveReference },
                ]);
              } catch (error) {
                // Never replace evidence unless its complete archive is durable.
                debugLogger.debug(
                  'Failed to archive nested tool output:',
                  error,
                );
                newParts.unshift(part);
                functionResponseTokenCounter += tokens;
              }
              continue;
            }
            if (
              part.functionResponse.response !== undefined &&
              functionResponseTokenCounter + textTokens <=
                COMPRESSION_FUNCTION_RESPONSE_TOKEN_BUDGET
            ) {
              newParts.unshift({
                functionResponse: {
                  id: part.functionResponse.id,
                  name: toolName,
                  response: part.functionResponse.response,
                },
              });
              functionResponseTokenCounter += textTokens;
            } else {
              try {
                // Budget exceeded: Truncate this response.
                const { outputFile } = await saveTruncatedToolOutput(
                  contentStr,
                  toolName,
                  config.getNextCompressionTruncationId(),
                  config.storage.getProjectTempDir(),
                );

                const truncatedMessage = formatTruncatedToolOutput(
                  contentStr,
                  outputFile,
                  config.getTruncateToolOutputThreshold(),
                );

                newParts.unshift({
                  functionResponse: {
                    id: part.functionResponse.id,
                    name: toolName,
                    response: { output: truncatedMessage },
                  },
                });

                // Count the small truncated placeholder towards the budget.
                functionResponseTokenCounter += estimateTokenCountSync([
                  { text: truncatedMessage },
                ]);
              } catch (error) {
                // Fallback: if truncation fails, keep the original part to avoid data loss in the chat.
                debugLogger.debug(
                  'Failed to truncate history to budget:',
                  error,
                );
                newParts.unshift(part);
                functionResponseTokenCounter += tokens;
              }
            }
          } else {
            // Within budget: keep the full response.
            functionResponseTokenCounter += tokens;
            newParts.unshift(part);
          }
        } else if (part.inlineData) {
          // Binary content is persisted as JSON so that the exact MIME type
          // and encoded bytes can be recovered without keeping them in prompt.
          try {
            const archiveContent = JSON.stringify({ part }, null, 2);
            const { outputFile } = await saveTruncatedToolOutput(
              archiveContent,
              'binary_payload',
              config.getNextCompressionTruncationId(),
              config.storage.getProjectTempDir(),
            );
            const archiveSha256 = createHash('sha256')
              .update(archiveContent)
              .digest('hex');
            const archiveReference = `[Binary payload archived for recovery. Full payload: ${outputFile}\nSHA-256: ${archiveSha256}]`;
            const archivedPart: Part = { text: archiveReference };
            newParts.unshift(archivedPart);
            functionResponseTokenCounter += estimateTokenCountSync([
              archivedPart,
            ]);
          } catch (error) {
            // Keep exact source content if the disk archive cannot be written.
            debugLogger.debug('Failed to archive binary history part:', error);
            functionResponseTokenCounter += estimateTokenCountSync([part]);
            newParts.unshift(part);
          }
        } else {
          // Non-tool response part: always keep.
          newParts.unshift(part);
        }
      }
    }

    // Reconstruct the message with processed (potentially truncated) parts.
    truncatedHistory.unshift({ ...content, parts: newParts });
  }

  return truncatedHistory;
}

export class ChatCompressionService {
  async compress(
    chat: M31aChat,
    promptId: string,
    force: boolean,
    model: string,
    config: Config,
    hasFailedCompressionAttempt: boolean,
    abortSignal?: AbortSignal,
    prepared?: CompactionPreparation,
  ): Promise<{ newHistory: Content[] | null; info: ChatCompressionInfo }> {
    const compressionStartMs = Date.now();
    const curatedHistory = chat.getHistory(true);

    // Regardless of `force`, don't do anything if the history is empty.
    if (curatedHistory.length === 0) {
      return {
        newHistory: null,
        info: {
          originalTokenCount: 0,
          newTokenCount: 0,
          compressionStatus: CompressionStatus.NOOP,
        },
      };
    }

    // Fire PreCompress hook before compression
    // This fires for both manual and auto compression attempts
    const trigger = force ? PreCompressTrigger.Manual : PreCompressTrigger.Auto;
    await config.getHookSystem()?.firePreCompressEvent(trigger);

    const lastPromptTokenCount = chat.getLastPromptTokenCount();
    let originalTokenCount = lastPromptTokenCount;
    if (originalTokenCount <= 0) {
      let floatSum = 0;
      for (const c of curatedHistory) {
        if (c.parts) {
          floatSum += estimateTokenCountFloatSync(c.parts);
        }
      }
      originalTokenCount = Math.floor(floatSum);
    }

    // Don't compress if not forced and we are under the limit.
    if (!force) {
      const threshold =
        (await config.getCompressionThreshold()) ??
        DEFAULT_COMPRESSION_TOKEN_THRESHOLD;
      const contextOverride = config.getContextWindowOverride?.();
      const effectiveLimit =
        contextOverride !== undefined
          ? tokenLimit(model, contextOverride)
          : tokenLimit(model);
      const isOverModelThreshold =
        originalTokenCount >= threshold * effectiveLimit;

      if (!isOverModelThreshold) {
        return {
          newHistory: null,
          info: {
            originalTokenCount,
            newTokenCount: originalTokenCount,
            compressionStatus: CompressionStatus.NOOP,
          },
        };
      }
    }

    // Use a prepared background compaction only when it still matches the active
    // session, model, and source prefix. Appended messages after the captured
    // source range are preserved below.
    const usablePrepared =
      prepared &&
      !hasFailedCompressionAttempt &&
      !force &&
      isPreparedCompactionValid(
        prepared,
        config.getSessionId?.() ?? '',
        model,
        curatedHistory,
      )
        ? prepared
        : undefined;

    // Apply token-based truncation to the entire history before splitting.
    // This ensures that even the "to compress" portion is within safe limits for the summarization model.
    const truncatedHistory = await truncateHistoryToBudget(
      curatedHistory,
      config,
    );

    // If summarization previously failed (and not forced), we only rely on truncation.
    // We do NOT attempt to invoke the LLM for summarization again to avoid repeated failures/costs.
    if (hasFailedCompressionAttempt && !force) {
      const truncatedTokenCount = estimateTokenCountSync(
        truncatedHistory.flatMap((c) => c.parts || []),
      );

      // If truncation reduced the size, we consider it a successful "compression" (truncation only).
      if (truncatedTokenCount < originalTokenCount) {
        return {
          newHistory: truncatedHistory,
          info: {
            originalTokenCount,
            newTokenCount: truncatedTokenCount,
            compressionStatus: CompressionStatus.CONTENT_TRUNCATED,
          },
        };
      }

      return {
        newHistory: null,
        info: {
          originalTokenCount,
          newTokenCount: originalTokenCount,
          compressionStatus: CompressionStatus.NOOP,
        },
      };
    }

    const splitPoint = usablePrepared
      ? usablePrepared.splitPoint
      : findCompressSplitPoint(
          truncatedHistory,
          1 - COMPRESSION_PRESERVE_THRESHOLD,
        );

    const historyToCompressTruncated = truncatedHistory.slice(0, splitPoint);
    const historyToKeepTruncated = truncatedHistory.slice(splitPoint);

    if (historyToCompressTruncated.length === 0) {
      return {
        newHistory: null,
        info: {
          originalTokenCount,
          newTokenCount: originalTokenCount,
          compressionStatus: CompressionStatus.NOOP,
        },
      };
    }

    let selectedSummary: string;
    let finalSummary: string;
    let summaryMs = 0;
    let verificationMs = 0;

    if (usablePrepared) {
      selectedSummary = usablePrepared.summary;
      finalSummary = usablePrepared.summary;
    } else {
      // High Fidelity Decision: Should we send the original or truncated history to the summarizer?
      const originalHistoryToCompress = curatedHistory.slice(0, splitPoint);
      const originalToCompressTokenCount = estimateTokenCountSync(
        originalHistoryToCompress.flatMap((c) => c.parts || []),
      );

      const contextOverride = config.getContextWindowOverride?.();
      const effectiveLimit =
        contextOverride !== undefined
          ? tokenLimit(model, contextOverride)
          : tokenLimit(model);
      const historyForSummarizer =
        originalToCompressTokenCount < effectiveLimit
          ? originalHistoryToCompress
          : historyToCompressTruncated;

      const generated = await this.generateCompressionSummary(
        historyForSummarizer,
        curatedHistory,
        model,
        config,
        promptId,
        abortSignal,
      );
      if (!generated) {
        return {
          newHistory: null,
          info: {
            originalTokenCount,
            newTokenCount: originalTokenCount,
            compressionStatus:
              CompressionStatus.COMPRESSION_FAILED_EMPTY_SUMMARY,
          },
        };
      }
      selectedSummary = generated.selectedSummary;
      finalSummary = generated.finalSummary;
      summaryMs = generated.summaryMs;
      verificationMs = generated.verificationMs;
    }

    if (
      !finalSummary ||
      Buffer.byteLength(finalSummary, 'utf8') > MAX_STATE_SNAPSHOT_BYTES
    ) {
      logChatCompression(
        config,
        makeChatCompressionEvent({
          tokens_before: originalTokenCount,
          tokens_after: originalTokenCount, // No change since it failed
          duration_ms: Date.now() - compressionStartMs,
          summary_duration_ms: summaryMs,
          verification_duration_ms: verificationMs,
        }),
      );
      return {
        newHistory: null,
        info: {
          originalTokenCount,
          newTokenCount: originalTokenCount,
          compressionStatus: CompressionStatus.COMPRESSION_FAILED_EMPTY_SUMMARY,
        },
      };
    }

    if (!isValidStateSnapshot(selectedSummary)) {
      throw new Error(
        'Internal error: selected compression snapshot was not validated.',
      );
    }

    const extraHistory: Content[] = [
      {
        role: 'user',
        parts: [{ text: finalSummary }],
      },
      {
        role: 'model',
        parts: [{ text: 'Got it. Thanks for the additional context!' }],
      },
      ...historyToKeepTruncated,
    ];

    // Use a shared utility to construct the initial history for an accurate token count.
    const fullNewHistory = await getInitialChatHistory(config, extraHistory);

    const newTokenCount = await calculateRequestTokenCount(
      fullNewHistory.flatMap(
        (c) => ('content' in c ? c.content.parts : c.parts) || [],
      ),
      config.getContentGenerator(),
      model,
    );

    logChatCompression(
      config,
      makeChatCompressionEvent({
        tokens_before: originalTokenCount,
        tokens_after: newTokenCount,
        duration_ms: Date.now() - compressionStartMs,
        summary_duration_ms: summaryMs,
        verification_duration_ms: verificationMs,
      }),
    );

    if (newTokenCount > originalTokenCount) {
      return {
        newHistory: null,
        info: {
          originalTokenCount,
          newTokenCount,
          compressionStatus:
            CompressionStatus.COMPRESSION_FAILED_INFLATED_TOKEN_COUNT,
        },
      };
    } else {
      // Explicitly dereference old history slices so V8 GC can immediately reclaim memory
      historyToCompressTruncated.length = 0;

      return {
        newHistory: extraHistory,
        info: {
          originalTokenCount,
          newTokenCount,
          compressionStatus: CompressionStatus.COMPRESSED,
        },
      };
    }
  }

  /**
   * Generates the final state snapshot for a source history slice, including
   * the optional self-correction pass and deterministic clarification
   * preservation. Used by both synchronous compression and background
   * precomputation so both paths produce identical summaries.
   */
  private async generateCompressionSummary(
    historyForSummarizer: readonly Content[],
    curatedHistory: readonly Content[],
    model: string,
    config: Config,
    promptId: string,
    abortSignal?: AbortSignal,
  ): Promise<{
    selectedSummary: string;
    finalSummary: string;
    summaryMs: number;
    verificationMs: number;
  } | null> {
    const hasPreviousSnapshot = historyForSummarizer.some((c) =>
      c.parts?.some((p) => p.text?.includes('<state_snapshot>')),
    );

    const anchorInstruction = hasPreviousSnapshot
      ? 'A previous <state_snapshot> exists in the history. You MUST integrate all still-relevant information from that snapshot into the new one, updating it with the more recent events. Do not lose established constraints or critical knowledge.'
      : 'Generate a new <state_snapshot> based on the provided history.';

    const summaryStartMs = Date.now();
    const summaryResponse = await config.getBaseLlmClient().generateContent({
      modelConfigKey: { model: modelStringToModelConfigAlias(model) },
      contents: [
        ...historyForSummarizer,
        {
          role: 'user',
          parts: [
            {
              text: `${anchorInstruction}\n\nGenerate the updated <state_snapshot>. Do not include private reasoning or scratchpad text.`,
            },
          ],
        },
      ],
      systemInstruction: { text: getCompressionPrompt(config) },
      promptId,
      // TODO(joshualitt): wire up a sensible abort signal,
      abortSignal: abortSignal ?? new AbortController().signal,
      role: LlmRole.UTILITY_COMPRESSOR,
    });
    const summaryMs = Date.now() - summaryStartMs;
    const summary = (getResponseText(summaryResponse) ?? '').trim();
    if (!isValidStateSnapshot(summary)) {
      debugLogger.warn(
        'Chat compression rejected: the first-pass snapshot was malformed or oversized.',
      );
      return null;
    }

    // Phase 3: The "Probe" Verification (Self-Correction)
    // We perform a second lightweight turn to ensure no critical information was lost.
    // Bound its output (#167): legitimate verifier output is either the
    // short VERIFIED_NO_CHANGES sentinel or an improved snapshot comparable
    // in size to the first-pass summary, so cap generation at roughly the
    // summary's token size plus headroom instead of leaving it unbounded.
    // A truncated improved snapshot fails isValidStateSnapshot below and
    // falls back to the validated first-pass summary, never to nothing.
    const verificationMaxOutputTokens = Math.min(
      65_536,
      Math.max(1024, Math.ceil(Buffer.byteLength(summary, 'utf8') / 4) + 1024),
    );
    let verifiedSummary = '';
    const verificationStartMs = Date.now();
    try {
      const verificationResponse = await config
        .getBaseLlmClient()
        .generateContent({
          modelConfigKey: {
            model: modelStringToModelConfigAlias(model),
            maxOutputTokensOverride: verificationMaxOutputTokens,
          },
          contents: [
            ...historyForSummarizer,
            {
              role: 'model',
              parts: [{ text: summary }],
            },
            {
              role: 'user',
              parts: [
                {
                  text: `Critically evaluate the <state_snapshot> you just generated. Did you omit any specific technical details, file paths, tool results, or user constraints mentioned in the history? If anything is missing or could be more precise, generate a FINAL, improved <state_snapshot>. Otherwise, output exactly ${COMPRESSION_VERIFIED_NO_CHANGES} and nothing else.`,
                },
              ],
            },
          ],
          systemInstruction: { text: getCompressionPrompt(config) },
          promptId: `${promptId}-verify`,
          role: LlmRole.UTILITY_COMPRESSOR,
          abortSignal: abortSignal ?? new AbortController().signal,
        });
      verifiedSummary = (getResponseText(verificationResponse) ?? '').trim();
    } catch (error) {
      // The first-pass summary already passed structural validation. The
      // optional verifier must not turn a recoverable provider error into a
      // failed compaction.
      debugLogger.warn(
        'Chat compression verification failed; retaining the validated first-pass snapshot.',
        error,
      );
    }
    const verificationMs = Date.now() - verificationStartMs;

    // Deterministic preservation: regardless of summarizer fidelity, every
    // answered clarification (full question + verbatim answer) and every
    // still-pending structured request in the compressed history is
    // re-attached to the summary with its identity intact.
    // The verifier is a quality signal only. Invalid output — and the
    // no-change sentinel — cannot replace the structurally valid first-pass
    // snapshot.
    const selectedSummary =
      verifiedSummary === COMPRESSION_VERIFIED_NO_CHANGES ||
      !isValidStateSnapshot(verifiedSummary)
        ? summary
        : verifiedSummary;
    const withClarification = appendClarificationPreservation(
      selectedSummary,
      curatedHistory,
    );
    const finalSummary = appendTaskStatePreservation(
      withClarification,
      extractLatestTaskStateBlockFromHistory(curatedHistory),
    );

    return { selectedSummary, finalSummary, summaryMs, verificationMs };
  }

  /**
   * Prepares a compaction summary from a snapshot of the source history without
   * mutating the live chat. The result is tied to the session, model, and the
   * content fingerprint of the compressed prefix so stale results can be
   * rejected before use.
   */
  async prepareCompaction(
    curatedHistory: readonly Content[],
    lastPromptTokenCount: number,
    promptId: string,
    model: string,
    config: Config,
    abortSignal?: AbortSignal,
  ): Promise<CompactionPreparation | null> {
    if (curatedHistory.length === 0) {
      return null;
    }

    let originalTokenCount = lastPromptTokenCount;
    if (originalTokenCount <= 0) {
      let floatSum = 0;
      for (const c of curatedHistory) {
        if (c.parts) {
          floatSum += estimateTokenCountFloatSync(c.parts);
        }
      }
      originalTokenCount = Math.floor(floatSum);
    }

    const history = [...curatedHistory];
    const truncatedHistory = await truncateHistoryToBudget(history, config);
    const splitPoint = findCompressSplitPoint(
      truncatedHistory,
      1 - COMPRESSION_PRESERVE_THRESHOLD,
    );
    if (splitPoint <= 0) {
      return null;
    }

    const originalHistoryToCompress = history.slice(0, splitPoint);
    const originalToCompressTokenCount = estimateTokenCountSync(
      originalHistoryToCompress.flatMap((c) => c.parts || []),
    );
    const contextOverride = config.getContextWindowOverride?.();
    const effectiveLimit =
      contextOverride !== undefined
        ? tokenLimit(model, contextOverride)
        : tokenLimit(model);
    const historyForSummarizer =
      originalToCompressTokenCount < effectiveLimit
        ? originalHistoryToCompress
        : truncatedHistory.slice(0, splitPoint);

    const generated = await this.generateCompressionSummary(
      historyForSummarizer,
      history,
      model,
      config,
      promptId,
      abortSignal,
    );
    if (!generated) {
      return null;
    }
    if (
      !generated.finalSummary ||
      Buffer.byteLength(generated.finalSummary, 'utf8') >
        MAX_STATE_SNAPSHOT_BYTES
    ) {
      return null;
    }

    return {
      sessionId: config.getSessionId?.() ?? '',
      model,
      summary: generated.finalSummary,
      splitPoint,
      sourceFingerprint: computeHistoryFingerprint(
        history.slice(0, splitPoint),
      ),
      capturedHistoryFingerprint: computeHistoryFingerprint(history),
      tokensBefore: originalTokenCount,
      createdAt: Date.now(),
    };
  }
}

export const COMPACTION_PRECOMPUTE_LEAD_TOKENS = 60_000;

/**
 * Returns true when current context token count enters the pre-compaction lead
 * window prior to hitting the active compression threshold ceiling.
 */
export function shouldPrecomputeCompression(
  tokenCount: number,
  modelLimit: number,
  compressionThreshold: number = DEFAULT_COMPRESSION_TOKEN_THRESHOLD,
): boolean {
  if (tokenCount <= 0 || modelLimit <= 0 || compressionThreshold <= 0) {
    return false;
  }
  const thresholdTokens = Math.floor(compressionThreshold * modelLimit);
  if (thresholdTokens <= 0) {
    return false;
  }
  const leadTrigger = Math.max(
    Math.floor(thresholdTokens * 0.75),
    thresholdTokens - COMPACTION_PRECOMPUTE_LEAD_TOKENS,
  );
  return tokenCount >= leadTrigger;
}

/**
 * Stable content fingerprint over a history sequence. Detects edits, rewinds,
 * retries, tool-result changes, and restored sessions.
 */
export function computeHistoryFingerprint(history: readonly Content[]): string {
  const hash = createHash('sha256');
  for (const content of history) {
    hash.update(content.role ?? '');
    hash.update('\u0000');
    hash.update(JSON.stringify(content.parts ?? []));
    hash.update('\u0001');
  }
  return hash.digest('hex');
}

/**
 * A compaction summary prepared ahead of the synchronous threshold, tied to
 * the session, model, and exact source history it was generated from.
 */
export interface CompactionPreparation {
  sessionId: string;
  model: string;
  summary: string;
  /** Number of leading curated messages covered by the summary. */
  splitPoint: number;
  /** Fingerprint of the leading messages covered by the summary. */
  sourceFingerprint: string;
  /** Fingerprint of the full history snapshot at capture time. */
  capturedHistoryFingerprint: string;
  tokensBefore: number;
  createdAt: number;
}

export function isPreparedCompactionValid(
  prepared: CompactionPreparation,
  sessionId: string,
  model: string,
  history: readonly Content[],
): boolean {
  if (prepared.sessionId !== sessionId || prepared.model !== model) {
    return false;
  }
  if (prepared.splitPoint <= 0 || prepared.splitPoint > history.length) {
    return false;
  }
  return (
    computeHistoryFingerprint(history.slice(0, prepared.splitPoint)) ===
    prepared.sourceFingerprint
  );
}

export type CompactionPrecomputeState =
  | 'not-eligible'
  | 'scheduled'
  | 'running'
  | 'ready'
  | 'consumed'
  | 'discarded'
  | 'cancelled'
  | 'failed';

export interface CompactionPrecomputeStatus {
  key: string;
  sessionId: string;
  state: CompactionPrecomputeState;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  tokensBefore?: number;
  splitPoint?: number;
  reason?: string;
}

interface PrecomputeEntry {
  sessionId: string;
  state: CompactionPrecomputeState;
  prepared?: CompactionPreparation;
  promise?: Promise<CompactionPreparation | undefined>;
  abortController?: AbortController;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  tokensBefore?: number;
  splitPoint?: number;
  reason?: string;
}

/**
 * Deduplicates and caches background compaction preparations triggered ahead
 * of hard context-ceiling pressure so threshold compaction can reuse them.
 */
export class CompactionPrecomputer {
  private readonly entries = new Map<string, PrecomputeEntry>();

  private toStatus(
    key: string,
    entry: PrecomputeEntry,
  ): CompactionPrecomputeStatus {
    return {
      key,
      sessionId: entry.sessionId,
      state: entry.state,
      startedAt: entry.startedAt,
      completedAt: entry.completedAt,
      durationMs: entry.durationMs,
      tokensBefore: entry.tokensBefore,
      splitPoint: entry.splitPoint,
      reason: entry.reason,
    };
  }

  getStatus(key: string): CompactionPrecomputeStatus | undefined {
    const entry = this.entries.get(key);
    return entry ? this.toStatus(key, entry) : undefined;
  }

  getAllStatuses(): CompactionPrecomputeStatus[] {
    return [...this.entries.entries()].map(([key, entry]) =>
      this.toStatus(key, entry),
    );
  }

  maybePrecompute(params: {
    key: string;
    sessionId: string;
    tokenCount: number;
    modelLimit: number;
    compressionThreshold?: number;
    capturedHistoryFingerprint?: string;
    computeFn: (signal: AbortSignal) => Promise<CompactionPreparation | null>;
  }): boolean {
    const {
      key,
      sessionId,
      tokenCount,
      modelLimit,
      compressionThreshold,
      capturedHistoryFingerprint,
      computeFn,
    } = params;

    if (
      !shouldPrecomputeCompression(tokenCount, modelLimit, compressionThreshold)
    ) {
      const existing = this.entries.get(key);
      if (!existing || existing.state === 'not-eligible') {
        this.entries.set(key, {
          sessionId,
          state: 'not-eligible',
          completedAt: Date.now(),
        });
      }
      return false;
    }

    const existing = this.entries.get(key);
    if (existing) {
      if (existing.state === 'scheduled' || existing.state === 'running') {
        return false;
      }
      if (existing.state === 'ready') {
        const sameSource =
          capturedHistoryFingerprint === undefined ||
          existing.prepared?.capturedHistoryFingerprint ===
            capturedHistoryFingerprint;
        if (sameSource) {
          return false;
        }
        // The history moved on while a result was ready; the old result is
        // stale, so discard it and prepare again for the current history.
        existing.abortController?.abort();
        existing.state = 'discarded';
        existing.prepared = undefined;
        existing.reason = 'source history changed';
      }
    }

    const entry: PrecomputeEntry = {
      sessionId,
      state: 'scheduled',
      startedAt: Date.now(),
      tokensBefore: tokenCount,
    };
    const abortController = new AbortController();
    entry.abortController = abortController;
    this.entries.set(key, entry);

    debugLogger.debug(
      `[Perf] compaction precompute scheduled key=${key} tokens=${tokenCount}`,
    );

    const job = Promise.resolve()
      .then(() => {
        if (this.entries.get(key) !== entry || abortController.signal.aborted) {
          return undefined;
        }
        entry.state = 'running';
        return computeFn(abortController.signal);
      })
      .then((prepared) => {
        if (this.entries.get(key) !== entry) {
          return undefined;
        }
        entry.completedAt = Date.now();
        entry.durationMs =
          entry.completedAt - (entry.startedAt ?? entry.completedAt);
        if (abortController.signal.aborted || !prepared) {
          if (abortController.signal.aborted) {
            entry.state = 'cancelled';
          } else if (
            entry.state !== 'discarded' &&
            entry.state !== 'cancelled'
          ) {
            entry.state = 'failed';
            entry.reason = 'preparation returned no usable summary';
          }
          entry.prepared = undefined;
          return undefined;
        }
        entry.prepared = prepared;
        entry.tokensBefore = prepared.tokensBefore;
        entry.splitPoint = prepared.splitPoint;
        entry.state = 'ready';
        entry.reason = undefined;
        debugLogger.debug(
          `[Perf] compaction precompute ready key=${key} duration_ms=${entry.durationMs} tokens_before=${prepared.tokensBefore}`,
        );
        return prepared;
      })
      .catch((error) => {
        if (this.entries.get(key) !== entry) {
          return undefined;
        }
        entry.completedAt = Date.now();
        entry.durationMs =
          entry.completedAt - (entry.startedAt ?? entry.completedAt);
        entry.prepared = undefined;
        if (abortController.signal.aborted) {
          entry.state = 'cancelled';
        } else {
          entry.state = 'failed';
          entry.reason = error instanceof Error ? error.message : String(error);
        }
        return undefined;
      });

    entry.promise = job;
    return true;
  }

  /**
   * Returns a ready preparation when the validator accepts it. Otherwise marks
   * the preparation discarded (stale) and returns undefined.
   */
  takePrepared(
    key: string,
    validate: (prepared: CompactionPreparation) => boolean,
  ): CompactionPreparation | undefined {
    const entry = this.entries.get(key);
    if (!entry || entry.state !== 'ready' || !entry.prepared) {
      return undefined;
    }
    const prepared = entry.prepared;
    if (!validate(prepared)) {
      entry.prepared = undefined;
      entry.state = 'discarded';
      entry.reason = 'source or session mismatch';
      return undefined;
    }
    entry.prepared = undefined;
    entry.state = 'consumed';
    entry.reason = undefined;
    return prepared;
  }

  /** @internal exposed for tests */
  async waitFor(key: string): Promise<CompactionPreparation | undefined> {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.state === 'ready' && entry.prepared) {
      return entry.prepared;
    }
    if (entry.promise) {
      return entry.promise;
    }
    return undefined;
  }

  /** Aborts pending work and discards/aborts state for a key. */
  cancel(key: string, reason = 'cancelled'): void {
    const entry = this.entries.get(key);
    if (!entry) {
      return;
    }
    entry.abortController?.abort();
    entry.prepared = undefined;
    if (entry.state !== 'consumed') {
      entry.state = 'cancelled';
      entry.reason = reason;
    }
  }

  /**
   * Invalidates a session's pending or ready preparation after the source
   * history changed. Terminal states (consumed/failed) are left intact.
   */
  invalidate(key: string, reason = 'history changed'): void {
    const entry = this.entries.get(key);
    if (!entry) {
      return;
    }
    if (entry.state === 'scheduled' || entry.state === 'running') {
      entry.abortController?.abort();
      entry.state = 'cancelled';
      entry.reason = reason;
    } else if (entry.state === 'ready') {
      entry.prepared = undefined;
      entry.state = 'discarded';
      entry.reason = reason;
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.abortController?.abort();
      entry.prepared = undefined;
    }
    this.entries.clear();
  }
}

export interface ProactiveCompactionRequest {
  key: string;
  sessionId: string;
  chat: M31aChat;
  config: Config;
  model: string;
  promptId: string;
  tokenCount: number;
  modelLimit: number;
  compressionThreshold: number;
}

/**
 * Shared lifecycle wiring used by both the primary agent and local subagent
 * executor so proactive compaction behaves the same on every path.
 */
export class ProactiveCompactionLifecycle {
  private readonly precomputer = new CompactionPrecomputer();

  constructor(private readonly compressionService: ChatCompressionService) {}

  schedule(request: ProactiveCompactionRequest): boolean {
    const history = [...request.chat.getHistory(true)];
    const lastPromptTokenCount =
      request.chat.getLastPromptTokenCount?.() ?? request.tokenCount;
    const capturedHistoryFingerprint = computeHistoryFingerprint(history);
    return this.precomputer.maybePrecompute({
      key: request.key,
      sessionId: request.sessionId,
      tokenCount: request.tokenCount,
      modelLimit: request.modelLimit,
      compressionThreshold: request.compressionThreshold,
      capturedHistoryFingerprint,
      computeFn: (signal) => {
        if (typeof this.compressionService.prepareCompaction !== 'function') {
          return Promise.resolve(null);
        }
        return this.compressionService.prepareCompaction(
          history,
          lastPromptTokenCount,
          request.promptId,
          request.model,
          request.config,
          signal,
        );
      },
    });
  }

  takePrepared(request: {
    key: string;
    sessionId: string;
    model: string;
    chat: M31aChat;
  }): CompactionPreparation | undefined {
    const history = request.chat.getHistory(true);
    return this.precomputer.takePrepared(request.key, (prepared) =>
      isPreparedCompactionValid(
        prepared,
        request.sessionId,
        request.model,
        history,
      ),
    );
  }

  invalidate(key: string, reason?: string): void {
    this.precomputer.invalidate(key, reason);
  }

  cancel(key: string, reason?: string): void {
    this.precomputer.cancel(key, reason);
  }

  clear(): void {
    this.precomputer.clear();
  }

  getStatus(key: string): CompactionPrecomputeStatus | undefined {
    return this.precomputer.getStatus(key);
  }

  getAllStatuses(): CompactionPrecomputeStatus[] {
    return this.precomputer.getAllStatuses();
  }
}
