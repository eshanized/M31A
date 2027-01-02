import { describe, it, expect, vi } from 'vitest';
import {
  DEFAULT_M31A_MODEL,
  GROQ_PROVIDER_ID,
  M31A_MODEL_ALIAS_AUTO,
  NVIDIA_NIM_PROVIDER_ID,
  OPENROUTER_PROVIDER_ID,
  ORCAROUTER_PROVIDER_ID,
  TOKENROUTER_PROVIDER_ID,
  type DiscoveredModel,
  type ProviderCatalogueSnapshot,
} from '@m31a/core';
import { createMockSettings } from '../../test-utils/settings.js';
import {
  MODEL_BROWSER_FREE_TAB,
  buildBrowserModelIndex,
  filterBrowserRows,
  formatCapabilityValue,
  formatFreshnessLabel,
  formatModelBadgeSuffix,
  formatPricingLabel,
  getProviderStatusBadge,
  readFavorites,
  readRecentModels,
  recordRecentModelPreference,
  toggleFavoritePreference,
} from './modelBrowserState.js';

function makeModel(
  providerId: string,
  id: string,
  overrides: Partial<DiscoveredModel> = {},
): DiscoveredModel {
  return {
    id,
    providerId,
    name: overrides.name ?? id,
    capabilities: { ...overrides.capabilities },
    status: 'active',
    availability: 'live',
    discoveredAt: 1700000000000,
    ...overrides,
  };
}

function makeSnapshot(
  providerId: string,
  displayName: string,
  models: DiscoveredModel[],
  overrides: Partial<ProviderCatalogueSnapshot> = {},
): ProviderCatalogueSnapshot {
  return {
    providerId,
    displayName,
    models,
    status: 'connected',
    fromCache: false,
    isStale: false,
    fetchedAt: Date.now(),
    ...overrides,
  };
}

describe('modelBrowserState', () => {
  describe('favorites and recent preferences', () => {
    it('toggles, deduplicates, and persists favorites with provider qualification', () => {
      const settings = createMockSettings({
        model: {
          favorites: [
            { providerId: 'groq', modelId: 'llama-3.3-70b-versatile' },
            { providerId: 'groq', modelId: 'llama-3.3-70b-versatile' },
          ],
        },
      });
      const setSpy = vi.spyOn(settings, 'setValue');

      expect(readFavorites(settings)).toEqual([
        { providerId: GROQ_PROVIDER_ID, modelId: 'llama-3.3-70b-versatile' },
      ]);

      // Adding OpenRouter model preserves Groq favorite
      const afterAdd = toggleFavoritePreference(settings, {
        providerId: OPENROUTER_PROVIDER_ID,
        modelId: 'anthropic/claude-3.5-sonnet',
      });
      expect(afterAdd).toEqual([
        { providerId: GROQ_PROVIDER_ID, modelId: 'llama-3.3-70b-versatile' },
        {
          providerId: OPENROUTER_PROVIDER_ID,
          modelId: 'anthropic/claude-3.5-sonnet',
        },
      ]);
      expect(setSpy).toHaveBeenCalledWith(
        expect.anything(),
        'model.favorites',
        afterAdd,
      );

      // Toggling existing favorite removes it
      const afterRemove = toggleFavoritePreference(settings, {
        providerId: GROQ_PROVIDER_ID,
        modelId: 'llama-3.3-70b-versatile',
      });
      expect(afterRemove).toEqual([
        {
          providerId: OPENROUTER_PROVIDER_ID,
          modelId: 'anthropic/claude-3.5-sonnet',
        },
      ]);
    });

    it('records recent models newest-first, deduplicates, and honors recentLimit', () => {
      const settings = createMockSettings({
        model: {
          recentLimit: 3,
        },
      });

      recordRecentModelPreference(
        settings,
        { providerId: NVIDIA_NIM_PROVIDER_ID, modelId: DEFAULT_M31A_MODEL },
        100,
      );
      recordRecentModelPreference(
        settings,
        { providerId: GROQ_PROVIDER_ID, modelId: 'llama-3.3-70b-versatile' },
        200,
      );
      recordRecentModelPreference(
        settings,
        { providerId: OPENROUTER_PROVIDER_ID, modelId: 'openai/gpt-4o' },
        300,
      );
      recordRecentModelPreference(
        settings,
        { providerId: GROQ_PROVIDER_ID, modelId: 'qwen-qwq-32b' },
        400,
      );
      // Re-selecting existing recent item moves it to the top without duplicating
      recordRecentModelPreference(
        settings,
        { providerId: GROQ_PROVIDER_ID, modelId: 'llama-3.3-70b-versatile' },
        500,
      );

      const recent = readRecentModels(settings);
      expect(recent).toHaveLength(3);
      expect(recent.map((r) => `${r.providerId}:${r.modelId}`)).toEqual([
        `${GROQ_PROVIDER_ID}:llama-3.3-70b-versatile`,
        `${GROQ_PROVIDER_ID}:qwen-qwq-32b`,
        `${OPENROUTER_PROVIDER_ID}:openai/gpt-4o`,
      ]);
    });
  });

  describe('formatting helpers', () => {
    it('formats pricing strictly from pricing metadata and capability flags defensively', () => {
      const freeModel = makeModel(
        OPENROUTER_PROVIDER_ID,
        'meta-llama/llama-3.3-70b-instruct:free',
        {
          pricing: {
            inputPerMillion: 0,
            outputPerMillion: 0,
            currency: 'USD',
            isFree: true,
          },
          capabilities: { toolCalling: true, reasoning: false },
        },
      );
      const misleadingFreeIdModel = makeModel(
        OPENROUTER_PROVIDER_ID,
        'vendor/model:free',
        {
          pricing: {
            inputPerMillion: 1.5,
            outputPerMillion: 2.25,
            currency: 'USD',
            isFree: false,
          },
        },
      );
      const unknownModel = makeModel(GROQ_PROVIDER_ID, 'llama-3.3-70b');

      expect(formatPricingLabel(freeModel)).toBe(
        'Free ($0 / $0 per 1M tokens)',
      );
      expect(formatModelBadgeSuffix(freeModel)).toContain('Free');
      expect(formatPricingLabel(misleadingFreeIdModel)).toBe(
        '$1.50 in / $2.25 out per 1M',
      );
      expect(formatModelBadgeSuffix(misleadingFreeIdModel)).not.toContain(
        'Free',
      );
      expect(formatPricingLabel(unknownModel)).toBe('Pricing: unknown');
      const requestFeeOnlyModel = makeModel(
        TOKENROUTER_PROVIDER_ID,
        'vendor/per-request',
        {
          pricing: {
            requestFee: 0.11,
            currency: 'USD',
            isFree: false,
          },
        },
      );
      const tokenPlusRequestFeeModel = makeModel(
        OPENROUTER_PROVIDER_ID,
        'google/lyria-4',
        {
          pricing: {
            inputPerMillion: 0,
            outputPerMillion: 0,
            requestFee: 0.05,
            currency: 'USD',
            isFree: false,
          },
        },
      );
      expect(formatPricingLabel(requestFeeOnlyModel)).toBe('$0.11 / request');
      expect(formatPricingLabel(tokenPlusRequestFeeModel)).toBe(
        '$0 in / $0 out per 1M + $0.05/req',
      );
      expect(formatCapabilityValue(true)).toBe('yes');
      expect(formatCapabilityValue(false)).toBe('no');
      expect(formatCapabilityValue(undefined)).toBe('unknown');
    });

    it('surfaces the Cloudflare missing-account message as the freshness label', () => {
      const message =
        'Cloudflare Account ID is not configured (set CLOUDFLARE_ACCOUNT_ID).';
      expect(
        formatFreshnessLabel(
          makeSnapshot('cloudflare-workers-ai', 'Cloudflare Workers AI', [], {
            status: 'not_configured',
            fetchedAt: undefined,
            error: { code: 'missing_account_id', message },
          }),
        ),
      ).toBe(message);
    });

    it('renders provider status badges accurately', () => {
      expect(
        getProviderStatusBadge(
          makeSnapshot(GROQ_PROVIDER_ID, 'Groq', [], { status: 'connected' }),
        ).label,
      ).toBe('Connected');
      expect(
        getProviderStatusBadge(
          makeSnapshot(GROQ_PROVIDER_ID, 'Groq', [], {
            status: 'not_configured',
          }),
        ).label,
      ).toBe('Not configured');
      expect(
        getProviderStatusBadge(
          makeSnapshot(GROQ_PROVIDER_ID, 'Groq', [], { status: 'auth_failed' }),
        ).label,
      ).toBe('Auth failed');
      expect(
        getProviderStatusBadge(
          makeSnapshot(GROQ_PROVIDER_ID, 'Groq', [], {
            status: 'stale',
            isStale: true,
          }),
        ).label,
      ).toBe('Stale (cached)');
    });
  });

  describe('buildBrowserModelIndex & filterBrowserRows', () => {
    const snapshots: ProviderCatalogueSnapshot[] = [
      makeSnapshot(NVIDIA_NIM_PROVIDER_ID, 'NVIDIA NIM', [
        makeModel(NVIDIA_NIM_PROVIDER_ID, DEFAULT_M31A_MODEL, {
          name: 'Nemotron 3 Ultra',
          contextLength: 262144,
        }),
        makeModel(NVIDIA_NIM_PROVIDER_ID, 'nvidia/deprecated-model', {
          name: 'Old NIM',
          status: 'deprecated',
        }),
      ]),
      makeSnapshot(GROQ_PROVIDER_ID, 'Groq', [
        makeModel(GROQ_PROVIDER_ID, 'llama-3.3-70b-versatile', {
          name: 'Llama 3.3 70B Versatile',
          contextLength: 131072,
          capabilities: { toolCalling: true, reasoning: false },
        }),
        makeModel(GROQ_PROVIDER_ID, 'llama-deprecated-active', {
          name: 'Deprecated Active Model',
          status: 'deprecated',
        }),
      ]),
      makeSnapshot(OPENROUTER_PROVIDER_ID, 'OpenRouter', [
        makeModel(OPENROUTER_PROVIDER_ID, 'anthropic/claude-3.5-sonnet', {
          name: 'Claude 3.5 Sonnet',
          contextLength: 200000,
          capabilities: { toolCalling: true, vision: true },
          pricing: {
            inputPerMillion: 3,
            outputPerMillion: 15,
            currency: 'USD',
            isFree: false,
          },
        }),
        makeModel(OPENROUTER_PROVIDER_ID, 'qwen/qwen-free:free', {
          name: 'Qwen Free',
          pricing: {
            inputPerMillion: 0,
            outputPerMillion: 0,
            currency: 'USD',
            isFree: true,
          },
        }),
      ]),
      makeSnapshot(TOKENROUTER_PROVIDER_ID, 'TokenRouter', [
        makeModel(TOKENROUTER_PROVIDER_ID, 'z-ai/glm-5.2', {
          name: 'GLM 5.2',
          capabilities: { toolCalling: true, reasoning: true },
        }),
      ]),
    ];

    it('groups recent, favorites, all eight providers, filters deprecated except active, and preserves unavailable active selections', () => {
      const index = buildBrowserModelIndex({
        snapshots,
        favorites: [
          {
            providerId: OPENROUTER_PROVIDER_ID,
            modelId: 'anthropic/claude-3.5-sonnet',
          },
        ],
        recent: [
          {
            providerId: GROQ_PROVIDER_ID,
            modelId: 'llama-3.3-70b-versatile',
          },
        ],
        activeSelection: {
          providerId: OPENROUTER_PROVIDER_ID,
          modelId: 'custom/private-model',
        },
      });

      const headerTitles = index.rows
        .filter((r) => r.kind === 'header')
        .map((r) => r.title);
      expect(headerTitles).toEqual([
        'RECENTLY USED',
        'FAVORITES',
        'NVIDIA NIM',
        'GROQ',
        'OPENROUTER',
        'TOKENROUTER',
        'ORCAROUTER',
        'RAPIDROUTER',
        'FREEAI',
        'CLOUDFLARE WORKERS AI',
        'MODEL OPTIONS',
      ]);

      const tokenRouterModel = index.rows.find(
        (row) => row.kind === 'model' && row.model.id === 'z-ai/glm-5.2',
      );
      expect(tokenRouterModel?.kind).toBe('model');
      if (tokenRouterModel?.kind === 'model') {
        expect(tokenRouterModel.selection.providerId).toBe(
          TOKENROUTER_PROVIDER_ID,
        );
      }

      // Deprecated inactive NIM model is filtered out
      expect(
        index.rows.some(
          (r) => r.kind === 'model' && r.model.id === 'nvidia/deprecated-model',
        ),
      ).toBe(false);

      // Unavailable active OpenRouter model is preserved and marked unavailable + active
      const unavailableRow = index.rows.find(
        (r) =>
          r.kind === 'model' &&
          r.model.id === 'custom/private-model' &&
          r.section === 'provider',
      );
      expect(unavailableRow?.kind).toBe('model');
      if (unavailableRow?.kind === 'model') {
        expect(unavailableRow.isActive).toBe(true);
        expect(unavailableRow.isUnavailable).toBe(true);
      }
    });

    it('shows OrcaRouter models in the browser with pricing, capability, and connection information', () => {
      const orcaSnapshots = [
        makeSnapshot(ORCAROUTER_PROVIDER_ID, 'OrcaRouter', [
          makeModel(ORCAROUTER_PROVIDER_ID, 'openai/gpt-4o-mini', {
            name: 'GPT-4o mini',
            contextLength: 128000,
            capabilities: { toolCalling: true, vision: true, reasoning: false },
            pricing: {
              inputPerMillion: 0.15,
              outputPerMillion: 0.6,
              currency: 'USD',
              isFree: false,
            },
          }),
        ]),
      ];
      const index = buildBrowserModelIndex({
        snapshots: orcaSnapshots,
        favorites: [
          { providerId: ORCAROUTER_PROVIDER_ID, modelId: 'openai/gpt-4o-mini' },
        ],
        recent: [
          { providerId: ORCAROUTER_PROVIDER_ID, modelId: 'openai/gpt-4o-mini' },
        ],
        activeSelection: {
          providerId: ORCAROUTER_PROVIDER_ID,
          modelId: ORCAROUTER_PROVIDER_ID + '/auto',
        },
      });

      expect(
        index.rows
          .filter((row) => row.kind === 'header')
          .map((row) => row.title),
      ).toEqual([
        'RECENTLY USED',
        'FAVORITES',
        'NVIDIA NIM',
        'GROQ',
        'OPENROUTER',
        'TOKENROUTER',
        'ORCAROUTER',
        'RAPIDROUTER',
        'FREEAI',
        'CLOUDFLARE WORKERS AI',
        'MODEL OPTIONS',
      ]);
      const orcaRows = filterBrowserRows(index, 'orcarouter');
      expect(
        orcaRows.some(
          (row) =>
            row.kind === 'model' &&
            row.selection.providerId === ORCAROUTER_PROVIDER_ID &&
            row.model.id === 'openai/gpt-4o-mini',
        ),
      ).toBe(true);
      expect(getProviderStatusBadge(orcaSnapshots[0]).label).toBeTruthy();
    });

    it('performs Fzf fuzzy search across model names, IDs, providers, and pricing without network calls', () => {
      const index = buildBrowserModelIndex({
        snapshots,
        favorites: [],
        recent: [],
        activeSelection: {
          providerId: NVIDIA_NIM_PROVIDER_ID,
          modelId: M31A_MODEL_ALIAS_AUTO,
        },
      });

      // Empty query preserves grouped headers
      const emptyResult = filterBrowserRows(index, '   ');
      expect(emptyResult).toHaveLength(index.rows.length);

      // Search by provider name
      const groqResults = filterBrowserRows(index, 'groq');
      expect(
        groqResults.some(
          (r) =>
            r.kind === 'model' &&
            r.selection.providerId === GROQ_PROVIDER_ID &&
            r.model.id === 'llama-3.3-70b-versatile',
        ),
      ).toBe(true);

      // Search by fuzzy model fragment
      const claudeResults = filterBrowserRows(index, 'cldsnt');
      expect(
        claudeResults.some(
          (r) =>
            r.kind === 'model' && r.model.id === 'anthropic/claude-3.5-sonnet',
        ),
      ).toBe(true);

      // Search for free models
      const freeResults = filterBrowserRows(index, 'free');
      expect(
        freeResults.some(
          (r) => r.kind === 'model' && r.model.id === 'qwen/qwen-free:free',
        ),
      ).toBe(true);
    });

    it('handles large multi-provider catalogues (300+ models) deterministically', () => {
      const manyOpenRouterModels = Array.from({ length: 320 }, (_, i) =>
        makeModel(OPENROUTER_PROVIDER_ID, `vendor/model-${i}`, {
          name: `Vendor Model ${i}`,
          contextLength: 128000,
        }),
      );
      const index = buildBrowserModelIndex({
        snapshots: [
          makeSnapshot(
            OPENROUTER_PROVIDER_ID,
            'OpenRouter',
            manyOpenRouterModels,
          ),
        ],
        favorites: [],
        recent: [],
        activeSelection: {
          providerId: NVIDIA_NIM_PROVIDER_ID,
          modelId: M31A_MODEL_ALIAS_AUTO,
        },
      });

      const openRouterModelRows = index.rows.filter(
        (r) =>
          r.kind === 'model' &&
          r.selection.providerId === OPENROUTER_PROVIDER_ID,
      );
      expect(openRouterModelRows).toHaveLength(320);

      const filtered = filterBrowserRows(index, 'model-299');
      expect(
        filtered.some(
          (r) => r.kind === 'model' && r.model.id === 'vendor/model-299',
        ),
      ).toBe(true);
    });

    it('sorts TokenRouter free models first, shows free count, and filters the Free category tab', () => {
      const trFree = makeModel(
        TOKENROUTER_PROVIDER_ID,
        'deepseek/deepseek-v4.1-flash-1017',
        {
          name: 'DeepSeek V4.1 Flash',
          contextLength: 1048576,
          capabilities: { toolCalling: true, reasoning: true, vision: false },
          pricing: {
            inputPerMillion: 0,
            outputPerMillion: 0,
            currency: 'USD',
            isFree: true,
          },
        },
      );
      const trPaid = makeModel(TOKENROUTER_PROVIDER_ID, 'z-ai/glm-5.3', {
        name: 'GLM 5.3',
        contextLength: 1000000,
        capabilities: { toolCalling: true, reasoning: true },
        pricing: {
          inputPerMillion: 0.77,
          outputPerMillion: 2.42,
          currency: 'USD',
          isFree: false,
        },
      });
      const orFree = makeModel(OPENROUTER_PROVIDER_ID, 'qwen/qwen-free:free', {
        name: 'Qwen Free',
        pricing: {
          inputPerMillion: 0,
          outputPerMillion: 0,
          currency: 'USD',
          isFree: true,
        },
      });

      const index = buildBrowserModelIndex({
        snapshots: [
          makeSnapshot(OPENROUTER_PROVIDER_ID, 'OpenRouter', [orFree]),
          makeSnapshot(TOKENROUTER_PROVIDER_ID, 'TokenRouter', [
            trPaid,
            trFree,
          ]),
        ],
        favorites: [
          {
            providerId: TOKENROUTER_PROVIDER_ID,
            modelId: trFree.id,
          },
        ],
        recent: [],
        activeSelection: {
          providerId: TOKENROUTER_PROVIDER_ID,
          modelId: trPaid.id,
        },
      });

      const trHeader = index.rows.find(
        (r) => r.kind === 'header' && r.key === 'header:provider:tokenrouter',
      );
      expect(trHeader?.kind).toBe('header');
      if (trHeader?.kind === 'header') {
        expect(trHeader.statusBadge).toContain('2 models · 1 free');
      }

      const trRows = index.rows.filter(
        (r) =>
          r.kind === 'model' &&
          r.section === 'provider' &&
          r.selection.providerId === TOKENROUTER_PROVIDER_ID,
      );
      expect(trRows.map((r) => (r.kind === 'model' ? r.model.id : ''))).toEqual(
        ['deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3'],
      );

      // Free tab shows only free models from provider sections (no paid models or duplicates)
      const freeTabRows = filterBrowserRows(index, '', MODEL_BROWSER_FREE_TAB);
      const freeTabModels = freeTabRows.filter((r) => r.kind === 'model');
      const freeTabKeys = freeTabModels.map((r) =>
        r.kind === 'model' ? `${r.selection.providerId}:${r.model.id}` : '',
      );
      expect(freeTabKeys).toContain(
        `${NVIDIA_NIM_PROVIDER_ID}:qwen/qwen4-35b-a3b`,
      );
      expect(freeTabKeys).toContain(
        `${OPENROUTER_PROVIDER_ID}:qwen/qwen-free:free`,
      );
      expect(freeTabKeys).toContain(
        `${TOKENROUTER_PROVIDER_ID}:deepseek/deepseek-v4.1-flash-1017`,
      );
      expect(freeTabKeys).toHaveLength(11);
      expect(
        freeTabRows.some(
          (r) => r.kind === 'model' && r.model.id === 'z-ai/glm-5.3',
        ),
      ).toBe(false);

      // Searching "free" matches free models even when "free" is not in the model ID or name
      const searchFree = filterBrowserRows(index, 'free');
      expect(
        searchFree.some(
          (r) =>
            r.kind === 'model' &&
            r.model.id === 'deepseek/deepseek-v4.1-flash-1017',
        ),
      ).toBe(true);
    });
  });
});
