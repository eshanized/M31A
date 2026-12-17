import { useState, useMemo, useCallback, useEffect } from 'react';
import type React from 'react';
import { Box, Text } from 'ink';
import { AsyncFzf } from 'fzf';
import { CoreEvent, debugLogger, type UserFeedbackPayload } from '@m31a/core';
import { coreEvents } from '@m31a/core';
import { useKeypress, type Key } from '../hooks/useKeypress.js';
import { KeypressPriority } from '../contexts/KeypressContext.js';
import { theme } from '../semantic-colors.js';
import {
  SettingScope,
  type LoadableSettingScope,
  type Settings,
} from '../../config/settings.js';
import { getScopeItems } from '../../utils/dialogScopeUtils.js';
import {
  formatSettingValue,
  getCategoryDisplayLabel,
  getDialogCategories,
  getDialogRestartRequiredSettings,
  getDialogSettingKeys,
  getEffectiveValue,
  getScopeShortName,
  getSettingDefinition,
  getSettingScopeStatus,
  isInSettingsScope,
} from '../../utils/settingsUtils.js';
import { validateSettingValue } from '../../config/settings-validation.js';
import {
  useSettingsStore,
  type SettingsState,
} from '../contexts/SettingsContext.js';
import { useUIState } from '../contexts/UIStateContext.js';
import {
  type SettingsType,
  type SettingsValue,
} from '../../config/settingsSchema.js';
import { useSearchBuffer } from '../hooks/useSearchBuffer.js';
import { TextInput } from './shared/TextInput.js';
import { useKeyMatchers } from '../hooks/useKeyMatchers.js';
import { Command, KeyBinding } from '../key/keyBindings.js';
import {
  SettingsValueEditor,
  type SaveEditorResult,
} from './SettingsValueEditor.js';
import { Icon, getIconGlyph, useIconMode } from '../icons/index.js';

interface SettingsDialogProps {
  onSelect: (settingName: string | undefined, scope: SettingScope) => void;
  onRestartRequest?: () => void;
  availableTerminalHeight?: number;
}

type FocusZone = 'categories' | 'settings' | 'search' | 'scope';

interface SearchEntry {
  key: string;
  term: string;
}

interface StatusFeedback {
  kind: 'idle' | 'saved' | 'error' | 'info';
  text: string;
}

const SIDEBAR_WIDTH = 22;
const WIDE_BREAKPOINT = 72;
const MODEL_MANAGED_KEYS = new Set(['model.provider', 'model.name']);

const KEY_UP = new KeyBinding('up');
const KEY_CTRL_P = new KeyBinding('ctrl+p');
const KEY_DOWN = new KeyBinding('down');
const KEY_CTRL_N = new KeyBinding('ctrl+n');

function truncateDisplay(value: string, maxLen: number): string {
  if (maxLen <= 1) return value.slice(0, Math.max(0, maxLen));
  if (value.length <= maxLen) return value;
  return `${value.slice(0, maxLen - 1)}…`;
}

function getActiveRestartRequiredSettings(
  settings: SettingsState,
): Map<string, Map<string, string>> {
  const snapshot = new Map<string, Map<string, string>>();
  const scopes: Array<[string, Settings]> = [
    ['User', settings.user.settings],
    ['Workspace', settings.workspace.settings],
    ['System', settings.system.settings],
  ];

  for (const key of getDialogRestartRequiredSettings()) {
    const scopeMap = new Map<string, string>();
    for (const [scopeName, scopeSettings] of scopes) {
      const value = isInSettingsScope(key, scopeSettings)
        ? getEffectiveValue(key, scopeSettings)
        : undefined;
      scopeMap.set(scopeName, JSON.stringify(value));
    }
    snapshot.set(key, scopeMap);
  }
  return snapshot;
}

function formatControlPill(
  key: string,
  type: SettingsType,
  value: SettingsValue,
  maxControlWidth: number,
): string {
  if (MODEL_MANAGED_KEYS.has(key)) {
    const current =
      typeof value === 'string' && value.trim() !== '' ? value : 'Auto';
    return `[ ${truncateDisplay(current, Math.max(8, maxControlWidth - 12))} · /model ]`;
  }

  if (type === 'boolean') {
    return value ? '[ ON ]' : '[ OFF ]';
  }

  if (type === 'enum') {
    const formatted = formatSettingValue(key, value);
    return `[ ${truncateDisplay(formatted, Math.max(8, maxControlWidth - 6))} ${getIconGlyph('dropdown')} ]`;
  }

  if (type === 'array') {
    const items = Array.isArray(value) ? value : [];
    if (items.length === 0) {
      return '[ 0 items ]';
    }
    const preview = items.join(', ');
    const label = `${items.length} ${items.length === 1 ? 'item' : 'items'}: ${preview}`;
    return `[ ${truncateDisplay(label, Math.max(10, maxControlWidth - 4))} ]`;
  }

  const formatted = formatSettingValue(key, value);
  return `[ ${truncateDisplay(formatted, Math.max(8, maxControlWidth - 4))} ]`;
}

/**
 * Categorized, searchable workspace for viewing and modifying M31A settings across scopes.
 */
export function SettingsDialog({
  onSelect,
  onRestartRequest,
  availableTerminalHeight,
}: SettingsDialogProps): React.JSX.Element {
  const { settings, setSetting } = useSettingsStore();
  const { terminalWidth, mainAreaWidth, terminalHeight } = useUIState();

  const effectiveWidth = mainAreaWidth || terminalWidth || 100;
  const effectiveHeight = availableTerminalHeight ?? terminalHeight ?? 40;
  const isWide = effectiveWidth >= WIDE_BREAKPOINT;
  const isCompactHeight = effectiveHeight < 22;
  const isVeryShortHeight = effectiveHeight < 17;

  // Writable scopes
  const [selectedScope, setSelectedScope] = useState<LoadableSettingScope>(
    SettingScope.User,
  );
  const editableScopeItems = useMemo(
    () =>
      getScopeItems().filter((item) => {
        const settingsFile = settings.forScope(item.value);
        return (
          settingsFile.readOnly !== true &&
          (item.value !== SettingScope.Workspace ||
            settingsFile.path !== undefined)
        );
      }),
    [settings],
  );
  const writableSelectedScope =
    editableScopeItems.find((item) => item.value === selectedScope)?.value ??
    editableScopeItems[0]?.value;
  const effectiveSelectedScope = writableSelectedScope ?? SettingScope.User;

  if (writableSelectedScope && selectedScope !== writableSelectedScope) {
    setSelectedScope(writableSelectedScope);
  }

  // Categories derived dynamically from schema metadata (never duplicated)
  const categories = useMemo(() => getDialogCategories(), []);
  const [selectedCategory, setSelectedCategory] = useState<string>(
    () => categories[0]?.schemaCategory ?? 'General',
  );
  const activeCategoryGroup =
    categories.find((c) => c.schemaCategory === selectedCategory) ??
    categories[0];

  useEffect(() => {
    if (
      activeCategoryGroup &&
      activeCategoryGroup.schemaCategory !== selectedCategory
    ) {
      setSelectedCategory(activeCategoryGroup.schemaCategory);
    }
  }, [activeCategoryGroup, selectedCategory]);

  // Snapshot restart-required values at mount time
  const [activeRestartRequiredSettings] = useState(() =>
    getActiveRestartRequiredSettings(settings),
  );

  // Search state (AsyncFzf across all visible settings)
  const [searchQuery, setSearchQuery] = useState('');
  const [filteredKeys, setFilteredKeys] = useState<string[] | null>(null);
  const searchBuffer = useSearchBuffer({
    initialText: '',
    onChange: setSearchQuery,
  });

  const fzfInstance = useMemo(() => {
    const keys = getDialogSettingKeys();
    const entries: SearchEntry[] = [];

    for (const key of keys) {
      const def = getSettingDefinition(key);
      const terms = [
        def?.label,
        key,
        def ? getCategoryDisplayLabel(def.category) : undefined,
        def?.description,
      ].filter((t): t is string => Boolean(t?.trim()));

      for (const term of terms) {
        entries.push({ key, term });
      }
    }

    return new AsyncFzf(entries, {
      selector: (entry: SearchEntry) => entry.term,
      fuzzy: 'v2',
      casing: 'case-insensitive',
    });
  }, []);

  useEffect(() => {
    let active = true;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setFilteredKeys(null);
      return;
    }

    const doSearch = async () => {
      const results: unknown = await fzfInstance.find(trimmed);
      if (!active || !Array.isArray(results)) return;

      const matchedKeys = new Set<string>();
      for (const res of results) {
        if (
          typeof res === 'object' &&
          res !== null &&
          'item' in res &&
          typeof res.item === 'object' &&
          res.item !== null &&
          'key' in res.item &&
          typeof res.item.key === 'string'
        ) {
          matchedKeys.add(res.item.key);
        }
      }
      setFilteredKeys(Array.from(matchedKeys));
    };

    void doSearch();
    return () => {
      active = false;
    };
  }, [searchQuery, fzfInstance]);

  // Track restart-required modifications
  const pendingRestartRequiredSettings = useMemo(() => {
    const changed = new Set<string>();
    const scopes: Array<[string, Settings]> = [
      ['User', settings.user.settings],
      ['Workspace', settings.workspace.settings],
      ['System', settings.system.settings],
    ];

    for (const [key, initialScopeMap] of activeRestartRequiredSettings) {
      for (const [scopeName, scopeSettings] of scopes) {
        const currentValue = isInSettingsScope(key, scopeSettings)
          ? getEffectiveValue(key, scopeSettings)
          : undefined;
        const initialJson = initialScopeMap.get(scopeName);
        if (JSON.stringify(currentValue) !== initialJson) {
          changed.add(key);
          break;
        }
      }
    }
    return changed;
  }, [settings, activeRestartRequiredSettings]);

  const showRestartPrompt = pendingRestartRequiredSettings.size > 0;

  // Focus & active item state
  const [focusZone, setFocusZone] = useState<FocusZone>('settings');
  const [activeKey, setActiveKey] = useState<string | null>(
    () => activeCategoryGroup?.settings[0]?.key ?? null,
  );
  const [windowStart, setWindowStart] = useState(0);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<StatusFeedback>({
    kind: 'idle',
    text: 'Changes save automatically',
  });

  const isSearching = searchQuery.trim().length > 0;

  // Settings currently visible in the main pane
  const visibleSettingDefs = useMemo(() => {
    if (isSearching) {
      const keys = filteredKeys ?? [];
      return keys
        .map((key) => getSettingDefinition(key))
        .filter((def): def is NonNullable<typeof def> => def !== undefined);
    }
    return activeCategoryGroup?.settings ?? [];
  }, [isSearching, filteredKeys, activeCategoryGroup]);

  // Keep activeKey stable when items update; fall back to first visible item
  const activeIndex = useMemo(() => {
    if (visibleSettingDefs.length === 0) return 0;
    if (activeKey) {
      const idx = visibleSettingDefs.findIndex((s) => s.key === activeKey);
      if (idx !== -1) return idx;
    }
    return 0;
  }, [visibleSettingDefs, activeKey]);

  const activeSetting = visibleSettingDefs[activeIndex];

  useEffect(() => {
    if (visibleSettingDefs.length === 0) {
      return;
    }
    const desiredKey = visibleSettingDefs[activeIndex]?.key ?? null;
    if (desiredKey && desiredKey !== activeKey) {
      setActiveKey(desiredKey);
    }
  }, [visibleSettingDefs, activeIndex, activeKey]);

  // Compute max visible setting rows based on terminal height
  const maxItemsToShow = useMemo(() => {
    const borderLines = 2;
    const paddingLines = isVeryShortHeight ? 0 : 2;
    const headerTitleAndScope = 1;
    const headerSubtitle = isVeryShortHeight ? 0 : 1;
    const searchLines = isVeryShortHeight ? 1 : 3;
    const headerDivider = 1;
    const categoryBannerLines = isWide ? 0 : 2;
    const paneHeaderLines = 1;
    const footerLines = (showRestartPrompt ? 1 : 0) + 1;
    const scrollHintLines = 2;
    const fixedLines =
      borderLines +
      paddingLines +
      headerTitleAndScope +
      headerSubtitle +
      searchLines +
      headerDivider +
      categoryBannerLines +
      paneHeaderLines +
      footerLines +
      scrollHintLines;

    const availForRows = Math.max(2, effectiveHeight - fixedLines);
    const rowHeight = isVeryShortHeight ? 2 : isCompactHeight ? 3 : 4;
    return Math.max(1, Math.floor(availForRows / rowHeight));
  }, [
    effectiveHeight,
    isVeryShortHeight,
    isCompactHeight,
    isWide,
    showRestartPrompt,
  ]);

  const effectiveWindowStart = useMemo(() => {
    if (visibleSettingDefs.length === 0) return 0;
    let start = windowStart;
    if (activeIndex < start) {
      start = activeIndex;
    } else if (activeIndex >= start + maxItemsToShow) {
      start = activeIndex - maxItemsToShow + 1;
    }
    const maxStart = Math.max(0, visibleSettingDefs.length - maxItemsToShow);
    return Math.max(0, Math.min(start, maxStart));
  }, [windowStart, activeIndex, visibleSettingDefs.length, maxItemsToShow]);

  if (effectiveWindowStart !== windowStart) {
    setWindowStart(effectiveWindowStart);
  }

  const windowedSettings = visibleSettingDefs.slice(
    effectiveWindowStart,
    effectiveWindowStart + maxItemsToShow,
  );

  // Persistence wrapper with validation + failure reporting
  const persistSetting = useCallback(
    (key: string, nextValue: SettingsValue): SaveEditorResult => {
      if (!writableSelectedScope) {
        const msg = 'Configuration is read-only.';
        setStatusFeedback({ kind: 'error', text: msg });
        return { ok: false, error: msg };
      }

      const def = getSettingDefinition(key);
      if (def && nextValue !== undefined) {
        const validation = validateSettingValue(def, nextValue);
        if (!validation.valid) {
          setStatusFeedback({ kind: 'error', text: validation.error });
          return { ok: false, error: validation.error };
        }
      }

      let capturedError: string | undefined;
      const handleFeedback = (payload: UserFeedbackPayload) => {
        if (payload.severity === 'error') {
          capturedError = payload.message;
        }
      };

      coreEvents.on(CoreEvent.UserFeedback, handleFeedback);
      try {
        debugLogger.log(
          `[DEBUG SettingsDialog] Saving ${key} in ${writableSelectedScope}:`,
          nextValue,
        );
        setSetting(writableSelectedScope, key, nextValue);
      } catch (err) {
        capturedError = err instanceof Error ? err.message : String(err);
      } finally {
        coreEvents.off(CoreEvent.UserFeedback, handleFeedback);
      }

      if (capturedError) {
        setStatusFeedback({
          kind: 'error',
          text: `Unable to save: ${capturedError}`,
        });
        return { ok: false, error: capturedError };
      }

      setStatusFeedback({
        kind: 'saved',
        text:
          nextValue === undefined
            ? `Reset ${def?.label ?? key}`
            : 'Changes saved',
      });
      return { ok: true };
    },
    [writableSelectedScope, setSetting],
  );

  const toggleBooleanSetting = useCallback(
    (key: string) => {
      const def = getSettingDefinition(key);
      if (def?.type !== 'boolean') return;
      const status = getSettingScopeStatus(
        key,
        effectiveSelectedScope,
        settings,
      );
      const baseValue = status.existsInSelectedScope
        ? status.scopeValue
        : status.effectiveValue;
      if (typeof baseValue !== 'boolean') return;
      persistSetting(key, !baseValue);
    },
    [effectiveSelectedScope, settings, persistSetting],
  );

  const stepEnumSetting = useCallback(
    (key: string, delta: -1 | 1) => {
      const def = getSettingDefinition(key);
      if (def?.type !== 'enum' || !def.options || def.options.length === 0) {
        return;
      }
      const status = getSettingScopeStatus(
        key,
        effectiveSelectedScope,
        settings,
      );
      const currentValue = status.existsInSelectedScope
        ? status.scopeValue
        : status.effectiveValue;
      const idx = def.options.findIndex((o) => o.value === currentValue);
      const startIdx = idx >= 0 ? idx : 0;
      const nextIdx =
        (startIdx + delta + def.options.length) % def.options.length;
      persistSetting(key, def.options[nextIdx].value);
    },
    [effectiveSelectedScope, settings, persistSetting],
  );

  const clearSearch = useCallback(() => {
    setSearchQuery('');
    searchBuffer.setText('');
  }, [searchBuffer]);

  const selectCategoryByIndex = useCallback(
    (nextIndex: number) => {
      if (categories.length === 0) return;
      const clamped =
        ((nextIndex % categories.length) + categories.length) %
        categories.length;
      const nextGroup = categories[clamped];
      if (!nextGroup) return;
      setSelectedCategory(nextGroup.schemaCategory);
      setActiveKey(nextGroup.settings[0]?.key ?? null);
      setWindowStart(0);
    },
    [categories],
  );

  const cycleFocus = useCallback(
    (reverse: boolean) => {
      const zones: FocusZone[] = [];
      if (categories.length > 0) zones.push('categories');
      zones.push('settings');
      if (editableScopeItems.length > 1) zones.push('scope');
      const idx = zones.indexOf(focusZone);
      if (idx === -1) {
        setFocusZone('settings');
        return;
      }
      const delta = reverse ? -1 : 1;
      const nextIdx = (idx + delta + zones.length) % zones.length;
      setFocusZone(zones[nextIdx]);
    },
    [categories.length, editableScopeItems.length, focusZone],
  );

  const handleClose = useCallback(() => {
    onSelect(undefined, effectiveSelectedScope as SettingScope);
  }, [onSelect, effectiveSelectedScope]);

  const globalKeyMatchers = useKeyMatchers();
  const keyMatchers = useMemo(
    () => ({
      ...globalKeyMatchers,
      [Command.DIALOG_NAVIGATION_UP]: (key: Key) =>
        KEY_UP.matches(key) || KEY_CTRL_P.matches(key),
      [Command.DIALOG_NAVIGATION_DOWN]: (key: Key) =>
        KEY_DOWN.matches(key) || KEY_CTRL_N.matches(key),
    }),
    [globalKeyMatchers],
  );

  const handleKeyPress = useCallback(
    (key: Key): boolean => {
      if (editingKey !== null) {
        return false;
      }

      // Tab / Shift+Tab switches focus between navigation, settings, and scope
      if (key.name === 'tab') {
        cycleFocus(Boolean(key.shift));
        return true;
      }

      // Search focus: TextInput handles text/Enter/Esc; handle arrow down into results
      if (focusZone === 'search') {
        if (
          (keyMatchers[Command.DIALOG_NAVIGATION_DOWN](key) ||
            key.name === 'down') &&
          !key.insertable
        ) {
          setFocusZone('settings');
          return true;
        }
        return false;
      }

      // Search shortcut: '/' or Ctrl+F
      if (key.sequence === '/' || (key.ctrl && key.name === 'f')) {
        setFocusZone('search');
        return true;
      }

      // Restart shortcut when restart-required changes are pending
      if (showRestartPrompt && key.sequence === 'r' && !key.ctrl && !key.alt) {
        onRestartRequest?.();
        return true;
      }

      // Escape: clear search first if active, otherwise close dialog
      if (keyMatchers[Command.ESCAPE](key)) {
        if (isSearching) {
          clearSearch();
          setFocusZone('settings');
          return true;
        }
        handleClose();
        return true;
      }

      // Categories focus
      if (focusZone === 'categories') {
        const catIdx = categories.findIndex(
          (c) => c.schemaCategory === activeCategoryGroup?.schemaCategory,
        );
        const currentCatIdx = catIdx >= 0 ? catIdx : 0;

        if (
          keyMatchers[Command.DIALOG_NAVIGATION_UP](key) ||
          key.sequence === 'k'
        ) {
          if (isSearching) clearSearch();
          selectCategoryByIndex(currentCatIdx - 1);
          return true;
        }
        if (
          keyMatchers[Command.DIALOG_NAVIGATION_DOWN](key) ||
          key.sequence === 'j'
        ) {
          if (isSearching) clearSearch();
          selectCategoryByIndex(currentCatIdx + 1);
          return true;
        }
        if (keyMatchers[Command.RETURN](key) || key.name === 'right') {
          if (isSearching) clearSearch();
          setFocusZone('settings');
          return true;
        }
        return false;
      }

      // Scope focus
      if (focusZone === 'scope') {
        if (editableScopeItems.length <= 1) {
          setFocusZone('settings');
          return false;
        }
        const scopeIdx = editableScopeItems.findIndex(
          (s) => s.value === effectiveSelectedScope,
        );
        const currentScopeIdx = scopeIdx >= 0 ? scopeIdx : 0;

        if (
          key.name === 'left' ||
          keyMatchers[Command.DIALOG_NAVIGATION_UP](key) ||
          key.sequence === 'k'
        ) {
          const prevIdx =
            (currentScopeIdx - 1 + editableScopeItems.length) %
            editableScopeItems.length;
          setSelectedScope(editableScopeItems[prevIdx].value);
          return true;
        }
        if (
          key.name === 'right' ||
          keyMatchers[Command.DIALOG_NAVIGATION_DOWN](key) ||
          key.sequence === 'j'
        ) {
          const nextIdx = (currentScopeIdx + 1) % editableScopeItems.length;
          setSelectedScope(editableScopeItems[nextIdx].value);
          return true;
        }
        if (/^[1-9]$/.test(key.sequence)) {
          const numIdx = Number.parseInt(key.sequence, 10) - 1;
          if (numIdx >= 0 && numIdx < editableScopeItems.length) {
            setSelectedScope(editableScopeItems[numIdx].value);
            return true;
          }
        }
        if (keyMatchers[Command.RETURN](key)) {
          setFocusZone('settings');
          return true;
        }
        return false;
      }

      // Settings focus
      if (focusZone === 'settings') {
        if (
          keyMatchers[Command.DIALOG_NAVIGATION_UP](key) ||
          key.sequence === 'k'
        ) {
          if (visibleSettingDefs.length === 0) return true;
          const prevIdx =
            activeIndex > 0 ? activeIndex - 1 : visibleSettingDefs.length - 1;
          setActiveKey(visibleSettingDefs[prevIdx].key);
          return true;
        }
        if (
          keyMatchers[Command.DIALOG_NAVIGATION_DOWN](key) ||
          key.sequence === 'j'
        ) {
          if (visibleSettingDefs.length === 0) return true;
          const nextIdx =
            activeIndex < visibleSettingDefs.length - 1 ? activeIndex + 1 : 0;
          setActiveKey(visibleSettingDefs[nextIdx].key);
          return true;
        }

        if (!activeSetting) {
          return false;
        }

        // Left/Right navigates enum options directly
        if (key.name === 'left' && activeSetting.type === 'enum') {
          stepEnumSetting(activeSetting.key, -1);
          return true;
        }
        if (key.name === 'right' && activeSetting.type === 'enum') {
          stepEnumSetting(activeSetting.key, 1);
          return true;
        }

        // Space toggles boolean settings
        if (
          (key.name === 'space' || key.sequence === ' ') &&
          !key.ctrl &&
          !key.alt &&
          activeSetting.type === 'boolean'
        ) {
          toggleBooleanSetting(activeSetting.key);
          return true;
        }

        // Enter: toggle boolean, guide /model keys, or open dedicated control editor
        if (keyMatchers[Command.RETURN](key)) {
          if (MODEL_MANAGED_KEYS.has(activeSetting.key)) {
            setStatusFeedback({
              kind: 'info',
              text: 'Use /model to select models and providers',
            });
            return true;
          }
          if (activeSetting.type === 'boolean') {
            toggleBooleanSetting(activeSetting.key);
            return true;
          }
          setEditingKey(activeSetting.key);
          return true;
        }

        // Ctrl+L resets selected setting in current scope
        if (keyMatchers[Command.CLEAR_SCREEN](key)) {
          persistSetting(activeSetting.key, undefined);
          return true;
        }
      }

      return false;
    },
    [
      editingKey,
      cycleFocus,
      focusZone,
      keyMatchers,
      showRestartPrompt,
      onRestartRequest,
      isSearching,
      clearSearch,
      handleClose,
      categories,
      activeCategoryGroup,
      selectCategoryByIndex,
      editableScopeItems,
      effectiveSelectedScope,
      visibleSettingDefs,
      activeIndex,
      activeSetting,
      stepEnumSetting,
      toggleBooleanSetting,
      persistSetting,
    ],
  );

  useKeypress(handleKeyPress, {
    isActive: editingKey === null,
    priority: KeypressPriority.Normal,
  });

  const handleSearchSubmit = useCallback(() => {
    setFocusZone('settings');
  }, []);

  const handleSearchCancel = useCallback(() => {
    if (isSearching) {
      clearSearch();
    }
    setFocusZone('settings');
  }, [isSearching, clearSearch]);

  const handleEditorSave = useCallback(
    (val: SettingsValue): SaveEditorResult => {
      if (!editingKey) {
        return { ok: false, error: 'No setting selected.' };
      }
      const res = persistSetting(editingKey, val);
      const def = getSettingDefinition(editingKey);
      if (res.ok && def?.type !== 'array') {
        setEditingKey(null);
      }
      return res;
    },
    [editingKey, persistSetting],
  );

  const editingDefinition = editingKey
    ? getSettingDefinition(editingKey)
    : undefined;
  const editingScopeStatus = editingKey
    ? getSettingScopeStatus(editingKey, effectiveSelectedScope, settings)
    : undefined;
  const editingInitialValue = editingScopeStatus
    ? editingScopeStatus.existsInSelectedScope
      ? editingScopeStatus.scopeValue
      : editingScopeStatus.effectiveValue
    : undefined;

  const contentPaneWidth = isWide
    ? Math.max(30, effectiveWidth - SIDEBAR_WIDTH - 7)
    : Math.max(24, effectiveWidth - 6);
  const controlMaxWidth = Math.max(14, Math.floor(contentPaneWidth * 0.42));

  const statusColor =
    statusFeedback.kind === 'error'
      ? theme.status.error
      : statusFeedback.kind === 'saved'
        ? theme.status.success
        : statusFeedback.kind === 'info'
          ? theme.ui.active
          : theme.text.secondary;

  const borderColor = showRestartPrompt
    ? theme.status.warning
    : theme.border.default;

  return (
    <Box
      borderStyle="round"
      borderColor={borderColor}
      flexDirection="column"
      paddingX={1}
      paddingY={isVeryShortHeight ? 0 : 1}
      width="100%"
      maxHeight={availableTerminalHeight}
    >
      {/* Header: Title + Scope Selector + Status */}
      <Box flexDirection="row" justifyContent="space-between" width="100%">
        <Text bold color={theme.text.primary} wrap="truncate">
          M31A Settings
        </Text>
        <Box flexDirection="row" flexShrink={0}>
          <Text
            bold={focusZone === 'scope'}
            color={
              focusZone === 'scope' ? theme.ui.focus : theme.text.secondary
            }
          >
            {focusZone === 'scope' ? '> ' : ''}Apply to:{' '}
          </Text>
          {editableScopeItems.length === 0 ? (
            <Text color={theme.status.warning}>Read-only</Text>
          ) : isWide ? (
            editableScopeItems.map((scopeItem, idx) => {
              const isSelected = scopeItem.value === effectiveSelectedScope;
              return (
                <Text
                  key={scopeItem.value}
                  color={
                    isSelected
                      ? focusZone === 'scope'
                        ? theme.ui.focus
                        : theme.text.primary
                      : theme.text.secondary
                  }
                  bold={isSelected}
                >
                  {idx > 0 ? '  ' : ''}
                  {isSelected ? `[${scopeItem.label}]` : scopeItem.label}
                </Text>
              );
            })
          ) : (
            <Text
              bold
              color={
                focusZone === 'scope' ? theme.ui.focus : theme.text.primary
              }
            >
              [ {getScopeShortName(effectiveSelectedScope)}{' '}
              <Icon
                name="dropdown"
                color={
                  focusZone === 'scope' ? theme.ui.focus : theme.text.primary
                }
              />{' '}
              ]
            </Text>
          )}
        </Box>
      </Box>

      {!isVeryShortHeight && (
        <Box flexDirection="row" justifyContent="space-between" width="100%">
          <Text color={theme.text.secondary} wrap="truncate">
            Configure your M31A environment
            {!settings.isTrusted ? ' · Workspace untrusted (read-only)' : ''}
          </Text>
          <Text color={statusColor} wrap="truncate">
            <Icon name="active" color={statusColor} trailingSpace />
            {statusFeedback.text}
          </Text>
        </Box>
      )}

      {/* Global Search Bar (always available, including during pending restart) */}
      <Box
        borderStyle={isVeryShortHeight ? undefined : 'round'}
        borderColor={
          focusZone === 'search' ? theme.ui.focus : theme.border.default
        }
        paddingX={isVeryShortHeight ? 0 : 1}
        marginTop={isVeryShortHeight ? 0 : 0}
        flexDirection="row"
      >
        {isVeryShortHeight && (
          <Text
            color={
              focusZone === 'search' ? theme.ui.focus : theme.text.secondary
            }
          >
            Search:{' '}
          </Text>
        )}
        <Box flexGrow={1} minWidth={0}>
          <TextInput
            focus={focusZone === 'search' && editingKey === null}
            buffer={searchBuffer}
            placeholder="Search settings, descriptions, keys (/ to search)"
            onSubmit={handleSearchSubmit}
            onCancel={handleSearchCancel}
          />
        </Box>
        {isSearching && (
          <Text color={theme.text.secondary}>
            {' '}
            ({visibleSettingDefs.length})
          </Text>
        )}
      </Box>

      {/* Main Body */}
      {isWide ? (
        /* Two-column layout */
        <Box
          flexDirection="row"
          width="100%"
          borderStyle="single"
          borderTop={true}
          borderBottom={true}
          borderLeft={false}
          borderRight={false}
          borderColor={theme.border.default}
        >
          {/* Left: Category Navigation */}
          <Box
            flexDirection="column"
            width={SIDEBAR_WIDTH}
            flexShrink={0}
            borderStyle="single"
            borderTop={false}
            borderBottom={false}
            borderLeft={false}
            borderRight={true}
            borderColor={
              focusZone === 'categories' ? theme.ui.focus : theme.border.default
            }
            paddingRight={1}
          >
            {categories.length === 0 ? (
              <Text color={theme.text.secondary}>No categories</Text>
            ) : (
              categories.map((cat) => {
                const isSelected =
                  cat.schemaCategory === activeCategoryGroup?.schemaCategory;
                const isFocusedCat = isSelected && focusZone === 'categories';
                return (
                  <Box
                    key={cat.schemaCategory}
                    flexDirection="row"
                    justifyContent="space-between"
                    backgroundColor={
                      isFocusedCat ? theme.background.focus : undefined
                    }
                  >
                    <Text
                      bold={isSelected}
                      color={
                        isFocusedCat
                          ? theme.ui.focus
                          : isSelected && !isSearching
                            ? theme.text.primary
                            : theme.text.secondary
                      }
                      wrap="truncate"
                    >
                      {isSelected ? '> ' : '  '}
                      {cat.label}
                    </Text>
                    <Text color={theme.text.secondary}>
                      {cat.settings.length}
                    </Text>
                  </Box>
                );
              })
            )}
          </Box>

          {/* Right: Active Category / Search Results or Value Editor */}
          <Box flexDirection="column" flexGrow={1} minWidth={0} paddingLeft={1}>
            {/* Pane title */}
            <Box flexDirection="row" justifyContent="space-between">
              <Text bold color={theme.text.primary} wrap="truncate">
                {isSearching
                  ? `Search results for "${searchQuery.trim()}"`
                  : activeCategoryGroup
                    ? `${activeCategoryGroup.label} (${activeCategoryGroup.settings.length})`
                    : 'Settings'}
              </Text>
              {isSearching && (
                <Text color={theme.text.secondary}>Esc: Clear search</Text>
              )}
            </Box>

            {/* Models guidance banner */}
            {!isSearching &&
              activeCategoryGroup?.schemaCategory === 'Model' &&
              !isVeryShortHeight && (
                <Box marginBottom={1}>
                  <Text color={theme.text.secondary} wrap="truncate">
                    Use /model to browse models, providers, favorites, and API
                    keys.
                  </Text>
                </Box>
              )}

            {/* Editor view or Settings list */}
            {editingKey && editingDefinition ? (
              <SettingsValueEditor
                settingKey={editingKey}
                definition={editingDefinition}
                currentValue={editingInitialValue}
                viewportWidth={contentPaneWidth}
                maxItemsToShow={Math.max(4, maxItemsToShow)}
                onSave={handleEditorSave}
                onCancel={() => setEditingKey(null)}
              />
            ) : (
              <SettingsListPane
                items={windowedSettings}
                totalCount={visibleSettingDefs.length}
                windowStart={effectiveWindowStart}
                maxItemsToShow={maxItemsToShow}
                activeIndex={activeIndex}
                isFocused={focusZone === 'settings'}
                isSearching={isSearching}
                searchQuery={searchQuery}
                selectedScope={effectiveSelectedScope}
                settings={settings}
                pendingRestartKeys={pendingRestartRequiredSettings}
                controlMaxWidth={controlMaxWidth}
                isCompactHeight={isCompactHeight}
                isVeryShortHeight={isVeryShortHeight}
              />
            )}
          </Box>
        </Box>
      ) : (
        /* Narrow single-pane responsive layout */
        <Box
          flexDirection="column"
          width="100%"
          borderStyle="single"
          borderTop={true}
          borderBottom={true}
          borderLeft={false}
          borderRight={false}
          borderColor={theme.border.default}
        >
          {focusZone === 'categories' ? (
            <Box flexDirection="column">
              <Text bold color={theme.ui.focus}>
                Categories (Enter: Open)
              </Text>
              {categories.map((cat) => {
                const isSelected =
                  cat.schemaCategory === activeCategoryGroup?.schemaCategory;
                return (
                  <Box
                    key={cat.schemaCategory}
                    flexDirection="row"
                    justifyContent="space-between"
                    backgroundColor={
                      isSelected ? theme.background.focus : undefined
                    }
                  >
                    <Text
                      bold={isSelected}
                      color={isSelected ? theme.ui.focus : theme.text.primary}
                      wrap="truncate"
                    >
                      {isSelected ? '> ' : '  '}
                      {cat.label}
                    </Text>
                    <Text color={theme.text.secondary}>
                      {cat.settings.length}
                    </Text>
                  </Box>
                );
              })}
            </Box>
          ) : (
            <Box flexDirection="column" width="100%">
              <Box flexDirection="row" justifyContent="space-between">
                <Text bold color={theme.text.primary} wrap="truncate">
                  {isSearching
                    ? `Results: "${searchQuery.trim()}" (${visibleSettingDefs.length})`
                    : activeCategoryGroup
                      ? `${activeCategoryGroup.label} (${activeCategoryGroup.settings.length})`
                      : 'Settings'}
                </Text>
                <Text color={theme.text.secondary}>Tab: Categories</Text>
              </Box>
              {!isSearching &&
                activeCategoryGroup?.schemaCategory === 'Model' &&
                !isVeryShortHeight && (
                  <Text color={theme.text.secondary} wrap="truncate">
                    Use /model to browse models, providers, favorites, and API
                    keys.
                  </Text>
                )}
              {editingKey && editingDefinition ? (
                <SettingsValueEditor
                  settingKey={editingKey}
                  definition={editingDefinition}
                  currentValue={editingInitialValue}
                  viewportWidth={contentPaneWidth}
                  maxItemsToShow={Math.max(4, maxItemsToShow)}
                  onSave={handleEditorSave}
                  onCancel={() => setEditingKey(null)}
                />
              ) : (
                <SettingsListPane
                  items={windowedSettings}
                  totalCount={visibleSettingDefs.length}
                  windowStart={effectiveWindowStart}
                  maxItemsToShow={maxItemsToShow}
                  activeIndex={activeIndex}
                  isFocused={focusZone === 'settings'}
                  isSearching={isSearching}
                  searchQuery={searchQuery}
                  selectedScope={effectiveSelectedScope}
                  settings={settings}
                  pendingRestartKeys={pendingRestartRequiredSettings}
                  controlMaxWidth={controlMaxWidth}
                  isCompactHeight={isCompactHeight}
                  isVeryShortHeight={isVeryShortHeight}
                />
              )}
            </Box>
          )}
        </Box>
      )}

      {/* Restart-required prompt */}
      {showRestartPrompt && (
        <Box width="100%">
          <Text color={theme.status.warning} wrap="truncate">
            Restart required for {pendingRestartRequiredSettings.size} setting
            {pendingRestartRequiredSettings.size === 1 ? '' : 's'}. Press r to
            restart now.
          </Text>
        </Box>
      )}

      {/* Footer shortcuts */}
      <Box width="100%">
        <Text color={theme.text.secondary} wrap="truncate">
          {focusZone === 'search'
            ? 'Type to filter · Down/Enter: Results · Esc: Clear'
            : 'Enter: Edit/Select · Space: Toggle · /: Search · Ctrl+L: Reset · Tab: Focus · Esc: Close'}
        </Text>
      </Box>
    </Box>
  );
}

interface SettingsListPaneProps {
  items: ReturnType<typeof getDialogCategories>[number]['settings'];
  totalCount: number;
  windowStart: number;
  maxItemsToShow: number;
  activeIndex: number;
  isFocused: boolean;
  isSearching: boolean;
  searchQuery: string;
  selectedScope: LoadableSettingScope;
  settings: SettingsState;
  pendingRestartKeys: ReadonlySet<string>;
  controlMaxWidth: number;
  isCompactHeight: boolean;
  isVeryShortHeight: boolean;
}

function SettingsListPane({
  items,
  totalCount,
  windowStart,
  maxItemsToShow,
  activeIndex,
  isFocused,
  isSearching,
  searchQuery,
  selectedScope,
  settings,
  pendingRestartKeys,
  controlMaxWidth,
  isCompactHeight,
  isVeryShortHeight,
}: SettingsListPaneProps): React.JSX.Element {
  const iconMode = useIconMode();
  if (totalCount === 0) {
    return (
      <Box flexDirection="column" paddingY={isVeryShortHeight ? 0 : 1}>
        <Text color={theme.text.secondary} wrap="truncate">
          {isSearching
            ? `No settings match "${searchQuery.trim()}". Press Esc to clear search.`
            : 'No settings in this category.'}
        </Text>
      </Box>
    );
  }

  const canScrollUp = windowStart > 0;
  const canScrollDown = windowStart + maxItemsToShow < totalCount;
  const showScrollArrows = totalCount > maxItemsToShow;

  return (
    <Box flexDirection="column" width="100%">
      {showScrollArrows && (
        <Text color={canScrollUp ? theme.text.primary : theme.text.secondary}>
          {canScrollUp ? (
            <>
              <Icon name="chevronUp" color={theme.text.primary} trailingSpace />
              More above
            </>
          ) : (
            ' '
          )}
        </Text>
      )}

      {items.map((def, idx) => {
        const globalIdx = windowStart + idx;
        const isActive = isFocused && globalIdx === activeIndex;
        const scopeStatus = getSettingScopeStatus(
          def.key,
          selectedScope,
          settings,
        );
        const displayRaw = scopeStatus.existsInSelectedScope
          ? scopeStatus.scopeValue
          : scopeStatus.effectiveValue;
        const controlText = formatControlPill(
          def.key,
          def.type,
          displayRaw,
          controlMaxWidth,
        );
        const isPendingRestart = pendingRestartKeys.has(def.key);
        const categoryTag = isSearching
          ? `[${getCategoryDisplayLabel(def.category)}] `
          : '';

        const controlColor = isActive
          ? def.type === 'boolean' && displayRaw
            ? theme.status.success
            : theme.ui.focus
          : def.type === 'boolean'
            ? displayRaw
              ? theme.status.success
              : theme.text.secondary
            : scopeStatus.kind === 'default'
              ? theme.text.secondary
              : theme.text.primary;

        const metaParts: string[] = [];
        if (categoryTag) {
          metaParts.push(categoryTag.trim());
        }
        metaParts.push(scopeStatus.summaryText);
        if (isPendingRestart) {
          metaParts.push(
            `${getIconGlyph('refresh', iconMode)} Restart required`,
          );
        } else if (def.requiresRestart) {
          metaParts.push('Requires restart');
        }

        return (
          <Box
            key={def.key}
            flexDirection="column"
            width="100%"
            marginBottom={!isCompactHeight && idx < items.length - 1 ? 1 : 0}
            backgroundColor={isActive ? theme.background.focus : undefined}
          >
            {/* Row 1: Bullet + Label + Control */}
            <Box
              flexDirection="row"
              justifyContent="space-between"
              width="100%"
            >
              <Box flexGrow={1} minWidth={0}>
                <Text
                  bold={isActive}
                  color={isActive ? theme.ui.focus : theme.text.primary}
                  wrap="truncate"
                >
                  {isActive ? (
                    <Icon name="active" color={theme.ui.focus} trailingSpace />
                  ) : (
                    '  '
                  )}
                  {def.label}
                </Text>
              </Box>
              <Box flexShrink={0} marginLeft={2}>
                <Text bold={isActive} color={controlColor}>
                  {controlText}
                </Text>
              </Box>
            </Box>

            {/* Row 2: Description */}
            {!isVeryShortHeight && def.description && (
              <Box paddingLeft={2} width="100%">
                <Text color={theme.text.secondary} wrap="truncate">
                  {def.description}
                </Text>
              </Box>
            )}

            {/* Row 3: Scope/Origin/Restart metadata */}
            {(!isVeryShortHeight || isActive) && (
              <Box paddingLeft={2} width="100%">
                <Text
                  color={
                    isPendingRestart
                      ? theme.status.warning
                      : scopeStatus.kind === 'overridden'
                        ? theme.status.warning
                        : scopeStatus.kind === 'configured'
                          ? theme.ui.active
                          : theme.text.secondary
                  }
                  wrap="truncate"
                >
                  {metaParts.join(' · ')}
                </Text>
              </Box>
            )}
          </Box>
        );
      })}

      {showScrollArrows && (
        <Text color={canScrollDown ? theme.text.primary : theme.text.secondary}>
          {canScrollDown ? (
            <>
              <Icon name="collapse" color={theme.text.primary} trailingSpace />
              More below
            </>
          ) : (
            ' '
          )}
        </Text>
      )}
    </Box>
  );
}
