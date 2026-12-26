import { describe, it, expect } from 'vitest';
import {
  estimateCharsFromTokens,
  normalizeFunctionResponse,
  truncateProportionally,
  TEXT_TRUNCATION_PREFIX,
} from './truncation.js';
import { estimateTokenCountSync } from '../utils/tokenCalculation.js';
import type { Part } from '@m31a/genai';

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      const prev = value.charCodeAt(i - 1);
      if (!(prev >= 0xd800 && prev <= 0xdbff)) return true;
    }
  }
  return false;
}

describe('estimateCharsFromTokens', () => {
  it('is the inverse of the default ASCII forward estimator', () => {
    const chars = estimateCharsFromTokens('a'.repeat(10_000), 1000);
    expect(chars).toBe(4000);
    expect(estimateTokenCountSync([{ text: 'a'.repeat(chars) }])).toBe(1000);
  });

  it('does not sample only the head when composition changes in the tail', () => {
    const asciiHeadCjkTail = 'a'.repeat(1000) + '漢'.repeat(99_000);
    expect(estimateCharsFromTokens(asciiHeadCjkTail, 10_000)).toBeLessThan(
      10_000,
    );
    const cjkHeadAsciiTail = '漢'.repeat(1000) + 'a'.repeat(99_000);
    const chars = estimateCharsFromTokens(cjkHeadAsciiTail, 10_000);
    // Head-only sampling used to see a pure-CJK ratio and return ~6,666 chars;
    // the whole-text ratio reflects the mostly-ASCII tail (~38k chars).
    expect(chars).toBeGreaterThan(30_000);
    expect(chars).toBeLessThan(40_000);
  });

  it('returns 0 for non-positive or non-finite targets', () => {
    expect(estimateCharsFromTokens('abc', 0)).toBe(0);
    expect(estimateCharsFromTokens('abc', -10)).toBe(0);
    expect(estimateCharsFromTokens('abc', NaN)).toBe(0);
  });
});

describe('truncateProportionally', () => {
  it('does not split a surrogate pair at head or tail boundaries', () => {
    const str = 'a'.repeat(50) + '😀'.repeat(50) + 'b'.repeat(50);
    const out = truncateProportionally(str, 120, TEXT_TRUNCATION_PREFIX);
    expect(hasLoneSurrogate(out)).toBe(false);
  });

  it('fails closed for non-finite targets', () => {
    const str = 'abcdef';
    expect(truncateProportionally(str, NaN, 'P')).toBe('P');
    expect(truncateProportionally(str, 0, 'P')).toBe('P');
  });

  it('clamps NaN and out-of-range headRatio within [0, 1] (BLINDCHECK-0011)', () => {
    const str = 'A'.repeat(200);
    expect(
      truncateProportionally(str, 60, '[P]', NaN).length,
    ).toBeLessThanOrEqual(60);
    expect(
      truncateProportionally(str, 60, '[P]', 2).length,
    ).toBeLessThanOrEqual(60);
    expect(
      truncateProportionally(str, 60, '[P]', -1).length,
    ).toBeLessThanOrEqual(60);
  });
});

describe('normalizeFunctionResponse', () => {
  it('reserves space for the saved-path suffix inside the token budget', () => {
    const value = 'a'.repeat(10_000);
    const part: Part = {
      functionResponse: {
        name: 'tool',
        response: { output: value },
      },
    };
    const ratio = 0.1;
    const valueTokens = estimateTokenCountSync([{ text: value }]);
    const budgetTokens = Math.floor(valueTokens * ratio);
    const savedPath = `/tmp/${'x'.repeat(200)}.txt`;

    const result = normalizeFunctionResponse(
      part,
      ratio,
      0.2,
      savedPath,
      '\nintent',
    );
    const output = result.functionResponse?.response as { output: string };
    expect(output.output).toContain('Full output saved to');
    expect(
      estimateTokenCountSync([{ text: output.output }]),
    ).toBeLessThanOrEqual(budgetTokens);
  });

  it('does not wipe tool output when ratio is NaN (BLINDCHECK-0011)', () => {
    const value = 'X'.repeat(5000);
    const part: Part = {
      functionResponse: {
        name: 'tool',
        response: { output: value },
      },
    };
    const result = normalizeFunctionResponse(part, NaN);
    const output = result.functionResponse?.response as { output: string };
    expect(output.output).toBe(value);
  });
});
