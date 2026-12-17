import { describe, expect, it } from 'vitest';
import {
  checkFileContent,
  runIconCheck,
  shouldScanFile,
} from '../check-icons.js';

describe('check-icons linter', () => {
  it('selects controlled production files and excludes registry/tests', () => {
    expect(shouldScanFile('packages/cli/src/ui/components/AppHeader.tsx')).toBe(
      true,
    );
    expect(shouldScanFile('scripts/telemetry.js')).toBe(true);
    expect(shouldScanFile('integrations/remote-cloud/src/formatters.js')).toBe(
      true,
    );

    expect(shouldScanFile('packages/cli/src/ui/icons/status.ts')).toBe(false);
    expect(
      shouldScanFile('packages/cli/src/ui/components/AppHeader.test.tsx'),
    ).toBe(false);
    expect(shouldScanFile('scripts/tests/check-icons.test.ts')).toBe(false);
    expect(shouldScanFile('docs/content/bn/index.md')).toBe(false);
  });

  it('flags hardcoded emojis, decorative Unicode symbols, and PUA glyphs', () => {
    const emojiViolations = checkFileContent(
      'packages/cli/src/ui/components/Example.tsx',
      "export const label = '🚀 Launch';",
    );
    expect(emojiViolations.length).toBeGreaterThan(0);

    const statusViolations = checkFileContent(
      'packages/cli/src/ui/components/Example.tsx',
      "export const ok = '✓';",
    );
    expect(statusViolations.length).toBeGreaterThan(0);

    const puaViolations = checkFileContent(
      'packages/cli/src/ui/components/Example.tsx',
      "export const glyph = '\\uF00C';",
    );
    expect(puaViolations.length).toBeGreaterThan(0);
  });

  it('preserves multilingual Unicode text and documented exceptions', () => {
    const multilingual = checkFileContent(
      'packages/cli/src/ui/components/Example.tsx',
      "export const title = 'বাংলা এবং हिन्दी पाठ';",
    );
    expect(multilingual).toEqual([]);

    const sentinel = checkFileContent(
      'packages/cli/src/ui/utils/markdownParsingUtils.ts',
      "const MASK = '\\uE000';",
    );
    expect(sentinel).toEqual([]);

    const ignored = checkFileContent(
      'packages/cli/src/ui/components/Example.tsx',
      "const fixture = '✓'; // m31a-icon-ignore",
    );
    expect(ignored).toEqual([]);
  });

  it('passes across all controlled repository source files', () => {
    const result = runIconCheck();
    expect(result.scannedCount).toBeGreaterThan(0);
    expect(result.violations).toEqual([]);
  });
});
