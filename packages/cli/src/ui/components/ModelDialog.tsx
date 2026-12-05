import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Box, Text } from 'ink';
import {
  DEFAULT_M31A_MODEL,
  M31A_MODEL_ALIAS_AUTO,
  NIM_CONTEXT_WINDOW_PRESETS,
  NIM_THINKING_EFFORT_OPTIONS,
  NVIDIA_NIM_PROVIDER_ID,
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
import { useSettings } from '../contexts/SettingsContext.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { useKeypress } from '../hooks/useKeypress.js';
import type { SelectionListItem } from '../hooks/useSelectionList.js';
import { theme } from '../semantic-colors.js';
import { BaseSelectionList } from './shared/BaseSelectionList.js';
import { DescriptiveRadioButtonSelect } from './shared/DescriptiveRadioButtonSelect.js';
import { TextInput } from './shared/TextInput.js';
import { useTextBuffer } from './shared/text-buffer.js';
import {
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

interface BrowserSelectionItem extends SelectionListItem<ModelBrowserRow> {
  row: ModelBrowserRow;
}

const MAX_BROWSER_ROWS_VISIBLE = 12;

export function ModelDialog({ onClose }: ModelDialogProps): React.JSX.Element {
  const config = useContext(ConfigContext);
  const settings = useSettings();
  const { mainAreaWidth, terminalWidth } = useUIState();

  const [view, setView] = useState<DialogView>('browse');
  const [persistMode, setPersistMode] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [snapshots, setSnapshots] = useState<ProviderCatalogueSnapshot[]>([]);
  const [isLoadingCatalogue, setIsLoadingCatalogue] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [highlightedRow, setHighlightedRow] = useState<ModelBrowserRow | null>(
    null,
  );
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

  const loadCatalogue = useCallback(
    async (forceRefresh: boolean = false) => {
      const catalogueService = config?.getModelCatalogueService?.();
      if (!catalogueService) {
        return;
      }
      setIsLoadingCatalogue(true);
      try {
        if (!forceRefresh) {
          const cached = await catalogueService.getAllProviderModels({
            cacheOnly: true,
          });
          setSnapshots(cached);
        }
        // Avoid unsolicited live network requests in unit tests unless explicitly refreshed.
        if (process.env['VITEST'] && !forceRefresh) {
          return;
        }
        const live = await catalogueService.getAllProviderModels({
          forceRefresh,
        });
        setSnapshots(live);
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsLoadingCatalogue(false);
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

  const visibleRows = useMemo(
    () => filterBrowserRows(browserIndex, searchQuery),
    [browserIndex, searchQuery],
  );

  const browserItems: BrowserSelectionItem[] = useMemo(
    () =>
      visibleRows.map((row) => ({
        key: row.key,
        value: row,
        row,
        disabled: row.kind === 'header',
        hideNumber: true,
      })),
    [visibleRows],
  );

  const initialBrowseIndex = useMemo(() => {
    const activeIdx = browserItems.findIndex(
      (item) =>
        (item.row.kind === 'model' && item.row.isActive) ||
        (item.row.kind === 'action' &&
          item.row.action === 'auto' &&
          activeProviderId === NVIDIA_NIM_PROVIDER_ID &&
          preferredModel === M31A_MODEL_ALIAS_AUTO),
    );
    if (activeIdx !== -1) {
      return activeIdx;
    }
    const firstSelectable = browserItems.findIndex((item) => !item.disabled);
    return firstSelectable !== -1 ? firstSelectable : 0;
  }, [browserItems, activeProviderId, preferredModel]);

  const activeHighlightedModelRow: ModelBrowserModelRow | null = useMemo(() => {
    if (highlightedRow?.kind === 'model') {
      return highlightedRow;
    }
    const active = browserItems.find(
      (item): item is BrowserSelectionItem & { row: ModelBrowserModelRow } =>
        item.row.kind === 'model' && item.row.isActive,
    );
    return active?.row ?? null;
  }, [highlightedRow, browserItems]);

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
        if (isSearching || searchQuery.length > 0) {
          setIsSearching(false);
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

        if (!isSearching) {
          if (key.sequence === '/') {
            setIsSearching(true);
            return true;
          }
          if (key.sequence === '*') {
            const target = highlightedRow ?? activeHighlightedModelRow;
            if (target?.kind === 'model') {
              toggleFavoritePreference(settings, target.selection);
              setFavoritesVersion((v) => v + 1);
            }
            return true;
          }
          if (key.sequence === 'r' || (key.ctrl && key.name === 'r')) {
            void loadCatalogue(true);
            return true;
          }
        }
      }
      return false;
    },
    { isActive: view !== 'api_key' },
  );

  const thinkingOptions = useMemo(() => {
    const catalog =
      activeProviderId === NVIDIA_NIM_PROVIDER_ID
        ? getNimCatalogEntry(resolvedConcreteModel)
        : undefined;
    return NIM_THINKING_EFFORT_OPTIONS.map((effort) => {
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
      ? '◈ Select Thinking Effort'
      : view === 'context'
        ? '◈ Select Context Window'
        : view === 'custom'
          ? `◈ Custom ${targetProviderDisplay} Model ID`
          : view === 'api_key'
            ? `◈ Configure ${targetProviderDisplay} API Key`
            : '◈ Select Model';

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
    item: BrowserSelectionItem,
    { isSelected, titleColor }: { isSelected: boolean; titleColor: string },
  ) => {
    const row = item.row;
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
        <Box justifyContent="space-between" width="100%">
          <Box>
            <Text bold color={theme.text.accent}>
              {row.title}
            </Text>
            {row.detail && (
              <Text color={theme.text.secondary}> · {row.detail}</Text>
            )}
          </Box>
          {row.statusBadge && <Text color={toneColor}>{row.statusBadge}</Text>}
        </Box>
      );
    }

    if (row.kind === 'action') {
      return (
        <Box flexDirection="column">
          <Text color={titleColor}>{row.title}</Text>
          <Text color={theme.text.secondary}>{row.description}</Text>
        </Box>
      );
    }

    const starPrefix = row.isFavorite ? '★ ' : '  ';
    const activeSuffix = row.isActive ? ' (active)' : '';
    const displayName =
      row.model.name && row.model.name !== row.model.id
        ? `${row.model.name} (${row.model.id})`
        : row.model.id;
    const badgeSuffix = formatModelBadgeSuffix(row.model);
    const providerTag =
      row.section !== 'provider' ? ` · ${row.providerDisplayName}` : '';
    const staleTag = row.isStale ? ' · stale' : '';

    return (
      <Box justifyContent="space-between" width="100%">
        <Box flexShrink={1}>
          <Text color={row.isFavorite ? theme.status.warning : titleColor}>
            {starPrefix}
          </Text>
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
          <Text color={theme.text.secondary}>
            {badgeSuffix}
            {providerTag}
            {staleTag}
          </Text>
        </Box>
      </Box>
    );
  };

  const inspectedModel = activeHighlightedModelRow?.model;

  return (
    <Box
      borderStyle="bold"
      borderColor={theme.text.accent}
      flexDirection="column"
      padding={1}
      width="100%"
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
            borderColor={isSearching ? theme.ui.focus : theme.border.default}
            paddingX={1}
          >
            <Text color={theme.text.secondary}>Search: </Text>
            {isSearching ? (
              <TextInput
                buffer={searchBuffer}
                onSubmit={() => {
                  setIsSearching(false);
                  const selected =
                    highlightedRow ??
                    browserItems.find((item) => !item.disabled)?.row ??
                    null;
                  if (selected) {
                    handleBrowserRowSelect(selected);
                  }
                }}
                onCancel={() => {
                  setIsSearching(false);
                  setSearchQuery('');
                  searchBuffer.setText('');
                }}
                placeholder="Filter models, providers, or IDs..."
              />
            ) : (
              <Text color={theme.text.secondary}>
                {searchQuery
                  ? `${searchQuery} (/ to edit, Esc to clear)`
                  : 'Press / to search models, providers, or IDs...'}
              </Text>
            )}
          </Box>

          <Box marginTop={1} flexDirection="column">
            {browserItems.length === 0 ? (
              <Text color={theme.text.secondary}>
                No models matching &quot;{searchQuery}&quot;. Press Esc to clear
                search.
              </Text>
            ) : (
              <BaseSelectionList<ModelBrowserRow, BrowserSelectionItem>
                items={browserItems}
                initialIndex={initialBrowseIndex}
                onSelect={handleBrowserRowSelect}
                onHighlight={(row) => setHighlightedRow(row)}
                isFocused={true}
                showNumbers={false}
                showScrollArrows={true}
                maxItemsToShow={MAX_BROWSER_ROWS_VISIBLE}
                renderItem={renderBrowserRow}
              />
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
            ? 'Enter: Select · /: Search · *: Favorite · r: Refresh · Tab: Persist · Esc: Close'
            : '(Press Enter to apply, Esc to go back)'}
        </Text>
      </Box>
    </Box>
  );
}
