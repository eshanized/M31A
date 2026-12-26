#!/usr/bin/env node

/**
 * Automated icon consistency check for M31A.
 *
 * Ensures controlled source code uses the centralized Nerd Font registry
 * (`packages/cli/src/ui/icons/`) rather than scattering hardcoded emojis,
 * decorative Unicode status symbols, or direct Private Use Area (PUA) glyphs.
 */

import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.sh',
]);

const SCAN_ROOTS = [
  'packages/cli/src/',
  'packages/core/src/',
  'scripts/',
  'integrations/',
];

const EXCLUDED_PATH_PATTERNS = [
  /^packages\/cli\/src\/ui\/icons\//,
  /(?:^|\/)__tests__\//,
  /(?:^|\/)__snapshots__\//,
  /\.test\.[cm]?[jt]sx?$/,
  /\.spec\.[cm]?[jt]sx?$/,
  /\.snap(?:\.svg)?$/,
  /^scripts\/check-icons\.js$/,
  /^scripts\/tests\//,
  /^integrations\/[^/]+\/tests\//,
  /^integrations\/[^/]+\/node_modules\//,
];

/**
 * Explicit, documented exceptions where non-icon Unicode codepoints or external
 * protocol literals are legitimately required.
 */
export const DOCUMENTED_EXCEPTIONS = [
  {
    pattern: /^packages\/cli\/src\/ui\/utils\/markdownParsingUtils\.ts$/,
    reason: 'Internal PUA sentinel (\\uE000) used for markdown masking.',
    allowCodepoints: new Set([0xe000]),
  },
  {
    pattern: /^packages\/cli\/src\/ui\/utils\/latexToUnicode\.ts$/,
    reason: 'Mathematical LaTeX-to-Unicode conversion mapping.',
    allowAll: true,
  },
  {
    pattern: /^packages\/cli\/src\/ui\/utils\/terminalMermaid\.ts$/,
    reason: 'Structural Mermaid diagram topology edges and node markers.',
    allowCodepoints: new Set([0x25b6, 0x25c0, 0x25cf]),
  },
  {
    pattern: /^packages\/cli\/src\/utils\/windowTitle\.ts$/,
    reason:
      'OS window titlebar indicators (BMP only; PUA is not loaded in desktop titlebar fonts).',
    allowCodepoints: new Set([0x25c8, 0x25b8]),
  },
  {
    pattern: /^packages\/core\/src\/utils\/path-validator\.ts$/,
    reason: 'Test-runner log fragment rejection regex.',
    allowCodepoints: new Set([0x2713]),
  },
  {
    pattern: /^packages\/core\/src\/verification\/outputParsers\.ts$/,
    reason: 'Vitest failure location marker (\\u276F) parser regex.',
    allowCodepoints: new Set([0x276f]),
  },
  {
    pattern: /^scripts\/sync_project_dry_run\.js$/,
    reason: 'Upstream GitHub issue label literal ("maintainer only").',
    allowCodepoints: new Set([0x1f512]),
  },
  {
    pattern: /^packages\/core\/src\/utils\/gitAttribution\.ts$/,
    reason:
      'Commit attribution footer literal ("\\u{1F916} Generated with <name>").',
    allowCodepoints: new Set([0x1f916]),
  },
];

const PROHIBITED_UI_SYMBOLS = new Set([
  '\u2713', // ✓
  '\u2714', // ✔
  '\u2717', // ✗
  '\u2718', // ✘
  '\u2715', // ✕
  '\u2716', // ✖
  '\u2139', // ℹ
  '\u26a0', // ⚠
  '\u26a1', // ⚡
  '\u2605', // ★
  '\u2606', // ☆
  '\u2665', // ♥
  '\u2764', // ❤
  '\u2728', // ✨
  '\u26d4', // ⛔
  '\u23f3', // ⏳
  '\u25b6', // ▶
  '\u25b8', // ▸
  '\u25b9', // ▹
  '\u25c0', // ◀
  '\u25c2', // ◂
  '\u25be', // ▾
  '\u25bd', // ▽
  '\u25c8', // ◈
  '\u25c6', // ◆
  '\u270e', // ✎
]);

function isEmojiCodepoint(cp) {
  return (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x2600 && cp <= 0x27bf);
}

function isPuaCodepoint(cp) {
  return (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0xffffd);
}

function isCommentLine(trimmed, filePath) {
  if (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*')
  ) {
    return true;
  }
  if (filePath.endsWith('.sh') && trimmed.startsWith('#')) {
    return true;
  }
  return false;
}

export function shouldScanFile(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  if (!SCAN_ROOTS.some((root) => normalized.startsWith(root))) {
    return false;
  }
  const hasExt = [...SOURCE_EXTENSIONS].some((ext) => normalized.endsWith(ext));
  if (!hasExt) {
    return false;
  }
  return !EXCLUDED_PATH_PATTERNS.some((re) => re.test(normalized));
}

function getExceptionForFile(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  return DOCUMENTED_EXCEPTIONS.find((entry) => entry.pattern.test(normalized));
}

export function checkFileContent(filePath, content) {
  const normalized = filePath.replace(/\\/g, '/');
  const exception = getExceptionForFile(normalized);
  if (exception?.allowAll) {
    return [];
  }

  const violations = [];
  const lines = content.split(/\r?\n/);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    if (line.includes('m31a-icon-ignore')) {
      continue;
    }

    const trimmed = line.trim();
    if (isCommentLine(trimmed, normalized)) {
      continue;
    }

    let col = 1;
    for (const ch of line) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && !exception?.allowCodepoints?.has(cp)) {
        if (isPuaCodepoint(cp)) {
          violations.push({
            file: normalized,
            line: lineIdx + 1,
            column: col,
            codepoint: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`,
            reason:
              'Hardcoded Private Use Area (Nerd Font) glyph outside packages/cli/src/ui/icons/',
          });
        } else if (isEmojiCodepoint(cp) || PROHIBITED_UI_SYMBOLS.has(ch)) {
          violations.push({
            file: normalized,
            line: lineIdx + 1,
            column: col,
            codepoint: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`,
            reason:
              'Hardcoded emoji or decorative Unicode UI symbol; use Icons / <Icon /> in CLI UI or ASCII in scripts/integrations.',
          });
        }
      }
      col += ch.length;
    }

    // Check explicit \uXXXX / \u{XXXX} escapes in source strings.
    const escapeRegex = /\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g;
    let match;
    while ((match = escapeRegex.exec(line)) !== null) {
      const cp = Number.parseInt(match[1] ?? match[2], 16);
      if (exception?.allowCodepoints?.has(cp)) {
        continue;
      }
      if (isPuaCodepoint(cp) || isEmojiCodepoint(cp)) {
        violations.push({
          file: normalized,
          line: lineIdx + 1,
          column: match.index + 1,
          codepoint: `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`,
          reason:
            'Hardcoded Unicode escape for PUA/emoji glyph outside packages/cli/src/ui/icons/',
        });
      }
    }
  }

  return violations;
}

export function getTrackedFiles() {
  const output = execSync('git ls-files --cached --others --exclude-standard', {
    encoding: 'utf-8',
  });
  return output.split('\n').filter(Boolean);
}

export function runIconCheck(files = getTrackedFiles()) {
  const allViolations = [];
  let scannedCount = 0;

  for (const file of files) {
    if (!shouldScanFile(file) || !existsSync(file)) {
      continue;
    }
    scannedCount += 1;
    const content = readFileSync(file, 'utf-8');
    allViolations.push(...checkFileContent(file, content));
  }

  return { scannedCount, violations: allViolations };
}

function main() {
  const { scannedCount, violations } = runIconCheck();
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(
        `::error file=${v.file},line=${v.line},col=${v.column}::[${v.codepoint}] ${v.reason}`,
      );
    }
    console.error(
      `\n[FAIL] Found ${violations.length} prohibited icon/emoji occurrence(s) across ${scannedCount} controlled source files.`,
    );
    process.exit(1);
  }
  console.log(
    `[OK] Icon consistency check passed (${scannedCount} controlled source files verified).`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
