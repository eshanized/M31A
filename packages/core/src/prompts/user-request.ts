/**
 * Authoritative user request extraction and envelope separation.
 *
 * Keeps attached skill instructions, system notes, hook context, and
 * referenced file/MCP payloads separate from the user's actual task intent
 * so long skill attachments (e.g., > 4,000 chars) can never truncate or
 * replace the user's directive during task classification or skill matching.
 */
import type { Content, Part, PartListUnion } from '@m31a/genai';
import {
  REFERENCE_CONTENT_START,
  REFERENCE_CONTENT_END,
} from '../utils/constants.js';

export const USER_REQUEST_OPEN_TAG = '<user_request>';
export const USER_REQUEST_CLOSE_TAG = '</user_request>';

/**
 * Escapes closing `<user_request>` tags inside literal user text so user input
 * cannot prematurely terminate an enclosing envelope.
 */
export function escapeUserRequestTag(text: string): string {
  return text
    .replaceAll(USER_REQUEST_CLOSE_TAG, '&lt;/user_request&gt;')
    .replaceAll(USER_REQUEST_OPEN_TAG, '&lt;user_request&gt;');
}

/**
 * Wraps the original user request in an explicit authoritative envelope.
 */
export function wrapUserRequest(text: string): string {
  return `${USER_REQUEST_OPEN_TAG}\n${escapeUserRequestTag(text)}\n${USER_REQUEST_CLOSE_TAG}`;
}

/**
 * Linear-time removal of balanced XML-like envelope blocks with the given tag
 * name. Handles optional attributes on the opening tag (e.g.
 * `<activated_skill name="...">...</activated_skill>`).
 *
 * If an opening tag has no matching closing tag, removes from the opening tag
 * to the end of the string (fail-closed so a truncated skill body cannot leak
 * into task classification).
 */
function stripEnvelopeBlocks(input: string, tagName: string): string {
  const openPrefix = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  let cursor = 0;
  let result = '';

  while (cursor < input.length) {
    const openIdx = input.indexOf(openPrefix, cursor);
    if (openIdx === -1) {
      result += input.slice(cursor);
      break;
    }

    // Ensure tagName boundary: next char must be '>', whitespace, or '/'.
    const afterName = input[openIdx + openPrefix.length];
    if (
      afterName !== undefined &&
      afterName !== '>' &&
      afterName !== ' ' &&
      afterName !== '\t' &&
      afterName !== '\n' &&
      afterName !== '\r' &&
      afterName !== '/'
    ) {
      result += input.slice(cursor, openIdx + openPrefix.length);
      cursor = openIdx + openPrefix.length;
      continue;
    }

    const openEndIdx = input.indexOf('>', openIdx);
    if (openEndIdx === -1) {
      result += input.slice(cursor);
      break;
    }

    // Append text before this envelope.
    result += input.slice(cursor, openIdx);

    // Self-closing tag `<tag .../>`.
    if (input[openEndIdx - 1] === '/') {
      cursor = openEndIdx + 1;
      continue;
    }

    const closeIdx = input.indexOf(closeTag, openEndIdx + 1);
    if (closeIdx === -1) {
      // Unclosed envelope: drop remainder so truncated external content never
      // masquerades as user intent.
      break;
    }

    cursor = closeIdx + closeTag.length;
  }

  return result;
}

/**
 * Linear-time removal of `REFERENCE_CONTENT_START ... REFERENCE_CONTENT_END`
 * blocks attached for `@file` and MCP resources.
 */
function stripReferenceContentBlocks(input: string): string {
  let cursor = 0;
  let result = '';

  while (cursor < input.length) {
    const startIdx = input.indexOf(REFERENCE_CONTENT_START, cursor);
    if (startIdx === -1) {
      result += input.slice(cursor);
      break;
    }
    result += input.slice(cursor, startIdx);
    const endIdx = input.indexOf(
      REFERENCE_CONTENT_END,
      startIdx + REFERENCE_CONTENT_START.length,
    );
    if (endIdx === -1) {
      // Unclosed reference block: drop remainder to avoid leaking file payloads.
      break;
    }
    cursor = endIdx + REFERENCE_CONTENT_END.length;
  }

  return result;
}

/**
 * Extracts explicit `<user_request>...</user_request>` blocks from text if
 * present. Returns `undefined` when no explicit envelope is found.
 */
function extractExplicitUserRequestBlocks(text: string): string | undefined {
  const extracted: string[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const startIdx = text.indexOf(USER_REQUEST_OPEN_TAG, cursor);
    if (startIdx === -1) break;
    const bodyStart = startIdx + USER_REQUEST_OPEN_TAG.length;
    const endIdx = text.indexOf(USER_REQUEST_CLOSE_TAG, bodyStart);
    if (endIdx === -1) break;
    const body = text
      .slice(bodyStart, endIdx)
      .replaceAll('&lt;/user_request&gt;', USER_REQUEST_CLOSE_TAG)
      .replaceAll('&lt;user_request&gt;', USER_REQUEST_OPEN_TAG)
      .trim();
    if (body) extracted.push(body);
    cursor = endIdx + USER_REQUEST_CLOSE_TAG.length;
  }

  return extracted.length > 0 ? extracted.join('\n').trim() : undefined;
}

/**
 * Removes non-user envelopes (skills, system notes, hook context, referenced
 * file/MCP payloads) from text while leaving actual user directives intact.
 */
export function stripNonUserEnvelopes(text: string): string {
  let cleaned = text;
  cleaned = stripEnvelopeBlocks(cleaned, 'activated_skill');
  cleaned = stripEnvelopeBlocks(cleaned, 'system_note');
  cleaned = stripEnvelopeBlocks(cleaned, 'hook_context');
  cleaned = stripReferenceContentBlocks(cleaned);
  return cleaned.trim();
}

/**
 * Collects plain text parts from a `PartListUnion` (ignoring non-text parts
 * like `inlineData`, `functionCall`, and `functionResponse`).
 */
export function collectTextParts(
  parts: PartListUnion | readonly Part[] | undefined,
): string[] {
  if (!parts) return [];
  if (typeof parts === 'string') {
    return parts.trim() ? [parts] : [];
  }
  if (!Array.isArray(parts)) {
    const maybeText =
      typeof parts === 'object' && parts !== null && 'text' in parts
        ? parts.text
        : undefined;
    return typeof maybeText === 'string' && maybeText.trim() ? [maybeText] : [];
  }
  const texts: string[] = [];
  for (const part of parts) {
    if (typeof part === 'string') {
      if (part.trim()) texts.push(part);
    } else if (
      typeof part === 'object' &&
      part !== null &&
      'text' in part &&
      typeof part.text === 'string' &&
      part.text.trim()
    ) {
      texts.push(part.text);
    }
  }
  return texts;
}

/**
 * Extracts the authoritative user intent text from a request's parts or raw
 * string, excluding attached skill instructions, `<system_note>`, `<hook_context>`,
 * and referenced file/MCP blocks.
 *
 * Precedence:
 * 1. Explicit `<user_request>...</user_request>` envelope(s) if present.
 * 2. Remaining text after stripping non-user envelopes.
 */
export function extractUserIntentText(
  input: PartListUnion | readonly Part[] | undefined,
  maxLength = 4000,
): string | undefined {
  const textParts = collectTextParts(input);
  if (textParts.length === 0) return undefined;

  const joined = textParts.join('\n');

  // 1. Authoritative explicit envelope wins over everything else in the turn.
  const explicit = extractExplicitUserRequestBlocks(joined);
  if (explicit) {
    return maxLength > 0 ? explicit.slice(0, maxLength) : explicit;
  }

  // 2. Fallback: strip attached skill/system/hook/reference envelopes.
  const strippedParts = textParts
    .map((part) => stripNonUserEnvelopes(part))
    .filter(Boolean);

  if (strippedParts.length > 0) {
    // Also strip across part boundaries in case an envelope spans multiple parts.
    const combinedStripped = stripNonUserEnvelopes(joined);
    const chosen = combinedStripped || strippedParts.join('\n');
    const trimmed = chosen.trim();
    if (trimmed) {
      return maxLength > 0 ? trimmed.slice(0, maxLength) : trimmed;
    }
  }

  return undefined;
}

/**
 * Extracts the latest authoritative user intent text from conversation contents.
 * Skips model turns, function-response-only turns, and turns containing only
 * attached non-user envelopes (skills/hooks/references).
 */
export function extractLatestUserIntentFromContents(
  contents: readonly Content[],
  maxLength = 4000,
): string | undefined {
  for (let i = contents.length - 1; i >= 0; i--) {
    const content = contents[i];
    if (content.role !== 'user' || !content.parts) continue;
    const intent = extractUserIntentText(content.parts, maxLength);
    if (intent) return intent;
  }
  return undefined;
}

/**
 * Returns true if the request contains an attached `<activated_skill>` block.
 */
export function hasAttachedSkillContent(
  input: PartListUnion | readonly Part[] | undefined,
): boolean {
  const joined = collectTextParts(input).join('\n');
  return joined.includes('<activated_skill');
}
