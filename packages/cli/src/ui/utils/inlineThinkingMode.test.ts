import { describe, expect, it } from 'vitest';
import type { LoadedSettings } from '../../config/settings.js';
import { getInlineThinkingMode } from './inlineThinkingMode.js';

function createSettings(inlineThinkingMode?: 'off' | 'full'): LoadedSettings {
  return {
    merged: {
      ui: inlineThinkingMode ? { inlineThinkingMode } : undefined,
    },
  } as unknown as LoadedSettings;
}

describe('getInlineThinkingMode', () => {
  it('defaults to full when no preference is configured', () => {
    expect(getInlineThinkingMode(createSettings())).toBe('full');
  });

  it('respects an explicit off preference', () => {
    expect(getInlineThinkingMode(createSettings('off'))).toBe('off');
  });

  it('respects an explicit full preference', () => {
    expect(getInlineThinkingMode(createSettings('full'))).toBe('full');
  });
});
