/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: MIT
 */

export type WebRendererMode = 'http' | 'auto' | 'lightpanda';

export type PageRendererId = 'lightpanda';

export interface RenderedPage {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  content: string;
  renderer: PageRendererId;
}

export interface LightpandaConfig {
  executable: string;
  timeoutMs: number;
  maxOutputBytes: number;
}

export interface WebConfig {
  renderer: WebRendererMode;
  /**
   * When true, standard WebFetch runs an explicit summarizer-model request
   * over the retrieved content. When false (default), WebFetch returns the
   * bounded retrieved content directly to the requesting agent, avoiding an
   * extra model round trip on every fetch.
   */
  summarize: boolean;
  lightpanda: LightpandaConfig;
}

export interface WebConfigInput {
  renderer?: string;
  summarize?: boolean;
  lightpanda?: {
    executable?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
  };
}

export const DEFAULT_WEB_RENDERER_MODE: WebRendererMode = 'auto';
export const DEFAULT_WEB_SUMMARIZE = false;
export const DEFAULT_LIGHTPANDA_EXECUTABLE = 'lightpanda';
export const DEFAULT_LIGHTPANDA_TIMEOUT_MS = 20_000;
export const MIN_LIGHTPANDA_TIMEOUT_MS = 1_000;
export const MAX_LIGHTPANDA_TIMEOUT_MS = 120_000;
export const DEFAULT_LIGHTPANDA_MAX_OUTPUT_BYTES = 250_000;
export const MIN_LIGHTPANDA_MAX_OUTPUT_BYTES = 1_024;
export const MAX_LIGHTPANDA_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

function isWebRendererMode(value: unknown): value is WebRendererMode {
  return value === 'http' || value === 'auto' || value === 'lightpanda';
}

function clampBoundedInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.floor(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

/**
 * Normalizes and bounds web rendering settings into a safe runtime configuration.
 */
export function normalizeWebConfig(raw?: WebConfigInput): WebConfig {
  const renderer = isWebRendererMode(raw?.renderer)
    ? raw.renderer
    : DEFAULT_WEB_RENDERER_MODE;

  const rawExecutable = raw?.lightpanda?.executable;
  const executable =
    typeof rawExecutable === 'string'
      ? rawExecutable.trim()
      : DEFAULT_LIGHTPANDA_EXECUTABLE;

  const timeoutMs = clampBoundedInt(
    raw?.lightpanda?.timeoutMs,
    DEFAULT_LIGHTPANDA_TIMEOUT_MS,
    MIN_LIGHTPANDA_TIMEOUT_MS,
    MAX_LIGHTPANDA_TIMEOUT_MS,
  );

  const maxOutputBytes = clampBoundedInt(
    raw?.lightpanda?.maxOutputBytes,
    DEFAULT_LIGHTPANDA_MAX_OUTPUT_BYTES,
    MIN_LIGHTPANDA_MAX_OUTPUT_BYTES,
    MAX_LIGHTPANDA_MAX_OUTPUT_BYTES,
  );

  return {
    renderer,
    summarize: raw?.summarize === true,
    lightpanda: {
      executable,
      timeoutMs,
      maxOutputBytes,
    },
  };
}
