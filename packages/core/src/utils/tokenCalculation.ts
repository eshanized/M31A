import type { PartListUnion, Part } from '@m31a/genai';
import type { ContentGenerator } from '../core/contentGenerator.js';
import { debugLogger } from './debugLogger.js';

// Token estimation constants
// ASCII characters (0-127) are roughly 3-4 chars per token.
// We use 0.33 (~3 chars/token) as a conservative baseline for mixed text and code.
export const ASCII_TOKENS_PER_CHAR = 0.33;
// Non-ASCII characters (including CJK) are often 1-2 tokens per char.
// We use 1.5 as a conservative estimate to avoid underestimation.
export const NON_ASCII_TOKENS_PER_CHAR = 1.5;
// Structural overhead per Content turn (role prefixes, separators).
export const MSG_OVERHEAD_TOKENS = 5;
// Fixed token estimate for images
const IMAGE_TOKEN_ESTIMATE = 3000;
// Fixed token estimate for PDFs (~100 pages at 258 tokens/page)
const PDF_TOKEN_ESTIMATE = 25800;

// Maximum number of characters to process with the full character-by-character heuristic.
// Above this, we use a faster approximation to avoid performance bottlenecks.
const MAX_CHARS_FOR_FULL_HEURISTIC = 100_000;

// Maximum depth for recursive token estimation to prevent stack overflow from
// malicious or buggy nested structures. A depth of 3 is sufficient given
// standard multimodal responses are typically depth 1.
const MAX_RECURSION_DEPTH = 3;

const DEFAULT_CHARS_PER_TOKEN = 4;

/**
 * Heuristic estimation of tokens for a text string.
 */
function estimateTextTokens(text: string, charsPerToken: number): number {
  const len = text.length;
  if (len === 0) {
    return 0;
  }
  if (len > MAX_CHARS_FOR_FULL_HEURISTIC) {
    return len / charsPerToken;
  }

  // Pure ASCII fast-path: Buffer.byteLength runs in native C++ SIMD.
  // Restrict to exact binary-fraction divisors so floating-point sums match
  // the character loop bit-for-bit.
  if (
    len >= 64 &&
    (charsPerToken === 4 || charsPerToken === 2 || charsPerToken === 1) &&
    Buffer.byteLength(text, 'utf8') === len
  ) {
    return len / charsPerToken;
  }

  let tokens = 0;
  const asciiTokensPerChar = 1 / charsPerToken;

  // Optimized loop: charCodeAt is faster than for...of on large strings
  for (let i = 0; i < len; i++) {
    if (text.charCodeAt(i) <= 127) {
      tokens += asciiTokensPerChar;
    } else {
      tokens += NON_ASCII_TOKENS_PER_CHAR;
    }
  }
  return tokens;
}

/**
 * Heuristic estimation for media parts (images, PDFs) using fixed safe estimates.
 */
function estimateMediaTokens(part: Part): number | undefined {
  const inlineData = 'inlineData' in part ? part.inlineData : undefined;
  const fileData = 'fileData' in part ? part.fileData : undefined;
  const mimeType = inlineData?.mimeType || fileData?.mimeType;

  if (mimeType?.startsWith('image/')) {
    // Images: 3,000 tokens (covers up to 4K resolution on M31A)
    return IMAGE_TOKEN_ESTIMATE;
  } else if (mimeType?.startsWith('application/pdf')) {
    // PDFs: 25,800 tokens (~100 pages at 258 tokens/page)
    return PDF_TOKEN_ESTIMATE;
  }
  return undefined;
}

/**
 * Textual stand-in for a part used by provider-local `countTokens()`
 * heuristics. Media parts contribute only their MIME type: serializing an
 * inline/file payload (potentially megabytes of base64) just to estimate
 * tokens by length is exactly the repeated large-payload serialization
 * #167 called out, and the resulting len/4 figure badly overestimates
 * media anyway (see the fixed estimates in estimateMediaTokens). Other
 * parts (text handled by callers, function calls/responses) are small and
 * keep the previous JSON representation.
 */
export function partTextForTokenEstimation(part: Part): string {
  if ('inlineData' in part || 'fileData' in part) {
    const mimeType =
      ('inlineData' in part ? part.inlineData?.mimeType : undefined) ??
      ('fileData' in part ? part.fileData?.mimeType : undefined);
    return `[media:${mimeType ?? 'unknown'}]`;
  }
  if ('text' in part) {
    return part.text ?? '';
  }
  return JSON.stringify(part);
}

export interface FunctionResponseMeasurement {
  tokensFloat: number;
  serializedResponse?: string;
  responseByteLength: number;
  nestedByteLength: number;
}

interface FunctionResponseMeasurementCacheEntry {
  readonly response: unknown;
  readonly name: string | undefined;
  readonly nestedParts: Part[] | undefined;
  readonly charsPerToken: number;
  readonly depth: number;
  readonly value: FunctionResponseMeasurement;
}

// History turns are treated as immutable snapshots (a changed payload gets a
// new Part/Content object — see AgentChatHistory's per-turn cache, which makes
// the same reference-equality assumption), so caching the measurement by Part
// identity avoids re-serializing unchanged tool payloads on every turn. The
// entry validates the response/name/nested-parts references, chars-per-token
// and recursion depth; an in-place mutation of the response object under the
// same Part reference would still go stale, matching AgentChatHistory.
const functionResponseMeasurementCache = new WeakMap<
  Part,
  FunctionResponseMeasurementCacheEntry
>();

/**
 * Measures a functionResponse part in a single pass, returning both its float
 * token estimate and serialized payload / UTF-8 byte sizes so callers can avoid
 * redundant JSON.stringify calls. Results are memoized per Part object so
 * repeated scans of an unchanged history do not re-serialize the same payloads.
 */
export function measureFunctionResponsePart(
  part: Part,
  depth: number = 0,
  charsPerToken: number = DEFAULT_CHARS_PER_TOKEN,
): FunctionResponseMeasurement {
  const fr = part.functionResponse;
  if (!fr) {
    return {
      tokensFloat: 0,
      responseByteLength: 0,
      nestedByteLength: 0,
    };
  }

  const response = fr.response as unknown;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const nestedParts = (fr as unknown as { parts?: Part[] }).parts;
  const cached = functionResponseMeasurementCache.get(part);
  if (
    cached &&
    cached.response === response &&
    cached.name === fr.name &&
    cached.nestedParts === nestedParts &&
    cached.charsPerToken === charsPerToken &&
    cached.depth === depth
  ) {
    return { ...cached.value };
  }

  const value = computeFunctionResponseMeasurement(part, depth, charsPerToken);
  functionResponseMeasurementCache.set(part, {
    response,
    name: fr.name,
    nestedParts,
    charsPerToken,
    depth,
    value,
  });
  return { ...value };
}

function computeFunctionResponseMeasurement(
  part: Part,
  depth: number = 0,
  charsPerToken: number = DEFAULT_CHARS_PER_TOKEN,
): FunctionResponseMeasurement {
  const fr = part.functionResponse;
  if (!fr) {
    return {
      tokensFloat: 0,
      responseByteLength: 0,
      nestedByteLength: 0,
    };
  }

  let totalTokens = (fr.name?.length ?? 0) / charsPerToken;
  const response = fr.response as unknown;
  let serializedResponse: string | undefined;
  let responseByteLength = 0;

  if (typeof response === 'string') {
    totalTokens += response.length / charsPerToken;
    responseByteLength = Buffer.byteLength(response, 'utf8');
  } else if (response !== undefined && response !== null) {
    // For objects, stringify only the payload, not the whole Part object.
    serializedResponse = JSON.stringify(response);
    totalTokens += serializedResponse.length / charsPerToken;
    responseByteLength = Buffer.byteLength(serializedResponse, 'utf8');
  }

  let nestedByteLength = 0;
  // M31A 3: Handle nested multimodal parts recursively.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const nestedParts = (fr as unknown as { parts?: Part[] }).parts;
  if (nestedParts && nestedParts.length > 0) {
    totalTokens += estimateTokenCountFloatSync(
      nestedParts,
      depth + 1,
      charsPerToken,
    );
    for (const nestedPart of nestedParts) {
      if (nestedPart && typeof nestedPart === 'object') {
        if (
          'text' in nestedPart &&
          typeof nestedPart.text === 'string' &&
          nestedPart.text
        ) {
          nestedByteLength += Buffer.byteLength(nestedPart.text, 'utf8');
        }
        if (nestedPart.inlineData?.data) {
          nestedByteLength += Buffer.byteLength(
            nestedPart.inlineData.data,
            'utf8',
          );
        }
      }
    }
  }

  return {
    tokensFloat: totalTokens,
    serializedResponse,
    responseByteLength,
    nestedByteLength,
  };
}

/**
 * Heuristic estimation for tool responses. Delegates to
 * measureFunctionResponsePart so the payload is serialized at most once per
 * unchanged Part object (see the measurement cache there), and nested M31A 3
 * multimodal parts are accounted for recursively.
 */
function estimateFunctionResponseTokens(
  part: Part,
  depth: number,
  charsPerToken: number,
): number {
  return measureFunctionResponsePart(part, depth, charsPerToken).tokensFloat;
}

/**
 * Unrounded token estimate for parts; useful when summing across turns
 * incrementally without losing fractional precision.
 */
export function estimateTokenCountFloatSync(
  parts: readonly Part[],
  depth: number = 0,
  charsPerToken: number = DEFAULT_CHARS_PER_TOKEN,
): number {
  if (depth > MAX_RECURSION_DEPTH) {
    return 0;
  }

  let totalTokens = 0;
  for (const part of parts) {
    if (typeof part.text === 'string') {
      totalTokens += estimateTextTokens(part.text, charsPerToken);
    } else if (part.functionResponse) {
      totalTokens += estimateFunctionResponseTokens(part, depth, charsPerToken);
    } else {
      const mediaEstimate = estimateMediaTokens(part);
      if (mediaEstimate !== undefined) {
        totalTokens += mediaEstimate;
      } else {
        // Fallback for other non-text parts (e.g., functionCall).
        // Note: JSON.stringify(part) here is safe as these parts are typically small.
        totalTokens += JSON.stringify(part).length / charsPerToken;
      }
    }
  }
  return totalTokens;
}

/**
 * Estimates token count for parts synchronously using a heuristic.
 * - Text: character-based heuristic (ASCII vs CJK) for small strings, length/4 for massive ones.
 * - Non-text (Tools, etc): JSON string length / charsPerToken.
 */
export function estimateTokenCountSync(
  parts: Part[],
  depth: number = 0,
  charsPerToken: number = DEFAULT_CHARS_PER_TOKEN,
): number {
  return Math.floor(estimateTokenCountFloatSync(parts, depth, charsPerToken));
}

/**
 * Calculates the token count of the request.
 * Text/tools and media with a fixed local estimate (images, PDFs) are
 * estimated locally. Only media without a safe local estimate falls back to
 * the provider's countTokens(). Note the shipped providers implement
 * countTokens() as a local text-length heuristic (no network call), but that
 * heuristic sizes base64 payloads at ~len/4, which badly overestimates
 * images/PDFs — hence the local fixed estimates for those types.
 */
export async function calculateRequestTokenCount(
  request: PartListUnion,
  contentGenerator: ContentGenerator,
  model: string,
): Promise<number> {
  const parts: Part[] = Array.isArray(request)
    ? request.map((p) => (typeof p === 'string' ? { text: p } : p))
    : typeof request === 'string'
      ? [{ text: request }]
      : [request];

  // Defer to the provider's countTokens() only for media with no safe local
  // estimate (e.g. audio/video). Images/PDFs are estimated locally via the
  // fixed estimates in estimateMediaTokens, avoiding serialization of their
  // (potentially megabyte-sized) base64/file payloads here.
  const mediaParts = parts.filter((p) => 'inlineData' in p || 'fileData' in p);
  const hasLocallyInestimableMedia = mediaParts.some(
    (p) => estimateMediaTokens(p) === undefined,
  );

  if (hasLocallyInestimableMedia) {
    try {
      const response = await contentGenerator.countTokens({
        model,
        contents: [{ role: 'user', parts }],
      });
      return response.totalTokens ?? 0;
    } catch (error) {
      // Fallback to local estimation if the provider call fails
      debugLogger.debug('countTokens failed:', error);
      return estimateTokenCountSync(parts, 0, DEFAULT_CHARS_PER_TOKEN);
    }
  }

  return estimateTokenCountSync(parts, 0, DEFAULT_CHARS_PER_TOKEN);
}
