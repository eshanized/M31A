import type { Part } from '@m31a/genai';
import {
  estimateTokenCountSync,
  NON_ASCII_TOKENS_PER_CHAR,
} from '../utils/tokenCalculation.js';

// Mirrors DEFAULT_CHARS_PER_TOKEN in tokenCalculation.ts without adding a
// new named import that partial module mocks in existing tests must provide.
const DEFAULT_CHARS_PER_TOKEN = 4;

export const MIN_TARGET_TOKENS = 10;
export const MIN_CHARS_FOR_TRUNCATION = 100;
export const TEXT_TRUNCATION_PREFIX =
  '[Message Normalized: Exceeded size limit]';
export const TOOL_TRUNCATION_PREFIX =
  '[Message Normalized: Tool output exceeded size limit]';

/**
 * Estimates the character limit for a target token count, accounting for ASCII vs Non-ASCII.
 * Uses a weighted average based on the provided text to decide how many characters
 * fit into the target token budget.
 */
export function estimateCharsFromTokens(
  text: string,
  targetTokens: number,
  charsPerToken: number = DEFAULT_CHARS_PER_TOKEN,
): number {
  if (text.length === 0) return 0;
  if (!Number.isFinite(targetTokens) || targetTokens <= 0) return 0;
  const safeCharsPerToken =
    Number.isFinite(charsPerToken) && charsPerToken > 0
      ? charsPerToken
      : DEFAULT_CHARS_PER_TOKEN;

  // Count ASCII vs Non-ASCII across the whole text (not just a head sample)
  // so composition shifts in the tail do not bias the estimate.
  let asciiCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 127) {
      asciiCount++;
    }
  }

  const asciiRatio = asciiCount / text.length;
  const avgTokensPerChar =
    asciiRatio * (1 / safeCharsPerToken) +
    (1 - asciiRatio) * NON_ASCII_TOKENS_PER_CHAR;
  if (!Number.isFinite(avgTokensPerChar) || avgTokensPerChar <= 0) return 0;

  // Characters = Tokens / (Tokens per Character)
  const chars = Math.floor(targetTokens / avgTokensPerChar);
  return Number.isFinite(chars) && chars > 0 ? chars : 0;
}

function safeHeadEnd(str: string, end: number): number {
  if (end <= 0 || end >= str.length)
    return Math.max(0, Math.min(end, str.length));
  const code = str.charCodeAt(end - 1);
  // Do not leave a dangling high surrogate at the end of the head slice.
  return code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}

function safeTailStart(str: string, start: number): number {
  if (start <= 0) return 0;
  if (start >= str.length) return str.length;
  const code = str.charCodeAt(start);
  // Do not start the tail slice on a low surrogate.
  return code >= 0xdc00 && code <= 0xdfff ? start + 1 : start;
}

/**
 * Truncates a string to a target length, keeping a proportional amount of the head and tail,
 * and prepending a prefix.
 */
export function truncateProportionally(
  str: string,
  targetChars: number,
  prefix: string,
  headRatio: number = 0.2,
): string {
  if (!Number.isFinite(targetChars) || targetChars <= 0) {
    return str.length <= 0 ? str : prefix;
  }
  if (str.length <= targetChars) return str;

  const ellipsis = '\n...\n';
  const overhead = prefix.length + ellipsis.length + 1; // +1 for the newline after prefix
  const availableChars = Math.max(0, targetChars - overhead);

  if (availableChars <= 0) {
    return prefix; // Safe fallback if target is extremely small
  }

  const safeHeadRatio = Number.isFinite(headRatio)
    ? Math.min(1, Math.max(0, headRatio))
    : 0.2;
  const rawHead = Math.floor(availableChars * safeHeadRatio);
  const headChars = safeHeadEnd(str, rawHead);
  const tailChars = Math.max(0, availableChars - rawHead);
  const tailStart = safeTailStart(str, str.length - tailChars);
  const head = str.substring(0, headChars);
  const tail = str.substring(tailStart);

  return `${prefix}\n${head}${ellipsis}${tail}`;
}

/**
 * Safely normalizes a function response by truncating large string values
 * within the response object while maintaining its JSON structure.
 */
export function normalizeFunctionResponse(
  part: Part,
  ratio: number,
  headRatio: number = 0.2,
  savedPath?: string,
  intentSummary?: string,
): Part {
  const fr = part.functionResponse;
  if (!fr || !fr.response) return part;

  const responseObj = fr.response;
  if (typeof responseObj !== 'object' || responseObj === null) return part;

  let hasChanges = false;
  const newResponse: Record<string, unknown> = {};

  const safeRatio = Number.isFinite(ratio)
    ? Math.min(1, Math.max(0, ratio))
    : 0;
  if (safeRatio <= 0) {
    return part;
  }

  const suffix = `${savedPath ? `\n\nFull output saved to: ${savedPath}` : ''}${intentSummary ?? ''}`;
  const suffixTokens =
    suffix.length > 0 ? estimateTokenCountSync([{ text: suffix }]) : 0;

  // For function responses, we truncate individual string values that are large.
  // This preserves the schema keys (stdout, stderr, etc).
  for (const [key, value] of Object.entries(responseObj)) {
    if (typeof value === 'string' && value.length > MIN_CHARS_FOR_TRUNCATION) {
      const valueTokens = estimateTokenCountSync([{ text: value }]);
      const targetValueTokens = Math.max(
        MIN_TARGET_TOKENS,
        Math.floor(valueTokens * safeRatio) - suffixTokens,
      );
      const targetChars = estimateCharsFromTokens(value, targetValueTokens);

      if (value.length > targetChars) {
        let truncated = truncateProportionally(
          value,
          targetChars,
          TOOL_TRUNCATION_PREFIX,
          headRatio,
        );
        truncated += suffix;
        newResponse[key] = truncated;
        hasChanges = true;
      } else {
        newResponse[key] = value;
      }
    } else {
      newResponse[key] = value;
    }
  }

  if (!hasChanges) return part;

  return {
    functionResponse: {
      // This spread should be safe as we mostly care about the function
      // response properties.

      ...fr,
      response: newResponse,
    },
  };
}
