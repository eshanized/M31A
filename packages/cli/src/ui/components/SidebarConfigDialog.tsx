import type React from 'react';
import { useCallback, useMemo, useReducer, useState } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { useSettingsStore } from '../contexts/SettingsContext.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { useKeypress, type Key } from '../hooks/useKeypress.js';
import { Command } from '../key/keyMatchers.js';
import { HorizontalLine } from './shared/HorizontalLine.js';
import {
  ALL_ITEMS,
  AUTOMATIC_SIDEBAR_SECTIONS,
  DISPLAY_TOGGLES,
  resolveSidebarState,
  deriveItemsFromLegacySettings,
} from '../../config/sidebarItems.js';
import { SettingScope } from '../../config/settings.js';
import { BaseSelectionList } from './shared/BaseSelectionList.js';
import type { SelectionListItem } from '../hooks/useSelectionList.js';
import { DialogFooter } from './shared/DialogFooter.js';
import { useKeyMatchers } from '../hooks/useKeyMatchers.js';
import { Icon, getIconGlyph, useIconMode } from '../icons/index.js';

interface SidebarConfigDialogProps {
  onClose?: () => void;
}

interface SidebarConfigItem {
  key: string;
  id: string;
  label: string;
  description?: string;
  type: 'config' | 'labels-toggle' | 'display-toggle' | 'reset' | 'info';
  /** Settings path for display toggles, e.g. `ui.sidebar.showApiKeys`. */
  setting?: string;
}

interface SidebarConfigState {
  orderedIds: string[];
  selectedIds: Set<string>;
}

type SidebarConfigAction =
  | { type: 'MOVE_ITEM'; id: string; direction: number }
  | { type: 'TOGGLE_ITEM'; id: string }
  | { type: 'SET_STATE'; payload: Partial<SidebarConfigState> };

function sidebarConfigReducer(
  state: SidebarConfigState,
  action: SidebarConfigAction,
): SidebarConfigState {
  switch (action.type) {
    case 'MOVE_ITEM': {
      const currentIndex = state.orderedIds.indexOf(action.id);
      const newIndex = currentIndex + action.direction;
      if (
        currentIndex === -1 ||
        newIndex < 0 ||
        newIndex >= state.orderedIds.length
      ) {
        return state;
      }
      const newOrderedIds = [...state.orderedIds];
      [newOrderedIds[currentIndex], newOrderedIds[newIndex]] = [
        newOrderedIds[newIndex],
        newOrderedIds[currentIndex],
      ];
      return { ...state, orderedIds: newOrderedIds };
    }
    case 'TOGGLE_ITEM': {
      const nextSelected = new Set(state.selectedIds);
      if (nextSelected.has(action.id)) {
        nextSelected.delete(action.id);
      } else {
        nextSelected.add(action.id);
      }
      return { ...state, selectedIds: nextSelected };
    }
    case 'SET_STATE':
      return { ...state, ...action.payload };
    default:
      return state;
  }
}

export const SidebarConfigDialog: React.FC<SidebarConfigDialogProps> = ({
  onClose,
}) => {
  const keyMatchers = useKeyMatchers();
  const iconMode = useIconMode();
  const { settings, setSetting } = useSettingsStore();
  const {
    constrainHeight,
    terminalHeight,
    terminalWidth,
    mainAreaWidth,
    staticExtraHeight,
  } = useUIState();
  const [state, dispatch] = useReducer(sidebarConfigReducer, undefined, () =>
    resolveSidebarState(settings.merged),
  );

  const { orderedIds, selectedIds } = state;
  const [focusKey, setFocusKey] = useState<string | undefined>(orderedIds[0]);

  const listItems = useMemo((): Array<SelectionListItem<SidebarConfigItem>> => {
    const items: Array<SelectionListItem<SidebarConfigItem>> = orderedIds
      .map((id: string) => {
        const item = ALL_ITEMS.find((i) => i.id === id);
        if (!item) return null;
        return {
          key: id,
          value: {
            key: id,
            id,
            label: 'label' in item ? item.label : item.id,
            description: item.description as string,
            type: 'config' as const,
          },
        };
      })
      .filter((i): i is NonNullable<typeof i> => i !== null);

    items.push({
      key: 'show-labels',
      value: {
        key: 'show-labels',
        id: 'show-labels',
        label: 'Show sidebar labels',
        type: 'labels-toggle',
      },
    });

    // Display toggles for blocks outside the ordered item list (provider
    // badge, API key status, session status/todos, footer). The renderer
    // honors each setting, so these are real toggles, not placeholders.
    for (const toggle of DISPLAY_TOGGLES) {
      items.push({
        key: toggle.id,
        value: {
          key: toggle.id,
          id: toggle.id,
          label: toggle.label,
          description: toggle.description,
          type: 'display-toggle',
          setting: toggle.setting,
        },
      });
    }

    items.push({
      key: 'reset',
      value: {
        key: 'reset',
        id: 'reset',
        label: 'Reset to default sidebar',
        type: 'reset',
      },
    });

    // Transient indicators stay automatic (always shown when active) so
    // mode/error visibility cannot be hidden; documented here rather than
    // offered as a toggle the renderer would ignore.
    items.push({
      key: 'automatic-sections',
      value: {
        key: 'automatic-sections',
        id: 'automatic-sections',
        label: 'Always shown when applicable (automatic)',
        description: AUTOMATIC_SIDEBAR_SECTIONS.filter(
          (s) => s.id === 'transient-indicators',
        )
          .map((s) => `${s.label}: ${s.description}`)
          .join(' · '),
        type: 'info',
      },
    });

    return items;
  }, [orderedIds]);

  const handleSaveAndClose = useCallback(() => {
    const finalItems = orderedIds.filter((id: string) => selectedIds.has(id));
    const currentSetting = settings.merged.ui?.sidebar?.items;
    // When items haven't been explicitly set yet (legacy mode), compare against
    // the legacy-derived items to avoid persisting items and silently overriding
    // legacy boolean settings like hideContextPercentage.
    const effectiveCurrent =
      currentSetting ?? deriveItemsFromLegacySettings(settings.merged);
    if (JSON.stringify(finalItems) !== JSON.stringify(effectiveCurrent)) {
      setSetting(SettingScope.User, 'ui.sidebar.items', finalItems);
    }
    onClose?.();
  }, [orderedIds, selectedIds, setSetting, settings.merged, onClose]);

  const handleResetToDefaults = useCallback(() => {
    setSetting(SettingScope.User, 'ui.sidebar.items', undefined);
    for (const toggle of DISPLAY_TOGGLES) {
      setSetting(SettingScope.User, toggle.setting, undefined);
    }
    const resetSettings = {
      ...settings.merged,
      ui: {
        ...settings.merged.ui,
        sidebar: {
          ...settings.merged.ui.sidebar,
          items: undefined,
        },
      },
    };
    const newState = resolveSidebarState(resetSettings);
    dispatch({ type: 'SET_STATE', payload: newState });
    setFocusKey(newState.orderedIds[0]);
  }, [setSetting, settings.merged]);

  const handleToggleLabels = useCallback(() => {
    const current = settings.merged.ui.sidebar.showLabels !== false;
    setSetting(SettingScope.User, 'ui.sidebar.showLabels', !current);
  }, [setSetting, settings.merged.ui.sidebar.showLabels]);

  const getDisplayToggleValue = useCallback(
    (setting: string): boolean => {
      const key = setting.split('.').pop() ?? '';
      const sidebar = settings.merged.ui.sidebar as Record<string, unknown>;
      return sidebar[key] !== false;
    },
    [settings.merged.ui.sidebar],
  );

  const handleSelect = useCallback(
    (item: SidebarConfigItem) => {
      if (item.type === 'config') {
        dispatch({ type: 'TOGGLE_ITEM', id: item.id });
      } else if (item.type === 'labels-toggle') {
        handleToggleLabels();
      } else if (item.type === 'display-toggle' && item.setting) {
        setSetting(
          SettingScope.User,
          item.setting,
          !getDisplayToggleValue(item.setting),
        );
      } else if (item.type === 'reset') {
        handleResetToDefaults();
      }
    },
    [
      handleResetToDefaults,
      handleToggleLabels,
      getDisplayToggleValue,
      setSetting,
    ],
  );

  const handleHighlight = useCallback((item: SidebarConfigItem) => {
    setFocusKey(item.key);
  }, []);

  useKeypress(
    (key: Key) => {
      if (keyMatchers[Command.ESCAPE](key)) {
        handleSaveAndClose();
        return true;
      }

      if (keyMatchers[Command.MOVE_LEFT](key)) {
        if (focusKey && orderedIds.includes(focusKey)) {
          dispatch({ type: 'MOVE_ITEM', id: focusKey, direction: -1 });
          return true;
        }
      }

      if (keyMatchers[Command.MOVE_RIGHT](key)) {
        if (focusKey && orderedIds.includes(focusKey)) {
          dispatch({ type: 'MOVE_ITEM', id: focusKey, direction: 1 });
          return true;
        }
      }

      return false;
    },
    { isActive: true, priority: true },
  );

  const showLabels = settings.merged.ui.sidebar.showLabels !== false;
  const showProviderBadge =
    settings.merged.ui.sidebar.showProviderBadge !== false;
  const showApiKeysPreview =
    settings.merged.ui.sidebar.showApiKeys !== false &&
    settings.merged.ui.showUserIdentity !== false;
  const showSessionStatus =
    settings.merged.ui.sidebar.showSessionStatus !== false;
  const showFooter = settings.merged.ui.sidebar.showFooter !== false;
  const checkGlyph = getIconGlyph('success', iconMode);

  // Preview logic
  const previewContent = useMemo(() => {
    if (focusKey === 'reset') {
      return (
        <Text color={theme.ui.comment} italic>
          Default sidebar (uses legacy settings)
        </Text>
      );
    }

    const itemsToPreview = orderedIds.filter((id: string) =>
      selectedIds.has(id),
    );
    if (itemsToPreview.length === 0) {
      return (
        <Text color={theme.ui.comment} italic>
          No items selected
        </Text>
      );
    }

    const itemColor = showLabels ? theme.text.primary : theme.ui.comment;

    const getColor = (id: string, defaultColor?: string) =>
      defaultColor || itemColor;

    // Mock data for preview (headers come from ALL_ITEMS)
    const mockData: Record<string, React.ReactNode> = {
      workspace: (
        <Text color={getColor('workspace', itemColor)} wrap="truncate-end">
          ~/project/path
        </Text>
      ),
      'git-branch': (
        <Text color={getColor('git-branch', itemColor)} wrap="truncate-end">
          master
        </Text>
      ),
      sandbox: (
        <Text color={getColor('sandbox', theme.status.success)}>all tools</Text>
      ),
      'model-name': (
        <Text color={getColor('model-name', itemColor)} wrap="truncate-end">
          nvidia/nemotron-3-ultra-550b-a55b
        </Text>
      ),
      'openrouter-quota': (
        <Text
          color={getColor('openrouter-quota', itemColor)}
          wrap="truncate-end"
        >
          38/50 free today · 12 left (sample)
        </Text>
      ),
      'context-used': (
        <Text color={getColor('context-used', itemColor)}>4.2k / 1m (0%)</Text>
      ),
      'memory-usage': (
        <Text color={getColor('memory-usage', itemColor)}>260 MB</Text>
      ),
      'session-id': (
        <Text color={getColor('session-id', itemColor)}>769992f9</Text>
      ),
      hostname: (
        <Text color={getColor('hostname', itemColor)} wrap="truncate-end">
          dev-machine
        </Text>
      ),
      'code-changes': (
        <Box flexDirection="row">
          <Text color={getColor('code-changes', theme.status.success)}>
            +12
          </Text>
          <Text color={getColor('code-changes')}> </Text>
          <Text color={getColor('code-changes', theme.status.error)}>-4</Text>
        </Box>
      ),
      auth: (
        <Text color={getColor('auth', itemColor)} wrap="truncate-end">
          NIM (key {checkGlyph}) · 3/6 keys
        </Text>
      ),
      'mcp-status': (
        <Text wrap="truncate-end">
          <Text color={getColor('mcp-status', itemColor)}>github</Text>
          <Text color={theme.status.success}> · Connected</Text>
        </Text>
      ),
      'token-count': (
        <Text color={getColor('token-count', itemColor)}>1.5k tokens</Text>
      ),
      'skill-activity': (
        <Text color={getColor('skill-activity', itemColor)} wrap="truncate-end">
          react-patterns · Loaded (agent)
        </Text>
      ),
    };

    // Every selected registry item gets a preview row. Items without an
    // explicit sample fall back to their registry description, so a newly
    // registered item can never be silently omitted from the preview.
    const previewSample = (id: string): React.ReactNode =>
      mockData[id] ?? (
        <Text color={theme.ui.comment} wrap="truncate-end">
          {ALL_ITEMS.find((i) => i.id === id)?.description ?? id}
        </Text>
      );
    const autoLine = (
      toggleId: string,
      node: React.ReactNode,
    ): React.ReactNode => (
      <Box
        width="100%"
        backgroundColor={
          focusKey === toggleId ? theme.background.focus : undefined
        }
      >
        {node}
      </Box>
    );

    return (
      <Box flexDirection="column" width="100%">
        {itemsToPreview.map((id: string) => {
          const isFocused = id === focusKey;
          const rawHeader = ALL_ITEMS.find((i) => i.id === id)?.header ?? id;
          // Mirror the live sidebar's restrained workspace label.
          const header = id === 'workspace' ? 'workspace' : rawHeader;
          return (
            <Box
              key={id}
              flexDirection="column"
              backgroundColor={isFocused ? theme.background.focus : undefined}
              aria-state={isFocused ? { selected: true } : undefined}
              width="100%"
            >
              {showLabels && (
                <Text
                  bold={isFocused}
                  color={isFocused ? theme.text.primary : theme.ui.comment}
                  wrap="truncate-end"
                >
                  {header}
                </Text>
              )}
              <Box overflow="hidden">{previewSample(id)}</Box>
            </Box>
          );
        })}
        {showApiKeysPreview &&
          autoLine(
            'api-keys',
            <Text color={theme.ui.comment} wrap="truncate-end">
              api keys (1/7)
            </Text>,
          )}
        {showSessionStatus &&
          autoLine(
            'session-status',
            <Text color={theme.text.secondary} wrap="truncate-end">
              1 M31A.md file · 1 MCP server
            </Text>,
          )}
        {showFooter &&
          autoLine(
            'footer',
            <Box
              flexDirection="row"
              justifyContent="space-between"
              width="100%"
            >
              <Text color={theme.text.secondary}>turns: 0</Text>
              <Text color={theme.ui.comment}>Alt+S hide</Text>
            </Box>,
          )}
      </Box>
    );
  }, [
    orderedIds,
    selectedIds,
    focusKey,
    showLabels,
    showApiKeysPreview,
    showSessionStatus,
    showFooter,
    checkGlyph,
  ]);

  const contentWidth = mainAreaWidth || terminalWidth || 100;
  const sideBySidePreview = contentWidth >= 85;
  const availableTerminalHeight = constrainHeight
    ? terminalHeight - staticExtraHeight
    : Number.MAX_SAFE_INTEGER;

  const BORDER_HEIGHT = 2; // Outer round border
  const STATIC_ELEMENTS = sideBySidePreview ? 7 : 15; // Text, margins, dialog footer

  // Default padding adds 2 lines (top and bottom)
  let includePadding = true;
  if (availableTerminalHeight < BORDER_HEIGHT + 2 + STATIC_ELEMENTS + 6) {
    includePadding = false;
  }

  const effectivePaddingY = includePadding ? 2 : 0;
  const availableListSpace = Math.max(
    0,
    availableTerminalHeight -
      BORDER_HEIGHT -
      effectivePaddingY -
      STATIC_ELEMENTS,
  );

  const maxItemsToShow = Math.max(
    1,
    Math.min(listItems.length, Math.floor(availableListSpace / 2)),
  );

  const sidebarPreviewBox = (
    <Box
      flexDirection="column"
      width={sideBySidePreview ? 32 : '100%'}
      marginLeft={sideBySidePreview ? 2 : 0}
      marginTop={sideBySidePreview ? 0 : 1}
      flexShrink={0}
      borderStyle="bold"
      borderColor={theme.border.default}
      paddingX={1}
      overflow="hidden"
    >
      <Box flexDirection="row" justifyContent="space-between" width="100%">
        <Text bold color={theme.text.accent}>
          <Icon name="agent" color={theme.text.accent} trailingSpace />
          M31A
        </Text>
        {showProviderBadge ? (
          <Text color={theme.status.success} wrap="truncate-end">
            NIM · key {checkGlyph}
          </Text>
        ) : (
          <Text color={theme.ui.comment}>Preview</Text>
        )}
      </Box>
      <HorizontalLine dim />
      {previewContent}
    </Box>
  );

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.border.default}
      paddingX={2}
      paddingY={includePadding ? 1 : 0}
      width="100%"
    >
      <Text bold>Configure Sidebar{'\n'}</Text>
      <Text color={theme.text.secondary}>
        Select which items to display in the sidebar.
      </Text>

      <Box
        flexDirection={sideBySidePreview ? 'row' : 'column'}
        alignItems="flex-start"
        marginTop={1}
        width="100%"
      >
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          <BaseSelectionList<SidebarConfigItem>
            items={listItems}
            onSelect={handleSelect}
            onHighlight={handleHighlight}
            focusKey={focusKey}
            showNumbers={false}
            maxItemsToShow={maxItemsToShow}
            showScrollArrows={true}
            selectedIndicator=">"
            renderItem={(item, { isSelected, titleColor }) => {
              const configItem = item.value;
              const isChecked =
                configItem.type === 'config'
                  ? selectedIds.has(configItem.id)
                  : configItem.type === 'labels-toggle'
                    ? showLabels
                    : configItem.type === 'display-toggle' && configItem.setting
                      ? getDisplayToggleValue(configItem.setting)
                      : false;

              return (
                <Box flexDirection="column" minHeight={2}>
                  <Box flexDirection="row">
                    {(configItem.type === 'config' ||
                      configItem.type === 'labels-toggle' ||
                      configItem.type === 'display-toggle') && (
                      <Text
                        color={
                          isChecked
                            ? theme.status.success
                            : theme.text.secondary
                        }
                      >
                        [{isChecked ? getIconGlyph('success', iconMode) : ' '}]
                      </Text>
                    )}
                    <Text
                      color={
                        configItem.type === 'reset' && isSelected
                          ? theme.status.warning
                          : titleColor
                      }
                    >
                      {configItem.type === 'config' ||
                      configItem.type === 'labels-toggle' ||
                      configItem.type === 'display-toggle'
                        ? ' '
                        : ''}
                      {configItem.label}
                    </Text>
                  </Box>
                  {configItem.description && (
                    <Text color={theme.text.secondary} wrap="wrap">
                      {' '}
                      {configItem.description}
                    </Text>
                  )}
                </Box>
              );
            }}
          />
        </Box>
        {sidebarPreviewBox}
      </Box>

      <DialogFooter
        primaryAction="Enter to select"
        navigationActions="↑/↓ to navigate · ←/→ to reorder"
        cancelAction="Esc to close"
      />
    </Box>
  );
};
