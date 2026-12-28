import { StringDecoder } from 'node:string_decoder';
import {
  DEFAULT_MAX_LINES_TEXT_FILE,
  MAX_LINE_LENGTH_TEXT_FILE,
} from './constants.js';

export type UnicodeEncoding =
  'utf8' | 'utf16le' | 'utf16be' | 'utf32le' | 'utf32be';

export interface BOMInfo {
  encoding: UnicodeEncoding;
  bomLength: number;
}

/**
 * Detect a Unicode BOM (Byte Order Mark) if present.
 * Reads up to the first 4 bytes and returns encoding + BOM length, else null.
 */
export function detectBOM(buf: Buffer): BOMInfo | null {
  if (buf.length >= 4) {
    // UTF-32 LE: FF FE 00 00
    if (
      buf[0] === 0xff &&
      buf[1] === 0xfe &&
      buf[2] === 0x00 &&
      buf[3] === 0x00
    ) {
      return { encoding: 'utf32le', bomLength: 4 };
    }
    // UTF-32 BE: 00 00 FE FF
    if (
      buf[0] === 0x00 &&
      buf[1] === 0x00 &&
      buf[2] === 0xfe &&
      buf[3] === 0xff
    ) {
      return { encoding: 'utf32be', bomLength: 4 };
    }
  }
  if (buf.length >= 3) {
    // UTF-8: EF BB BF
    if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      return { encoding: 'utf8', bomLength: 3 };
    }
  }
  if (buf.length >= 2) {
    // UTF-16 LE: FF FE (but not UTF-32 LE already matched above)
    if (
      buf[0] === 0xff &&
      buf[1] === 0xfe &&
      (buf.length < 4 || buf[2] !== 0x00 || buf[3] !== 0x00)
    ) {
      return { encoding: 'utf16le', bomLength: 2 };
    }
    // UTF-16 BE: FE FF
    if (buf[0] === 0xfe && buf[1] === 0xff) {
      return { encoding: 'utf16be', bomLength: 2 };
    }
  }
  return null;
}

/**
 * Convert a UTF-16 BE buffer to a JS string by swapping to LE then using Node's decoder.
 */
export function decodeUTF16BE(buf: Buffer): string {
  const usable = buf.length - (buf.length % 2);
  if (usable === 0) return '';
  const swapped = Buffer.from(buf.subarray(0, usable));
  swapped.swap16();
  return swapped.toString('utf16le');
}

/**
 * Decode a UTF-32 buffer (LE or BE) into a JS string.
 * Invalid code points are replaced with U+FFFD, partial trailing bytes are ignored.
 */
export function decodeUTF32(buf: Buffer, littleEndian: boolean): string {
  if (buf.length < 4) return '';
  const usable = buf.length - (buf.length % 4);
  let out = '';
  for (let i = 0; i < usable; i += 4) {
    const cp = littleEndian
      ? (buf[i] |
          (buf[i + 1] << 8) |
          (buf[i + 2] << 16) |
          (buf[i + 3] << 24)) >>>
        0
      : (buf[i + 3] |
          (buf[i + 2] << 8) |
          (buf[i + 1] << 16) |
          (buf[i] << 24)) >>>
        0;
    if (cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
      out += String.fromCodePoint(cp);
    } else {
      out += '\uFFFD';
    }
  }
  return out;
}

/**
 * Decode a buffer that starts with a detected BOM: skips the BOM and decodes
 * the remaining bytes according to the BOM's encoding.
 */
export function decodeBOMContent(buffer: Buffer, bom: BOMInfo): string {
  const content = buffer.subarray(bom.bomLength);
  switch (bom.encoding) {
    case 'utf8':
      return content.toString('utf8');
    case 'utf16le':
      return content.toString('utf16le');
    case 'utf16be':
      return decodeUTF16BE(content);
    case 'utf32le':
      return decodeUTF32(content, true);
    case 'utf32be':
      return decodeUTF32(content, false);
    default:
      return content.toString('utf8');
  }
}

export interface StreamTextRangeOptions {
  /** 1-based line number to start reading from. */
  startLine?: number;
  /** 1-based line number to end reading at (inclusive). */
  endLine?: number;
  /** Maximum characters to retain per line (default: MAX_LINE_LENGTH_TEXT_FILE). */
  maxLineLength?: number;
  /** Maximum number of lines to return when endLine is omitted (default: DEFAULT_MAX_LINES_TEXT_FILE). */
  defaultMaxLines?: number;
  /** Optional hard cap on the number of lines returned even when endLine is provided. */
  maxLines?: number;
  /**
   * Maximum total bytes allowed to read from the stream.
   * When exceeded, throws an Error with `code: 'FILE_TOO_LARGE'`.
   */
  maxBytes?: number;
  /**
   * Stop reading immediately after the requested line range once at least
   * `stopEarlyThresholdBytes` have been scanned (0 = stop immediately after endLine).
   */
  stopEarlyThresholdBytes?: number;
}

export interface StreamTextRangeResult {
  /** Selected lines (not yet suffixed with '... [truncated]', capped at maxLineLength + 1 chars to preserve truncation signal). */
  lines: string[];
  /** 1-based start line index of the slice (equals totalLineCount + 1 if startLine > totalLineCount). */
  startLine: number;
  /** 1-based end line index of the slice. */
  endLine: number;
  /** Total lines in the file if EOF was reached, otherwise undefined. */
  totalLineCount?: number;
  /** True if more lines exist past endLine (set when totalLineCount is undefined or endLine < totalLineCount). */
  hasMoreLines: boolean;
  /** True if any returned line exceeded maxLineLength. */
  linesWereTruncatedInLength: boolean;
}

export class StreamingEncodingDecoder {
  private headerBuf = Buffer.alloc(0);
  private headerResolved = false;
  private encoding: UnicodeEncoding = 'utf8';
  private utf8Decoder = new StringDecoder('utf8');
  private remainder = Buffer.alloc(0);

  write(chunk: Buffer): string {
    if (chunk.length === 0) return '';

    let data = chunk;
    if (!this.headerResolved) {
      this.headerBuf = Buffer.concat([this.headerBuf, chunk]);
      if (this.headerBuf.length < 4) {
        return '';
      }
      this.resolveHeader();
      data = this.headerBuf;
      this.headerBuf = Buffer.alloc(0);
    }

    return this.decodeAligned(data);
  }

  end(): string {
    let out = '';
    if (!this.headerResolved) {
      this.resolveHeader();
      if (this.headerBuf.length > 0) {
        out += this.decodeAligned(this.headerBuf);
        this.headerBuf = Buffer.alloc(0);
      }
    }
    if (this.encoding === 'utf8') {
      out += this.utf8Decoder.end();
    }
    this.remainder = Buffer.alloc(0);
    return out;
  }

  private resolveHeader(): void {
    this.headerResolved = true;
    const bom = detectBOM(this.headerBuf);
    if (bom) {
      this.encoding = bom.encoding;
      this.headerBuf = this.headerBuf.subarray(bom.bomLength);
    } else {
      this.encoding = 'utf8';
    }
  }

  private decodeAligned(chunk: Buffer): string {
    if (chunk.length === 0) return '';
    if (this.encoding === 'utf8') {
      return this.utf8Decoder.write(chunk);
    }

    const combined =
      this.remainder.length > 0
        ? Buffer.concat([this.remainder, chunk])
        : chunk;
    const unitSize =
      this.encoding === 'utf32le' || this.encoding === 'utf32be' ? 4 : 2;
    const usable = combined.length - (combined.length % unitSize);
    this.remainder =
      usable < combined.length
        ? Buffer.from(combined.subarray(usable))
        : Buffer.alloc(0);

    if (usable === 0) return '';
    const slice = combined.subarray(0, usable);
    switch (this.encoding) {
      case 'utf16le':
        return slice.toString('utf16le');
      case 'utf16be':
        return decodeUTF16BE(slice);
      case 'utf32le':
        return decodeUTF32(slice, true);
      case 'utf32be':
        return decodeUTF32(slice, false);
      default:
        return slice.toString('utf8');
    }
  }
}

/**
 * Computes the effective 1-based inclusive line range for a text read.
 */
export function computeRequestedLineRange(
  startLine?: number,
  endLine?: number,
  defaultMaxLines: number = DEFAULT_MAX_LINES_TEXT_FILE,
  maxLines?: number,
): { effectiveStart: number; effectiveEnd: number } {
  const effectiveStart =
    startLine !== undefined && startLine > 0 ? startLine : 1;
  let effectiveEnd =
    endLine !== undefined
      ? Math.max(effectiveStart - 1, endLine)
      : effectiveStart + defaultMaxLines - 1;
  if (maxLines !== undefined) {
    effectiveEnd = Math.min(effectiveEnd, effectiveStart + maxLines - 1);
  }
  return { effectiveStart, effectiveEnd };
}

/**
 * Streams BOM-aware decoded lines from a byte stream without buffering the
 * entire file in memory. Matches `decoded.split(/\r?\n/)` line semantics.
 */
export async function streamTextRangeFromBytes(
  chunks: AsyncIterable<Buffer>,
  options: StreamTextRangeOptions = {},
): Promise<StreamTextRangeResult> {
  const maxLineLength = options.maxLineLength ?? MAX_LINE_LENGTH_TEXT_FILE;
  const defaultMaxLines =
    options.defaultMaxLines ?? DEFAULT_MAX_LINES_TEXT_FILE;
  const { effectiveStart, effectiveEnd } = computeRequestedLineRange(
    options.startLine,
    options.endLine,
    defaultMaxLines,
    options.maxLines,
  );
  const stopThreshold = options.stopEarlyThresholdBytes;

  const decoder = new StreamingEncodingDecoder();
  const selectedLines: string[] = [];
  let linesWereTruncatedInLength = false;
  let currentLineNum = 1;
  let currentLineBuf = '';
  let currentLineTruncated = false;
  let pendingCR = false;
  let totalBytesRead = 0;
  let stoppedEarly = false;

  const appendToCurrentLine = (segment: string): void => {
    if (
      currentLineNum < effectiveStart ||
      currentLineNum > effectiveEnd ||
      segment.length === 0
    ) {
      return;
    }
    // Leading whitespace must not consume the whole per-line budget: if the
    // line so far is all whitespace and this segment's first non-whitespace
    // character would land at/after maxLineLength, drop the whitespace prefix
    // so the actual content is retained. Must run before the truncated check
    // below, since an all-whitespace overflow may have set the flag already;
    // clearing it lets the content that follows be kept instead. The global
    // linesWereTruncatedInLength flag is only set when a line is finished
    // still-truncated (see finishCurrentLine / EOF flush), so a dropped
    // whitespace prefix alone does not mark the result truncated.
    // Mirrors sliceTextContent below.
    let toAppend = segment;
    if (currentLineBuf.trim() === '') {
      const firstNonWhitespace = segment.search(/\S/);
      if (
        firstNonWhitespace !== -1 &&
        currentLineBuf.length + firstNonWhitespace >= maxLineLength
      ) {
        currentLineBuf = '';
        currentLineTruncated = false;
        toAppend = segment.slice(firstNonWhitespace);
      }
    }
    if (currentLineTruncated) {
      return;
    }
    const remaining = maxLineLength - currentLineBuf.length;
    if (toAppend.length <= remaining) {
      currentLineBuf += toAppend;
    } else {
      currentLineBuf += toAppend.slice(0, remaining);
      currentLineTruncated = true;
    }
  };

  const finishCurrentLine = (): boolean => {
    if (currentLineNum >= effectiveStart && currentLineNum <= effectiveEnd) {
      if (currentLineTruncated) {
        linesWereTruncatedInLength = true;
      }
      selectedLines.push(
        currentLineTruncated
          ? `${currentLineBuf}... [truncated]`
          : currentLineBuf,
      );
    }
    currentLineBuf = '';
    currentLineTruncated = false;
    currentLineNum++;
    return (
      stopThreshold !== undefined &&
      currentLineNum > effectiveEnd &&
      totalBytesRead >= stopThreshold
    );
  };

  const processText = (text: string): boolean => {
    let i = 0;
    if (pendingCR) {
      pendingCR = false;
      if (text.length > 0 && text[0] === '\n') {
        i = 1;
        if (finishCurrentLine()) {
          stoppedEarly = true;
          return true;
        }
      } else {
        appendToCurrentLine('\r');
      }
    }

    while (i < text.length) {
      // Find the next '\n' (matching /\r?\n/ semantics, same as String.split(/\r?\n/))
      const nlIdx = text.indexOf('\n', i);
      if (nlIdx === -1) {
        if (text[text.length - 1] === '\r') {
          appendToCurrentLine(text.slice(i, text.length - 1));
          pendingCR = true;
        } else {
          appendToCurrentLine(text.slice(i));
        }
        break;
      }

      const endSegment =
        nlIdx > i && text[nlIdx - 1] === '\r' ? nlIdx - 1 : nlIdx;
      appendToCurrentLine(text.slice(i, endSegment));
      i = nlIdx + 1;
      if (finishCurrentLine()) {
        stoppedEarly = true;
        return true;
      }
    }
    return false;
  };

  for await (const rawChunk of chunks) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    totalBytesRead += chunk.length;
    if (options.maxBytes !== undefined && totalBytesRead > options.maxBytes) {
      const err = new Error(
        `File size exceeds maximum readable byte limit of ${options.maxBytes} bytes`,
      ) as NodeJS.ErrnoException;
      err.code = 'FILE_TOO_LARGE';
      throw err;
    }

    const decoded = decoder.write(chunk);
    if (decoded.length > 0 && processText(decoded)) {
      break;
    }

    if (
      stopThreshold !== undefined &&
      currentLineNum > effectiveEnd &&
      totalBytesRead >= stopThreshold
    ) {
      stoppedEarly = true;
      break;
    }
  }

  if (!stoppedEarly) {
    const tail = decoder.end();
    if (tail.length > 0) {
      processText(tail);
    }
  }

  if (!stoppedEarly) {
    if (pendingCR) {
      // Match split(/\r?\n/): a trailing '\r' without '\n' stays as literal '\r' on the last line
      appendToCurrentLine('\r');
      pendingCR = false;
    }
    if (currentLineNum >= effectiveStart && currentLineNum <= effectiveEnd) {
      if (currentLineTruncated) {
        linesWereTruncatedInLength = true;
      }
      selectedLines.push(
        currentLineTruncated
          ? `${currentLineBuf}... [truncated]`
          : currentLineBuf,
      );
    }
    const totalLineCount = currentLineNum;
    const actualStart = Math.min(effectiveStart - 1, totalLineCount) + 1;
    const actualEnd = Math.min(effectiveEnd, totalLineCount);
    return {
      lines: selectedLines,
      startLine: actualStart,
      endLine: actualEnd,
      totalLineCount,
      hasMoreLines: actualEnd < totalLineCount,
      linesWereTruncatedInLength,
    };
  }

  // Stopped early: we know at least currentLineNum exists (effectiveEnd + 1)
  const actualStart = effectiveStart;
  const actualEnd =
    selectedLines.length > 0
      ? effectiveStart + selectedLines.length - 1
      : effectiveStart - 1;
  return {
    lines: selectedLines,
    startLine: actualStart,
    endLine: actualEnd,
    totalLineCount: undefined,
    hasMoreLines: true,
    linesWereTruncatedInLength,
  };
}

/**
 * Slices an already-decoded string using the exact same line-range and
 * per-line truncation semantics as `streamTextRangeFromBytes`.
 */
export function sliceTextContent(
  content: string,
  options: StreamTextRangeOptions = {},
): StreamTextRangeResult {
  if (options.maxBytes !== undefined) {
    const byteLength = Buffer.byteLength(content, 'utf8');
    if (byteLength > options.maxBytes) {
      const err = new Error(
        `File size exceeds maximum readable byte limit of ${options.maxBytes} bytes`,
      ) as NodeJS.ErrnoException;
      err.code = 'FILE_TOO_LARGE';
      throw err;
    }
  }

  const maxLineLength = options.maxLineLength ?? MAX_LINE_LENGTH_TEXT_FILE;
  const defaultMaxLines =
    options.defaultMaxLines ?? DEFAULT_MAX_LINES_TEXT_FILE;
  const { effectiveStart, effectiveEnd } = computeRequestedLineRange(
    options.startLine,
    options.endLine,
    defaultMaxLines,
    options.maxLines,
  );

  const lines = content.split(/\r?\n/);
  const totalLineCount = lines.length;
  const sliceStart = Math.min(effectiveStart - 1, totalLineCount);
  const sliceEnd = Math.min(effectiveEnd, totalLineCount);
  const selected = lines.slice(sliceStart, sliceEnd);

  let linesWereTruncatedInLength = false;
  const formattedLines = selected.map((line) => {
    if (line.length > maxLineLength) {
      // Don't let a whitespace-only retained head crowd out the content:
      // if the first non-whitespace character is at/after the limit, start
      // the retained slice there. Mirrors streamTextRangeFromBytes above.
      // The truncated marker/flag only apply when retained content itself
      // was cut, matching the streaming path.
      const firstNonWhitespace = line.search(/\S/);
      const start =
        firstNonWhitespace >= maxLineLength ? firstNonWhitespace : 0;
      const retained = line.slice(start, start + maxLineLength);
      if (start + maxLineLength < line.length) {
        linesWereTruncatedInLength = true;
        return `${retained}... [truncated]`;
      }
      return retained;
    }
    return line;
  });

  return {
    lines: formattedLines,
    startLine: sliceStart + 1,
    endLine: sliceEnd,
    totalLineCount,
    hasMoreLines: sliceEnd < totalLineCount,
    linesWereTruncatedInLength,
  };
}
