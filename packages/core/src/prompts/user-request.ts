/**
 * Authoritative user request extraction and source-aware separation.
 *
 * Keeps attached skill instructions, agent-selection notes, system notes,
 * hook context, and referenced file/MCP payloads strictly separate from the
 * user's actual task intent. Untrusted content can NEVER forge an
 * authoritative user directive by embedding `<user_request>` tags.
 *
 * Provenance precedence:
 * 1. Explicit caller-supplied `authoritativeUserRequest` (e.g. CLI input).
 * 2. Runtime `WeakMap` part provenance tags (`source === 'user'`), which
 *    cannot be forged by text inside referenced files, MCP payloads, or hooks.
 * 3. Fallback for untagged legacy/raw inputs: strip ALL non-user envelopes
 *    FIRST, then unwrap a leading/standalone `<user_request>` wrapper only if
 *    present in the remaining trusted slice — preserving literal XML-like tags
 *    typed by the user.
 */
import type { Content, Part, PartListUnion } from '@m31a/genai';
import {
  REFERENCE_CONTENT_START,
  REFERENCE_CONTENT_END,
} from '../utils/constants.js';

export const USER_REQUEST_OPEN_TAG = '<user_request>';
export const USER_REQUEST_CLOSE_TAG = '</user_request>';

export type RequestPartSource =
  | 'user'
  | 'skill'
  | 'agent_selection'
  | 'local_file'
  | 'mcp_resource'
  | 'hook'
  | 'system_note';

/**
 * Runtime-only provenance map attached to Part objects. Because WeakMap
 * entries exist strictly in JS memory, untrusted text inside files, MCP
 * resources, skills, or hooks cannot forge a `'user'` tag.
 */
const partSourceRegistry = new WeakMap<object, RequestPartSource>();

/**
 * Attaches an unforgeable runtime provenance tag to a Part object and returns it.
 */
export function tagPartSource<T extends object>(
  part: T,
  source: RequestPartSource,
): T {
  partSourceRegistry.set(part, source);
  return part;
}

/**
 * Reads the runtime provenance tag attached to a Part object, if any.
 */
export function getPartSource(part: unknown): RequestPartSource | undefined {
  if (typeof part !== 'object' || part === null) {
    return undefined;
  }
  return partSourceRegistry.get(part);
}

/**
 * Escapes `<user_request>` tags inside literal user text so user input
 * cannot prematurely terminate an enclosing envelope.
 */
export function escapeUserRequestTag(text: string): string {
  return text
    .replaceAll(USER_REQUEST_CLOSE_TAG, '&lt;/user_request&gt;')
    .replaceAll(USER_REQUEST_OPEN_TAG, '&lt;user_request&gt;');
}

/**
 * Wraps the original user request in an explicit envelope for model clarity.
 */
export function wrapUserRequest(text: string): string {
  return `${USER_REQUEST_OPEN_TAG}\n${escapeUserRequestTag(text)}\n${USER_REQUEST_CLOSE_TAG}`;
}

/**
 * Unwraps a `wrapUserRequest()` envelope ONLY when the entire trimmed string
 * is bounded by a single balanced `<user_request>\n...\n</user_request>` pair.
 * Does NOT extract forged inner tags from arbitrary prose.
 */
function unwrapStandaloneUserRequestEnvelope(text: string): string {
  const trimmed = text.trim();
  if (
    !trimmed.startsWith(USER_REQUEST_OPEN_TAG) ||
    !trimmed.endsWith(USER_REQUEST_CLOSE_TAG)
  ) {
    return trimmed;
  }
  const innerStart = USER_REQUEST_OPEN_TAG.length;
  const innerEnd = trimmed.length - USER_REQUEST_CLOSE_TAG.length;
  if (innerEnd < innerStart) return trimmed;
  const inner = trimmed.slice(innerStart, innerEnd);
  // Refuse to unwrap if another unescaped opening/closing tag exists inside.
  if (
    inner.includes(USER_REQUEST_OPEN_TAG) ||
    inner.includes(USER_REQUEST_CLOSE_TAG)
  ) {
    return trimmed;
  }
  return inner
    .replaceAll('&lt;/user_request&gt;', USER_REQUEST_CLOSE_TAG)
    .replaceAll('&lt;user_request&gt;', USER_REQUEST_OPEN_TAG)
    .trim();
}

/**
 * Linear-time removal of balanced XML-like envelope blocks with the given tag
 * name. Handles optional attributes on the opening tag (e.g.
 * `<activated_skill name="...">...</activated_skill>`).
 *
 * If an opening tag has no matching closing tag, removes from the opening tag
 * to the end of the string (fail-closed so a truncated external body cannot
 * leak into task classification).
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

function readPartText(part: unknown): string | undefined {
  if (typeof part === 'string') {
    return part;
  }
  if (typeof part === 'object' && part !== null && 'text' in part) {
    const candidate = part as { text?: unknown };
    if (typeof candidate.text === 'string') {
      return candidate.text;
    }
  }
  return undefined;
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
    const text = readPartText(parts);
    return text && text.trim() ? [text] : [];
  }
  const texts: string[] = [];
  for (const part of parts) {
    const text = readPartText(part);
    if (text && text.trim()) {
      texts.push(text);
    }
  }
  return texts;
}

function extractFromTaggedParts(parts: readonly unknown[]): {
  hasAnyTag: boolean;
  userText?: string;
} {
  let hasAnyTag = false;
  let hasUserTag = false;
  const userTexts: string[] = [];

  for (const part of parts) {
    const source = getPartSource(part);
    if (source === undefined) continue;
    hasAnyTag = true;
    if (source === 'user') {
      hasUserTag = true;
      const text = readPartText(part);
      if (text && text.trim()) {
        userTexts.push(unwrapStandaloneUserRequestEnvelope(text));
      }
    }
  }

  if (!hasAnyTag) {
    return { hasAnyTag: false };
  }
  if (hasUserTag) {
    const joined = userTexts.filter(Boolean).join('\n').trim();
    return { hasAnyTag: true, userText: joined || undefined };
  }
  // Only non-user tagged parts were present (e.g. hooks, skills, files, MCP).
  // Do NOT fall through to scanning them unless untagged parts also exist.
  return { hasAnyTag: true, userText: undefined };
}

/**
 * Extracts the authoritative user intent text from a request's parts or raw
 * string, strictly excluding attached skill instructions, agent-selection
 * notes, `<system_note>`, `<hook_context>`, and referenced file/MCP payloads.
 *
 * Security invariant: untrusted referenced content, MCP payloads, or hook
 * context can NEVER hijack intent extraction by containing `<user_request>` tags.
 */
export function extractUserIntentText(
  input: PartListUnion | readonly Part[] | undefined,
  maxLength = 4000,
): string | undefined {
  if (!input) return undefined;

  const partArray: readonly unknown[] = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? [input]
      : [input];

  // 1. Source-aware path: trust runtime WeakMap provenance tags exclusively.
  const tagged = extractFromTaggedParts(partArray);
  if (tagged.hasAnyTag) {
    if (tagged.userText) {
      return maxLength > 0
        ? tagged.userText.slice(0, maxLength)
        : tagged.userText;
    }
    // Collect any *untagged* text parts only (strictly skipping non-user tagged parts).
    const untaggedTexts: string[] = [];
    for (const part of partArray) {
      if (getPartSource(part) !== undefined) continue;
      const text = readPartText(part);
      if (text && text.trim()) {
        untaggedTexts.push(text);
      }
    }
    if (untaggedTexts.length === 0) return undefined;
    const cleaned = stripNonUserEnvelopes(untaggedTexts.join('\n'));
    if (!cleaned) return undefined;
    const unwrapped = unwrapStandaloneUserRequestEnvelope(cleaned);
    return maxLength > 0 ? unwrapped.slice(0, maxLength) : unwrapped;
  }

  // 2. Fallback for untagged inputs (raw strings, legacy callers, API payloads):
  //    Strip ALL non-user envelopes FIRST before checking for a standalone
  //    <user_request> wrapper. Never scan unstripped text for <user_request>.
  const textParts = collectTextParts(input);
  if (textParts.length === 0) return undefined;

  const joined = textParts.join('\n');
  const combinedStripped = stripNonUserEnvelopes(joined);
  if (combinedStripped) {
    const unwrapped = unwrapStandaloneUserRequestEnvelope(combinedStripped);
    if (unwrapped) {
      return maxLength > 0 ? unwrapped.slice(0, maxLength) : unwrapped;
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
 * Returns true if the request contains an attached `<activated_skill>` block
 * or a part explicitly tagged with source `'skill'`.
 */
export function hasAttachedSkillContent(
  input: PartListUnion | readonly Part[] | undefined,
): boolean {
  if (!input) return false;
  if (Array.isArray(input)) {
    for (const part of input) {
      if (getPartSource(part) === 'skill') return true;
    }
  } else if (getPartSource(input) === 'skill') {
    return true;
  }
  const joined = collectTextParts(input).join('\n');
  return joined.includes('<activated_skill');
}
