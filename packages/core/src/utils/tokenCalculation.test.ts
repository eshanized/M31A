import { describe, it, expect, vi } from 'vitest';
import {
  calculateRequestTokenCount,
  estimateTokenCountSync,
  measureFunctionResponsePart,
  partTextForTokenEstimation,
} from './tokenCalculation.js';
import type { ContentGenerator } from '../core/contentGenerator.js';
import type { Part } from '@m31a/genai';

describe('tokenCalculation', () => {
  describe('partTextForTokenEstimation (#167)', () => {
    it('never serializes media payloads, contributing only the MIME type', () => {
      const payload = 'base64payload'.repeat(10_000);
      const text = partTextForTokenEstimation({
        inlineData: { mimeType: 'image/png', data: payload },
      } as Part);

      expect(text).toBe('[media:image/png]');
      expect(text).not.toContain(payload.slice(0, 100));
    });

    it('passes text parts through unchanged', () => {
      expect(partTextForTokenEstimation({ text: 'hello' })).toBe('hello');
    });

    it('keeps the JSON representation for small non-media parts', () => {
      const text = partTextForTokenEstimation({
        functionCall: { name: 'shell', args: { command: 'ls' } },
      });

      expect(text).toContain('shell');
    });
  });

  describe('calculateRequestTokenCount', () => {
    const mockContentGenerator = {
      countTokens: vi.fn(),
    } as unknown as ContentGenerator;

    const model = 'm31a-pro';

    it('should use the fixed local estimate for images without calling countTokens', async () => {
      vi.mocked(mockContentGenerator.countTokens).mockClear();
      vi.mocked(mockContentGenerator.countTokens).mockResolvedValue({
        totalTokens: 100,
      });
      const request = [{ inlineData: { mimeType: 'image/png', data: 'data' } }];

      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );

      expect(count).toBe(3000);
      expect(mockContentGenerator.countTokens).not.toHaveBeenCalled();
    });

    it('should defer to countTokens for media without a local estimate (audio)', async () => {
      vi.mocked(mockContentGenerator.countTokens).mockClear();
      vi.mocked(mockContentGenerator.countTokens).mockResolvedValue({
        totalTokens: 42,
      });
      const request = [
        { inlineData: { mimeType: 'audio/mpeg', data: 'data' } },
      ];

      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );

      expect(count).toBe(42);
      expect(mockContentGenerator.countTokens).toHaveBeenCalled();
    });

    it('should estimate tokens locally for tool calls', async () => {
      vi.mocked(mockContentGenerator.countTokens).mockClear();
      const request = [{ functionCall: { name: 'foo', args: { bar: 'baz' } } }];

      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );

      expect(count).toBeGreaterThan(0);
      expect(mockContentGenerator.countTokens).not.toHaveBeenCalled();
    });

    it('should estimate tokens locally for simple ASCII text', async () => {
      vi.mocked(mockContentGenerator.countTokens).mockClear();
      // 12 chars. 12 * 0.25 = 3 tokens.
      const request = 'Hello world!';

      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );

      expect(count).toBe(3);
      expect(mockContentGenerator.countTokens).not.toHaveBeenCalled();
    });

    it('should estimate tokens locally for CJK text with higher weight', async () => {
      vi.mocked(mockContentGenerator.countTokens).mockClear();
      // 2 chars. 2 * 1.3 = 2.6 -> floor(2.6) = 2.
      const request = '你好';

      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );

      expect(count).toBeGreaterThanOrEqual(2);
      expect(mockContentGenerator.countTokens).not.toHaveBeenCalled();
    });

    it('should handle mixed content', async () => {
      vi.mocked(mockContentGenerator.countTokens).mockClear();
      // 'Hi': 2 * 0.25 = 0.5
      // '你好': 2 * 1.3 = 2.6
      // Total: 3.1 -> 3
      const request = 'Hi你好';

      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );

      expect(count).toBe(3);
      expect(mockContentGenerator.countTokens).not.toHaveBeenCalled();
    });

    it('should handle empty text', async () => {
      const request = '';
      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );
      expect(count).toBe(0);
    });

    it('should fallback to local estimation when countTokens fails for inestimable media', async () => {
      vi.mocked(mockContentGenerator.countTokens).mockRejectedValue(
        new Error('API error'),
      );
      const request = [
        { text: 'Hello' },
        { inlineData: { mimeType: 'audio/mpeg', data: 'data' } },
      ];

      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );

      expect(count).toBeGreaterThan(0);
      expect(count).toBe(estimateTokenCountSync(request as Part[]));
      expect(mockContentGenerator.countTokens).toHaveBeenCalled();
    });

    it('should use fixed estimate for images including mixed text+image requests', async () => {
      vi.mocked(mockContentGenerator.countTokens).mockClear();
      const request = [
        { text: 'Hello' },
        { inlineData: { mimeType: 'image/png', data: 'large_data' } },
      ];

      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );

      // 'Hello' -> 1.25 tokens + fixed image estimate 3000
      expect(count).toBe(3001);
      expect(mockContentGenerator.countTokens).not.toHaveBeenCalled();
    });

    it('should use fixed estimate for PDFs without calling countTokens', async () => {
      vi.mocked(mockContentGenerator.countTokens).mockClear();
      const request = [
        { inlineData: { mimeType: 'application/pdf', data: 'pdf_data' } },
      ];

      const count = await calculateRequestTokenCount(
        request,
        mockContentGenerator,
        model,
      );

      // PDF estimate: 25800 tokens (~100 pages at 258 tokens/page)
      expect(count).toBe(25800);
      expect(mockContentGenerator.countTokens).not.toHaveBeenCalled();
    });
  });

  describe('estimateTokenCountSync', () => {
    it('should use fast heuristic for massive strings', () => {
      const massiveText = 'a'.repeat(200_000);
      // 200,000 / 4 = 50,000 tokens
      const parts: Part[] = [{ text: massiveText }];
      expect(estimateTokenCountSync(parts)).toBe(50000);
    });

    it('remains monotone for large non-ASCII strings across the old 100k cutoff', () => {
      const atCutoff = estimateTokenCountSync([{ text: '漢'.repeat(100_000) }]);
      const pastCutoff = estimateTokenCountSync([
        { text: '漢'.repeat(100_001) },
      ]);
      expect(atCutoff).toBe(150_000);
      expect(pastCutoff).toBeGreaterThan(atCutoff);
      expect(pastCutoff).toBe(150_001);
    });

    it('keeps large mixed-script strings weighted by character class', () => {
      const ascii = estimateTokenCountSync([{ text: 'a'.repeat(120_000) }]);
      const cjk = estimateTokenCountSync([{ text: '漢'.repeat(120_000) }]);
      expect(ascii).toBe(30_000);
      expect(cjk).toBe(180_000);
    });

    it('should estimate functionResponse without full stringification', () => {
      const toolResult = 'result'.repeat(1000); // 6000 chars
      const parts: Part[] = [
        {
          functionResponse: {
            name: 'my_tool',
            id: '123',
            response: { output: toolResult },
          },
        },
      ];

      const tokens = estimateTokenCountSync(parts);
      // payload ~6013 chars / 4 = 1503.25
      // name 7 / 4 = 1.75
      // total ~1505
      expect(tokens).toBeGreaterThan(1500);
      expect(tokens).toBeLessThan(1600);
    });

    it('should not re-serialize an unchanged functionResponse part across measurements', () => {
      let toJsonCalls = 0;
      const response = {
        output: 'x'.repeat(100),
        toJSON() {
          toJsonCalls++;
          return { output: 'x'.repeat(100) };
        },
      };
      const part: Part = {
        functionResponse: {
          name: 'my_tool',
          id: '123',
          response,
        },
      } as Part;

      const first = measureFunctionResponsePart(part);
      expect(toJsonCalls).toBe(1);
      expect(first.tokensFloat).toBeGreaterThan(0);
      expect(first.responseByteLength).toBeGreaterThan(0);

      const second = measureFunctionResponsePart(part);
      const viaEstimate = estimateTokenCountSync([part]);
      expect(toJsonCalls).toBe(1);
      expect(second).toEqual(first);
      expect(viaEstimate).toBe(Math.floor(first.tokensFloat));
    });

    it('should handle M31A 3 multimodal nested parts in functionResponse', () => {
      const parts: Part[] = [
        {
          functionResponse: {
            name: 'multimodal_tool',
            id: '456',
            response: { status: 'success' },
            // M31A 3 nested parts
            parts: [
              { inlineData: { mimeType: 'image/png', data: 'base64...' } },
              { text: 'Look at this image' },
            ] as Part[],
          },
        },
      ];

      const tokens = estimateTokenCountSync(parts);
      // image 3000 + text 4.5 + response 5 = ~3009.5
      expect(tokens).toBeGreaterThan(3000);
      expect(tokens).toBeLessThan(3100);
    });

    it('should respect the maximum recursion depth limit', () => {
      // Create a structure nested to depth 5 (exceeding limit of 3)
      const parts: Part[] = [
        {
          functionResponse: {
            name: 'd0',
            response: { val: 'a' }, // ~12 chars -> 3 tokens
            parts: [
              {
                functionResponse: {
                  name: 'd1',
                  response: { val: 'a' }, // ~12 chars -> 3 tokens
                  parts: [
                    {
                      functionResponse: {
                        name: 'd2',
                        response: { val: 'a' }, // ~12 chars -> 3 tokens
                        parts: [
                          {
                            functionResponse: {
                              name: 'd3',
                              response: { val: 'a' }, // ~12 chars -> 3 tokens
                              parts: [
                                {
                                  functionResponse: {
                                    name: 'd4',
                                    response: { val: 'a' },
                                  },
                                },
                              ] as Part[],
                            },
                          },
                        ] as Part[],
                      },
                    },
                  ] as Part[],
                },
              },
            ] as Part[],
          },
        },
      ];

      const tokens = estimateTokenCountSync(parts);
      // It should count d0, d1, d2, d3 (depth 0, 1, 2, 3) but NOT d4 (depth 4)
      // d0..d3: 4 * ~4 tokens = ~16
      expect(tokens).toBeGreaterThan(10);
      expect(tokens).toBeLessThan(30);
    });

    it('should respect the user supplied charsPerToken argument', () => {
      const text = 'abcdefghijkl'; // 12 chars
      const parts: Part[] = [{ text }];

      // Default (4 chars/token) -> 12 / 4 = 3 tokens
      expect(estimateTokenCountSync(parts)).toBe(3);

      // Override to 3 chars/token -> 12 / 3 = 4 tokens
      expect(estimateTokenCountSync(parts, 0, 3)).toBe(4);

      // Override to 2 chars/token -> 12 / 2 = 6 tokens
      expect(estimateTokenCountSync(parts, 0, 2)).toBe(6);

      // Verify massive strings also respect the argument
      const massiveText = 'a'.repeat(120_000); // Exceeds 100k
      const massiveParts: Part[] = [{ text: massiveText }];
      expect(estimateTokenCountSync(massiveParts, 0, 4)).toBe(30_000);
      expect(estimateTokenCountSync(massiveParts, 0, 3)).toBe(40_000);
    });

    it('should handle empty or nullish inputs gracefully', () => {
      expect(estimateTokenCountSync([])).toBe(0);
      expect(estimateTokenCountSync([{ text: '' }])).toBe(0);
      expect(estimateTokenCountSync([{} as Part])).toBe(0);
    });
  });
});
