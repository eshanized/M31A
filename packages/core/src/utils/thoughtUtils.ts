import {
  estimateTokenCountSync,
  NON_ASCII_TOKENS_PER_CHAR,
} from './tokenCalculation.js';

export type ThoughtSummary = {
  subject: string;
  description: string;
};

const START_DELIMITER = '**';
const END_DELIMITER = '**';
const MAX_CHARS_FOR_FULL_HEURISTIC = 100_000;
const ASCII_TOKENS_PER_CHAR = 0.25;
const MAX_INCREMENTAL_SUBJECT_BUFFER_CHARS = 256;

function isWhitespaceCharCode(code: number): boolean {
  // Matches JS \s for common whitespace + Unicode whitespace check fallback
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 11 ||
    code === 12 ||
    code === 160 ||
    (code > 127 && /\s/.test(String.fromCharCode(code)))
  );
}

function accumulateStringTokenFloat(text: string): number {
  let tokens = 0;
  for (let i = 0; i < text.length; i++) {
    tokens +=
      text.charCodeAt(i) <= 127
        ? ASCII_TOKENS_PER_CHAR
        : NON_ASCII_TOKENS_PER_CHAR;
  }
  return tokens;
}

/**
 * Parses a raw thought string into a structured ThoughtSummary object.
 *
 * Thoughts are expected to have a bold "subject" part enclosed in double
 * asterisks (e.g., **Subject**). The rest of the string is considered
 * the description. This function only parses the first valid subject found.
 *
 * @param rawText The raw text of the thought.
 * @returns A ThoughtSummary object. If no valid subject is found, the entire
 * string is treated as the description.
 */
export function parseThought(rawText: string): ThoughtSummary {
  const startIndex = rawText.indexOf(START_DELIMITER);
  if (startIndex === -1) {
    // No start delimiter found, the whole text is the description.
    return { subject: '', description: rawText.trim() };
  }

  const endIndex = rawText.indexOf(
    END_DELIMITER,
    startIndex + START_DELIMITER.length,
  );
  if (endIndex === -1) {
    // Start delimiter found but no end delimiter, so it's not a valid subject.
    // Treat the entire string as the description.
    return { subject: '', description: rawText.trim() };
  }

  const subject = rawText
    .substring(startIndex + START_DELIMITER.length, endIndex)
    .trim();

  // The description is everything before the start delimiter and after the end delimiter.
  const description = (
    rawText.substring(0, startIndex) +
    rawText.substring(endIndex + END_DELIMITER.length)
  ).trim();

  return { subject, description };
}

/**
 * Incrementally parses streamed thought text chunks while preserving partial
 * `**Subject**` delimiters split across chunk boundaries.
 */
export class IncrementalThoughtParser {
  private pendingBuffer = '';

  push(chunk: string): ThoughtSummary[] {
    if (!chunk && !this.pendingBuffer) {
      return [];
    }

    const combined = this.pendingBuffer ? this.pendingBuffer + chunk : chunk;
    this.pendingBuffer = '';

    // Check if combined ends with a trailing single '*' that might complete '**'
    // on the next chunk, or has an unclosed '**' subject within the buffer cap.
    const startIndex = combined.indexOf(START_DELIMITER);
    if (startIndex === -1) {
      if (combined.endsWith('*')) {
        const prefix = combined.slice(0, -1).trim();
        this.pendingBuffer = '*';
        return prefix ? [{ subject: '', description: prefix }] : [];
      }
      return [{ subject: '', description: combined.trim() }];
    }

    const endIndex = combined.indexOf(
      END_DELIMITER,
      startIndex + START_DELIMITER.length,
    );
    if (endIndex === -1) {
      if (combined.length < MAX_INCREMENTAL_SUBJECT_BUFFER_CHARS) {
        this.pendingBuffer = combined;
        return [];
      }
      return [parseThought(combined)];
    }

    return [parseThought(combined)];
  }

  flush(): ThoughtSummary | null {
    if (!this.pendingBuffer) {
      return null;
    }
    const buffered = this.pendingBuffer;
    this.pendingBuffer = '';
    return parseThought(buffered);
  }

  reset(): void {
    this.pendingBuffer = '';
  }
}

function needsSpaceBetween(prev: string, next: string): boolean {
  const prevCode = prev.charCodeAt(prev.length - 1);
  if (isWhitespaceCharCode(prevCode)) {
    return false;
  }
  const nextChar = next[0];
  if (
    nextChar === '.' ||
    nextChar === ',' ||
    nextChar === ';' ||
    nextChar === ':' ||
    nextChar === '!' ||
    nextChar === '?' ||
    nextChar === ')' ||
    nextChar === "'" ||
    nextChar === ']' ||
    nextChar === '\n'
  ) {
    return false;
  }
  if (isWhitespaceCharCode(next.charCodeAt(0))) {
    return false;
  }
  return true;
}

function joinThoughtDescription(prev: string, next: string): string {
  if (!prev) return next;
  if (!next) return prev;
  return `${prev}${needsSpaceBetween(prev, next) ? ' ' : ''}${next}`;
}

/**
 * Appends a ThoughtSummary to an existing list, coalescing consecutive chunks
 * that continue the current thought (empty subject or identical subject).
 */
export function appendThoughtSummary(
  entries: ThoughtSummary[],
  next: ThoughtSummary,
): ThoughtSummary[] {
  const { subject, description } = next;
  if (entries.length === 0) {
    return [{ subject, description }];
  }

  const last = entries[entries.length - 1];
  const isContinuation =
    subject === '' || (subject === last.subject && last.subject !== '');
  if (!isContinuation) {
    return [...entries, { subject, description }];
  }

  const updatedLast: ThoughtSummary = {
    subject: last.subject,
    description: joinThoughtDescription(last.description, description),
  };
  return [...entries.slice(0, -1), updatedLast];
}

/**
 * Estimates the token count of a ThoughtSummary from its text content.
 */
export function estimateThoughtTokens(thought: ThoughtSummary): number {
  const subject = thought.subject.trim();
  const description = thought.description.trim();
  if (!subject && !description) {
    return 0;
  }
  const text =
    subject && description
      ? `${subject}\n${description}`
      : subject || description;
  return Math.max(1, estimateTokenCountSync([{ text }]));
}

interface IncrementalThoughtEntry {
  subject: string;
  subjectTrimmedLen: number;
  subjectFloatTokens: number;
  descChunks: string[];
  hasNonEmptyDesc: boolean;
  lastTailStr: string;
  trimmedStartFound: boolean;
  trimmedDescLen: number;
  trimmedDescFloatTokens: number;
  pendingWsLen: number;
  pendingWsFloatTokens: number;
  dirty: boolean;
  materialized: ThoughtSummary;
  estimatedTokens: number;
}

function createIncrementalEntry(next: ThoughtSummary): IncrementalThoughtEntry {
  const trimmedSubject = next.subject.trim();
  const entry: IncrementalThoughtEntry = {
    subject: next.subject,
    subjectTrimmedLen: trimmedSubject.length,
    subjectFloatTokens:
      trimmedSubject.length > 0 &&
      trimmedSubject.length <= MAX_CHARS_FOR_FULL_HEURISTIC
        ? accumulateStringTokenFloat(trimmedSubject)
        : 0,
    descChunks: next.description ? [next.description] : [],
    hasNonEmptyDesc: Boolean(next.description),
    lastTailStr: next.description
      ? next.description.slice(Math.max(0, next.description.length - 1))
      : '',
    trimmedStartFound: false,
    trimmedDescLen: 0,
    trimmedDescFloatTokens: 0,
    pendingWsLen: 0,
    pendingWsFloatTokens: 0,
    dirty: false,
    materialized: { subject: next.subject, description: next.description },
    estimatedTokens: 0,
  };
  if (next.description) {
    ingestTrimmedDelta(entry, next.description);
  }
  entry.estimatedTokens = computeEntryTokenEstimate(entry);
  return entry;
}

function ingestTrimmedDelta(
  entry: IncrementalThoughtEntry,
  delta: string,
): void {
  const len = delta.length;
  let i = 0;

  if (!entry.trimmedStartFound) {
    while (i < len && isWhitespaceCharCode(delta.charCodeAt(i))) {
      i++;
    }
    if (i >= len) {
      return;
    }
    entry.trimmedStartFound = true;
  }

  // Find trailing whitespace span in this delta
  let end = len;
  while (end > i && isWhitespaceCharCode(delta.charCodeAt(end - 1))) {
    end--;
  }

  // If the slice [i, end) has non-whitespace content, any previously pending
  // trailing whitespace is now interior whitespace and must be committed.
  if (end > i) {
    if (entry.pendingWsLen > 0) {
      entry.trimmedDescLen += entry.pendingWsLen;
      entry.trimmedDescFloatTokens += entry.pendingWsFloatTokens;
      entry.pendingWsLen = 0;
      entry.pendingWsFloatTokens = 0;
    }
    for (let k = i; k < end; k++) {
      entry.trimmedDescFloatTokens +=
        delta.charCodeAt(k) <= 127
          ? ASCII_TOKENS_PER_CHAR
          : NON_ASCII_TOKENS_PER_CHAR;
    }
    entry.trimmedDescLen += end - i;
  }

  // Buffer trailing whitespace [end, len)
  if (end < len) {
    for (let k = end; k < len; k++) {
      entry.pendingWsFloatTokens +=
        delta.charCodeAt(k) <= 127
          ? ASCII_TOKENS_PER_CHAR
          : NON_ASCII_TOKENS_PER_CHAR;
    }
    entry.pendingWsLen += len - end;
  }
}

function computeEntryTokenEstimate(entry: IncrementalThoughtEntry): number {
  const hasSubject = entry.subjectTrimmedLen > 0;
  const hasDesc = entry.trimmedDescLen > 0;
  if (!hasSubject && !hasDesc) {
    return 0;
  }
  const totalLen =
    entry.subjectTrimmedLen +
    (hasSubject && hasDesc ? 1 : 0) +
    entry.trimmedDescLen;
  if (totalLen > MAX_CHARS_FOR_FULL_HEURISTIC) {
    return Math.max(1, Math.floor(totalLen / 4));
  }
  const floatSum =
    (entry.subjectTrimmedLen > MAX_CHARS_FOR_FULL_HEURISTIC
      ? entry.subjectTrimmedLen / 4
      : entry.subjectFloatTokens) +
    (hasSubject && hasDesc ? ASCII_TOKENS_PER_CHAR : 0) +
    entry.trimmedDescFloatTokens;
  return Math.max(1, Math.floor(floatSum));
}

function materializeEntry(entry: IncrementalThoughtEntry): ThoughtSummary {
  if (!entry.dirty) {
    return entry.materialized;
  }
  const description =
    entry.descChunks.length <= 1
      ? (entry.descChunks[0] ?? '')
      : entry.descChunks.join('');
  if (entry.descChunks.length > 1) {
    entry.descChunks = [description];
  }
  entry.materialized = {
    subject: entry.subject,
    description,
  };
  entry.estimatedTokens = computeEntryTokenEstimate(entry);
  entry.dirty = false;
  return entry.materialized;
}

/**
 * Incremental accumulator for streamed `ThoughtSummary` entries.
 *
 * Avoids O(N^2) string concatenation, token re-scanning, and unnecessary object
 * churn by tracking per-entry token counts incrementally and keeping completed
 * entries immutable with stable references.
 */
export class ThoughtStreamAccumulator {
  private entries: IncrementalThoughtEntry[] = [];

  get length(): number {
    return this.entries.length;
  }

  append(next: ThoughtSummary): void {
    const { subject, description } = next;
    if (this.entries.length === 0) {
      this.entries.push(createIncrementalEntry(next));
      return;
    }

    const last = this.entries[this.entries.length - 1];
    const isContinuation =
      subject === '' || (subject === last.subject && last.subject !== '');
    if (!isContinuation) {
      materializeEntry(last);
      this.entries.push(createIncrementalEntry(next));
      return;
    }

    if (!description) {
      return;
    }

    if (!last.hasNonEmptyDesc) {
      last.descChunks.push(description);
      last.hasNonEmptyDesc = true;
      last.lastTailStr = description.slice(Math.max(0, description.length - 1));
      ingestTrimmedDelta(last, description);
    } else {
      const addSpace = needsSpaceBetween(last.lastTailStr, description);
      if (addSpace) {
        last.descChunks.push(' ', description);
        ingestTrimmedDelta(last, ' ');
      } else {
        last.descChunks.push(description);
      }
      last.lastTailStr = description.slice(Math.max(0, description.length - 1));
      ingestTrimmedDelta(last, description);
    }
    last.dirty = true;
    last.estimatedTokens = computeEntryTokenEstimate(last);
  }

  getEntries(): ThoughtSummary[] {
    return this.entries.map((entry) => materializeEntry(entry));
  }

  getLatestEntry(): ThoughtSummary | null {
    if (this.entries.length === 0) {
      return null;
    }
    return materializeEntry(this.entries[this.entries.length - 1]);
  }

  getTokenCounts(totalThoughtsTokens?: number): number[] {
    if (this.entries.length === 0) {
      return [];
    }
    if (totalThoughtsTokens !== undefined && totalThoughtsTokens > 0) {
      return allocateThoughtTokenCounts(this.getEntries(), totalThoughtsTokens);
    }
    return this.entries.map((entry) => entry.estimatedTokens);
  }

  clear(): void {
    this.entries = [];
  }
}

/**
 * Allocates token counts across thought entries, preferring a positive
 * API-reported total and falling back to heuristic text estimation.
 */
export function allocateThoughtTokenCounts(
  thoughts: readonly ThoughtSummary[],
  totalThoughtsTokens?: number,
): number[] {
  if (thoughts.length === 0) {
    return [];
  }

  if (totalThoughtsTokens !== undefined && totalThoughtsTokens > 0) {
    if (thoughts.length === 1) {
      return [totalThoughtsTokens];
    }

    const weights = thoughts.map((t) =>
      Math.max(1, t.subject.trim().length + t.description.trim().length),
    );
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    let remaining = totalThoughtsTokens;
    return weights.map((weight, index) => {
      if (index === weights.length - 1) {
        return Math.max(0, remaining);
      }
      const share = Math.round((totalThoughtsTokens * weight) / totalWeight);
      const clamped = Math.min(remaining, Math.max(0, share));
      remaining -= clamped;
      return clamped;
    });
  }

  return thoughts.map((thought) => estimateThoughtTokens(thought));
}
