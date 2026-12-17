import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getCachedStringWidth, cpLen } from '../../utils/textUtils.js';
import { ICON_REGISTRY, measureIconWidth } from '../index.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../..');
const BUNDLED_REGULAR_TTF = join(
  REPO_ROOT,
  'assets',
  'fonts',
  'cascadia-mono-nf',
  'CascadiaMonoNF-Regular.ttf',
);

function readFontAdvances(ttfPath: string): Map<number, number> {
  const data = readFileSync(ttfPath);
  const numTables = data.readUInt16BE(4);
  const tables = new Map<string, number>();
  for (let i = 0; i < numTables; i++) {
    const entryOffset = 12 + i * 16;
    const tag = data.toString('ascii', entryOffset, entryOffset + 4);
    tables.set(tag, data.readUInt32BE(entryOffset + 8));
  }
  const hheaOffset = tables.get('hhea')!;
  const hmtxOffset = tables.get('hmtx')!;
  const cmapOffset = tables.get('cmap')!;

  const numHMetrics = data.readUInt16BE(hheaOffset + 34);
  const advances: number[] = [];
  for (let i = 0; i < numHMetrics; i++) {
    advances.push(data.readUInt16BE(hmtxOffset + i * 4));
  }

  const numSubtables = data.readUInt16BE(cmapOffset + 2);
  const cpToAdvance = new Map<number, number>();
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
          const gid = startGlyph + (cp - start);
          if (gid !== 0) {
            const adv =
              gid < advances.length
                ? advances[gid]
                : advances[advances.length - 1];
            cpToAdvance.set(cp, adv);
          }
        }
      }
    }
  }
  return cpToAdvance;
}

describe('Icon terminal width and slot policy', () => {
  it('matches single-column advance width in CascadiaMonoNF-Regular.ttf', () => {
    const advances = readFontAdvances(BUNDLED_REGULAR_TTF);
    const asciiAWidth = advances.get(0x41);
    expect(asciiAWidth).toBe(1200);

    for (const [key, def] of Object.entries(ICON_REGISTRY)) {
      expect(
        advances.get(def.codepoint),
        `Icon "${key}" advance width should match monospace ASCII cell`,
      ).toBe(asciiAWidth);
    }
  });

  it('has predictable 1-column stringWidth in both nerd-font and ascii modes', () => {
    for (const [key, def] of Object.entries(ICON_REGISTRY)) {
      expect(cpLen(def.glyph), `${key} glyph codepoints`).toBe(1);
      expect(
        getCachedStringWidth(def.glyph),
        `${key} nerd-font stringWidth`,
      ).toBe(def.slotWidth);
      expect(getCachedStringWidth(def.ascii), `${key} ascii stringWidth`).toBe(
        def.slotWidth,
      );
      expect(measureIconWidth(def, 'nerd-font')).toBe(def.slotWidth);
      expect(measureIconWidth(def, 'ascii')).toBe(def.slotWidth);
    }
  });
});
