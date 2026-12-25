import type { ToolResult } from '../tools/tools.js';
import type { Content } from '@m31a/genai';
import type { M31aClient } from '../core/client.js';
import { getResponseText, partToString } from './partUtils.js';
import { debugLogger } from './debugLogger.js';
import { safeTemplateReplace } from './textUtils.js';
import type { ModelConfigKey } from '../services/modelConfigService.js';
import type { Config } from '../config/config.js';
import { LlmRole } from '../telemetry/llmRole.js';
import { TOOL_OUTPUT_SUMMARY_PROMPT } from '../prompts/utilities/conversation.js';
import { estimateTokenCountSync } from './tokenCalculation.js';

/**
 * A function that summarizes the result of a tool execution.
 *
 * @param result The result of the tool execution.
 * @returns The summary of the result.
 */
export type Summarizer = (
  config: Config,
  result: ToolResult,
  m31aClient: M31aClient,
  abortSignal: AbortSignal,
) => Promise<string>;

/**
 * The default summarizer for tool results.
 *
 * @param result The result of the tool execution.
 * @param m31aClient The M31A client to use for summarization.
 * @param abortSignal The abort signal to use for summarization.
 * @returns The summary of the result.
 */
export const defaultSummarizer: Summarizer = (
  _config: Config,
  result: ToolResult,
  _m31aClient: M31aClient,
  _abortSignal: AbortSignal,
) => Promise.resolve(JSON.stringify(result.llmContent));

const SUMMARIZE_TOOL_OUTPUT_PROMPT = `${TOOL_OUTPUT_SUMMARY_PROMPT}

Maximum output: {{maxOutputTokens}} tokens.
Text to summarize:
"{{textToSummarize}}"`;

export const llmSummarizer: Summarizer = async (
  config,
  result,
  m31aClient,
  abortSignal,
) =>
  summarizeToolOutput(
    config,
    { model: 'summarizer-default' },
    partToString(result.llmContent),
    m31aClient,
    abortSignal,
  );

export async function summarizeToolOutput(
  config: Config,
  modelConfigKey: ModelConfigKey,
  textToSummarize: string,
  m31aClient: M31aClient,
  abortSignal: AbortSignal,
): Promise<string> {
  const maxOutputTokens =
    config.modelConfigService.getResolvedConfig(modelConfigKey)
      .generateContentConfig.maxOutputTokens ?? 2000;
  if (!textToSummarize) {
    return textToSummarize;
  }
  // Compare like with like: estimated input tokens against the output token
  // budget (character length would under-count non-ASCII and over-summarize).
  const estimatedInputTokens = estimateTokenCountSync([
    { text: textToSummarize },
  ]);
  if (estimatedInputTokens < maxOutputTokens) {
    return textToSummarize;
  }
  const prompt = safeTemplateReplace(SUMMARIZE_TOOL_OUTPUT_PROMPT, {
    maxOutputTokens: String(maxOutputTokens),
    textToSummarize,
  });

  const contents: Content[] = [{ role: 'user', parts: [{ text: prompt }] }];
  try {
    const parsedResponse = await m31aClient.generateContent(
      modelConfigKey,
      contents,
      abortSignal,
      LlmRole.UTILITY_SUMMARIZER,
    );
    return getResponseText(parsedResponse) || textToSummarize;
  } catch (error) {
    debugLogger.warn('Failed to summarize tool output.', error);
    return textToSummarize;
  }
}
