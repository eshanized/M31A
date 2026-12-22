/**
 * Persistent provider-specific model catalogue cache.
 *
 * Uses atomic writes in the M31A runtime cache directory so temporary
 * discovery failures never corrupt or erase previously valid catalogues.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { Storage } from '../../config/storage.js';
import { normalizeProviderId } from '../types.js';
import type { DiscoveredModel } from './types.js';

export const DEFAULT_CATALOGUE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_CACHED_MODELS_PER_PROVIDER = 5_000;
const CACHE_SCHEMA_VERSION = 3;

export interface CachedProviderCatalogue {
  version: number;
  providerId: string;
  fetchedAt: number;
  etag?: string;
  models: DiscoveredModel[];
}

export interface ModelCatalogueCacheOptions {
  cacheDir?: string;
  ttlMs?: number;
  maxModelsPerProvider?: number;
}

function sanitizeProviderFilename(providerId: string): string {
  const safe = normalizeProviderId(providerId).replace(/[^a-z0-9._-]/g, '_');
  return `${safe || 'provider'}.json`;
}

function sanitizeModelForCache(model: DiscoveredModel): DiscoveredModel {
  return {
    id: model.id,
    providerId: normalizeProviderId(model.providerId),
    ...(model.name !== undefined ? { name: model.name } : {}),
    ...(model.description !== undefined
      ? { description: model.description }
      : {}),
    ...(model.family !== undefined ? { family: model.family } : {}),
    ...(model.contextLength !== undefined
      ? { contextLength: model.contextLength }
      : {}),
    ...(model.maxInputTokens !== undefined
      ? { maxInputTokens: model.maxInputTokens }
      : {}),
    ...(model.maxOutputTokens !== undefined
      ? { maxOutputTokens: model.maxOutputTokens }
      : {}),
    ...(model.inputModalities
      ? { inputModalities: [...model.inputModalities] }
      : {}),
    ...(model.outputModalities
      ? { outputModalities: [...model.outputModalities] }
      : {}),
    capabilities: {
      ...(model.capabilities.toolCalling !== undefined
        ? { toolCalling: model.capabilities.toolCalling }
        : {}),
      ...(model.capabilities.streaming !== undefined
        ? { streaming: model.capabilities.streaming }
        : {}),
      ...(model.capabilities.reasoning !== undefined
        ? { reasoning: model.capabilities.reasoning }
        : {}),
      ...(model.capabilities.vision !== undefined
        ? { vision: model.capabilities.vision }
        : {}),
      ...(model.capabilities.jsonMode !== undefined
        ? { jsonMode: model.capabilities.jsonMode }
        : {}),
      ...(model.capabilities.audio !== undefined
        ? { audio: model.capabilities.audio }
        : {}),
    },
    ...(model.pricing
      ? {
          pricing: {
            ...(model.pricing.inputPerMillion !== undefined
              ? { inputPerMillion: model.pricing.inputPerMillion }
              : {}),
            ...(model.pricing.outputPerMillion !== undefined
              ? { outputPerMillion: model.pricing.outputPerMillion }
              : {}),
            ...(model.pricing.requestFee !== undefined
              ? { requestFee: model.pricing.requestFee }
              : {}),
            currency: model.pricing.currency,
            ...(model.pricing.isFree !== undefined
              ? { isFree: model.pricing.isFree }
              : {}),
          },
        }
      : {}),
    ...(model.status !== undefined ? { status: model.status } : {}),
    ...(model.availability !== undefined
      ? { availability: model.availability }
      : {}),
    ...(model.ownedBy !== undefined ? { ownedBy: model.ownedBy } : {}),
    ...(model.supportedParameters
      ? { supportedParameters: [...model.supportedParameters] }
      : {}),
    discoveredAt: model.discoveredAt,
  };
}

interface RawCachedPayload {
  version?: unknown;
  providerId?: unknown;
  fetchedAt?: unknown;
  etag?: unknown;
  models?: unknown;
}

interface RawCachedModel {
  id?: unknown;
  providerId?: unknown;
  capabilities?: unknown;
  discoveredAt?: unknown;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidCachedModel(value: unknown): value is DiscoveredModel {
  if (!isRecordObject(value)) {
    return false;
  }
  const obj: RawCachedModel = value;
  const id = obj.id;
  const providerId = obj.providerId;
  const capabilities = obj.capabilities;
  const discoveredAt = obj.discoveredAt;
  return (
    typeof id === 'string' &&
    id.trim().length > 0 &&
    typeof providerId === 'string' &&
    providerId.trim().length > 0 &&
    typeof capabilities === 'object' &&
    capabilities !== null &&
    typeof discoveredAt === 'number' &&
    Number.isFinite(discoveredAt)
  );
}

export class ModelCatalogueCache {
  private readonly cacheDir: string;
  readonly ttlMs: number;
  private readonly maxModelsPerProvider: number;
  private readonly memoryCache = new Map<string, CachedProviderCatalogue>();

  constructor(options: ModelCatalogueCacheOptions = {}) {
    this.cacheDir =
      options.cacheDir ??
      path.join(Storage.getGlobalRuntimeDir(), 'cache', 'model-catalogue');
    this.ttlMs = options.ttlMs ?? DEFAULT_CATALOGUE_CACHE_TTL_MS;
    this.maxModelsPerProvider =
      options.maxModelsPerProvider ?? MAX_CACHED_MODELS_PER_PROVIDER;
  }

  private getFilePath(providerId: string): string {
    return path.join(this.cacheDir, sanitizeProviderFilename(providerId));
  }

  isFresh(entry: CachedProviderCatalogue, now: number = Date.now()): boolean {
    return now - entry.fetchedAt < this.ttlMs;
  }

  async read(providerId: string): Promise<CachedProviderCatalogue | null> {
    const normalizedId = normalizeProviderId(providerId);
    const inMem = this.memoryCache.get(normalizedId);
    if (inMem) {
      return inMem;
    }

    const filePath = this.getFilePath(normalizedId);
    let rawText: string;
    try {
      rawText = await fs.promises.readFile(filePath, 'utf8');
    } catch {
      return null;
    }

    try {
      const parsed: unknown = JSON.parse(rawText);
      if (!isRecordObject(parsed)) {
        return null;
      }
      const record: RawCachedPayload = parsed;
      if (
        record.version !== CACHE_SCHEMA_VERSION ||
        record.providerId !== normalizedId ||
        typeof record.fetchedAt !== 'number' ||
        !Number.isFinite(record.fetchedAt) ||
        !Array.isArray(record.models)
      ) {
        return null;
      }

      const maxCount = Math.min(
        record.models.length,
        this.maxModelsPerProvider,
      );
      const validModels: DiscoveredModel[] = [];
      for (
        let i = 0;
        i < record.models.length && validModels.length < maxCount;
        i++
      ) {
        const rawModel: unknown = record.models[i];
        if (!isValidCachedModel(rawModel)) continue;
        const normalizedProvider = normalizeProviderId(rawModel.providerId);
        if (rawModel.providerId !== normalizedProvider) {
          rawModel.providerId = normalizedProvider;
        }
        validModels.push(rawModel);
      }

      const etag = record.etag;
      const entry: CachedProviderCatalogue = {
        version: CACHE_SCHEMA_VERSION,
        providerId: normalizedId,
        fetchedAt: record.fetchedAt,
        ...(typeof etag === 'string' && etag.trim()
          ? { etag: etag.trim() }
          : {}),
        models: validModels,
      };
      this.memoryCache.set(normalizedId, entry);
      return entry;
    } catch {
      return null;
    }
  }

  async write(
    providerId: string,
    models: DiscoveredModel[],
    options: { fetchedAt?: number; etag?: string } = {},
  ): Promise<CachedProviderCatalogue> {
    const normalizedId = normalizeProviderId(providerId);
    const entry: CachedProviderCatalogue = {
      version: CACHE_SCHEMA_VERSION,
      providerId: normalizedId,
      fetchedAt: options.fetchedAt ?? Date.now(),
      ...(options.etag ? { etag: options.etag } : {}),
      models: models
        .slice(0, this.maxModelsPerProvider)
        .map(sanitizeModelForCache),
    };

    const filePath = this.getFilePath(normalizedId);
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random()
      .toString(36)
      .slice(2, 8)}`;

    await fs.promises.mkdir(this.cacheDir, { recursive: true });
    try {
      await fs.promises.writeFile(tmpPath, JSON.stringify(entry), 'utf8');
      await fs.promises.rename(tmpPath, filePath);
      this.memoryCache.set(normalizedId, entry);
    } catch (error) {
      await fs.promises.unlink(tmpPath).catch(() => undefined);
      throw error;
    }

    return entry;
  }

  async invalidate(providerId?: string): Promise<void> {
    if (providerId) {
      const normalizedId = normalizeProviderId(providerId);
      this.memoryCache.delete(normalizedId);
      await fs.promises
        .unlink(this.getFilePath(normalizedId))
        .catch(() => undefined);
      return;
    }

    this.memoryCache.clear();
    try {
      const files = await fs.promises.readdir(this.cacheDir);
      await Promise.all(
        files
          .filter((name) => name.endsWith('.json'))
          .map((name) =>
            fs.promises
              .unlink(path.join(this.cacheDir, name))
              .catch(() => undefined),
          ),
      );
    } catch {
      // Cache directory might not exist yet.
    }
  }

  clearMemory(): void {
    this.memoryCache.clear();
  }
}
