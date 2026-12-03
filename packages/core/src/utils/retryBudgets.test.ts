import { describe, it, expect } from 'vitest';
import {
  allocateRetryBudgets,
  boundedRequestAttempts,
  createRetryBudget,
  decideRecoveryNudge,
  hasVisibleContentInResponse,
  recoveryNudgeMessage,
  selectRetryLayer,
  RETRY_LAYERS,
  type RetryLayer,
} from './retryBudgets.js';

describe('allocateRetryBudgets', () => {
  it('never grants more retries in total than the shared budget', () => {
    const caps = allocateRetryBudgets();
    const sum = RETRY_LAYERS.reduce((total, layer) => total + caps[layer], 0);
    expect(sum).toBe(19);
    expect(caps.request).toBe(10);
    expect(caps.stream_recovery).toBe(3);
    expect(caps.whole_turn).toBe(3);
  });

  it('truncates per-layer caps instead of multiplying them', () => {
    const caps = allocateRetryBudgets({
      totalRetries: 4,
      maxRetries: {
        request: 10,
        stream_recovery: 10,
        whole_turn: 10,
        recovery_nudge: 10,
      },
    });
    const sum = RETRY_LAYERS.reduce((total, layer) => total + caps[layer], 0);
    expect(sum).toBe(4);
    expect(caps.request).toBe(4);
    expect(caps.stream_recovery).toBe(0);
  });

  it('handles zero and negative budgets safely', () => {
    const zero = allocateRetryBudgets({ totalRetries: 0 });
    expect(RETRY_LAYERS.every((layer) => zero[layer] === 0)).toBe(true);
    const negative = allocateRetryBudgets({ totalRetries: -5 });
    expect(RETRY_LAYERS.every((layer) => negative[layer] === 0)).toBe(true);
  });
});

describe('RetryBudget accounting', () => {
  it('bounds nested retries by the shared total, not by their product', () => {
    const budget = createRetryBudget();
    // Simulate the nested loops: 4 stream attempts, each willing to spend the
    // full request-layer budget of 11 attempts (10 retries).
    let apiCalls = 1;
    for (let streamAttempt = 0; streamAttempt < 4; streamAttempt++) {
      for (let requestAttempt = 0; requestAttempt < 11; requestAttempt++) {
        if (requestAttempt === 0) {
          apiCalls += 1;
          continue;
        }
        if (!budget.canRetry('request')) break;
        expect(budget.recordRetry('request')).toBe(true);
        apiCalls += 1;
      }
      if (streamAttempt < 3 && budget.canRetry('stream_recovery')) {
        budget.recordRetry('stream_recovery');
        apiCalls += 1;
      }
    }

    // 10 request + 3 stream retries were actually spent: the product of the
    // per-layer caps (10 * 3) was never reachable because both draw from the
    // same pool and each layer stops at its own cap.
    expect(budget.snapshot().spentRetries).toBe(13);
    expect(budget.snapshot().spentRetries).toBeLessThanOrEqual(
      budget.totalRetries,
    );
    expect(apiCalls).toBeLessThanOrEqual(budget.totalRetries + 1);
    expect(budget.remainingRetries).toBe(6);
    // The whole-turn layer still has budget in the shared pool.
    expect(budget.recordRetry('whole_turn')).toBe(true);
  });

  it('respects per-layer caps independently of the shared pool', () => {
    const budget = createRetryBudget();
    for (let i = 0; i < 3; i++) {
      expect(budget.recordRetry('stream_recovery')).toBe(true);
    }
    expect(budget.canRetry('stream_recovery')).toBe(false);
    expect(budget.recordRetry('stream_recovery')).toBe(false);
    // Other layers may still draw from the remaining shared tokens.
    expect(budget.canRetry('whole_turn')).toBe(true);
  });

  it('caps request-layer attempts by the remaining shared budget', () => {
    const budget = createRetryBudget({ totalRetries: 4 });
    // 1 initial attempt + all 4 remaining retry tokens.
    expect(boundedRequestAttempts(10, budget)).toBe(5);
    budget.recordRetry('request');
    expect(boundedRequestAttempts(10, budget)).toBe(4);
    for (let i = 0; i < 3; i++) {
      budget.recordRetry('request');
    }
    // Exhausted budget: a single attempt only, never 10 more.
    expect(boundedRequestAttempts(10, budget)).toBe(1);
    expect(boundedRequestAttempts(0, budget)).toBe(1);
  });

  it('stands a recovery layer down so it cannot multiply with others', () => {
    const budget = createRetryBudget();
    budget.standDown('whole_turn');
    expect(budget.canRetry('whole_turn')).toBe(false);
    expect(budget.recordRetry('whole_turn')).toBe(false);
    expect(budget.canRetry('stream_recovery')).toBe(true);
    expect(budget.snapshot().stoodDown).toEqual(['whole_turn']);
  });
});

describe('selectRetryLayer', () => {
  it('uses whole-turn retries only for transient errors with no visible content', () => {
    expect(
      selectRetryLayer({
        errorClass: 'transient',
        isInvalidStreamError: false,
        hasVisibleContent: false,
      }),
    ).toBe('whole_turn');
    expect(
      selectRetryLayer({
        errorClass: 'transient',
        isInvalidStreamError: false,
        hasVisibleContent: true,
      }),
    ).toBe('stream_recovery');
  });

  it('routes invalid streams to stream recovery and terminal errors nowhere', () => {
    expect(
      selectRetryLayer({
        errorClass: 'non_retryable',
        isInvalidStreamError: true,
        hasVisibleContent: false,
      }),
    ).toBe('stream_recovery');
    for (const errorClass of ['auth', 'context_window_exceeded'] as const) {
      expect(
        selectRetryLayer({
          errorClass,
          isInvalidStreamError: false,
          hasVisibleContent: false,
        }),
      ).toBeUndefined();
    }
  });
});

describe('hasVisibleContentInResponse', () => {
  it('detects text, tool calls and media but ignores thoughts', () => {
    expect(
      hasVisibleContentInResponse({
        candidates: [{ content: { parts: [{ text: 'hello' }] } }],
      }),
    ).toBe(true);
    expect(
      hasVisibleContentInResponse({
        candidates: [
          { content: { parts: [{ thought: true, text: 'reasoning' }] } },
        ],
      }),
    ).toBe(false);
    expect(
      hasVisibleContentInResponse({
        candidates: [{ content: { parts: [{ functionCall: {} }] } }],
      }),
    ).toBe(true);
    expect(
      hasVisibleContentInResponse({
        candidates: [{ content: { parts: [{ text: '' }] } }],
      }),
    ).toBe(false);
    expect(hasVisibleContentInResponse(undefined)).toBe(false);
  });
});

describe('decideRecoveryNudge', () => {
  it('grants each nudge once and stands down afterwards', () => {
    const applied = new Set<'max_tokens' | 'context_window'>();
    expect(
      decideRecoveryNudge({
        error: new Error('max tokens'),
        errorClass: 'non_retryable',
        isInvalidStreamError: true,
        invalidStreamType: 'MAX_TOKENS_EXCEEDED',
        alreadyApplied: applied,
      }),
    ).toBe('max_tokens');
    applied.add('max_tokens');
    expect(
      decideRecoveryNudge({
        error: new Error('max tokens'),
        errorClass: 'non_retryable',
        isInvalidStreamError: true,
        invalidStreamType: 'MAX_TOKENS_EXCEEDED',
        alreadyApplied: applied,
      }),
    ).toBeUndefined();
    expect(recoveryNudgeMessage('max_tokens')).toContain('concise');
  });

  it('offers forced compaction only for a context-window overflow', () => {
    const applied = new Set<'max_tokens' | 'context_window'>();
    expect(
      decideRecoveryNudge({
        error: { status: 400, message: 'context length exceeded' },
        errorClass: 'context_window_exceeded',
        isInvalidStreamError: false,
        alreadyApplied: applied,
      }),
    ).toBe('context_window');
    applied.add('context_window');
    expect(
      decideRecoveryNudge({
        error: { status: 400, message: 'context length exceeded' },
        errorClass: 'context_window_exceeded',
        isInvalidStreamError: false,
        alreadyApplied: applied,
      }),
    ).toBeUndefined();
    expect(recoveryNudgeMessage('context_window')).toContain('context window');
  });

  it('does not nudge auth or generic client errors', () => {
    expect(
      decideRecoveryNudge({
        error: { status: 401 },
        errorClass: 'auth',
        isInvalidStreamError: false,
        alreadyApplied: new Set(),
      }),
    ).toBeUndefined();
  });
});

describe('re-export surface', () => {
  it('exposes the classifier and budgets from the retry entry point', async () => {
    const retry = await import('./retry.js');
    expect(typeof retry.classifyRetryError).toBe('function');
    expect(typeof retry.createRetryBudget).toBe('function');
    expect(typeof retry.allocateRetryBudgets).toBe('function');
    expect(typeof retry.RetryBudget).toBe('function');
    const caps: Record<RetryLayer, number> = retry.allocateRetryBudgets();
    expect(caps.whole_turn).toBe(3);
  });
});
