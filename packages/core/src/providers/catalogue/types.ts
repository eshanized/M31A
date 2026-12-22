/**
 * Normalized model catalogue types independent of UI and ModelConfigService.
 */

import type { ProviderErrorCode } from '../errors.js';

export type ModelAvailabilityState = 'live' | 'catalog_only' | 'unavailable';

export type ModelLifecycleStatus =
  'active' | 'preview' | 'deprecated' | 'unknown';

export interface DiscoveredModelCapabilities {
  toolCalling?: boolean;
  streaming?: boolean;
  reasoning?: boolean;
  vision?: boolean;
  jsonMode?: boolean;
  audio?: boolean;
}

export interface DiscoveredModelPricing {
  inputPerMillion?: number;
  outputPerMillion?: number;
  requestFee?: number;
  currency: string;
  /** True only when authoritative provider metadata confirms zero cost. */
  isFree?: boolean;
}

export interface DiscoveredModel {
  id: string;
  providerId: string;

  name?: string;
  description?: string;
  family?: string;

  contextLength?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;

  inputModalities?: string[];
  outputModalities?: string[];

  capabilities: DiscoveredModelCapabilities;

  pricing?: DiscoveredModelPricing;

  status?: ModelLifecycleStatus;
  availability?: ModelAvailabilityState;
  ownedBy?: string;
  supportedParameters?: string[];

  discoveredAt: number;
}

export type ProviderConnectionStatus =
  'connected' | 'not_configured' | 'auth_failed' | 'unavailable' | 'stale';

export interface ProviderCatalogueErrorInfo {
  code: ProviderErrorCode;
  message: string;
  status?: number;
  retryAfterMs?: number;
}

export interface ProviderCatalogueSnapshot {
  providerId: string;
  displayName: string;
  status: ProviderConnectionStatus;
  models: DiscoveredModel[];
  fetchedAt?: number;
  etag?: string;
  isStale: boolean;
  fromCache: boolean;
  error?: ProviderCatalogueErrorInfo;
}

export interface DiscoveryAdapterContext {
  providerId: string;
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  /** Override path for model discovery (defaults to `/models`). */
  modelsPath?: string;
  etag?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Optional override for external metadata catalog fetches (e.g. models.dev) in tests. */
  enrichmentFetchImpl?: typeof fetch;
  now?: number;
}

export interface DiscoveryAdapterResult {
  models: DiscoveredModel[];
  etag?: string;
  notModified?: boolean;
  emptyCatalogue?: boolean;
  malformedEntriesSkipped?: number;
}

export interface ProviderDiscoveryAdapter {
  readonly providerId: string;
  discover(context: DiscoveryAdapterContext): Promise<DiscoveryAdapterResult>;
}
