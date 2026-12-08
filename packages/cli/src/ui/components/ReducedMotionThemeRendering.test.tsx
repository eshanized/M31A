import { describe, it, expect, afterEach, vi } from 'vitest';
import { render } from '../../test-utils/render.js';
import { themeManager } from '../themes/theme-manager.js';
import { M31aDark } from '../themes/builtin/dark/m31a-dark.js';
import { M31aLight } from '../themes/builtin/light/m31a-light.js';
import { StatusGlyph } from './StatusGlyph.js';
import { ListeningIndicator } from './ListeningIndicator.js';

describe('motion indicators across dark and light themes', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    themeManager.setActiveTheme(M31aDark.name);
  });

  for (const theme of [M31aDark, M31aLight]) {
    it(`renders readable static indicators with the ${theme.name} (${theme.type}) theme`, async () => {
      themeManager.setActiveTheme(theme.name);
      vi.stubEnv('M31A_REDUCED_MOTION', '1');

      const spinner = await render(<StatusGlyph active variant="gradient" />);
      expect(spinner.lastFrame().trim().length).toBeGreaterThan(0);
      spinner.unmount();

      const listening = await render(<ListeningIndicator />);
      expect(listening.lastFrame().trim()).toBe('Listening...');
      listening.unmount();
    });
  }
});
