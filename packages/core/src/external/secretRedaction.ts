/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import { redactSensitiveErrorText } from '../utils/retryPolicy.js';

const EXTRA_SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED_PRIVATE_KEY]',
  ],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]'],
  [
    /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    '[REDACTED_JWT]',
  ],
  [
    /\b((?:OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|NVIDIA_API_KEY|OPENCODE_SERVER_PASSWORD|AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|SLACK_TOKEN|[A-Z][A-Z0-9_]*(?:SECRET|SECRET_KEY|ACCESS_KEY|PASSWORD|PASSWD|TOKEN|API_KEY|PRIVATE_KEY|CREDENTIAL))\s*[:=]\s*["']?)[^\s"';]{6,}(["']?)/g,
    '$1[REDACTED]$2',
  ],
  [
    /\b((?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:)[^@\s]+(@)/gi,
    '$1[REDACTED]$2',
  ],
];

const SENSITIVE_KEY_NAME_REGEX =
  /(password|passwd|secret|token|api[_-]?key|private[_-]?key|authorization|cookie|credential)/i;

/**
 * Best-effort, non-exhaustive redaction for imported transcript text before
 * persistence or external model transmission.
 */
export function redactTranscriptSecrets(text: string): string {
  if (!text) {
    return text;
  }
  let sanitized = redactSensitiveErrorText(text);
  for (const [pattern, replacement] of EXTRA_SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized;
}

export function redactUnknownTranscriptRecord(
  record: Record<string, unknown>,
  seen = new WeakSet<object>(),
  depth = 0,
): Record<string, unknown> {
  if (depth > 8) {
    return { truncated: '[TRUNCATED_DEPTH]' };
  }
  if (seen.has(record)) {
    return { circular: '[CIRCULAR]' };
  }
  seen.add(record);

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (SENSITIVE_KEY_NAME_REGEX.test(key) && typeof entry === 'string') {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactUnknownTranscriptValue(entry, seen, depth + 1);
    }
  }
  return out;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Best-effort deep redaction for structured tool arguments, metadata, or error
 * payloads retrieved from external agent transcripts.
 */
export function redactUnknownTranscriptValue(
  value: unknown,
  seen = new WeakSet<object>(),
  depth = 0,
): unknown {
  if (depth > 8) {
    return '[TRUNCATED_DEPTH]';
  }
  if (typeof value === 'string') {
    return redactTranscriptSecrets(value);
  }
  if (!isRecordObject(value) && !Array.isArray(value)) {
    return value;
  }
  if (seen.has(value)) {
    return '[CIRCULAR]';
  }
  if (Array.isArray(value)) {
    seen.add(value);
    return value.map((item) =>
      redactUnknownTranscriptValue(item, seen, depth + 1),
    );
  }

  return redactUnknownTranscriptRecord(value, seen, depth);
}
