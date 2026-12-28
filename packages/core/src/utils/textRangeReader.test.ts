import { describe, it, expect } from 'vitest';
import {
  streamTextRangeFromBytes,
  sliceTextContent,
} from './textRangeReader.js';

async function* chunkBuffer(
  buf: Buffer,
  chunkSize: number,
  onChunk?: (index: number) => void,
): AsyncGenerator<Buffer, void, unknown> {
  let idx = 0;
  for (let offset = 0; offset < buf.length; offset += chunkSize) {
    onChunk?.(idx++);
    yield buf.subarray(offset, Math.min(offset + chunkSize, buf.length));
  }
}

describe('textRangeReader', () => {
  it('decodes UTF-8/16/32 BOM files identically across 1-byte and 3-byte chunk boundaries', async () => {
    const sampleText = 'First 🌍\r\nSecond\rThird\nFourth\n';
    const cases: Array<{ name: string; buf: Buffer }> = [
      {
        name: 'UTF-8 with BOM',
        buf: Buffer.concat([
          Buffer.from([0xef, 0xbb, 0xbf]),
          Buffer.from(sampleText, 'utf8'),
        ]),
      },
      {
        name: 'UTF-16 LE with BOM',
        buf: Buffer.concat([
          Buffer.from([0xff, 0xfe]),
          Buffer.from(sampleText, 'utf16le'),
        ]),
      },
      {
        name: 'UTF-16 BE with BOM',
        buf: (() => {
          const le = Buffer.from(sampleText, 'utf16le');
          le.swap16();
          return Buffer.concat([Buffer.from([0xfe, 0xff]), le]);
        })(),
      },
      {
        name: 'UTF-32 LE with BOM',
        buf: (() => {
          const codePoints = Array.from(sampleText).map((c) =>
            c.codePointAt(0)!,
          );
          const out = Buffer.alloc(4 + codePoints.length * 4);
          out[0] = 0xff;
          out[1] = 0xfe;
          for (let i = 0; i < codePoints.length; i++) {
            out.writeUInt32LE(codePoints[i], 4 + i * 4);
          }
          return out;
        })(),
      },
      {
        name: 'UTF-32 BE with BOM',
        buf: (() => {
          const codePoints = Array.from(sampleText).map((c) =>
            c.codePointAt(0)!,
          );
          const out = Buffer.alloc(4 + codePoints.length * 4);
          out[2] = 0xfe;
          out[3] = 0xff;
          for (let i = 0; i < codePoints.length; i++) {
            out.writeUInt32BE(codePoints[i], 4 + i * 4);
          }
          return out;
        })(),
      },
    ];

    const expected = sliceTextContent(sampleText);

    for (const testCase of cases) {
      for (const chunkSize of [1, 3, 7]) {
        const result = await streamTextRangeFromBytes(
          chunkBuffer(testCase.buf, chunkSize),
        );
        expect(result.lines, `${testCase.name} (${chunkSize}B)`).toEqual(
          expected.lines,
        );
        expect(result.totalLineCount, `${testCase.name} (${chunkSize}B)`).toBe(
          expected.totalLineCount,
        );
      }
    }
  });

  it('stops reading early when stopEarlyThresholdBytes is 0', async () => {
    const lines = Array.from({ length: 1000 }, (_, i) => `line-${i + 1}`);
    const payload = Buffer.from(lines.join('\n'), 'utf8');
    let chunksYielded = 0;

    const result = await streamTextRangeFromBytes(
      chunkBuffer(payload, 64, () => {
        chunksYielded++;
      }),
      {
        startLine: 2,
        endLine: 4,
        stopEarlyThresholdBytes: 0,
      },
    );

    expect(result.lines).toEqual(['line-2', 'line-3', 'line-4']);
    expect(result.startLine).toBe(2);
    expect(result.endLine).toBe(4);
    expect(result.totalLineCount).toBeUndefined();
    expect(result.hasMoreLines).toBe(true);
    expect(chunksYielded).toBe(1);
  });

  it('enforces maxBytes limit and throws FILE_TOO_LARGE', async () => {
    const payload = Buffer.from('a'.repeat(500), 'utf8');
    await expect(
      streamTextRangeFromBytes(chunkBuffer(payload, 100), { maxBytes: 250 }),
    ).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
  });

  it('truncates lines exceeding maxLineLength without retaining full line', async () => {
    const payload = Buffer.from(`ok\n${'x'.repeat(250)}\nend`, 'utf8');
    const result = await streamTextRangeFromBytes(chunkBuffer(payload, 32), {
      maxLineLength: 20,
    });

    expect(result.lines).toEqual([
      'ok',
      `${'x'.repeat(20)}... [truncated]`,
      'end',
    ]);
    expect(result.linesWereTruncatedInLength).toBe(true);
  });

  it('does not let leading whitespace consume the whole line budget (streaming)', async () => {
    // 8-byte chunks force the whitespace overflow to happen in earlier
    // segments than the content segment.
    const payload = Buffer.from(`${' '.repeat(25)}hello\n`, 'utf8');
    const result = await streamTextRangeFromBytes(chunkBuffer(payload, 8), {
      maxLineLength: 20,
    });

    expect(result.lines).toEqual(['hello', '']);
    expect(result.linesWereTruncatedInLength).toBe(false);
  });

  it('truncates long content that follows a long whitespace prefix (streaming)', async () => {
    const payload = Buffer.from(`${' '.repeat(25)}${'x'.repeat(30)}\n`, 'utf8');
    const result = await streamTextRangeFromBytes(chunkBuffer(payload, 8), {
      maxLineLength: 20,
    });

    expect(result.lines).toEqual([`${'x'.repeat(20)}... [truncated]`, '']);
    expect(result.linesWereTruncatedInLength).toBe(true);
  });

  it('preserves short indented lines and truncates whitespace-only lines (streaming)', async () => {
    const payload = Buffer.from(`  indented\n${' '.repeat(30)}\n`, 'utf8');
    const result = await streamTextRangeFromBytes(chunkBuffer(payload, 8), {
      maxLineLength: 20,
    });

    expect(result.lines).toEqual([
      '  indented',
      `${' '.repeat(20)}... [truncated]`,
      '',
    ]);
    expect(result.linesWereTruncatedInLength).toBe(true);
  });

  it('does not let leading whitespace consume the whole line budget (sliceTextContent)', () => {
    const kept = sliceTextContent(`${' '.repeat(25)}hello`, {
      maxLineLength: 20,
    });
    expect(kept.lines).toEqual(['hello']);
    expect(kept.linesWereTruncatedInLength).toBe(false);

    const truncated = sliceTextContent(
      `${' '.repeat(25)}${'x'.repeat(30)}`,
      { maxLineLength: 20 },
    );
    expect(truncated.lines).toEqual([`${'x'.repeat(20)}... [truncated]`]);
    expect(truncated.linesWereTruncatedInLength).toBe(true);

    const indented = sliceTextContent('  indented', { maxLineLength: 20 });
    expect(indented.lines).toEqual(['  indented']);
    expect(indented.linesWereTruncatedInLength).toBe(false);
  });
});
