import type React from 'react';
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Box, Text } from 'ink';
import {
  BUILT_IN_PROVIDER_IDS,
  DEFAULT_M31A_MODEL,
  M31A_MODEL_ALIAS_AUTO,
  NIM_CONTEXT_WINDOW_PRESETS,
  NIM_THINKING_EFFORT_OPTIONS,
  NVIDIA_NIM_PROVIDER_ID,
  ORCAROUTER_DEFAULT_MODEL,
  ORCAROUTER_PROVIDER_ID,
  ModelSlashCommandEvent,
  formatTokenCountShort,
  getDisplayString,
  getNimCatalogEntry,
  getProviderMetadata,
  logModelSlashCommand,
  normalizeProviderId,
  resolveModel,
  saveProviderApiKey,
  tokenLimit,
  type DiscoveredModel,
  type ModelSelection,
  type NimThinkingEffort,
  type ProviderCatalogueSnapshot,
} from '@m31a/core';
import { SettingScope } from '../../config/settings.js';
import { ApiAuthDialog } from '../auth/ApiAuthDialog.js';
import { ConfigContext } from '../contexts/ConfigContext.js';
import { KeypressPriority } from '../contexts/KeypressContext.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { useKeypress } from '../hooks/useKeypress.js';
import { theme } from '../semantic-colors.js';
import { DescriptiveRadioButtonSelect } from './shared/DescriptiveRadioButtonSelect.js';
import { TextInput } from './shared/TextInput.js';
import { useTextBuffer } from './shared/text-buffer.js';
import { Icon, getIconGlyph, useIconMode } from '../icons/index.js';
import {
  MODEL_BROWSER_FREE_TAB,
  buildBrowserModelIndex,
  filterBrowserRows,
  formatCapabilityValue,
  formatModelBadgeSuffix,
  formatPricingLabel,
  readFavorites,
  readRecentModels,
  recordRecentModelPreference,
  toggleFavoritePreference,
  type ModelBrowserModelRow,
  type ModelBrowserRow,
} from './modelBrowserState.js';

interface ModelDialogProps {
  onClose: () => void;
}

type DialogView = 'browse' | 'custom' | 'api_key' | 'thinking' | 'context';

function isSelectableRow(row: ModelBrowserRow | undefined): boolean {
  return row !== undefined && row.kind !== 'header';
}

function findInitialSelectableIndex(
  rows: readonly ModelBrowserRow[],
  activeProviderId: string,
  preferredModel: string,
): number {
  const activeIdx = rows.findIndex(
    (row) =>
      (row.kind === 'model' && row.isActive) ||
      (row.kind === 'action' &&
        row.action === 'auto' &&
        activeProviderId === NVIDIA_NIM_PROVIDER_ID &&
        preferredModel === M31A_MODEL_ALIAS_AUTO),
  );
  if (activeIdx !== -1 && isSelectableRow(rows[activeIdx])) {
    return activeIdx;
  }
  const firstSelectable = rows.findIndex((row) => isSelectableRow(row));
  return firstSelectable !== -1 ? firstSelectable : 0;
}

function findAdjacentSelectableIndex(
  rows: readonly ModelBrowserRow[],
  fromIndex: number,
  step: -1 | 1,
): number {
  const len = rows.length;
  if (len === 0) return 0;
  let idx = fromIndex;
  for (let i = 0; i < len; i++) {
    idx = (idx + step + len) % len;
    if (isSelectableRow(rows[idx])) {
      return idx;
    }
  }
  return fromIndex;
}

export function ModelDialog({ onClose }: ModelDialogProps): React.JSX.Element {
  const config = useContext(ConfigContext);
  const settings = useSettings();
  const { mainAreaWidth, terminalWidth, terminalHeight } = useUIState();

  const [view, setView] = useState<DialogView>('browse');
  const [persistMode, setPersistMode] = useState(false);
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [snapshots, setSnapshots] = useState<ProviderCatalogueSnapshot[]>([]);
  const [isLoadingCatalogue, setIsLoadingCatalogue] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [targetProviderId, setTargetProviderId] = useState<string>(
    config?.getActiveProvider?.() ?? NVIDIA_NIM_PROVIDER_ID,
  );
  const [favoritesVersion, setFavoritesVersion] = useState(0);
  const [recentVersion, setRecentVersion] = useState(0);

  const activeProviderId =
    config?.getActiveProvider?.() ??
    normalizeProviderId(config?.getProvider?.() ?? NVIDIA_NIM_PROVIDER_ID);
  const preferredModel = config?.getModel() || M31A_MODEL_ALIAS_AUTO;

  const activeSelection: ModelSelection = useMemo(
    () => ({
      providerId: activeProviderId,
      modelId: preferredModel,
    }),
    [activeProviderId, preferredModel],
  );

  const resolvedConcreteModel = useMemo(() => {
    if (activeProviderId !== NVIDIA_NIM_PROVIDER_ID) {
      return preferredModel;
    }
    if (config?.getExperimentalDynamicModelConfiguration?.() === true) {
      return (
        config.getModelConfigService?.()?.resolveModelId(preferredModel, {}) ??
        config.modelConfigService?.resolveModelId(preferredModel, {}) ??
        DEFAULT_M31A_MODEL
      );
    }
    return resolveModel(preferredModel, config ?? undefined);
  }, [activeProviderId, preferredModel, config]);

  const activeThinkingEffort: NimThinkingEffort =
    config?.getThinkingEffort?.() ?? 'default';
  const contextOverride = config?.getContextWindowOverride?.();
  const effectiveContextTokens = tokenLimit(
    resolvedConcreteModel,
    contextOverride,
    activeProviderId,
  );
  const dialogContentWidth = Math.max(20, (mainAreaWidth || terminalWidth) - 8);
  const iconMode = useIconMode();
  const agentGlyph = getIconGlyph('agent', iconMode);

  const searchBuffer = useTextBuffer({
    initialText: '',
    viewport: {
      width: Math.max(16, dialogContentWidth - 12),
      height: 1,
    },
    singleLine: true,
    onChange: (text: string) => {
      setSearchQuery(text);
    },
  });

  const customBuffer = useTextBuffer({
    initialText:
      preferredModel !== M31A_MODEL_ALIAS_AUTO &&
      targetProviderId === activeProviderId
        ? preferredModel
        : '',
    viewport: {
      width: dialogContentWidth,
      height: 1,
    },
    singleLine: true,
  });

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadCatalogue = useCallback(
    async (forceRefresh: boolean = false) => {
      const catalogueService = config?.getModelCatalogueService?.();
      if (!catalogueService) {
        return;
      }
      setIsLoadingCatalogue(true);
      let cachedSnapshots: ProviderCatalogueSnapshot[] | null = null;
      try {
        if (!forceRefresh) {
          cachedSnapshots = await catalogueService.getAllProviderModels({
            cacheOnly: true,
          });
          if (!isMountedRef.current) return;
          setSnapshots(cachedSnapshots);
        }
        // Avoid unsolicited live network requests in unit tests unless explicitly refreshed.
        if (process.env['VITEST'] && !forceRefresh) {
          return;
        }
        const live = await catalogueService.getAllProviderModels({
          forceRefresh,
        });
        if (!isMountedRef.current) return;
        const isUnchanged =
          cachedSnapshots !== null &&
          cachedSnapshots.length === live.length &&
          cachedSnapshots.every(
            (snap, idx) =>
              snap.providerId === live[idx]?.providerId &&
              snap.status === live[idx]?.status &&
              snap.isStale === live[idx]?.isStale &&
              snap.fromCache === live[idx]?.fromCache &&
              snap.fetchedAt === live[idx]?.fetchedAt &&
              snap.models.length === live[idx]?.models.length &&
              snap.error?.code === live[idx]?.error?.code &&
              snap.error?.message === live[idx]?.error?.message,
          );
        if (!isUnchanged) {
          setSnapshots(live);
        }
      } catch (err) {
        if (!isMountedRef.current) return;
        setStatusError(err instanceof Error ? err.message : String(err));
      } finally {
        if (isMountedRef.current) {
          setIsLoadingCatalogue(false);
        }
      }
    },
    [config],
  );

  useEffect(() => {
    void loadCatalogue(false);
  }, [loadCatalogue]);

  const favorites = useMemo(
    () => readFavorites(settings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings, favoritesVersion],
  );

  const recent = useMemo(
    () => readRecentModels(settings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings, recentVersion],
  );

  const contextLabel = `${formatTokenCountShort(effectiveContextTokens)} (${
    contextOverride ? 'custom' : 'auto'
  })`;

  const browserIndex = useMemo(
    () =>
      buildBrowserModelIndex({
        snapshots,
        favorites,
        recent,
        activeSelection,
        customProviders: config?.getProviders?.(),
        thinkingEffortLabel: activeThinkingEffort,
        contextWindowLabel: contextLabel,
      }),
    [
      snapshots,
      favorites,
      recent,
      activeSelection,
      config,
      activeThinkingEffort,
      contextLabel,
    ],
  );

  const providerTabs = useMemo(() => {
    const ids: string[] = [
      'all',
      MODEL_BROWSER_FREE_TAB,
      ...BUILT_IN_PROVIDER_IDS,
    ];
    for (const snap of snapshots) {
      const normalized = normalizeProviderId(snap.providerId);
      if (!ids.includes(normalized)) {
        ids.push(normalized);
      }
    }
    return ids;
  }, [snapshots]);

  const visibleRows = useMemo(
    () => filterBrowserRows(browserIndex, searchQuery, providerFilter),
    [browserIndex, searchQuery, providerFilter],
  );

  const maxVisibleRows = Math.max(6, Math.min(13, (terminalHeight || 28) - 14));

  useEffect(() => {
    if (searchQuery.trim()) {
      const firstSelectable = visibleRows.findIndex((row) =>
        isSelectableRow(row),
      );
      setSelectedIndex(firstSelectable !== -1 ? firstSelectable : 0);
      return;
    }
    setSelectedIndex(
      findInitialSelectableIndex(visibleRows, activeProviderId, preferredModel),
    );
  }, [visibleRows, searchQuery, activeProviderId, preferredModel]);

  const clampedSelectedIndex = useMemo(() => {
    if (visibleRows.length === 0) return 0;
    const bounded = Math.max(
      0,
      Math.min(selectedIndex, visibleRows.length - 1),
    );
    if (isSelectableRow(visibleRows[bounded])) {
      return bounded;
    }
    const next = findAdjacentSelectableIndex(visibleRows, bounded, 1);
    return isSelectableRow(visibleRows[next]) ? next : 0;
  }, [visibleRows, selectedIndex]);

  const highlightedRow = visibleRows[clampedSelectedIndex] ?? null;

  const activeHighlightedModelRow: ModelBrowserModelRow | null = useMemo(() => {
    if (highlightedRow?.kind === 'model') {
      return highlightedRow;
    }
    const active = visibleRows.find(
      (row): row is ModelBrowserModelRow =>
        row.kind === 'model' && row.isActive,
    );
    return active ?? null;
  }, [highlightedRow, visibleRows]);

  const applyModelSelection = useCallback(
    async (
      selection: ModelSelection,
      discoveredModel?: DiscoveredModel,
    ): Promise<void> => {
      const trimmedModel = selection.modelId.trim();
      const normalizedProvider = normalizeProviderId(selection.providerId);
      if (!trimmedModel || !normalizedProvider) {
        return;
      }

      setStatusError(null);
      if (config) {
        try {
          if (typeof config.selectModel === 'function') {
            await config.selectModel(
              { providerId: normalizedProvider, modelId: trimmedModel },
              {
                isTemporary: !persistMode,
                contextLength: discoveredModel?.contextLength,
                maxOutputTokens: discoveredModel?.maxOutputTokens,
                modelCapabilities: discoveredModel
                  ? {
                      reasoning: discoveredModel.capabilities.reasoning,
                      toolCalling: discoveredModel.capabilities.toolCalling,
                      vision: discoveredModel.capabilities.vision,
                      supportedParameters: discoveredModel.supportedParameters,
                    }
                  : undefined,
              },
            );
          } else {
            config.setModel(trimmedModel, !persistMode);
          }
          recordRecentModelPreference(settings, {
            providerId: normalizedProvider,
            modelId: trimmedModel,
          });
          setRecentVersion((v) => v + 1);
          const event = new ModelSlashCommandEvent(trimmedModel);
          logModelSlashCommand(config, event);
          onClose();
        } catch (err) {
          setStatusError(err instanceof Error ? err.message : String(err));
        }
      } else {
        onClose();
      }
    },
    [config, persistMode, settings, onClose],
  );

  const applyThinkingSelection = useCallback(
    (effortValue: string) => {
      const effort = NIM_THINKING_EFFORT_OPTIONS.find(
        (opt) => opt === effortValue,
      );
      if (!effort) return;
      config?.setThinkingEffort?.(effort, !persistMode);
      if (persistMode && settings?.setValue) {
        settings.setValue(SettingScope.User, 'model.thinkingEffort', effort);
      }
      onClose();
    },
    [config, persistMode, settings, onClose],
  );

  const applyContextSelection = useCallback(
    (value: string) => {
      const parsed = value === 'auto' ? undefined : Number.parseInt(value, 10);
      const tokens =
        parsed !== undefined && Number.isFinite(parsed) && parsed > 0
          ? parsed
          : undefined;
      config?.setContextWindowOverride?.(tokens, !persistMode);
      if (persistMode && settings?.setValue) {
        settings.setValue(SettingScope.User, 'model.contextWindow', tokens);
      }
      onClose();
    },
    [config, persistMode, settings, onClose],
  );

  const handleBrowserRowSelect = useCallback(
    (row: ModelBrowserRow) => {
      if (row.kind === 'header') {
        return;
      }
      if (row.kind === 'model') {
        void applyModelSelection(row.selection, row.model);
        return;
      }
      switch (row.action) {
        case 'auto':
          void applyModelSelection({
            providerId: NVIDIA_NIM_PROVIDER_ID,
            modelId: M31A_MODEL_ALIAS_AUTO,
          });
          break;
        case 'custom_model': {
          const prov = row.providerId ?? activeProviderId;
          setTargetProviderId(prov);
          customBuffer.setText('');
          setStatusError(null);
          setView('custom');
          break;
        }
        case 'configure_key': {
          const prov = row.providerId ?? activeProviderId;
          setTargetProviderId(prov);
          setStatusError(null);
          setView('api_key');
          break;
        }
        case 'thinking_effort':
          setStatusError(null);
          setView('thinking');
          break;
        case 'context_window':
          setStatusError(null);
          setView('context');
          break;
        case 'refresh':
          setStatusError(null);
          void loadCatalogue(true);
          break;
        default:
          break;
      }
    },
    [applyModelSelection, activeProviderId, customBuffer, loadCatalogue],
  );

  useKeypress(
    (key) => {
      if (key.name === 'escape') {
        if (view !== 'browse') {
          setView('browse');
          return true;
        }
        if (searchQuery.length > 0) {
          setSearchQuery('');
          searchBuffer.setText('');
          return true;
        }
        onClose();
        return true;
      }

      if (view === 'browse') {
        if (key.name === 'tab') {
          setPersistMode((prev) => !prev);
          return true;
        }
        if (searchQuery.length === 0 && key.name === 'left') {
          setProviderFilter((prev) => {
            const idx = providerTabs.indexOf(prev);
            const nextIdx =
              idx === -1
                ? 0
                : (idx - 1 + providerTabs.length) % providerTabs.length;
            return providerTabs[nextIdx] ?? 'all';
          });
          return true;
        }
        if (searchQuery.length === 0 && key.name === 'right') {
          setProviderFilter((prev) => {
            const idx = providerTabs.indexOf(prev);
            const nextIdx = idx === -1 ? 0 : (idx + 1) % providerTabs.length;
            return providerTabs[nextIdx] ?? 'all';
          });
          return true;
        }
        if (key.name === 'up' || (key.ctrl && key.name === 'p')) {
          setSelectedIndex((prev) =>
            findAdjacentSelectableIndex(visibleRows, prev, -1),
          );
          return true;
        }
        if (key.name === 'down' || (key.ctrl && key.name === 'n')) {
          setSelectedIndex((prev) =>
            findAdjacentSelectableIndex(visibleRows, prev, 1),
          );
          return true;
        }
        if (key.name === 'pageup') {
          setSelectedIndex((prev) => {
            let idx = prev;
            for (let i = 0; i < maxVisibleRows; i++) {
              idx = findAdjacentSelectableIndex(visibleRows, idx, -1);
            }
            return idx;
          });
          return true;
        }
        if (key.name === 'pagedown') {
          setSelectedIndex((prev) => {
            let idx = prev;
            for (let i = 0; i < maxVisibleRows; i++) {
              idx = findAdjacentSelectableIndex(visibleRows, idx, 1);
            }
            return idx;
          });
          return true;
        }
        if (key.sequence === '*' || (key.ctrl && key.name === 'f')) {
          const target = highlightedRow ?? activeHighlightedModelRow;
          if (target?.kind === 'model') {
            toggleFavoritePreference(settings, target.selection);
            setFavoritesVersion((v) => v + 1);
          }
          return true;
        }
        if (key.ctrl && key.name === 'r') {
          void loadCatalogue(true);
          return true;
        }
        if (key.name === 'return' || key.name === 'enter') {
          if (highlightedRow && isSelectableRow(highlightedRow)) {
            handleBrowserRowSelect(highlightedRow);
          }
          return true;
        }
      }
      return false;
    },
    { isActive: view !== 'api_key', priority: KeypressPriority.Critical },
  );

  const thinkingOptions = useMemo(() => {
    const catalog =
      activeProviderId === NVIDIA_NIM_PROVIDER_ID
        ? getNimCatalogEntry(resolvedConcreteModel)
        : undefined;
    const allowedEfforts = catalog?.effortValues
      ? new Set(['default', ...catalog.effortValues, activeThinkingEffort])
      : undefined;
    const efforts = allowedEfforts
      ? NIM_THINKING_EFFORT_OPTIONS.filter((e) => allowedEfforts.has(e))
      : NIM_THINKING_EFFORT_OPTIONS;
    return efforts.map((effort) => {
      let description = '';
      if (effort === 'default') {
        description = catalog
          ? `Use default (${catalog.thinkingMode} mode for ${catalog.name})`
          : 'Use model configuration default thinking behavior';
      } else if (effort === 'off') {
        description =
          activeProviderId === NVIDIA_NIM_PROVIDER_ID
            ? 'Disable reasoning/thinking via chat_template_kwargs'
            : 'Use default behavior without extra reasoning effort';
      } else {
        description = `Request ${effort} reasoning effort`;
      }
      return {
        value: effort,
        title: effort === activeThinkingEffort ? `${effort} (active)` : effort,
        description,
        key: effort,
      };
    });
  }, [activeProviderId, resolvedConcreteModel, activeThinkingEffort]);

  const contextOptions = useMemo(() => {
    const catalogLimit = tokenLimit(
      resolvedConcreteModel,
      undefined,
      activeProviderId,
    );
    const items = NIM_CONTEXT_WINDOW_PRESETS.map((preset) => {
      const value =
        preset.tokens === undefined ? 'auto' : String(preset.tokens);
      const isSelected =
        preset.tokens === undefined
          ? contextOverride === undefined
          : contextOverride === preset.tokens;
      return {
        value,
        title: isSelected ? `${preset.label} (active)` : preset.label,
        description:
          preset.tokens === undefined
            ? `Model catalog default: ${formatTokenCountShort(catalogLimit)} (${catalogLimit.toLocaleString()} tokens)`
            : undefined,
        key: value,
      };
    });
    if (
      contextOverride !== undefined &&
      !NIM_CONTEXT_WINDOW_PRESETS.some((p) => p.tokens === contextOverride)
    ) {
      items.push({
        value: String(contextOverride),
        title: `${formatTokenCountShort(contextOverride)} (${contextOverride.toLocaleString()} tokens) (active)`,
        description: 'Custom context window override',
        key: String(contextOverride),
      });
    }
    return items;
  }, [resolvedConcreteModel, activeProviderId, contextOverride]);

  const activeProviderDisplay =
    getProviderMetadata(activeProviderId)?.displayName ?? activeProviderId;
  const targetProviderDisplay =
    getProviderMetadata(targetProviderId)?.displayName ?? targetProviderId;

  const heading =
    view === 'thinking'
      ? `${agentGlyph} Select Thinking Effort`
      : view === 'context'
        ? `${agentGlyph} Select Context Window`
        : view === 'custom'
          ? `${agentGlyph} Custom ${targetProviderDisplay} Model ID`
          : view === 'api_key'
            ? `${agentGlyph} Configure ${targetProviderDisplay} API Key`
            : `${agentGlyph} Select Model`;

  const handleApiKeyConfigured = useCallback(
    async (apiKey: string) => {
      if (!apiKey.trim()) {
        setStatusError('API key cannot be empty.');
        return;
      }
      try {
        await saveProviderApiKey(targetProviderId, apiKey);
        const catalogueService = config?.getModelCatalogueService?.();
        if (catalogueService) {
          await catalogueService.invalidateCache(targetProviderId);
          setView('browse');
          await loadCatalogue(true);
        } else {
          setView('browse');
        }
        setStatusError(null);
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : String(err));
      }
    },
    [targetProviderId, config, loadCatalogue],
  );

  const windowStart = useMemo(() => {
    if (visibleRows.length <= maxVisibleRows) {
      return 0;
    }
    const half = Math.floor(maxVisibleRows / 2);
    let start = Math.max(0, clampedSelectedIndex - half);
    if (start + maxVisibleRows > visibleRows.length) {
      start = Math.max(0, visibleRows.length - maxVisibleRows);
    }
    return start;
  }, [visibleRows.length, maxVisibleRows, clampedSelectedIndex]);

  const slicedRows = useMemo(
    () => visibleRows.slice(windowStart, windowStart + maxVisibleRows),
    [visibleRows, windowStart, maxVisibleRows],
  );

  if (view === 'api_key') {
    return (
      <ApiAuthDialog
        providerId={targetProviderId}
        onSubmit={(key) => {
          void handleApiKeyConfigured(key);
        }}
        onCancel={() => setView('browse')}
        error={statusError}
      />
    );
  }

  const renderBrowserRow = (
    row: ModelBrowserRow,
    isSelected: boolean,
  ): React.JSX.Element => {
    const titleColor = isSelected ? theme.ui.focus : theme.text.primary;
    const indicator = isSelected
      ? `${getIconGlyph('forward', iconMode)} `
      : '  ';

    if (row.kind === 'header') {
      const toneColor =
        row.statusTone === 'success'
          ? theme.status.success
          : row.statusTone === 'warning'
            ? theme.status.warning
            : row.statusTone === 'error'
              ? theme.status.error
              : theme.text.secondary;
      return (
        <Box
          justifyContent="space-between"
          width="100%"
          height={1}
          overflow="hidden"
        >
          <Box flexShrink={1}>
            <Text bold color={theme.text.accent} wrap="truncate-end">
              {row.title}
              {row.detail ? ` · ${row.detail}` : ''}
            </Text>
          </Box>
          {row.statusBadge && (
            <Box marginLeft={1} flexShrink={0}>
              <Text color={toneColor}>{row.statusBadge}</Text>
            </Box>
          )}
        </Box>
      );
    }

    if (row.kind === 'action') {
      return (
        <Box
          justifyContent="space-between"
          width="100%"
          height={1}
          overflow="hidden"
        >
          <Box flexShrink={1}>
            <Text color={titleColor} bold={isSelected} wrap="truncate-end">
              {indicator}
              {row.title}
            </Text>
          </Box>
          <Box marginLeft={1} flexShrink={0}>
            <Text color={theme.text.secondary} wrap="truncate-end">
              {row.description}
            </Text>
          </Box>
        </Box>
      );
    }

    const starPrefix = row.isFavorite
      ? `${getIconGlyph('favorite', iconMode)} `
      : '';
    const activeSuffix = row.isActive
      ? ` ${getIconGlyph('active', iconMode)} active`
      : '';
    const displayName =
      row.model.name && row.model.name !== row.model.id
        ? `${row.model.name} (${row.model.id})`
        : row.model.id;
    const badgeSuffix = formatModelBadgeSuffix(row.model);
    const providerTag =
      row.section !== 'provider' ? ` · ${row.providerDisplayName}` : '';
    const staleTag = row.isStale ? ' · stale' : '';

    return (
      <Box
        justifyContent="space-between"
        width="100%"
        height={1}
        overflow="hidden"
      >
        <Box flexShrink={1}>
          <Text color={titleColor} bold={isSelected}>
            {indicator}
          </Text>
          {row.isFavorite && (
            <Text color={theme.status.warning}>{starPrefix}</Text>
          )}
          <Text
            bold={isSelected || row.isActive}
            color={row.isUnavailable ? theme.status.warning : titleColor}
            wrap="truncate-end"
          >
            {displayName}
            {activeSuffix}
          </Text>
        </Box>
        <Box marginLeft={1} flexShrink={0}>
          <Text
            color={
              row.model.pricing?.isFree
                ? theme.status.success
                : theme.text.secondary
            }
            wrap="truncate-end"
          >
            {badgeSuffix}
            {providerTag}
            {staleTag}
          </Text>
        </Box>
      </Box>
    );
  };

  const hasAbove = windowStart > 0;
  const hasBelow = windowStart + slicedRows.length < visibleRows.length;
  const dialogWidth = Math.max(52, Math.min(dialogContentWidth + 6, 96));

  const inspectedModel = activeHighlightedModelRow?.model;

  return (
    <Box
      borderStyle="round"
      borderColor={theme.ui.focus}
      flexDirection="column"
      paddingX={1}
      width={dialogWidth}
    >
      <Box justifyContent="space-between" width="100%">
        <Text bold color={theme.text.accent}>
          {heading}
        </Text>
        <Text color={theme.status.success}>
          {activeProviderDisplay}
          {isLoadingCatalogue ? ' · refreshing…' : ''}
        </Text>
      </Box>

      <Text color={theme.text.secondary} wrap="truncate-end">
        Active: {activeProviderDisplay} / {getDisplayString(preferredModel)} ·{' '}
        {formatTokenCountShort(effectiveContextTokens)} ctx · thinking:{' '}
        {activeThinkingEffort}
      </Text>

      {statusError && (
        <Box marginTop={1}>
          <Text color={theme.status.error}>{statusError}</Text>
        </Box>
      )}

      {view === 'browse' && (
        <>
          <Box
            marginTop={1}
            borderStyle="round"
            borderColor={theme.ui.focus}
            paddingX={1}
            flexDirection="row"
          >
            <Text color={theme.text.accent}>{'> '}</Text>
            <Box flexGrow={1}>
              <TextInput
                buffer={searchBuffer}
                focus={view === 'browse'}
                placeholder="Type to search models, providers, or IDs..."
              />
            </Box>
          </Box>

          <Box marginTop={1} flexDirection="row" gap={1} flexWrap="wrap">
            {providerTabs.map((tabId) => {
              const isTabActive = providerFilter === tabId;
              const label =
                tabId === 'all'
                  ? 'All'
                  : tabId === MODEL_BROWSER_FREE_TAB
                    ? 'Free'
                    : (getProviderMetadata(tabId)?.displayName ?? tabId);
              return (
                <Text
                  key={tabId}
                  bold={isTabActive}
                  color={isTabActive ? theme.ui.focus : theme.text.secondary}
                >
                  {isTabActive ? `[${label}]` : ` ${label} `}
                </Text>
              );
            })}
            <Text color={theme.text.secondary}>
              (<Icon name="back" color={theme.text.secondary} />/
              <Icon name="delegation" color={theme.text.secondary} /> switch)
            </Text>
          </Box>

          <Box marginTop={1} flexDirection="column">
            {hasAbove && (
              <Text color={theme.text.secondary}>
                <Icon name="up" color={theme.text.secondary} trailingSpace />
                {windowStart} more above
              </Text>
            )}
            {visibleRows.length === 0 ? (
              <Text color={theme.text.secondary}>
                {searchQuery.trim()
                  ? `No models matching "${searchQuery}". Press Esc to clear search.`
                  : providerFilter === MODEL_BROWSER_FREE_TAB
                    ? 'No free models found in loaded catalogues. Press Ctrl+R to refresh.'
                    : 'No models available.'}
              </Text>
            ) : (
              slicedRows.map((row, offset) => (
                <Box
                  key={row.key}
                  height={1}
                  overflow="hidden"
                  backgroundColor={
                    windowStart + offset === clampedSelectedIndex
                      ? theme.background.focus
                      : undefined
                  }
                >
                  {renderBrowserRow(
                    row,
                    windowStart + offset === clampedSelectedIndex,
                  )}
                </Box>
              ))
            )}
            {hasBelow && (
              <Text color={theme.text.secondary}>
                <Icon name="down" color={theme.text.secondary} trailingSpace />
                {visibleRows.length - (windowStart + slicedRows.length)} more
                below
              </Text>
            )}
          </Box>

          {inspectedModel && (
            <Box
              marginTop={1}
              borderStyle="single"
              borderColor={theme.border.default}
              paddingX={1}
              flexDirection="column"
            >
              <Text color={theme.text.primary} wrap="truncate-end">
                {getProviderMetadata(inspectedModel.providerId)?.displayName ??
                  inspectedModel.providerId}{' '}
                · {inspectedModel.id}
                {inspectedModel.contextLength !== undefined
                  ? ` · ctx ${formatTokenCountShort(inspectedModel.contextLength)}`
                  : ' · ctx unknown'}
                {inspectedModel.maxOutputTokens !== undefined
                  ? ` · out ${formatTokenCountShort(inspectedModel.maxOutputTokens)}`
                  : ''}
              </Text>
              <Text color={theme.text.secondary} wrap="truncate-end">
                tools:{' '}
                {formatCapabilityValue(inspectedModel.capabilities.toolCalling)}{' '}
                · reasoning:{' '}
                {formatCapabilityValue(inspectedModel.capabilities.reasoning)} ·
                vision:{' '}
                {formatCapabilityValue(inspectedModel.capabilities.vision)} ·{' '}
                {formatPricingLabel(inspectedModel)}
                {inspectedModel.inputModalities?.length
                  ? ` · in: ${inspectedModel.inputModalities.join(',')}`
                  : ''}
              </Text>
            </Box>
          )}
        </>
      )}

      {view === 'custom' && (
        <Box flexDirection="column" marginTop={1}>
          <Text color={theme.text.primary}>
            Enter {targetProviderDisplay} model identifier:
          </Text>
          <Box
            marginTop={1}
            borderStyle="round"
            borderColor={theme.ui.focus}
            paddingX={1}
          >
            <TextInput
              buffer={customBuffer}
              onSubmit={(value) => {
                void applyModelSelection({
                  providerId: targetProviderId,
                  modelId: value,
                });
              }}
              onCancel={() => setView('browse')}
              placeholder={
                targetProviderId === NVIDIA_NIM_PROVIDER_ID
                  ? DEFAULT_M31A_MODEL
                  : targetProviderId === 'groq'
                    ? 'llama-3.3-70b-versatile'
                    : targetProviderId === 'tokenrouter'
                      ? 'z-ai/glm-5.2'
                      : targetProviderId === ORCAROUTER_PROVIDER_ID
                        ? ORCAROUTER_DEFAULT_MODEL
                        : 'provider/model-name'
              }
            />
          </Box>
        </Box>
      )}

      {view === 'thinking' && (
        <Box marginTop={1}>
          <DescriptiveRadioButtonSelect
            items={thinkingOptions}
            onSelect={applyThinkingSelection}
            initialIndex={Math.max(
              0,
              thinkingOptions.findIndex(
                (opt) => opt.value === activeThinkingEffort,
              ),
            )}
            showNumbers={true}
          />
        </Box>
      )}

      {view === 'context' && (
        <Box marginTop={1}>
          <DescriptiveRadioButtonSelect
            items={contextOptions}
            onSelect={applyContextSelection}
            initialIndex={Math.max(
              0,
              contextOptions.findIndex(
                (opt) =>
                  opt.value ===
                  (contextOverride === undefined
                    ? 'auto'
                    : String(contextOverride)),
              ),
            )}
            showNumbers={true}
          />
        </Box>
      )}

      <Box marginTop={1} flexDirection="column">
        <Box>
          <Text bold color={theme.text.primary}>
            Remember model for future sessions:{' '}
          </Text>
          <Text color={theme.status.success}>
            {persistMode ? 'true' : 'false'}
          </Text>
          <Text color={theme.text.secondary}> (Press Tab to toggle)</Text>
        </Box>
        <Text color={theme.text.secondary}>
          {view === 'browse'
            ? 'Enter: Select · ↑↓: Navigate · Ctrl+F / *: Favorite · Ctrl+R: Refresh · Tab: Persist · Esc: Close'
            : '(Press Enter to apply, Esc to go back)'}
        </Text>
      </Box>
    </Box>
  );
}
