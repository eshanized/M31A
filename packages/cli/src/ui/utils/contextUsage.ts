import { tokenLimit } from '@m31a/core';
import { formatCompactTokenCount } from './formatters.js';

export interface ContextUsage {
  /** Tokens used by the current prompt context. */
  used: number;
  /**
   * Effective context-window capacity, or null when it cannot be
   * determined reliably (missing model or a non-finite/non-positive limit).
   */
  total: number | null;
  /** Remaining capacity clamped to zero, or null when total is unknown. */
  remaining: number | null;
  /** Used fraction of total; over-capacity usage remains greater than 1. */
  percentage: number;
}

function resolveContextWindowLimit(
  model: string | undefined,
  contextWindowOverride?: number,
): number | null {
  if (!model || typeof model !== 'string' || model.length === 0) {
    return null;
  }
  const limit = tokenLimit(model, contextWindowOverride);
  return Number.isFinite(limit) && limit > 0 ? limit : null;
}

/**
 * Derives used/total/remaining/percentage from the same inputs that have
 * always driven the percentage display, so the absolute figures can never
 * disagree with the percentage. Invalid prompt counts are treated as zero
 * usage, and an unusable limit yields no total rather than a fabricated or
 * NaN/infinite one.
 */
export function getContextUsage(
  promptTokenCount: number,
  model: string | undefined,
  contextWindowOverride?: number,
): ContextUsage {
  const used = Number.isFinite(promptTokenCount)
    ? Math.max(0, promptTokenCount)
    : 0;
  const total = resolveContextWindowLimit(model, contextWindowOverride);
  return {
    used,
    total,
    remaining: total === null ? null : Math.max(0, total - used),
    percentage: total === null ? 0 : used / total,
  };
}

export function getContextUsagePercentage(
  promptTokenCount: number,
  model: string | undefined,
  contextWindowOverride?: number,
): number {
  return getContextUsage(promptTokenCount, model, contextWindowOverride)
    .percentage;
}

export function isContextUsageHigh(
  promptTokenCount: number,
  model: string | undefined,
  threshold = 0.6,
  contextWindowOverride?: number,
): boolean {
  return (
    getContextUsagePercentage(promptTokenCount, model, contextWindowOverride) >
    threshold
  );
}

/**
 * Formats context usage for a single-line cell of the given available
 * width, degrading from "used / total (pct) remaining left" down to the
 * bare percentage so text is omitted instead of overflowing. When absolute
 * figures are unavailable (unknown total or showAbsolute disabled), only
 * the percentage is shown, preserving the legacy "% used" label where the
 * full-label width allows it.
 */
export function formatContextUsage(
  usage: ContextUsage,
  availableWidth: number,
  options?: {
    showAbsolute?: boolean;
    fullLabel?: boolean;
    showRemaining?: boolean;
  },
): string {
  const percentageUsed = (usage.percentage * 100).toFixed(0);
  const percentText = `${percentageUsed}%`;

  if (
    options?.showAbsolute === false ||
    usage.total === null ||
    usage.remaining === null
  ) {
    return options?.fullLabel ? `${percentText} used` : percentText;
  }

  const usedText = formatCompactTokenCount(usage.used);
  const totalText = formatCompactTokenCount(usage.total);
  const remainingText = formatCompactTokenCount(usage.remaining);
  const candidates = [
    ...(options?.showRemaining === false
      ? []
      : [`${usedText} / ${totalText} (${percentText}) ${remainingText} left`]),
    `${usedText} / ${totalText} (${percentText})`,
    `${usedText}/${totalText}`,
    percentText,
  ];
  const width = Number.isFinite(availableWidth)
    ? Math.max(0, availableWidth)
    : 0;
  return (
    candidates.find((candidate) => candidate.length <= width) ?? percentText
  );
}
