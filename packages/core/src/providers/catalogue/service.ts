/**
 * Centralized provider-aware model catalogue service.
 *
 * Independent of UI components and ModelConfigService. Responsible for:
 *   - Coordinating provider discovery adapters across built-in & custom providers
 *   - Resolving provider credentials securely without leaking secrets
 *   - Caching per-provider catalogues with TTL & ETag support
 *   - Deduplicating concurrent refresh requests
 *   - Providing stale-cache fallback when a provider is temporarily unreachable
 */

import { resolveProviderApiKey } from '../../core/apiKeyCredentialStorage.js';
import {
  ProviderDiscoveryError,
  classifyNetworkDiscoveryError,
} from '../errors.js';
import { ProviderRegistry } from '../registry.js';
import {
  BUILT_IN_PROVIDER_IDS,
  getProviderMetadata,
  isValidCloudflareAccountId,
  normalizeProviderId,
  type ModelSelection,
  type OpenAICompatibleProviderConfig,
  type ProviderConfigInput,
  type ProviderMetadata,
} from '../types.js';
import { createDiscoveryAdapter } from './adapters.js';
import { ModelCatalogueCache, type CachedProviderCatalogue } from './cache.js';
import type {
  DiscoveredModel,
  ProviderCatalogueSnapshot,
  ProviderConnectionStatus,
  ProviderDiscoveryAdapter,
} from './types.js';

export interface ModelCatalogueServiceOptions {
  registry?: ProviderRegistry;
  providers?:
    Record<string, ProviderConfigInput> | Iterable<ProviderConfigInput>;
  env?: Record<string, string | undefined>;
  cache?: ModelCatalogueCache;
  cacheDir?: string;
  cacheTtlMs?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  adapters?: Partial<Record<string, ProviderDiscoveryAdapter>>;
  /** When true, avoids keychain lookups unless needed (useful for isolated tests). */
  skipCredentialStorage?: boolean;
}

export interface GetProviderModelsOptions {
  forceRefresh?: boolean;
  cacheOnly?: boolean;
  signal?: AbortSignal;
}

export interface GetAllProviderModelsOptions extends GetProviderModelsOptions {
  providerIds?: string[];
}

export function isModelDeprecated(model: DiscoveredModel): boolean {
  return model.status === 'deprecated';
}

export function filterActiveChatModels(
  models: readonly DiscoveredModel[],
): DiscoveredModel[] {
  return models.filter((model) => !isModelDeprecated(model));
}

export class ModelCatalogueService {
  private registry: ProviderRegistry;
  private env: Record<string, string | undefined>;
  private readonly cache: ModelCatalogueCache;
  private readonly fetchImpl?: typeof fetch;
  private readonly timeoutMs?: number;
  private readonly customAdapters: Partial<
    Record<string, ProviderDiscoveryAdapter>
  >;
  private readonly skipCredentialStorage: boolean;
  private readonly inFlight = new Map<
    string,
    Promise<ProviderCatalogueSnapshot>
  >();
  private readonly snapshots = new Map<string, ProviderCatalogueSnapshot>();

  constructor(options: ModelCatalogueServiceOptions = {}) {
    this.env = options.env ?? process.env;
    this.registry =
      options.registry ??
      new ProviderRegistry({
        providers: options.providers,
        env: this.env,
      });
    this.cache =
      options.cache ??
      new ModelCatalogueCache({
        cacheDir: options.cacheDir,
        ttlMs: options.cacheTtlMs,
      });
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs;
    this.customAdapters = options.adapters ?? {};
    this.skipCredentialStorage = options.skipCredentialStorage ?? false;
  }

  updateRegistry(
    providers?:
      Record<string, ProviderConfigInput> | Iterable<ProviderConfigInput>,
    env: Record<string, string | undefined> = this.env,
  ): void {
    this.env = env;
    this.registry = new ProviderRegistry({ providers, env });
  }

  getProviderMetadata(providerId: string): ProviderMetadata | undefined {
    return (
      this.registry.getProviderMetadata(providerId) ??
      getProviderMetadata(providerId)
    );
  }

  listKnownProviderIds(): string[] {
    const ids = new Set<string>(BUILT_IN_PROVIDER_IDS);
    for (const id of this.registry.listProviders()) {
      ids.add(id);
    }
    return [...ids];
  }

  getSnapshotSync(providerId: string): ProviderCatalogueSnapshot | undefined {
    return this.snapshots.get(normalizeProviderId(providerId));
  }

  findModelSync(selection: ModelSelection): DiscoveredModel | undefined {
    const snapshot = this.snapshots.get(
      normalizeProviderId(selection.providerId),
    );
    return snapshot?.models.find((m) => m.id === selection.modelId);
  }

  async getCachedSnapshot(
    providerId: string,
  ): Promise<ProviderCatalogueSnapshot | null> {
    const normalizedId = normalizeProviderId(providerId);
    const cached = await this.cache.read(normalizedId);
    if (!cached) {
      return null;
    }
    const displayName =
      this.getProviderMetadata(normalizedId)?.displayName ?? normalizedId;
    const isFresh = this.cache.isFresh(cached);
    const snapshot: ProviderCatalogueSnapshot = {
      providerId: normalizedId,
      displayName,
      status: isFresh ? 'connected' : 'stale',
      models: cached.models,
      fetchedAt: cached.fetchedAt,
      ...(cached.etag ? { etag: cached.etag } : {}),
      isStale: !isFresh,
      fromCache: true,
    };
    this.snapshots.set(normalizedId, snapshot);
    return snapshot;
  }

  async getProviderModels(
    providerId: string,
    options: GetProviderModelsOptions = {},
  ): Promise<ProviderCatalogueSnapshot> {
    const normalizedId = normalizeProviderId(providerId);
    const providerConfig = this.registry.getProvider(normalizedId);
    const metadata = this.getProviderMetadata(normalizedId);
    const displayName = metadata?.displayName ?? normalizedId;

    if (metadata?.accountIdEnvVar) {
      const accountId = this.env[metadata.accountIdEnvVar]?.trim() ?? '';
      const urlAccountMatch = providerConfig?.baseUrl?.match(
        /\/client\/v4\/accounts\/([^/]+)\/ai\/v1\/?$/i,
      );
      const hasValidUrlAccountId =
        Boolean(urlAccountMatch?.[1]) &&
        isValidCloudflareAccountId(urlAccountMatch![1]);
      if (!isValidCloudflareAccountId(accountId) && !hasValidUrlAccountId) {
        const message = accountId
          ? 'Cloudflare Account ID must be a 32-character hexadecimal ID.'
          : `Cloudflare Account ID is not configured (set ${metadata.accountIdEnvVar}).`;
        const snapshot: ProviderCatalogueSnapshot = {
          providerId: normalizedId,
          displayName,
          status: 'not_configured',
          models: [],
          isStale: false,
          fromCache: false,
          error: {
            code: 'missing_account_id',
            message,
          },
        };
        this.snapshots.set(normalizedId, snapshot);
        return snapshot;
      }
    }

    if (!providerConfig) {
      const snapshot: ProviderCatalogueSnapshot = {
        providerId: normalizedId,
        displayName,
        status: 'unavailable',
        models: [],
        isStale: false,
        fromCache: false,
        error: {
          code: 'unsupported_discovery_endpoint',
          message: `Unknown provider "${providerId}".`,
        },
      };
      this.snapshots.set(normalizedId, snapshot);
      return snapshot;
    }

    const cached = await this.cache.read(normalizedId);
    const forceRefresh = options.forceRefresh === true;

    if (options.cacheOnly) {
      if (cached) {
        const isFresh = this.cache.isFresh(cached);
        const snap: ProviderCatalogueSnapshot = {
          providerId: normalizedId,
          displayName,
          status: isFresh ? 'connected' : 'stale',
          models: cached.models,
          fetchedAt: cached.fetchedAt,
          ...(cached.etag ? { etag: cached.etag } : {}),
          isStale: !isFresh,
          fromCache: true,
        };
        this.snapshots.set(normalizedId, snap);
        return snap;
      }
      const keyResolution = await this.resolveKeyForProvider(providerConfig);
      const snap: ProviderCatalogueSnapshot = {
        providerId: normalizedId,
        displayName,
        status:
          metadata?.requiresApiKey && !keyResolution.apiKey
            ? 'not_configured'
            : 'unavailable',
        models: [],
        isStale: false,
        fromCache: false,
        ...(metadata?.requiresApiKey && !keyResolution.apiKey
          ? {
              error: {
                code: 'missing_api_key',
                message: `${displayName} API key is not configured${
                  metadata.apiKeyEnvVar ? ` (set ${metadata.apiKeyEnvVar})` : ''
                }.`,
              },
            }
          : {}),
      };
      this.snapshots.set(normalizedId, snap);
      return snap;
    }

    if (!forceRefresh && cached && this.cache.isFresh(cached)) {
      const keyResolution = await this.resolveKeyForProvider(providerConfig);
      if (metadata?.requiresApiKey && !keyResolution.apiKey) {
        const unconfiguredSnapshot: ProviderCatalogueSnapshot = {
          providerId: normalizedId,
          displayName,
          status: 'not_configured',
          models: [],
          isStale: false,
          fromCache: false,
          error: {
            code: 'missing_api_key',
            message: `${displayName} API key is not configured${
              metadata.apiKeyEnvVar ? ` (set ${metadata.apiKeyEnvVar})` : ''
            }.`,
          },
        };
        this.snapshots.set(normalizedId, unconfiguredSnapshot);
        return unconfiguredSnapshot;
      }

      const freshSnapshot: ProviderCatalogueSnapshot = {
        providerId: normalizedId,
        displayName,
        status: 'connected',
        models: cached.models,
        fetchedAt: cached.fetchedAt,
        ...(cached.etag ? { etag: cached.etag } : {}),
        isStale: false,
        fromCache: true,
      };
      this.snapshots.set(normalizedId, freshSnapshot);
      return freshSnapshot;
    }

    const dedupKey = `${normalizedId}:${forceRefresh ? 'force' : 'normal'}`;
    const existingPromise = this.inFlight.get(dedupKey);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = this.fetchAndCacheProvider(
      providerConfig,
      metadata,
      cached,
      options.signal,
    ).finally(() => {
      if (this.inFlight.get(dedupKey) === promise) {
        this.inFlight.delete(dedupKey);
      }
    });

    this.inFlight.set(dedupKey, promise);
    return promise;
  }

  async getAllProviderModels(
    options: GetAllProviderModelsOptions = {},
  ): Promise<ProviderCatalogueSnapshot[]> {
    const targetIds = options.providerIds?.length
      ? options.providerIds.map(normalizeProviderId)
      : this.listKnownProviderIds();

    const settled = await Promise.allSettled(
      targetIds.map((id) => this.getProviderModels(id, options)),
    );

    return settled.map((result, index) => {
      const id = targetIds[index];
      if (result.status === 'fulfilled') {
        return result.value;
      }
      const err = classifyNetworkDiscoveryError(id, result.reason);
      const displayName = this.getProviderMetadata(id)?.displayName ?? id;
      const fallback: ProviderCatalogueSnapshot = {
        providerId: id,
        displayName,
        status: 'unavailable',
        models: [],
        isStale: false,
        fromCache: false,
        error: {
          code: err.code,
          message: err.message,
          status: err.status,
          retryAfterMs: err.retryAfterMs,
        },
      };
      this.snapshots.set(id, fallback);
      return fallback;
    });
  }

  async refreshProvider(
    providerId: string,
    signal?: AbortSignal,
  ): Promise<ProviderCatalogueSnapshot> {
    return this.getProviderModels(providerId, { forceRefresh: true, signal });
  }

  async refreshAll(
    signal?: AbortSignal,
    providerIds?: string[],
  ): Promise<ProviderCatalogueSnapshot[]> {
    return this.getAllProviderModels({
      forceRefresh: true,
      signal,
      providerIds,
    });
  }

  async invalidateCache(providerId?: string): Promise<void> {
    if (providerId) {
      this.snapshots.delete(normalizeProviderId(providerId));
    } else {
      this.snapshots.clear();
    }
    await this.cache.invalidate(providerId);
  }

  private async resolveKeyForProvider(
    providerConfig: OpenAICompatibleProviderConfig,
  ) {
    return resolveProviderApiKey(providerConfig.id, {
      env: this.env,
      providerConfigApiKey: providerConfig.apiKey,
      skipStorage: this.skipCredentialStorage,
    });
  }

  private getAdapter(providerId: string): ProviderDiscoveryAdapter {
    const normalizedId = normalizeProviderId(providerId);
    return (
      this.customAdapters[normalizedId] ?? createDiscoveryAdapter(normalizedId)
    );
  }

  private async fetchAndCacheProvider(
    providerConfig: OpenAICompatibleProviderConfig,
    metadata: ProviderMetadata | undefined,
    cached: CachedProviderCatalogue | null,
    signal?: AbortSignal,
  ): Promise<ProviderCatalogueSnapshot> {
    const providerId = providerConfig.id;
    const displayName = metadata?.displayName ?? providerId;

    const keyResolution = await this.resolveKeyForProvider(providerConfig);
    if (metadata?.requiresApiKey && !keyResolution.apiKey) {
      const snapshot: ProviderCatalogueSnapshot = {
        providerId,
        displayName,
        status: 'not_configured',
        models: [],
        isStale: false,
        fromCache: false,
        error: {
          code: 'missing_api_key',
          message: `${displayName} API key is not configured${
            metadata.apiKeyEnvVar ? ` (set ${metadata.apiKeyEnvVar})` : ''
          }.`,
        },
      };
      this.snapshots.set(providerId, snapshot);
      return snapshot;
    }

    if (metadata && !metadata.supportsLiveDiscovery) {
      const snapshot: ProviderCatalogueSnapshot = {
        providerId,
        displayName,
        status: 'unavailable',
        models: [],
        isStale: false,
        fromCache: false,
        error: {
          code: 'unsupported_discovery_endpoint',
          message: `Provider "${providerId}" does not support model discovery.`,
        },
      };
      this.snapshots.set(providerId, snapshot);
      return snapshot;
    }

    const adapter = this.getAdapter(providerId);
    try {
      const result = await adapter.discover({
        providerId,
        baseUrl: providerConfig.baseUrl,
        apiKey: keyResolution.apiKey,
        headers: providerConfig.headers,
        modelsPath: providerConfig.compatibility?.modelsPath,
        etag: cached?.etag,
        timeoutMs: this.timeoutMs,
        signal,
        fetchImpl: this.fetchImpl,
      });

      const now = Date.now();
      if (result.notModified && cached) {
        const updatedCache = await this.cache
          .write(providerId, cached.models, {
            fetchedAt: now,
            etag: result.etag ?? cached.etag,
          })
          .catch(() => cached);
        const snapshot: ProviderCatalogueSnapshot = {
          providerId,
          displayName,
          status: 'connected',
          models: updatedCache.models,
          fetchedAt: updatedCache.fetchedAt,
          ...(updatedCache.etag ? { etag: updatedCache.etag } : {}),
          isStale: false,
          fromCache: false,
        };
        this.snapshots.set(providerId, snapshot);
        return snapshot;
      }

      // Never silently overwrite a previously valid non-empty cache with an empty response.
      if (result.emptyCatalogue && cached && cached.models.length > 0) {
        const snapshot: ProviderCatalogueSnapshot = {
          providerId,
          displayName,
          status: 'stale',
          models: cached.models,
          fetchedAt: cached.fetchedAt,
          ...(cached.etag ? { etag: cached.etag } : {}),
          isStale: true,
          fromCache: true,
          error: {
            code: 'empty_catalogue',
            message: `${displayName} returned an empty model catalogue; keeping previous cached catalogue.`,
          },
        };
        this.snapshots.set(providerId, snapshot);
        return snapshot;
      }

      await this.cache
        .write(providerId, result.models, {
          fetchedAt: now,
          etag: result.etag,
        })
        .catch(() => undefined);

      const snapshot: ProviderCatalogueSnapshot = {
        providerId,
        displayName,
        status: 'connected',
        models: result.models,
        fetchedAt: now,
        ...(result.etag ? { etag: result.etag } : {}),
        isStale: false,
        fromCache: false,
        ...(result.emptyCatalogue
          ? {
              error: {
                code: 'empty_catalogue',
                message: `${displayName} returned an empty model catalogue.`,
              },
            }
          : {}),
      };
      this.snapshots.set(providerId, snapshot);
      return snapshot;
    } catch (error) {
      const err =
        error instanceof ProviderDiscoveryError
          ? error
          : classifyNetworkDiscoveryError(
              providerId,
              error,
              keyResolution.apiKey,
            );

      const isAuthFailure =
        err.code === 'invalid_credentials' ||
        err.code === 'insufficient_permissions' ||
        err.code === 'missing_api_key';

      const status: ProviderConnectionStatus =
        err.code === 'missing_api_key'
          ? 'not_configured'
          : isAuthFailure
            ? 'auth_failed'
            : cached
              ? 'stale'
              : 'unavailable';

      // Preserve previously valid cache on transient/offline failure.
      const snapshot: ProviderCatalogueSnapshot = {
        providerId,
        displayName,
        status,
        models: !isAuthFailure && cached ? cached.models : [],
        ...(!isAuthFailure && cached ? { fetchedAt: cached.fetchedAt } : {}),
        ...(!isAuthFailure && cached?.etag ? { etag: cached.etag } : {}),
        isStale: !isAuthFailure && Boolean(cached),
        fromCache: !isAuthFailure && Boolean(cached),
        error: {
          code: err.code,
          message: err.message,
          ...(err.status !== undefined ? { status: err.status } : {}),
          ...(err.retryAfterMs !== undefined
            ? { retryAfterMs: err.retryAfterMs }
            : {}),
        },
      };
      this.snapshots.set(providerId, snapshot);
      return snapshot;
    }
  }
}
