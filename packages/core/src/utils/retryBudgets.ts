/**
 * Layered retry budgets for the model request path.
 *
 * Retries in M31A happen at three nested levels:
 *
 * 1. `request` - the per-call `retryWithBackoff` loop (connection failures,
 *    rate limits, 5xx).
 * 2. `stream_recovery` - a failed/empty stream is re-issued, optionally with
 *    a nudge appended to the conversation.
 * 3. `whole_turn` - a turn that failed with a transient provider error before
 *    producing any visible content is re-issued from scratch.
 *
 * Nested loops multiply:ten request attempts inside ten stream attempts is a
 * hundred API calls. This module replaces multiplication with *allocation*:
 * every layer draws from one shared pool of retry tokens, so the total number
 * of extra requests is bounded by `totalRetries`, never by the product of the
 * per-layer budgets. Recovery nudges get their own one-shot budget and, once
 * used, explicitly "stand down" so they cannot stack on another layer.
 */

import type { RetryErrorClass } from './retryErrorClassification.js';

export type RetryLayer =
  | 'request'
  | 'stream_recovery'
  | 'whole_turn'
  | 'recovery_nudge';

/** Stable iteration order used by the allocator (deterministic, not a hook). */
export const RETRY_LAYERS: readonly RetryLayer[] = [
  'request',
  'stream_recovery',
  'whole_turn',
  'recovery_nudge',
];

export interface RetryBudgetConfig {
  /** Shared cap on the number of *retries* (not attempts) for one logical turn. */
  totalRetries: number;
  /** Per-layer caps. These are upper bounds, never additive guarantees. */
  maxRetries: Readonly<Record<RetryLayer, number>>;
}

export const DEFAULT_RETRY_BUDGET_CONFIG: Readonly<RetryBudgetConfig> = {
  // 1 initial request + 19 retries maximum, no matter how layers nest.
  totalRetries: 19,
  maxRetries: {
    // 11 total request attempts (1 initial + 10 retries, matches DEFAULT_MAX_ATTEMPTS = 11).
    request: 10,
    // 4 total stream attempts (matches MID_STREAM_RETRY_OPTIONS.maxAttempts).
    stream_recovery: 3,
    // A whole turn with no visible content may be re-issued up to 3 times.
    whole_turn: 3,
    // At most 3 nudges across all recovery strategies.
    recovery_nudge: 3,
  },
};

/**
 * Pure allocation of per-layer retry caps. The returned caps always sum to at
 * most `totalRetries`, which is the property that prevents layer multiplication.
 */
export function allocateRetryBudgets(
  config: Partial<RetryBudgetConfig> = {},
): Readonly<Record<RetryLayer, number>> {
  const totalRetries = Math.max(
    0,
    Math.floor(config.totalRetries ?? DEFAULT_RETRY_BUDGET_CONFIG.totalRetries),
  );
  const requested = config.maxRetries ?? DEFAULT_RETRY_BUDGET_CONFIG.maxRetries;

  const result: Record<RetryLayer, number> = {
    request: 0,
    stream_recovery: 0,
    whole_turn: 0,
    recovery_nudge: 0,
  };

  let remaining = totalRetries;
  for (const layer of RETRY_LAYERS) {
    const requestedForLayer = Math.max(
      0,
      Math.floor(
        requested[layer] ?? DEFAULT_RETRY_BUDGET_CONFIG.maxRetries[layer],
      ),
    );
    const granted = Math.min(requestedForLayer, remaining);
    result[layer] = granted;
    remaining -= granted;
  }
  return result;
}

export interface RetryBudgetSnapshot {
  totalRetries: number;
  remainingRetries: number;
  spentRetries: number;
  caps: Readonly<Record<RetryLayer, number>>;
  used: Readonly<Record<RetryLayer, number>>;
  stoodDown: readonly RetryLayer[];
}

/**
 * Mutable counter for one logical turn. Create a fresh budget per turn; do not
 * share it across unrelated prompts or the global budget would starve later
 * turns.
 */
export class RetryBudget {
  private readonly caps: Readonly<Record<RetryLayer, number>>;
  private readonly usedRetries: Record<RetryLayer, number> = {
    request: 0,
    stream_recovery: 0,
    whole_turn: 0,
    recovery_nudge: 0,
  };
  private readonly stoodDownLayers = new Set<RetryLayer>();
  private spentRetries = 0;

  constructor(config: Partial<RetryBudgetConfig> = {}) {
    this.caps = allocateRetryBudgets(config);
  }

  get totalRetries(): number {
    return (
      this.caps.request +
      this.caps.stream_recovery +
      this.caps.whole_turn +
      this.caps.recovery_nudge
    );
  }

  get remainingRetries(): number {
    return Math.max(0, this.totalRetries - this.spentRetries);
  }

  cap(layer: RetryLayer): number {
    return this.caps[layer];
  }

  used(layer: RetryLayer): number {
    return this.usedRetries[layer];
  }

  isStoodDown(layer: RetryLayer): boolean {
    return this.stoodDownLayers.has(layer);
  }

  canRetry(layer: RetryLayer): boolean {
    return (
      !this.isStoodDown(layer) &&
      this.remainingRetries > 0 &&
      this.usedRetries[layer] < this.caps[layer]
    );
  }

  /**
   * Consume one retry token from `layer`. Returns false (and consumes nothing)
   * when the layer is exhausted, stood down, or the shared pool is empty.
   */
  recordRetry(layer: RetryLayer): boolean {
    if (!this.canRetry(layer)) {
      return false;
    }
    this.usedRetries[layer] += 1;
    this.spentRetries += 1;
    return true;
  }

  /**
   * A recovery strategy that has already had its chance yields to the rest of
   * the run. This is the "stand down" rule: a forced compaction / max-tokens
   * nudge never grants extra retries on top of the layers that also fired.
   */
  standDown(layer: RetryLayer): void {
    this.stoodDownLayers.add(layer);
  }

  snapshot(): RetryBudgetSnapshot {
    return {
      totalRetries: this.totalRetries,
      remainingRetries: this.remainingRetries,
      spentRetries: this.spentRetries,
      caps: { ...this.caps },
      used: { ...this.usedRetries },
      stoodDown: [...this.stoodDownLayers],
    };
  }
}

export function createRetryBudget(
  config?: Partial<RetryBudgetConfig>,
): RetryBudget {
  return new RetryBudget(config);
}

/**
 * Cap the request layer's attempts by the *remaining shared* retry tokens.
 * This is the concrete non-multiplication step: retries already spent by the
 * stream/whole-turn layers reduce the request layer's allowance instead of
 * being multiplied by it.
 */
export function boundedRequestAttempts(
  configuredAttempts: number,
  budget: Pick<RetryBudget, 'remainingRetries'>,
): number {
  const configured = Math.max(1, Math.floor(configuredAttempts));
  return Math.max(1, Math.min(configured, budget.remainingRetries + 1));
}

/**
 * True when a streamed response chunk contains something the user could see
 * (text, a tool call, or media). Reasoning/thought parts alone are discarded
 * with a failed attempt and therefore do not block a whole-turn retry.
 *
 * Pure and structural: no SDK types are required.
 */
function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function hasVisibleContentInResponse(value: unknown): boolean {
  if (!isObjectLike(value) || !('candidates' in value)) {
    return false;
  }
  const candidates = value['candidates'];
  if (!Array.isArray(candidates)) {
    return false;
  }
  for (const candidate of candidates) {
    if (!isObjectLike(candidate)) {
      continue;
    }
    const parts =
      'parts' in candidate
        ? candidate['parts']
        : 'content' in candidate && isObjectLike(candidate['content'])
          ? candidate['content']['parts']
          : undefined;
    if (!Array.isArray(parts)) {
      continue;
    }
    for (const part of parts) {
      if (!isObjectLike(part)) {
        continue;
      }
      const text = part['text'];
      if (
        typeof text === 'string' &&
        text.length > 0 &&
        part['thought'] !== true
      ) {
        return true;
      }
      if (
        'functionCall' in part ||
        'functionResponse' in part ||
        'inlineData' in part ||
        'fileData' in part
      ) {
        return true;
      }
    }
  }
  return false;
}

export interface RetryLayerSelection {
  errorClass: RetryErrorClass;
  isInvalidStreamError: boolean;
  /** True when the failed attempt already emitted non-reasoning content. */
  hasVisibleContent: boolean;
}

/**
 * Decide which layer (if any) owns a retry.
 *
 * - Invalid/empty streams are always `stream_recovery` content retries.
 * - Provider failures are only eligible for the new `whole_turn` layer when
 *   they are transient **and** the failed attempt showed nothing: re-streaming
 *   visible text would duplicate output the user has already seen.
 * - Transient failures after visible content keep M31A's legacy
 *   `stream_recovery` path so existing behavior is preserved.
 * - Auth, context-overflow and other client errors are terminal here; their
 *   one-shot nudge/recovery is decided separately by `decideRecoveryNudge`.
 */
export function selectRetryLayer(
  selection: RetryLayerSelection,
): RetryLayer | undefined {
  if (selection.isInvalidStreamError) {
    return 'stream_recovery';
  }
  if (selection.errorClass !== 'transient') {
    return undefined;
  }
  return selection.hasVisibleContent ? 'stream_recovery' : 'whole_turn';
}

export type RecoveryNudgeKind = 'max_tokens' | 'context_window';

export const MAX_TOKENS_NUDGE_MESSAGE =
  '[System: Your previous response was cut off at the output-token limit before finishing. Keep the next response concise: take one small step at a time and split large writes or long command output across multiple tool calls.]';

export const CONTEXT_WINDOW_COMPACTION_NUDGE_MESSAGE =
  '[System: The previous request exceeded the model context window. Continue from the truncated conversation and keep the next response short; do not repeat earlier content.]';

export interface RecoveryNudgeSelection {
  error: unknown;
  errorClass: RetryErrorClass;
  isInvalidStreamError: boolean;
  invalidStreamType?: string;
  alreadyApplied: ReadonlySet<RecoveryNudgeKind>;
}

/**
 * Choose a one-shot recovery nudge. Returning `undefined` means there is no
 * useful nudge (or it already fired), so the caller must not spend another
 * retry token on it.
 */
export function decideRecoveryNudge(
  selection: RecoveryNudgeSelection,
): RecoveryNudgeKind | undefined {
  if (
    selection.isInvalidStreamError &&
    selection.invalidStreamType === 'MAX_TOKENS_EXCEEDED' &&
    !selection.alreadyApplied.has('max_tokens')
  ) {
    return 'max_tokens';
  }
  if (
    selection.errorClass === 'context_window_exceeded' &&
    !selection.alreadyApplied.has('context_window')
  ) {
    return 'context_window';
  }
  return undefined;
}

export function recoveryNudgeMessage(kind: RecoveryNudgeKind): string {
  return kind === 'max_tokens'
    ? MAX_TOKENS_NUDGE_MESSAGE
    : CONTEXT_WINDOW_COMPACTION_NUDGE_MESSAGE;
}
