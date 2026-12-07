import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { renderHookWithProviders } from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { SettingScope } from '../../config/settings.js';
import { useThemeCommand } from './useThemeCommand.js';
import { DEFAULT_THEME, themeManager } from '../themes/theme-manager.js';

vi.mock('../contexts/TerminalContext.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../contexts/TerminalContext.js')>();
  return {
    ...actual,
    useTerminalContext: () => ({
      queryTerminalBackground: vi.fn().mockResolvedValue(undefined),
    }),
  };
});

describe('useThemeCommand', () => {
  beforeEach(() => {
    themeManager.setTerminalBackground(undefined);
    themeManager.setActiveTheme(DEFAULT_THEME.name);
  });

  afterEach(() => {
    themeManager.setTerminalBackground(undefined);
    themeManager.setActiveTheme(DEFAULT_THEME.name);
    vi.restoreAllMocks();
  });

  it('does not globally apply an incompatible theme during highlight preview', async () => {
    themeManager.setTerminalBackground(DEFAULT_THEME.colors.Background);
    const settings = createMockSettings({ ui: { theme: 'M31A' } });
    const setThemeError = vi.fn();
    const addItem = vi.fn();
    const refreshStatic = vi.fn();

    const { result, unmount } = await renderHookWithProviders(
      () =>
        useThemeCommand(settings, setThemeError, addItem, null, refreshStatic),
      { settings },
    );

    act(() => {
      result.current.handleThemeHighlight('M31A Light');
    });
    expect(themeManager.getActiveTheme().name).toBe('M31A');

    act(() => {
      result.current.handleThemeHighlight('Dracula');
    });
    expect(themeManager.getActiveTheme().name).toBe('Dracula');

    unmount();
  });

  it('still applies a chosen theme on handleThemeSelect', async () => {
    themeManager.setTerminalBackground(DEFAULT_THEME.colors.Background);
    const settings = createMockSettings({ ui: { theme: 'M31A' } });
    const setThemeError = vi.fn();
    const addItem = vi.fn();
    const refreshStatic = vi.fn();

    const { result, unmount } = await renderHookWithProviders(
      () =>
        useThemeCommand(settings, setThemeError, addItem, null, refreshStatic),
      { settings },
    );

    await act(async () => {
      await result.current.handleThemeSelect('M31A Light', SettingScope.User);
    });

    expect(themeManager.getActiveTheme().name).toBe('M31A Light');
    expect(refreshStatic).toHaveBeenCalled();

    unmount();
  });
});
