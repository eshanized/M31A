import { useCallback, useContext, useSyncExternalStore } from 'react';
import { SettingsContext } from '../contexts/SettingsContext.js';
import {
  DEFAULT_ICON_MODE,
  getIconModeFromEnv,
  parseIconMode,
  resolveIconMode,
} from './registry.js';
import type { IconMode } from './types.js';

const subscribeNoop = () => () => {};
const getServerSnapshot = (): IconMode =>
  getIconModeFromEnv() ?? DEFAULT_ICON_MODE;

/**
 * Reactive hook returning the effective terminal icon mode ('nerd-font' | 'ascii').
 *
 * Tolerant of renders outside SettingsProvider so isolated unit tests continue
 * to work without boilerplate.
 */
export const useIconMode = (explicitMode?: IconMode): IconMode => {
  const store = useContext(SettingsContext);

  const subscribe = useCallback(
    (listener: () => void) =>
      store ? store.subscribe(listener) : subscribeNoop(),
    [store],
  );

  const getSnapshot = useCallback(() => {
    const raw = store?.getSnapshot().merged.ui?.iconMode;
    return parseIconMode(raw) ?? DEFAULT_ICON_MODE;
  }, [store]);

  const configuredMode = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );

  return resolveIconMode({
    explicitMode,
    configuredMode,
  });
};
