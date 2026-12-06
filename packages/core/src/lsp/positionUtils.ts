/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

import type {
  Position,
  Range,
  TextDocumentContentChangeEvent,
} from 'vscode-languageserver-protocol';
import type {
  LspModelPosition,
  LspModelRange,
  LspPositionEncoding,
} from './types.js';
import { LspError } from './errors.js';

export interface SplitLineEntry {
  text: string;
  lineEnding: '\r\n' | '\n' | '\r' | '';
}

/**
 * Splits text into lines while preserving line-ending boundaries (`\r\n`, `\n`, `\r`).
 */
export function splitLinesWithEndings(text: string): SplitLineEntry[] {
  const lines: SplitLineEntry[] = [];
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text.charCodeAt(i);
    if (ch === 13 /* \r */) {
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 10 /* \n */) {
        lines.push({ text: text.slice(start, i), lineEnding: '\r\n' });
        i += 2;
        start = i;
      } else {
        lines.push({ text: text.slice(start, i), lineEnding: '\r' });
        i += 1;
        start = i;
      }
    } else if (ch === 10 /* \n */) {
      lines.push({ text: text.slice(start, i), lineEnding: '\n' });
      i += 1;
      start = i;
    } else {
      i += 1;
    }
  }
  lines.push({ text: text.slice(start), lineEnding: '' });
  return lines;
}

/**
 * Validates 1-based model coordinates.
 */
export function validateModelPosition(line: number, character: number): void {
  if (!Number.isInteger(line) || line < 1) {
    throw new LspError(
      `Invalid line number ${String(line)}: must be a 1-based integer >= 1.`,
      'INVALID_PARAMS',
    );
  }
  if (!Number.isInteger(character) || character < 1) {
    throw new LspError(
      `Invalid character column ${String(character)}: must be a 1-based integer >= 1.`,
      'INVALID_PARAMS',
    );
  }
}

/**
 * Converts a 0-based UTF-16 code-unit index within `lineText` to an LSP character
 * offset in the negotiated `encoding` (`utf-16`, `utf-8`, or `utf-32`).
 */
export function utf16OffsetToLspCharacter(
  lineText: string,
  utf16Offset: number,
  encoding: LspPositionEncoding = 'utf-16',
): number {
  const clamped = Math.max(0, Math.min(utf16Offset, lineText.length));
  if (encoding === 'utf-16') {
    return clamped;
  }
  const prefix = lineText.slice(0, clamped);
  if (encoding === 'utf-8') {
    return Buffer.byteLength(prefix, 'utf8');
  }
  // utf-32: count Unicode code points
  let codePoints = 0;
  for (const _cp of prefix) {
    codePoints += 1;
  }
  return codePoints;
}

/**
 * Converts an LSP character offset in `encoding` (`utf-16`, `utf-8`, or `utf-32`)
 * back to a 0-based UTF-16 code-unit index within `lineText`.
 */
export function lspCharacterToUtf16Offset(
  lineText: string,
  lspCharacter: number,
  encoding: LspPositionEncoding = 'utf-16',
): number {
  const target = Math.max(0, lspCharacter);
  if (encoding === 'utf-16') {
    return Math.min(target, lineText.length);
  }

  let utf16Index = 0;
  if (encoding === 'utf-8') {
    let byteCount = 0;
    for (const cp of lineText) {
      const cpBytes = Buffer.byteLength(cp, 'utf8');
      if (byteCount + cpBytes > target) {
        break;
      }
      byteCount += cpBytes;
      utf16Index += cp.length;
    }
    return utf16Index;
  }

  // utf-32
  let codePointCount = 0;
  for (const cp of lineText) {
    if (codePointCount >= target) {
      break;
    }
    codePointCount += 1;
    utf16Index += cp.length;
  }
  return utf16Index;
}

/**
 * Converts a 1-based model position (line, character) into a 0-based LSP Position
 * taking line bounds and the negotiated position encoding into account.
 */
export function modelPositionToLspPosition(
  documentText: string,
  line1Based: number,
  character1Based: number,
  encoding: LspPositionEncoding = 'utf-16',
): Position {
  validateModelPosition(line1Based, character1Based);
  const lines = splitLinesWithEndings(documentText);
  const zeroLine = Math.min(line1Based - 1, Math.max(0, lines.length - 1));
  const lineText = lines[zeroLine]?.text ?? '';
  const utf16Offset = Math.max(
    0,
    Math.min(character1Based - 1, lineText.length),
  );
  return {
    line: zeroLine,
    character: utf16OffsetToLspCharacter(lineText, utf16Offset, encoding),
  };
}

/**
 * Converts a 0-based LSP Position into a 1-based model position.
 * If `documentText` is available, translates non-UTF-16 encodings back to UTF-16 character columns.
 */
export function lspPositionToModelPosition(
  lspPos: Position,
  encoding: LspPositionEncoding = 'utf-16',
  documentText?: string,
): LspModelPosition {
  const zeroLine = Math.max(0, lspPos.line);
  let zeroChar = Math.max(0, lspPos.character);
  if (documentText !== undefined && encoding !== 'utf-16') {
    const lines = splitLinesWithEndings(documentText);
    const lineText = lines[zeroLine]?.text;
    if (lineText !== undefined) {
      zeroChar = lspCharacterToUtf16Offset(lineText, zeroChar, encoding);
    }
  }
  return {
    line: zeroLine + 1,
    character: zeroChar + 1,
  };
}

/**
 * Converts a 0-based LSP Range into a 1-based model range.
 */
export function lspRangeToModelRange(
  range: Range,
  encoding: LspPositionEncoding = 'utf-16',
  documentText?: string,
): LspModelRange {
  return {
    start: lspPositionToModelPosition(range.start, encoding, documentText),
    end: lspPositionToModelPosition(range.end, encoding, documentText),
  };
}

/**
 * Converts a 0-based string index in `text` to a 0-based LSP Position in `encoding`.
 */
export function stringOffsetToLspPosition(
  text: string,
  offset: number,
  encoding: LspPositionEncoding = 'utf-16',
): Position {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 0;
  let lineStart = 0;
  let i = 0;
  while (i < clamped) {
    const ch = text.charCodeAt(i);
    if (ch === 13 /* \r */) {
      if (i + 1 < clamped && text.charCodeAt(i + 1) === 10 /* \n */) {
        i += 2;
        line += 1;
        lineStart = i;
      } else {
        i += 1;
        line += 1;
        lineStart = i;
      }
    } else if (ch === 10 /* \n */) {
      i += 1;
      line += 1;
      lineStart = i;
    } else {
      i += 1;
    }
  }
  const linePrefix = text.slice(lineStart, clamped);
  return {
    line,
    character: utf16OffsetToLspCharacter(
      linePrefix,
      linePrefix.length,
      encoding,
    ),
  };
}

/**
 * Computes a minimal single-span incremental LSP change event between `previousText`
 * and `nextText`, avoiding splitting CRLF pairs or surrogate pairs.
 */
export function computeIncrementalTextChange(
  previousText: string,
  nextText: string,
  encoding: LspPositionEncoding = 'utf-16',
): TextDocumentContentChangeEvent | null {
  if (previousText === nextText) {
    return null;
  }

  const minLen = Math.min(previousText.length, nextText.length);
  let prefixLen = 0;
  while (
    prefixLen < minLen &&
    previousText.charCodeAt(prefixLen) === nextText.charCodeAt(prefixLen)
  ) {
    prefixLen += 1;
  }

  // Do not split a UTF-16 surrogate pair in the prefix
  if (
    prefixLen > 0 &&
    prefixLen < previousText.length &&
    previousText.charCodeAt(prefixLen - 1) >= 0xd800 &&
    previousText.charCodeAt(prefixLen - 1) <= 0xdbff
  ) {
    prefixLen -= 1;
  }
  // Do not split a CRLF pair in the prefix
  if (
    prefixLen > 0 &&
    previousText.charCodeAt(prefixLen - 1) === 13 &&
    (previousText.charCodeAt(prefixLen) === 10 ||
      nextText.charCodeAt(prefixLen) === 10)
  ) {
    prefixLen -= 1;
  }

  let prevEnd = previousText.length;
  let nextEnd = nextText.length;
  while (
    prevEnd > prefixLen &&
    nextEnd > prefixLen &&
    previousText.charCodeAt(prevEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }

  // Do not split a UTF-16 surrogate pair in the suffix
  if (
    prevEnd < previousText.length &&
    prevEnd > prefixLen &&
    previousText.charCodeAt(prevEnd) >= 0xdc00 &&
    previousText.charCodeAt(prevEnd) <= 0xdfff
  ) {
    prevEnd += 1;
    nextEnd += 1;
  }
  // Do not split a CRLF pair in the suffix
  if (
    prevEnd < previousText.length &&
    prevEnd > prefixLen &&
    previousText.charCodeAt(prevEnd) === 10 &&
    (previousText.charCodeAt(prevEnd - 1) === 13 ||
      nextText.charCodeAt(nextEnd - 1) === 13)
  ) {
    prevEnd += 1;
    nextEnd += 1;
  }

  const start = stringOffsetToLspPosition(previousText, prefixLen, encoding);
  const end = stringOffsetToLspPosition(previousText, prevEnd, encoding);
  return {
    range: { start, end },
    rangeLength: encoding === 'utf-16' ? prevEnd - prefixLen : undefined,
    text: nextText.slice(prefixLen, nextEnd),
  };
}
