import { describe, it, expect } from 'vitest';
import { normalizeModelId } from './modelUtils.js';

describe('modelUtils', () => {
  describe('normalizeModelId', () => {
    it('should strip "models/" prefix if present', () => {
      expect(normalizeModelId('models/nvidia/nemotron-3-ultra-550b-a55b')).toBe(
        'nvidia/nemotron-3-ultra-550b-a55b',
      );
      expect(normalizeModelId('models/gemini-1.5-flash')).toBe(
        'gemini-1.5-flash',
      );
    });

    it('should leave model ID untouched if prefix is not present', () => {
      expect(normalizeModelId('nvidia/nemotron-3-ultra-550b-a55b')).toBe(
        'nvidia/nemotron-3-ultra-550b-a55b',
      );
      expect(normalizeModelId('auto')).toBe('auto');
    });

    it('should handle empty string', () => {
      expect(normalizeModelId('')).toBe('');
    });
  });
});
