import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ICON_REGISTRY,
  Icons,
  getIconDefinition,
  getIconGlyph,
  resolveIcon,
  type IconName,
} from '../index.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../..');
const BUNDLED_REGULAR_TTF = join(
  REPO_ROOT,
  'assets',
  'fonts',
  'cascadia-mono-nf',
  'CascadiaMonoNF-Regular.ttf',
);

function readTtfCodepoints(ttfPath: string): Set<number> {
  const data = readFileSync(ttfPath);
  const numTables = data.readUInt16BE(4);
  let cmapOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const entryOffset = 12 + i * 16;
    const tag = data.toString('ascii', entryOffset, entryOffset + 4);
    if (tag === 'cmap') {
      cmapOffset = data.readUInt32BE(entryOffset + 8);
      break;
    }
  }
  if (cmapOffset < 0) {
    throw new Error('cmap table not found in TTF');
  }
  const numSubtables = data.readUInt16BE(cmapOffset + 2);
  const cps = new Set<number>();
  for (let i = 0; i < numSubtables; i++) {
    const subOffset =
      cmapOffset + data.readUInt32BE(cmapOffset + 4 + i * 8 + 4);
    const format = data.readUInt16BE(subOffset);
    if (format === 12) {
      const numGroups = data.readUInt32BE(subOffset + 12);
      for (let g = 0; g < numGroups; g++) {
        const gOff = subOffset + 16 + g * 12;
        const start = data.readUInt32BE(gOff);
        const end = data.readUInt32BE(gOff + 4);
        const startGlyph = data.readUInt32BE(gOff + 8);
        for (let cp = start; cp <= end; cp++) {
          if (startGlyph + (cp - start) !== 0) {
            cps.add(cp);
          }
        }
      }
    }
  }
  return cps;
}

describe('Icon Registry', () => {
  it('resolves every semantic identifier without missing fields', () => {
    const entries = Object.entries(ICON_REGISTRY);
    expect(entries.length).toBeGreaterThan(50);

    for (const [key, def] of entries) {
      expect(def.id).toBe(key);
      expect(def.nfName).toMatch(/^nf-(cod|oct|fa)-/);
      expect(def.glyph).toBe(String.fromCodePoint(def.codepoint));
      expect(def.ascii.length).toBeGreaterThan(0);
      expect(def.label.length).toBeGreaterThan(0);
      expect(def.slotWidth).toBeGreaterThanOrEqual(1);

      const resolvedNf = resolveIcon(key as IconName, 'nerd-font');
      expect(resolvedNf.glyph).toBe(def.glyph);
      const resolvedAscii = resolveIcon(key as IconName, 'ascii');
      expect(resolvedAscii.glyph).toBe(def.ascii);
    }
  });

  it('has unique Nerd Font codepoints for every distinct semantic icon', () => {
    const seen = new Map<number, string>();
    for (const [key, def] of Object.entries(ICON_REGISTRY)) {
      const previous = seen.get(def.codepoint);
      expect(
        previous,
        `Duplicate codepoint U+${def.codepoint.toString(16)} for ${key} and ${previous}`,
      ).toBeUndefined();
      seen.set(def.codepoint, key);
    }
  });

  it('verifies every Nerd Font codepoint exists in the bundled Cascadia Mono NF font', () => {
    const fontCodepoints = readTtfCodepoints(BUNDLED_REGULAR_TTF);
    for (const [key, def] of Object.entries(ICON_REGISTRY)) {
      expect(
        fontCodepoints.has(def.codepoint),
        `Icon "${key}" (${def.nfName}, U+${def.codepoint.toString(16).toUpperCase()}) missing from CascadiaMonoNF-Regular.ttf`,
      ).toBe(true);
    }
  });

  it('exposes Icons static helper matching registry Nerd Font glyphs', () => {
    expect(Icons.success).toBe(ICON_REGISTRY.success.glyph);
    expect(Icons.error).toBe(ICON_REGISTRY.error.glyph);
    expect(Icons.warning).toBe(ICON_REGISTRY.warning.glyph);
    expect(Icons.navigation.right).toBe(ICON_REGISTRY.forward.glyph);
    expect(Icons.navigation.left).toBe(ICON_REGISTRY.back.glyph);
    expect(Icons.navigation.expand).toBe(ICON_REGISTRY.expand.glyph);
    expect(Icons.navigation.collapse).toBe(ICON_REGISTRY.collapse.glyph);
  });

  it('handles unknown icon identifiers gracefully without throwing', () => {
    const def = getIconDefinition('nonexistent_icon_id');
    expect(def.ascii).toBe('?');
    expect(getIconGlyph('nonexistent_icon_id', 'ascii')).toBe('?');
    expect(getIconGlyph('nonexistent_icon_id', 'nerd-font')).toBe('?');
  });
});
