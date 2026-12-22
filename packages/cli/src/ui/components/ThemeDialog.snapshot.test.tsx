import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { DEFAULT_THEME, themeManager } from '../themes/theme-manager.js';
import { ThemeDialog } from './ThemeDialog.js';

describe('<ThemeDialog /> visual snapshots', () => {
  const baseProps = {
    onSelect: vi.fn(),
    onCancel: vi.fn(),
    onHighlight: vi.fn(),
    availableTerminalHeight: 36,
    terminalWidth: 100,
  };

  beforeEach(() => {
    themeManager.setActiveTheme(DEFAULT_THEME.name);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches theme selection dialog snapshot', async () => {
    const settings = createMockSettings();
    const renderResult = await renderWithProviders(
      <ThemeDialog {...baseProps} settings={settings} />,
      { settings, width: 100 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches scope selector focus snapshot', async () => {
    const settings = createMockSettings();
    const renderResult = await renderWithProviders(
      <ThemeDialog {...baseProps} settings={settings} />,
      { settings, width: 100 },
    );

    await act(async () => {
      renderResult.stdin.write('\t');
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('Apply To');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches narrow terminal theme dialog snapshot', async () => {
    const settings = createMockSettings();
    const renderResult = await renderWithProviders(
      <ThemeDialog
        {...baseProps}
        availableTerminalHeight={24}
        terminalWidth={70}
        settings={settings}
      />,
      { settings, width: 70 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
