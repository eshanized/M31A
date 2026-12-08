import { useCallback, useContext, useSyncExternalStore } from 'react';
import { useIsScreenReaderEnabled } from 'ink';
import { SettingsContext } from '../contexts/SettingsContext.js';

/**
 * Parses the legacy environment override. Kept as a plain function so it can
 * be used by code that runs outside React, while React components should use
 * `useReducedMotion()` so the setting stays reactive.
 */
export function isReducedMotionEnvEnabled(): boolean {
  const value = (process.env['M31A_REDUCED_MOTION'] ?? '').toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

const subscribeNoop = () => () => {};
const getServerSnapshot = () => false;

/**
 * Single source of truth for motion preference.
 *
 * Precedence (highest first):
 *   1. Screen reader mode (accessibility always wins)
 *   2. M31A_REDUCED_MOTION environment override
 *   3. ui.reducedMotion setting (live, no restart required)
 *
 * Tolerant of a missing SettingsContext so it is safe in isolated renders.
 */
export const useReducedMotion = (): boolean => {
  const isScreenReaderEnabled = useIsScreenReaderEnabled();
  const store = useContext(SettingsContext);

  const subscribe = useCallback(
    (listener: () => void) =>
      store ? store.subscribe(listener) : subscribeNoop(),
    [store],
  );

  const getSnapshot = useCallback(
    () => store?.getSnapshot().merged.ui?.reducedMotion === true,
    [store],
  );

  const settingReducedMotion = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );

  return (
    isScreenReaderEnabled || isReducedMotionEnvEnabled() || settingReducedMotion
  );
};
