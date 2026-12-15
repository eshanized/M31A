import type { Content, Part } from '@m31a/genai';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import { measureFunctionResponsePart } from '../utils/tokenCalculation.js';
import { debugLogger } from '../utils/debugLogger.js';
import { sanitizeFilenamePart } from '../utils/fileUtils.js';
import type { Config } from '../config/config.js';
import { logToolOutputMasking } from '../telemetry/loggers.js';
import {
  SHELL_TOOL_NAME,
  ACTIVATE_SKILL_TOOL_NAME,
  ASK_USER_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
} from '../tools/tool-names.js';
import { ToolOutputMaskingEvent } from '../telemetry/types.js';

// Tool output masking defaults
export const DEFAULT_TOOL_PROTECTION_THRESHOLD = 50000;
export const DEFAULT_MIN_PRUNABLE_TOKENS_THRESHOLD = 30000;
export const DEFAULT_PROTECT_LATEST_TURN = true;
export const MASKING_INDICATOR_TAG = 'tool_output_masked';

export const TOOL_OUTPUTS_DIR = 'tool-outputs';

/**
 * Tools whose outputs are always high-signal and should never be masked,
 * regardless of their position in the conversation history.
 */
const EXEMPT_TOOLS = new Set([
  ACTIVATE_SKILL_TOOL_NAME,
  ASK_USER_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
]);

export interface MaskingResult {
  newHistory: readonly Content[];
  maskedCount: number;
  tokensSaved: number;
}

export interface MaskingWithMeasurementResult extends MaskingResult {
  historyByteSize: number;
}

const MASKING_INDICATOR_OPEN = `<${MASKING_INDICATOR_TAG}`;

function countLinesFast(str: string): number {
  let count = 1;
  let idx = str.indexOf('\n');
  while (idx !== -1) {
    count++;
    idx = str.indexOf('\n', idx + 1);
  }
  return count;
}

const nonFunctionResponseByteCache = new WeakMap<
  Part,
  { text: string | undefined; data: string | undefined; bytes: number }
>();

interface MaskedProbeCacheEntry {
  readonly response: unknown;
  outputMasked?: boolean;
  rawMasked?: boolean;
}

function measureNonFunctionResponsePartBytes(part: Part): number {
  const text = part.text;
  const data = part.inlineData?.data;
  const cached = nonFunctionResponseByteCache.get(part);
  if (cached && cached.text === text && cached.data === data) {
    return cached.bytes;
  }
  let bytes = 0;
  if (text) {
    bytes += Buffer.byteLength(text, 'utf8');
  }
  if (data) {
    bytes += Buffer.byteLength(data, 'utf8');
  }
  nonFunctionResponseByteCache.set(part, { text, data, bytes });
  return bytes;
}

/**
 * Service to manage context window efficiency by masking bulky tool outputs (Tool Output Masking).
 *
 * It implements a "Hybrid Backward Scanned FIFO" algorithm to balance context relevance with
 * token savings:
 * 1. **Protection Window**: Protects the newest `protectionThresholdTokens` (default 50k) tool tokens
 *    from pruning. Optionally skips the entire latest conversation turn to ensure full context for
 *    the model's next response.
 * 2. **Global Aggregation**: Scans backwards past the protection window to identify all remaining
 *    tool outputs that haven't been masked yet.
 * 3. **Batch Trigger**: Trigger masking only if the total prunable tokens exceed
 *    `minPrunableThresholdTokens` (default 30k).
 *
 * @remarks
 * Effectively, this means masking only starts once the conversation contains approximately 80k
 * tokens of prunable tool outputs (50k protected + 30k prunable buffer). Small tool outputs
 * are preserved until they collectively reach the threshold.
 */
export class ToolOutputMaskingService {
  /**
   * Memoized "already masked" probes, keyed by Part identity and validated
   * against the function-response object reference. This mirrors
   * functionResponseMeasurementCache in tokenCalculation.ts: history turns
   * are treated as immutable snapshots, so an unchanged Part keeps the same
   * response reference and its (potentially large) payload does not need to
   * be re-scanned with includes() on every turn. Replacing the response
   * object re-probes; mutating it in place under the same Part reference
   * would go stale, matching the measurement cache's documented assumption.
   */
  private readonly maskedProbeCache = new WeakMap<
    Part,
    MaskedProbeCacheEntry
  >();

  private maskedProbeEntry(
    part: Part,
    response: unknown,
  ): MaskedProbeCacheEntry {
    let entry = this.maskedProbeCache.get(part);
    if (!entry || entry.response !== response) {
      entry = { response };
      this.maskedProbeCache.set(part, entry);
    }
    return entry;
  }

  private isMaskedOutputProbe(
    part: Part,
    response: unknown,
    fastOutput: string,
  ): boolean {
    const entry = this.maskedProbeEntry(part, response);
    if (entry.outputMasked === undefined) {
      entry.outputMasked = fastOutput.includes(MASKING_INDICATOR_OPEN);
    }
    return entry.outputMasked;
  }

  private isMaskedRawProbe(
    part: Part,
    response: unknown,
    rawText: string,
  ): boolean {
    const entry = this.maskedProbeEntry(part, response);
    if (entry.rawMasked === undefined) {
      entry.rawMasked = this.isAlreadyMasked(rawText);
    }
    return entry.rawMasked;
  }

  async mask(
    history: readonly Content[],
    config: Config,
  ): Promise<MaskingResult> {
    const { newHistory, maskedCount, tokensSaved } = await this.maskInternal(
      history,
      config,
      false,
    );
    return { newHistory, maskedCount, tokensSaved };
  }

  /**
   * Performs masking and computes the resulting history byte size in a single
   * pass so callers avoid re-serializing function responses.
   */
  async maskAndMeasure(
    history: readonly Content[],
    config: Config,
  ): Promise<MaskingWithMeasurementResult> {
    return this.maskInternal(history, config, true);
  }

  private async maskInternal(
    history: readonly Content[],
    config: Config,
    measureTotalBytes: boolean,
  ): Promise<MaskingWithMeasurementResult> {
    if (history.length === 0) {
      return {
        newHistory: history,
        maskedCount: 0,
        tokensSaved: 0,
        historyByteSize: 0,
      };
    }

    const maskingConfig = await config.getToolOutputMaskingConfig();
    let cumulativeToolTokens = 0;
    let protectionBoundaryReached = false;
    let totalPrunableTokens = 0;
    let maskedCount = 0;
    let totalHistoryBytes = 0;

    const prunableParts: Array<{
      contentIndex: number;
      partIndex: number;
      tokens: number;
      originalPart: Part;
      originalPartBytes: number;
    }> = [];

    // Decide where to start scanning.
    // If PROTECT_LATEST_TURN is true, we skip the most recent message (index history.length - 1).
    const scanStartIdx = maskingConfig.protectLatestTurn
      ? history.length - 2
      : history.length - 1;

    // If measuring total history bytes, include turns skipped by protectLatestTurn.
    if (measureTotalBytes) {
      for (let i = history.length - 1; i > scanStartIdx; i--) {
        const parts = history[i].parts;
        if (!parts) continue;
        for (let j = 0; j < parts.length; j++) {
          const part = parts[j];
          totalHistoryBytes += measureNonFunctionResponsePartBytes(part);
          if (part.functionResponse) {
            const m = measureFunctionResponsePart(part);
            totalHistoryBytes += m.responseByteLength + m.nestedByteLength;
          }
        }
      }
    }

    // Backward scan to identify prunable tool outputs
    for (let i = scanStartIdx; i >= 0; i--) {
      const content = history[i];
      const parts = content.parts || [];

      for (let j = parts.length - 1; j >= 0; j--) {
        const part = parts[j];

        if (measureTotalBytes) {
          totalHistoryBytes += measureNonFunctionResponsePartBytes(part);
        }

        // Tool outputs (functionResponse) are the primary targets for pruning because
        // they often contain voluminous data (e.g., shell logs, file content) that
        // can exceed context limits. We preserve other parts—such as user text,
        // model reasoning, and multimodal data—because they define the conversation's
        // core intent and logic, which are harder for the model to recover if lost.
        if (!part.functionResponse) continue;

        const toolName = part.functionResponse.name;
        const isExempt = Boolean(toolName && EXEMPT_TOOLS.has(toolName));
        const response = part.functionResponse.response as unknown;

        if (isExempt || (!response && !part.functionResponse.parts?.length)) {
          if (measureTotalBytes && response) {
            const m = measureFunctionResponsePart(part);
            totalHistoryBytes += m.responseByteLength + m.nestedByteLength;
          } else if (measureTotalBytes && part.functionResponse.parts) {
            const m = measureFunctionResponsePart(part);
            totalHistoryBytes += m.nestedByteLength;
          }
          continue;
        }

        // Fast-path check for already-masked responses with standard { output: string } shape
        const fastOutput =
          response !== null &&
          typeof response === 'object' &&
          'output' in response
            ? (response as { output?: unknown }).output
            : undefined;
        if (
          typeof fastOutput === 'string' &&
          this.isMaskedOutputProbe(part, response, fastOutput)
        ) {
          if (measureTotalBytes) {
            const m = measureFunctionResponsePart(part);
            totalHistoryBytes += m.responseByteLength + m.nestedByteLength;
          }
          continue;
        }

        // Measure once (compact JSON.stringify at most once) for both masking check,
        // token count, and byte size. Avoid pretty-printing unless actually masked.
        const measurement = measureFunctionResponsePart(part);
        const partBytes =
          measurement.responseByteLength + measurement.nestedByteLength;
        if (measureTotalBytes) {
          totalHistoryBytes += partBytes;
        }

        const rawTextForMaskCheck =
          typeof response === 'string'
            ? response
            : measurement.serializedResponse ||
              this.getToolOutputContent(part) ||
              '';
        if (
          !rawTextForMaskCheck ||
          this.isMaskedRawProbe(part, response, rawTextForMaskCheck)
        ) {
          continue;
        }

        const partTokens = Math.floor(measurement.tokensFloat);

        if (!protectionBoundaryReached) {
          cumulativeToolTokens += partTokens;
          if (cumulativeToolTokens > maskingConfig.protectionThresholdTokens) {
            protectionBoundaryReached = true;
            // The part that crossed the boundary is prunable.
            totalPrunableTokens += partTokens;
            prunableParts.push({
              contentIndex: i,
              partIndex: j,
              tokens: partTokens,
              originalPart: part,
              originalPartBytes: partBytes,
            });
          }
        } else {
          totalPrunableTokens += partTokens;
          prunableParts.push({
            contentIndex: i,
            partIndex: j,
            tokens: partTokens,
            originalPart: part,
            originalPartBytes: partBytes,
          });
        }
      }
    }

    // Trigger pruning only if we have accumulated enough savings to justify the
    // overhead of masking and file I/O (batch pruning threshold).
    if (totalPrunableTokens < maskingConfig.minPrunableThresholdTokens) {
      return {
        newHistory: history,
        maskedCount: 0,
        tokensSaved: 0,
        historyByteSize: totalHistoryBytes,
      };
    }

    debugLogger.debug(
      `[ToolOutputMasking] Triggering masking. Prunable tool tokens: ${totalPrunableTokens.toLocaleString()} (> ${maskingConfig.minPrunableThresholdTokens.toLocaleString()})`,
    );

    // Perform masking and offloading
    const newHistory = [...history]; // Shallow copy of history
    let actualTokensSaved = 0;
    let toolOutputsDir = path.join(
      config.storage.getProjectTempDir(),
      TOOL_OUTPUTS_DIR,
    );
    const sessionId = config.getSessionId();
    if (sessionId) {
      const safeSessionId = sanitizeFilenamePart(sessionId);
      toolOutputsDir = path.join(toolOutputsDir, `session-${safeSessionId}`);
    }
    await fsPromises.mkdir(toolOutputsDir, { recursive: true });

    for (const item of prunableParts) {
      const { contentIndex, partIndex, tokens, originalPartBytes } = item;
      const contentRecord = newHistory[contentIndex];
      const part = contentRecord.parts![partIndex];

      if (!part.functionResponse) continue;

      const content = this.getToolOutputContent(part);
      if (!content) continue;

      const toolName = part.functionResponse.name || 'unknown_tool';
      const callId = part.functionResponse.id || Date.now().toString();
      const safeToolName = sanitizeFilenamePart(toolName).toLowerCase();
      const safeCallId = sanitizeFilenamePart(callId).toLowerCase();
      const fileName = `${safeToolName}_${safeCallId}_${Math.random()
        .toString(36)
        .substring(7)}.txt`;
      const filePath = path.join(toolOutputsDir, fileName);
      const archiveSha256 = createHash('sha256').update(content).digest('hex');

      await fsPromises.writeFile(filePath, content, 'utf-8');

      const originalResponse =
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        (part.functionResponse.response as Record<string, unknown>) || {};

      const totalLines = countLinesFast(content);
      const nestedBytes =
        part.functionResponse.parts?.reduce(
          (sum, p) =>
            sum +
            (p?.inlineData?.data
              ? Buffer.byteLength(p.inlineData.data, 'utf8')
              : 0),
          0,
        ) ?? 0;
      const fileSizeMB = (
        (Buffer.byteLength(content, 'utf8') + nestedBytes) /
        1024 /
        1024
      ).toFixed(2);

      let preview = '';
      if (toolName === SHELL_TOOL_NAME) {
        preview = this.formatShellPreview(originalResponse);
      } else {
        // General tools: Head + Tail preview (250 chars each)
        if (content.length > 500) {
          preview = `${content.slice(0, 250)}\n... [TRUNCATED] ...\n${content.slice(-250)}`;
        } else {
          preview = content;
        }
      }

      const maskedSnippet = this.formatMaskedSnippet({
        toolName,
        filePath,
        fileSizeMB,
        totalLines,
        tokens,
        preview,
        archiveSha256,
      });

      const { parts: _parts, ...cleanFunctionResponse } = part.functionResponse;
      const maskedPart = {
        ...part,
        functionResponse: {
          ...cleanFunctionResponse,
          response: { output: maskedSnippet },
        },
      };

      const maskedMeasure = measureFunctionResponsePart(maskedPart);
      const newTaskTokens = Math.floor(maskedMeasure.tokensFloat);
      const savings = tokens - newTaskTokens;

      if (savings > 0) {
        const newParts = [...contentRecord.parts!];
        newParts[partIndex] = maskedPart;
        newHistory[contentIndex] = { ...contentRecord, parts: newParts };
        actualTokensSaved += savings;
        maskedCount++;
        if (measureTotalBytes) {
          totalHistoryBytes =
            totalHistoryBytes -
            originalPartBytes +
            maskedMeasure.responseByteLength +
            maskedMeasure.nestedByteLength;
        }
      }
    }

    debugLogger.debug(
      `[ToolOutputMasking] Masked ${maskedCount} tool outputs. Saved ~${actualTokensSaved.toLocaleString()} tokens.`,
    );

    const result: MaskingWithMeasurementResult = {
      newHistory,
      maskedCount,
      tokensSaved: actualTokensSaved,
      historyByteSize: totalHistoryBytes,
    };

    if (actualTokensSaved <= 0) {
      return result;
    }

    logToolOutputMasking(
      config,
      new ToolOutputMaskingEvent({
        tokens_before: totalPrunableTokens,
        tokens_after: totalPrunableTokens - actualTokensSaved,
        masked_count: maskedCount,
        total_prunable_tokens: totalPrunableTokens,
      }),
    );

    return result;
  }

  private getToolOutputContent(part: Part): string | null {
    if (!part.functionResponse) return null;

    // Archive the complete function response. Nested text and binary parts are
    // source evidence too, even when the top-level response is empty.
    return JSON.stringify({ functionResponse: part.functionResponse }, null, 2);
  }

  private isAlreadyMasked(content: string): boolean {
    return content.includes(`<${MASKING_INDICATOR_TAG}`);
  }

  private formatShellPreview(response: Record<string, unknown>): string {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const content = (response['output'] || response['stdout'] || '') as string;
    if (typeof content !== 'string') {
      return typeof content === 'object'
        ? JSON.stringify(content)
        : String(content);
    }

    // The shell tool output is structured in shell.ts with specific section prefixes:
    const sectionRegex =
      /^(Output|Error|Exit Code|Signal|Background PIDs|Process Group PGID): /m;
    const parts = content.split(sectionRegex);

    if (parts.length < 3) {
      // Fallback to simple head/tail if not in expected shell.ts format
      return this.formatSimplePreview(content);
    }

    const previewParts: string[] = [];
    if (parts[0].trim()) {
      previewParts.push(this.formatSimplePreview(parts[0].trim()));
    }

    for (let i = 1; i < parts.length; i += 2) {
      const name = parts[i];
      const sectionContent = parts[i + 1]?.trim() || '';

      if (name === 'Output') {
        previewParts.push(
          `Output: ${this.formatSimplePreview(sectionContent)}`,
        );
      } else {
        // Keep other sections (Error, Exit Code, etc.) in full as they are usually high-signal and small
        previewParts.push(`${name}: ${sectionContent}`);
      }
    }

    let preview = previewParts.join('\n');

    // Also check root levels just in case some tool uses them or for future-proofing
    const exitCode = response['exitCode'] ?? response['exit_code'];
    const error = response['error'];
    if (
      exitCode !== undefined &&
      exitCode !== 0 &&
      exitCode !== null &&
      !content.includes(`Exit Code: ${exitCode}`)
    ) {
      preview += `\n[Exit Code: ${exitCode}]`;
    }
    if (error && !content.includes(`Error: ${error}`)) {
      preview += `\n[Error: ${error}]`;
    }

    return preview;
  }

  private formatSimplePreview(content: string): string {
    const lines = content.split('\n');
    if (lines.length <= 20) return content;
    const head = lines.slice(0, 10);
    const tail = lines.slice(-10);
    return `${head.join('\n')}\n\n... [${
      lines.length - head.length - tail.length
    } lines omitted] ...\n\n${tail.join('\n')}`;
  }

  private formatMaskedSnippet(params: MaskedSnippetParams): string {
    const { filePath, preview, archiveSha256 } = params;
    return `<${MASKING_INDICATOR_TAG}>
${preview}

Output too large. Full output available at: ${filePath}
SHA-256: ${archiveSha256}
</${MASKING_INDICATOR_TAG}>`;
  }
}

interface MaskedSnippetParams {
  toolName: string;
  filePath: string;
  fileSizeMB: string;
  totalLines: number;
  tokens: number;
  preview: string;
  archiveSha256: string;
}
