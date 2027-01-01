/**
 * Pure state, indexing, fuzzy search, formatting, and preference helpers
 * for the provider-aware OpenCode-style model browser.
 */

import { Fzf } from 'fzf';
import {
  BUILT_IN_PROVIDER_IDS,
  M31A_MODEL_ALIAS_AUTO,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  filterActiveChatModels,
  formatTokenCountShort,
  getAutoModelDescription,
  getCuratedNimCatalogModels,
  getProviderMetadata,
  isSameModelSelection,
  makeModelSelectionKey,
  normalizeProviderId,
  type DiscoveredModel,
  type ModelSelection,
  type ProviderCatalogueSnapshot,
  type ProviderConfigInput,
} from '@m31a/core';
import { SettingScope, type LoadedSettings } from '../../config/settings.js';

export const DEFAULT_RECENT_MODELS_LIMIT = 10;
export const MODEL_BROWSER_FREE_TAB = 'free';

export interface RecentModelEntry extends ModelSelection {
  lastUsedAt?: number;
}

export interface ModelBrowserHeaderRow {
  kind: 'header';
  key: string;
  title: string;
  statusBadge?: string;
  statusTone?: 'success' | 'warning' | 'error' | 'muted';
  detail?: string;
}

export interface ModelBrowserModelRow {
  kind: 'model';
  key: string;
  section: 'recent' | 'favorites' | 'provider';
  selection: ModelSelection;
  model: DiscoveredModel;
  providerDisplayName: string;
  isFavorite: boolean;
  isActive: boolean;
  isUnavailable: boolean;
  isStale: boolean;
  searchText: string;
}

export type ModelBrowserActionType =
  | 'auto'
  | 'custom_model'
  | 'configure_key'
  | 'thinking_effort'
  | 'context_window'
  | 'refresh';

export interface ModelBrowserActionRow {
  kind: 'action';
  key: string;
  action: ModelBrowserActionType;
  providerId?: string;
  providerDisplayName?: string;
  title: string;
  description: string;
  searchText: string;
}

export type ModelBrowserRow =
  ModelBrowserHeaderRow | ModelBrowserModelRow | ModelBrowserActionRow;

function isSearchableBrowserRow(
  value: unknown,
): value is ModelBrowserModelRow | ModelBrowserActionRow {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return false;
  }
  return value.kind === 'model' || value.kind === 'action';
}

function isRawFzfMatch(
  value: unknown,
): value is { item: ModelBrowserModelRow | ModelBrowserActionRow } {
  if (typeof value !== 'object' || value === null || !('item' in value)) {
    return false;
  }
  return isSearchableBrowserRow(value.item);
}

export interface ModelBrowserSearchMatch {
  item: ModelBrowserModelRow | ModelBrowserActionRow;
}

export interface ModelBrowserSearchEngine {
  find: (query: string) => readonly ModelBrowserSearchMatch[];
}

export interface ModelBrowserIndex {
  rows: ModelBrowserRow[];
  searchableEntries: Array<ModelBrowserModelRow | ModelBrowserActionRow>;
  fzf: ModelBrowserSearchEngine;
  modelByKey: Map<string, DiscoveredModel>;
  snapshotByProvider: Map<string, ProviderCatalogueSnapshot>;
}

export function readFavorites(settings?: LoadedSettings): ModelSelection[] {
  const raw = (
    settings?.merged?.model as
      | { favorites?: Array<{ providerId?: unknown; modelId?: unknown }> }
      | undefined
  )?.favorites;
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: ModelSelection[] = [];
  for (const entry of raw) {
    if (
      !entry ||
      typeof entry.providerId !== 'string' ||
      typeof entry.modelId !== 'string'
    ) {
      continue;
    }
    const providerId = normalizeProviderId(entry.providerId);
    const modelId = entry.modelId.trim();
    if (!providerId || !modelId) {
      continue;
    }
    const selection: ModelSelection = { providerId, modelId };
    const key = makeModelSelectionKey(selection);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(selection);
  }
  return out;
}

export function toggleFavoritePreference(
  settings: LoadedSettings | undefined,
  selection: ModelSelection,
): ModelSelection[] {
  const normalized: ModelSelection = {
    providerId: normalizeProviderId(selection.providerId),
    modelId: selection.modelId.trim(),
  };
  const current = readFavorites(settings);
  const exists = current.some((item) => isSameModelSelection(item, normalized));
  const next = exists
    ? current.filter((item) => !isSameModelSelection(item, normalized))
    : [...current, normalized];

  settings?.setValue(SettingScope.User, 'model.favorites', next);
  return next;
}

export function readRecentModels(
  settings?: LoadedSettings,
): RecentModelEntry[] {
  const modelSettings = settings?.merged?.model as
    | {
        recent?: Array<{
          providerId?: unknown;
          modelId?: unknown;
          lastUsedAt?: unknown;
        }>;
        recentLimit?: number;
      }
    | undefined;
  const raw = modelSettings?.recent;
  if (!Array.isArray(raw)) {
    return [];
  }
  const limit =
    typeof modelSettings?.recentLimit === 'number' &&
    Number.isFinite(modelSettings.recentLimit) &&
    modelSettings.recentLimit > 0
      ? Math.floor(modelSettings.recentLimit)
      : DEFAULT_RECENT_MODELS_LIMIT;

  const seen = new Set<string>();
  const out: RecentModelEntry[] = [];
  for (const entry of raw) {
    if (
      !entry ||
      typeof entry.providerId !== 'string' ||
      typeof entry.modelId !== 'string'
    ) {
      continue;
    }
    const providerId = normalizeProviderId(entry.providerId);
    const modelId = entry.modelId.trim();
    if (!providerId || !modelId) {
      continue;
    }
    const selection: RecentModelEntry = {
      providerId,
      modelId,
      ...(typeof entry.lastUsedAt === 'number' &&
      Number.isFinite(entry.lastUsedAt)
        ? { lastUsedAt: entry.lastUsedAt }
        : {}),
    };
    const key = makeModelSelectionKey(selection);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(selection);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}

export function recordRecentModelPreference(
  settings: LoadedSettings | undefined,
  selection: ModelSelection,
  now: number = Date.now(),
): RecentModelEntry[] {
  const normalized: RecentModelEntry = {
    providerId: normalizeProviderId(selection.providerId),
    modelId: selection.modelId.trim(),
    lastUsedAt: now,
  };
  if (!normalized.providerId || !normalized.modelId) {
    return readRecentModels(settings);
  }
  const modelSettings = settings?.merged?.model as
    { recentLimit?: number } | undefined;
  const limit =
    typeof modelSettings?.recentLimit === 'number' &&
    Number.isFinite(modelSettings.recentLimit) &&
    modelSettings.recentLimit > 0
      ? Math.floor(modelSettings.recentLimit)
      : DEFAULT_RECENT_MODELS_LIMIT;

  const existing = readRecentModels(settings).filter(
    (entry) => !isSameModelSelection(entry, normalized),
  );
  const next = [normalized, ...existing].slice(0, limit);
  settings?.setValue(SettingScope.User, 'model.recent', next);
  return next;
}

export function formatPricingLabel(model: DiscoveredModel): string {
  const pricing = model.pricing;
  if (!pricing) {
    return 'Pricing: unknown';
  }
  if (pricing.isFree) {
    return 'Free ($0 / $0 per 1M tokens)';
  }
  const formatUsd = (val: number | undefined) => {
    if (val === undefined) return 'unknown';
    if (val === 0) return '$0';
    if (val < 0.01) return `$${val.toFixed(4)}`;
    return `$${val.toFixed(2)}`;
  };
  if (
    pricing.inputPerMillion === undefined &&
    pricing.outputPerMillion === undefined &&
    pricing.requestFee !== undefined
  ) {
    return `${formatUsd(pricing.requestFee)} / request`;
  }
  const base = `${formatUsd(pricing.inputPerMillion)} in / ${formatUsd(
    pricing.outputPerMillion,
  )} out per 1M`;
  if (pricing.requestFee !== undefined && pricing.requestFee > 0) {
    return `${base} + ${formatUsd(pricing.requestFee)}/req`;
  }
  return base;
}

export function formatCapabilityValue(val: boolean | undefined): string {
  if (val === true) return 'yes';
  if (val === false) return 'no';
  return 'unknown';
}

export function formatFreshnessLabel(
  snapshot: ProviderCatalogueSnapshot,
  now: number = Date.now(),
): string {
  if (snapshot.status === 'not_configured') {
    if (snapshot.error?.code === 'missing_account_id') {
      return snapshot.error.message;
    }
    const envVar = getProviderMetadata(snapshot.providerId)?.apiKeyEnvVar;
    return envVar ? `Set ${envVar} or press Enter to configure` : 'No API key';
  }
  if (snapshot.status === 'auth_failed') {
    return snapshot.error?.message || 'Authentication failed';
  }
  if (snapshot.status === 'unavailable' && snapshot.models.length === 0) {
    return snapshot.error?.message || 'Temporarily unavailable';
  }
  if (!snapshot.fetchedAt) {
    return snapshot.fromCache ? 'Cached' : 'Not loaded';
  }
  const ageSec = Math.max(0, Math.floor((now - snapshot.fetchedAt) / 1000));
  const ageLabel =
    ageSec < 60
      ? `${ageSec}s ago`
      : ageSec < 3600
        ? `${Math.floor(ageSec / 60)}m ago`
        : `${Math.floor(ageSec / 3600)}h ago`;

  if (snapshot.isStale) {
    const reason = snapshot.error?.message
      ? ` (${snapshot.error.message})`
      : '';
    return `Cached ${ageLabel} · stale${reason}`;
  }
  return snapshot.fromCache ? `Cached ${ageLabel}` : `Refreshed ${ageLabel}`;
}

export function getProviderStatusBadge(snapshot: ProviderCatalogueSnapshot): {
  label: string;
  tone: 'success' | 'warning' | 'error' | 'muted';
} {
  switch (snapshot.status) {
    case 'connected':
      return { label: 'Connected', tone: 'success' };
    case 'stale':
      return { label: 'Stale (cached)', tone: 'warning' };
    case 'not_configured':
      return { label: 'Not configured', tone: 'muted' };
    case 'auth_failed':
      return { label: 'Auth failed', tone: 'error' };
    case 'unavailable':
      return { label: 'Unavailable', tone: 'error' };
    default:
      return { label: 'Unknown', tone: 'muted' };
  }
}

export function formatModelBadgeSuffix(model: DiscoveredModel): string {
  const badges: string[] = [];
  if (model.contextLength !== undefined) {
    badges.push(`${formatTokenCountShort(model.contextLength)} ctx`);
  }
  if (model.pricing?.isFree) {
    badges.push('Free');
  } else if (
    model.pricing?.inputPerMillion !== undefined &&
    model.pricing?.outputPerMillion !== undefined
  ) {
    badges.push(
      `$${model.pricing.inputPerMillion}/$${model.pricing.outputPerMillion}`,
    );
  }
  if (model.capabilities.toolCalling === true) {
    badges.push('tools');
  }
  if (model.capabilities.reasoning === true) {
    badges.push('reasoning');
  }
  if (model.availability === 'catalog_only') {
    badges.push('curated');
  } else if (model.availability === 'unavailable') {
    badges.push('unavailable');
  }
  return badges.join(' · ');
}

function buildSearchText(
  model: DiscoveredModel,
  providerDisplayName: string,
): string {
  return [
    model.name ?? '',
    model.id,
    providerDisplayName,
    model.providerId,
    model.family ?? '',
    model.description ?? '',
    model.pricing?.isFree === true ? 'free' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function createPlaceholderModel(
  selection: ModelSelection,
  availability: DiscoveredModel['availability'] = 'unavailable',
): DiscoveredModel {
  return {
    id: selection.modelId,
    providerId: selection.providerId,
    name: selection.modelId,
    capabilities: {},
    status: 'unknown',
    availability,
    discoveredAt: 0,
  };
}

export interface BuildBrowserModelIndexOptions {
  snapshots: ProviderCatalogueSnapshot[];
  favorites: ModelSelection[];
  recent: RecentModelEntry[];
  activeSelection: ModelSelection;
  customProviders?: Record<string, ProviderConfigInput>;
  activeProviderSupportsThinking?: boolean;
  thinkingEffortLabel?: string;
  contextWindowLabel?: string;
}

export function buildBrowserModelIndex(
  options: BuildBrowserModelIndexOptions,
): ModelBrowserIndex {
  const {
    snapshots,
    favorites,
    recent,
    activeSelection,
    thinkingEffortLabel = 'default',
    contextWindowLabel = 'auto',
  } = options;

  const snapshotByProvider = new Map<string, ProviderCatalogueSnapshot>();
  for (const snap of snapshots) {
    snapshotByProvider.set(normalizeProviderId(snap.providerId), snap);
  }

  // Ensure every built-in provider always exists in deterministic order.
  const orderedProviderIds: string[] = [...BUILT_IN_PROVIDER_IDS];
  for (const snap of snapshots) {
    const normalized = normalizeProviderId(snap.providerId);
    if (!orderedProviderIds.includes(normalized)) {
      orderedProviderIds.push(normalized);
    }
  }

  const favoriteKeys = new Set(favorites.map(makeModelSelectionKey));
  const modelByKey = new Map<string, DiscoveredModel>();

  // Index live/cached models first, plus curated NIM catalog enrichment when NIM has no live list.
  for (const providerId of orderedProviderIds) {
    const snap = snapshotByProvider.get(providerId);
    if (snap) {
      for (const m of snap.models) {
        modelByKey.set(makeModelSelectionKey({ providerId, modelId: m.id }), m);
      }
    }
    if (providerId === NVIDIA_NIM_PROVIDER_ID) {
      for (const curated of getCuratedNimCatalogModels(0)) {
        const key = makeModelSelectionKey({
          providerId: NVIDIA_NIM_PROVIDER_ID,
          modelId: curated.id,
        });
        if (!modelByKey.has(key)) {
          modelByKey.set(key, curated);
        }
      }
    }
  }

  const rows: ModelBrowserRow[] = [];
  const searchableEntries: Array<ModelBrowserModelRow | ModelBrowserActionRow> =
    [];

  const createModelRow = (
    section: ModelBrowserModelRow['section'],
    selection: ModelSelection,
    model: DiscoveredModel,
    isUnavailable: boolean,
    isStale: boolean,
  ): ModelBrowserModelRow => {
    const providerDisplayName =
      snapshotByProvider.get(selection.providerId)?.displayName ??
      getProviderMetadata(selection.providerId)?.displayName ??
      selection.providerId;
    const key = makeModelSelectionKey(selection);
    return {
      kind: 'model',
      key: `${section}:${key}`,
      section,
      selection,
      model,
      providerDisplayName,
      isFavorite: favoriteKeys.has(key),
      isActive: isSameModelSelection(selection, activeSelection),
      isUnavailable,
      isStale,
      searchText: buildSearchText(model, providerDisplayName),
    };
  };

  // 1. RECENTLY USED
  if (recent.length > 0) {
    rows.push({
      kind: 'header',
      key: 'header:recent',
      title: 'RECENTLY USED',
      statusBadge: `${recent.length}`,
      statusTone: 'muted',
    });
    for (const entry of recent) {
      const key = makeModelSelectionKey(entry);
      const snap = snapshotByProvider.get(entry.providerId);
      const known = modelByKey.get(key);
      const isUnavailable =
        !known ||
        known.availability === 'unavailable' ||
        (snap?.status === 'connected' &&
          !snap.fromCache &&
          !snap.models.some((m) => m.id === entry.modelId));
      const model = known ?? createPlaceholderModel(entry, 'unavailable');
      rows.push(
        createModelRow(
          'recent',
          entry,
          model,
          isUnavailable,
          Boolean(snap?.isStale),
        ),
      );
    }
  }

  // 2. FAVORITES
  if (favorites.length > 0) {
    rows.push({
      kind: 'header',
      key: 'header:favorites',
      title: 'FAVORITES',
      statusBadge: `${favorites.length}`,
      statusTone: 'muted',
    });
    for (const fav of favorites) {
      const key = makeModelSelectionKey(fav);
      const snap = snapshotByProvider.get(fav.providerId);
      const known = modelByKey.get(key);
      const isUnavailable =
        !known ||
        known.availability === 'unavailable' ||
        (snap?.status === 'connected' &&
          !snap.fromCache &&
          !snap.models.some((m) => m.id === fav.modelId));
      const model = known ?? createPlaceholderModel(fav, 'unavailable');
      rows.push(
        createModelRow(
          'favorites',
          fav,
          model,
          isUnavailable,
          Boolean(snap?.isStale),
        ),
      );
    }
  }

  // 3. PROVIDER GROUPS
  for (const providerId of orderedProviderIds) {
    const snap: ProviderCatalogueSnapshot = snapshotByProvider.get(
      providerId,
    ) ?? {
      providerId,
      displayName: getProviderMetadata(providerId)?.displayName ?? providerId,
      status: 'not_configured',
      models: [],
      isStale: false,
      fromCache: false,
    };

    const badge = getProviderStatusBadge(snap);
    const activeModels = filterActiveChatModels(snap.models);

    let providerModels = activeModels;
    if (providerId === NVIDIA_NIM_PROVIDER_ID && activeModels.length === 0) {
      // Surface curated NIM reference models (clearly marked `catalog_only`) when live list is empty/unconfigured.
      providerModels = getCuratedNimCatalogModels(0);
    }

    // Preserve active model if it belonged to this provider and disappeared from live catalogue.
    const activeInThisProvider =
      normalizeProviderId(activeSelection.providerId) === providerId &&
      activeSelection.modelId !== M31A_MODEL_ALIAS_AUTO;
    const activePresentInList =
      !activeInThisProvider ||
      providerModels.some((m) => m.id === activeSelection.modelId);

    const orderedModels = [...providerModels];
    const freeCount = orderedModels.filter(
      (m) => m.pricing?.isFree === true,
    ).length;
    if (providerId === OPENROUTER_PROVIDER_ID || freeCount > 0) {
      orderedModels.sort((a, b) => {
        const aFree = a.pricing?.isFree === true ? 0 : 1;
        const bFree = b.pricing?.isFree === true ? 0 : 1;
        if (aFree !== bFree) return aFree - bFree;
        return (a.name ?? a.id).localeCompare(b.name ?? b.id);
      });
    }

    const countText =
      activeModels.length > 0
        ? `${activeModels.length} model${activeModels.length === 1 ? '' : 's'}${
            freeCount > 0 ? ` · ${freeCount} free` : ''
          }`
        : providerId === NVIDIA_NIM_PROVIDER_ID
          ? `${providerModels.length} curated${
              freeCount > 0 ? ` · ${freeCount} free` : ''
            }`
          : undefined;

    rows.push({
      kind: 'header',
      key: `header:provider:${providerId}`,
      title: snap.displayName.toUpperCase(),
      statusBadge: countText ? `${badge.label} · ${countText}` : badge.label,
      statusTone: badge.tone,
      detail: formatFreshnessLabel(snap),
    });

    if (providerId === NVIDIA_NIM_PROVIDER_ID) {
      const autoAction: ModelBrowserActionRow = {
        kind: 'action',
        key: 'action:auto:nvidia-nim',
        action: 'auto',
        providerId: NVIDIA_NIM_PROVIDER_ID,
        providerDisplayName: snap.displayName,
        title:
          activeSelection.providerId === NVIDIA_NIM_PROVIDER_ID &&
          activeSelection.modelId === M31A_MODEL_ALIAS_AUTO
            ? 'Auto (active)'
            : 'Auto',
        description: getAutoModelDescription(),
        searchText: 'auto nvidia nim default',
      };
      rows.push(autoAction);
      searchableEntries.push(autoAction);
    }

    if (activeInThisProvider && !activePresentInList) {
      const preserved = createPlaceholderModel(activeSelection, 'unavailable');
      const row = createModelRow(
        'provider',
        activeSelection,
        preserved,
        true,
        snap.isStale,
      );
      rows.push(row);
      searchableEntries.push(row);
    }

    for (const model of orderedModels) {
      const row = createModelRow(
        'provider',
        { providerId, modelId: model.id },
        model,
        model.availability === 'unavailable',
        snap.isStale,
      );
      rows.push(row);
      searchableEntries.push(row);
    }

    if (snap.status === 'not_configured' || snap.status === 'auth_failed') {
      const authAction: ModelBrowserActionRow = {
        kind: 'action',
        key: `action:configure_key:${providerId}`,
        action: 'configure_key',
        providerId,
        providerDisplayName: snap.displayName,
        title: `Configure ${snap.displayName} API key...`,
        description: getProviderMetadata(providerId)?.apiKeyEnvVar
          ? `Enter key or set ${getProviderMetadata(providerId)!.apiKeyEnvVar}`
          : `Enter API key for ${snap.displayName}`,
        searchText: `configure key auth ${snap.displayName} ${providerId}`,
      };
      rows.push(authAction);
      searchableEntries.push(authAction);
    }

    const customAction: ModelBrowserActionRow = {
      kind: 'action',
      key: `action:custom_model:${providerId}`,
      action: 'custom_model',
      providerId,
      providerDisplayName: snap.displayName,
      title: `Custom ${snap.displayName} model ID...`,
      description: `Enter any ${snap.displayName} model identifier directly`,
      searchText: `custom model id ${snap.displayName} ${providerId}`,
    };
    rows.push(customAction);
    searchableEntries.push(customAction);
  }

  // 4. MODEL OPTIONS (provider/model-aware)
  const activeModelObj = modelByKey.get(makeModelSelectionKey(activeSelection));
  const activeSupportsThinking =
    options.activeProviderSupportsThinking ??
    (normalizeProviderId(activeSelection.providerId) ===
      NVIDIA_NIM_PROVIDER_ID ||
      activeModelObj?.capabilities.reasoning === true);

  rows.push({
    kind: 'header',
    key: 'header:options',
    title: 'MODEL OPTIONS',
    statusTone: 'muted',
  });

  if (activeSupportsThinking) {
    const thinkingTitle =
      normalizeProviderId(activeSelection.providerId) === NVIDIA_NIM_PROVIDER_ID
        ? `Thinking effort (${thinkingEffortLabel})`
        : `Reasoning effort (${thinkingEffortLabel})`;
    const thinkingAction: ModelBrowserActionRow = {
      kind: 'action',
      key: 'action:thinking_effort',
      action: 'thinking_effort',
      providerId: activeSelection.providerId,
      title: thinkingTitle,
      description:
        normalizeProviderId(activeSelection.providerId) ===
        NVIDIA_NIM_PROVIDER_ID
          ? 'Configure reasoning effort / thinking budget for NIM reasoning models'
          : 'Configure generic reasoning effort for supported reasoning models',
      searchText: 'thinking effort reasoning budget options',
    };
    rows.push(thinkingAction);
    searchableEntries.push(thinkingAction);
  }

  const contextAction: ModelBrowserActionRow = {
    kind: 'action',
    key: 'action:context_window',
    action: 'context_window',
    providerId: activeSelection.providerId,
    title: `Context window (${contextWindowLabel})`,
    description:
      'Set custom context window token cap or use model catalog default',
    searchText: 'context window tokens limit options',
  };
  rows.push(contextAction);
  searchableEntries.push(contextAction);

  const refreshAction: ModelBrowserActionRow = {
    kind: 'action',
    key: 'action:refresh',
    action: 'refresh',
    title: 'Refresh model catalogues',
    description: 'Fetch latest live models from configured providers',
    searchText: 'refresh reload catalogue models',
  };
  rows.push(refreshAction);
  searchableEntries.push(refreshAction);

  let fzfInstance: Fzf<
    ReadonlyArray<ModelBrowserModelRow | ModelBrowserActionRow>
  > | null = null;
  const fzf: ModelBrowserSearchEngine = {
    find: (query: string): readonly ModelBrowserSearchMatch[] => {
      if (!fzfInstance) {
        fzfInstance = new Fzf(searchableEntries, {
          selector: (item: ModelBrowserModelRow | ModelBrowserActionRow) =>
            item.searchText,
          casing: 'case-insensitive',
        });
      }
      const rawMatches: unknown = fzfInstance.find(query);
      if (!Array.isArray(rawMatches)) {
        return [];
      }
      const matches: ModelBrowserSearchMatch[] = [];
      for (const entry of rawMatches) {
        if (isRawFzfMatch(entry)) {
          matches.push({ item: entry.item });
        }
      }
      return matches;
    },
  };

  return {
    rows,
    searchableEntries,
    fzf,
    modelByKey,
    snapshotByProvider,
  };
}

function matchesProviderFilter(
  row: ModelBrowserModelRow | ModelBrowserActionRow,
  providerFilter?: string,
): boolean {
  if (!providerFilter || providerFilter === 'all') {
    return true;
  }
  if (providerFilter === MODEL_BROWSER_FREE_TAB) {
    return (
      row.kind === 'model' &&
      row.section === 'provider' &&
      row.model.pricing?.isFree === true
    );
  }
  if (row.kind === 'model') {
    return row.selection.providerId === providerFilter;
  }
  if (row.providerId) {
    return row.providerId === providerFilter;
  }
  return (
    row.action === 'thinking_effort' ||
    row.action === 'context_window' ||
    row.action === 'refresh'
  );
}

export function filterBrowserRows(
  index: ModelBrowserIndex,
  query: string,
  providerFilter?: string,
): ModelBrowserRow[] {
  const normalizedFilter =
    providerFilter === MODEL_BROWSER_FREE_TAB
      ? MODEL_BROWSER_FREE_TAB
      : providerFilter && providerFilter !== 'all'
        ? normalizeProviderId(providerFilter)
        : 'all';
  const trimmed = query.trim();
  if (!trimmed) {
    if (normalizedFilter === 'all') {
      return index.rows;
    }
    const filtered: ModelBrowserRow[] = [];
    let pendingHeader: ModelBrowserHeaderRow | null = null;
    let groupRows: Array<ModelBrowserModelRow | ModelBrowserActionRow> = [];
    const flushGroup = () => {
      if (pendingHeader && groupRows.length > 0) {
        if (normalizedFilter === MODEL_BROWSER_FREE_TAB) {
          const providerId =
            groupRows[0]?.kind === 'model'
              ? groupRows[0].selection.providerId
              : undefined;
          const snap = providerId
            ? index.snapshotByProvider.get(providerId)
            : undefined;
          const badge = snap ? getProviderStatusBadge(snap) : undefined;
          const freeBadge = `${groupRows.length} free`;
          filtered.push({
            ...pendingHeader,
            statusBadge: badge ? `${badge.label} · ${freeBadge}` : freeBadge,
          });
        } else {
          filtered.push(pendingHeader);
        }
        filtered.push(...groupRows);
      }
      pendingHeader = null;
      groupRows = [];
    };
    for (const row of index.rows) {
      if (row.kind === 'header') {
        flushGroup();
        pendingHeader = row;
        continue;
      }
      if (!matchesProviderFilter(row, normalizedFilter)) {
        continue;
      }
      groupRows.push(row);
    }
    flushGroup();
    return filtered;
  }

  const terms = trimmed.split(/\s+/).filter(Boolean);
  const firstTerm = terms[0];
  if (!firstTerm) {
    return filterBrowserRows(index, '', normalizedFilter);
  }
  let results: readonly ModelBrowserSearchMatch[] = index.fzf.find(firstTerm);
  for (let i = 1; i < terms.length; i++) {
    const term = terms[i];
    if (!term) {
      continue;
    }
    const matchedKeys = new Set(index.fzf.find(term).map((r) => r.item.key));
    results = results.filter((r) => matchedKeys.has(r.item.key));
  }
  if (normalizedFilter !== 'all') {
    results = results.filter((r) =>
      matchesProviderFilter(r.item, normalizedFilter),
    );
  }
  if (results.length === 0) {
    return [];
  }

  // Group fuzzy matches by provider while preserving top match score ordering across groups.
  const grouped = new Map<
    string,
    {
      title: string;
      statusBadge?: string;
      statusTone?: ModelBrowserHeaderRow['statusTone'];
      items: Array<ModelBrowserModelRow | ModelBrowserActionRow>;
    }
  >();

  for (const res of results) {
    const item = res.item;
    const groupKey =
      item.kind === 'model'
        ? item.selection.providerId
        : (item.providerId ?? 'options');
    let group = grouped.get(groupKey);
    if (!group) {
      const snap = index.snapshotByProvider.get(groupKey);
      const badge = snap ? getProviderStatusBadge(snap) : undefined;
      const title =
        snap?.displayName.toUpperCase() ??
        (groupKey === 'options'
          ? 'MODEL OPTIONS'
          : (
              getProviderMetadata(groupKey)?.displayName ?? groupKey
            ).toUpperCase());
      group = {
        title,
        statusBadge: badge?.label,
        statusTone: badge?.tone ?? 'muted',
        items: [],
      };
      grouped.set(groupKey, group);
    }
    group.items.push(item);
  }

  const out: ModelBrowserRow[] = [];
  for (const [groupKey, group] of grouped.entries()) {
    out.push({
      kind: 'header',
      key: `search-header:${groupKey}`,
      title: group.title,
      statusBadge: `${group.items.length} match${
        group.items.length === 1 ? '' : 'es'
      }${group.statusBadge ? ` · ${group.statusBadge}` : ''}`,
      statusTone: group.statusTone,
    });
    out.push(...group.items);
  }
  return out;
}
