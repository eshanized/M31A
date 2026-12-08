import { act, type ReactNode } from 'react';
import { useIsScreenReaderEnabled } from 'ink';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  renderHook,
  renderHookWithProviders,
} from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import {
  SettingsContext,
  type SettingsState,
} from '../contexts/SettingsContext.js';
import type { LoadedSettings } from '../../config/settings.js';
import {
  isReducedMotionEnvEnabled,
  useReducedMotion,
} from './useReducedMotion.js';

vi.mock('ink', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ink')>();
  return {
    ...actual,
    useIsScreenReaderEnabled: vi.fn(),
  };
});

describe('useReducedMotion', () => {
  const mockScreenReader = vi.mocked(useIsScreenReaderEnabled);

  beforeEach(() => {
    vi.clearAllMocks();
    mockScreenReader.mockReturnValue(false);
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('defaults to false with no setting, env override, or screen reader', async () => {
    const { result, unmount } = await renderHookWithProviders(() =>
      useReducedMotion(),
    );
    expect(result.current).toBe(false);
    unmount();
  });

  it('is enabled by the ui.reducedMotion setting', async () => {
    const settings = createMockSettings({ ui: { reducedMotion: true } });
    const { result, unmount } = await renderHookWithProviders(
      () => useReducedMotion(),
      { settings },
    );
    expect(result.current).toBe(true);
    unmount();
  });

  it('M31A_REDUCED_MOTION overrides a disabled setting', async () => {
    vi.stubEnv('M31A_REDUCED_MOTION', '1');
    const settings = createMockSettings({ ui: { reducedMotion: false } });
    const { result, unmount } = await renderHookWithProviders(
      () => useReducedMotion(),
      { settings },
    );
    expect(result.current).toBe(true);
    expect(isReducedMotionEnvEnabled()).toBe(true);
    unmount();
  });

  it('screen reader mode takes precedence over the setting', async () => {
    mockScreenReader.mockReturnValue(true);
    const settings = createMockSettings({ ui: { reducedMotion: false } });
    const { result, unmount } = await renderHookWithProviders(
      () => useReducedMotion(),
      { settings },
    );
    expect(result.current).toBe(true);
    unmount();
  });

  it('works without a SettingsContext provider', async () => {
    vi.stubEnv('M31A_REDUCED_MOTION', 'yes');
    const { result, unmount } = await renderHook(() => useReducedMotion());
    expect(result.current).toBe(true);
    unmount();
  });

  it('updates live when the setting changes without a restart', async () => {
    let reducedMotion = false;
    const listeners: Array<() => void> = [];
    const store = {
      subscribe: (listener: () => void) => {
        listeners.push(listener);
        return () => {
          listeners.splice(listeners.indexOf(listener), 1);
        };
      },
      getSnapshot: () =>
        ({
          merged: { ui: { reducedMotion } },
        }) as unknown as SettingsState,
    } as unknown as LoadedSettings;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SettingsContext.Provider value={store}>
        {children}
      </SettingsContext.Provider>
    );

    const { result, unmount } = await renderHook(() => useReducedMotion(), {
      wrapper,
    });
    expect(result.current).toBe(false);

    reducedMotion = true;
    await act(async () => {
      listeners.forEach((listener) => listener());
    });
    expect(result.current).toBe(true);

    unmount();
    expect(listeners).toHaveLength(0);
  });
});
