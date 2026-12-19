// Executed as the first import in test-setup.ts so color/terminal env vars
// are normalized before @m31a/core, theme-manager, or chalk initialize.
import chalk from 'chalk';

if (process.env['CI'] !== undefined) {
  delete process.env['CI'];
}

if (process.env['NO_COLOR'] !== undefined) {
  delete process.env['NO_COLOR'];
}

process.env['FORCE_COLOR'] = '3';
process.env['FORCE_GENERIC_KEYBINDING_HINTS'] = 'true';
process.env['TERM_PROGRAM'] = 'generic';
process.env['COLORTERM'] = 'truecolor';

// supports-color@7.2 (used by chalk 4) returns color level 1 whenever
// GITHUB_ACTIONS is present, even with FORCE_COLOR=3, and caches that level
// at import time. Force truecolor for deterministic SVG snapshots.
chalk.level = 3;

if (process.stdout) {
  process.stdout.getColorDepth = () => 24;
}
