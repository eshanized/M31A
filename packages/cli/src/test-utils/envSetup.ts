// Executed as the first import in test-setup.ts so color/terminal env vars
// are normalized before @m31a/core, theme-manager, or chalk initialize.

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

if (process.stdout) {
  process.stdout.getColorDepth = () => 24;
}
