import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../test-utils/async.js';
import { renderWithProviders } from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { OpenRouterQuotaDisplay } from './OpenRouterQuotaDisplay.js';
import { CoreEvent, coreEvents } from '@m31a/core';
import { act } from 'react';

function quotaResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const DAILY = { used: 38, limit: 50, remaining: 12 };

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Fetch stub whose responses the test resolves explicitly, in call order. */
function createFetchQueue() {
  const pending: Array<ReturnType<typeof deferred<Response>>> = [];
  const fetchMock = vi.fn(() => {
    const next = deferred<Response>();
    pending.push(next);
    return next.promise;
  });
  return {
    fetchMock,
    pendingCalls: () => pending.length,
    resolveNext(payload: unknown) {
      pending.shift()?.resolve(quotaResponse(payload));
    },
    resolveNextRaw(response: Response) {
      pending.shift()?.resolve(response);
    },
  };
}

function emitRateLimit(details: {
  limit?: number;
  remaining?: number;
  retryAfter?: string;
}) {
  act(() => {
    coreEvents.emit(CoreEvent.OpenRouterRateLimit, details);
  });
}
describe('<OpenRouterQuotaDisplay />', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('shows the API-reported daily quota and UTC reset after fetching', async () => {
    let resolveQuotaResponse!: (response: Response) => void;
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveQuotaResponse = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const rendered = await renderWithProviders(
      <OpenRouterQuotaDisplay
        apiKey="sk-or-test-secret"
        baseUrl="https://openrouter.ai/api/v1"
        requestCount={0}
        width={60}
      />,
      { settings: createMockSettings({}) },
    );

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    resolveQuotaResponse(
      new Response(
        JSON.stringify({
          data: {
            free_model_daily_requests: {
              used: 38,
              limit: 50,
              remaining: 12,
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('38/50');
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/key',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer sk-or-test-secret',
        }),
      }),
    );
    expect(rendered.lastFrame()).toContain('12 remaining');
    expect(rendered.lastFrame()).toContain('resets 00:00 UTC');
    expect(rendered.lastFrame()).not.toContain('sk-or-test-secret');

    rendered.unmount();
  });

  it('does not send a key to a custom OpenAI-compatible endpoint', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const rendered = await renderWithProviders(
      <OpenRouterQuotaDisplay
        apiKey="sk-or-test-secret"
        baseUrl="https://proxy.example/v1"
        requestCount={0}
        width={60}
      />,
      { settings: createMockSettings({}) },
    );

    expect(rendered.lastFrame()).toContain('quota unavailable');
    expect(fetchMock).not.toHaveBeenCalled();
    rendered.unmount();
  });

  function renderQuota(
    queue: ReturnType<typeof createFetchQueue>,
    props: { width?: number; requestCount?: number } = {},
  ) {
    vi.stubGlobal('fetch', queue.fetchMock);
    return renderWithProviders(
      <OpenRouterQuotaDisplay
        apiKey="sk-or-test-secret"
        baseUrl="https://openrouter.ai/api/v1"
        requestCount={props.requestCount ?? 0}
        width={props.width ?? 60}
      />,
      { settings: createMockSettings({}) },
    );
  }

  it('shows key spending, usage periods, and expiry when the API returns them', async () => {
    const queue = createFetchQueue();
    const rendered = await renderQuota(queue);
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(1);
    });
    queue.resolveNext({
      data: {
        free_model_daily_requests: DAILY,
        usage: 12.5,
        limit: 20,
        limit_remaining: 7.5,
        usage_daily: 1.25,
        usage_monthly: 9.75,
        expires_at: '2027-06-01T00:00:00Z',
      },
    });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('Key spend $12.50');
    });
    const frame = rendered.lastFrame();
    expect(frame).toContain('38/50');
    expect(frame).toContain('of $20.00');
    expect(frame).toContain('$7.50 left');
    expect(frame).toContain('daily $1.25');
    expect(frame).toContain('monthly $9.75');
    expect(frame).toContain('key expires 2027-06-01');
    expect(frame).toContain('M31A observed RPM');
    expect(frame).not.toContain('sk-or-test-secret');
    rendered.unmount();
  });

  it('reports an unlimited key as not configured rather than exhausted', async () => {
    const queue = createFetchQueue();
    const rendered = await renderQuota(queue);
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(1);
    });
    queue.resolveNext({
      data: {
        free_model_daily_requests: DAILY,
        usage: 3,
        limit: null,
        limit_remaining: null,
      },
    });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('no spending limit set');
    });
    const frame = rendered.lastFrame();
    expect(frame).toContain('spend $3.00');
    expect(frame).not.toContain('$0.00 left');
    expect(frame.toLowerCase()).not.toContain('exhausted');
    rendered.unmount();
  });

  it('keeps server 429 and observed RPM visible in narrow layouts', async () => {
    const queue = createFetchQueue();
    const rendered = await renderQuota(queue, { width: 20 });
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(1);
    });
    queue.resolveNext({ data: { free_model_daily_requests: DAILY } });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('38/50');
    });
    emitRateLimit({ limit: 20, remaining: 0 });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('server 429: 0 / 20');
    });
    expect(rendered.lastFrame()).toContain('M31A observed RPM');
    rendered.unmount();
  });

  it('shows server 429 details even when the quota request is unavailable', async () => {
    const queue = createFetchQueue();
    const rendered = await renderQuota(queue);
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(1);
    });
    queue.resolveNextRaw(new Response('boom', { status: 500 }));
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('quota unavailable');
    });
    emitRateLimit({ limit: 20, remaining: 3, retryAfter: '30s' });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('server 429: 3 / 20');
    });
    rendered.unmount();
  });


  it('retains the last quota snapshot and marks it stale after a failed refresh', async () => {
    const queue = createFetchQueue();
    const rendered = await renderQuota(queue);
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(1);
    });

    queue.resolveNext({ data: { free_model_daily_requests: DAILY } });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('38/50');
    });

    // A server rate-limit event requests an immediate refresh of the existing
    // snapshot. A failed refresh must not discard the last known daily quota.
    emitRateLimit({ limit: 20, remaining: 0 });
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(2);
    });
    queue.resolveNextRaw(new Response('temporary failure', { status: 503 }));

    await waitFor(() => {
      const frame = rendered.lastFrame();
      expect(frame).toContain('38/50');
      expect(frame).toContain('stale');
      expect(frame).toContain('server 429: 0 / 20');
    });

    rendered.unmount();
  });

  it('clears server 429 details after a confirmed successful refresh', async () => {
    const queue = createFetchQueue();
    const rendered = await renderQuota(queue);
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(1);
    });
    queue.resolveNext({ data: { free_model_daily_requests: DAILY } });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('38/50');
    });
    emitRateLimit({ limit: 20, remaining: 0 });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('server 429: 0 / 20');
      expect(queue.fetchMock).toHaveBeenCalledTimes(2);
    });
    queue.resolveNext({ data: { free_model_daily_requests: DAILY } });
    await waitFor(() => {
      expect(rendered.lastFrame()).not.toContain('server 429');
      expect(rendered.lastFrame()).toContain('38/50');
    });
    rendered.unmount();
  });

  it('does not lose a 429 refresh requested while another refresh is in flight', async () => {
    const queue = createFetchQueue();
    const rendered = await renderQuota(queue);
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(1);
    });
    emitRateLimit({ limit: 20, remaining: 1 });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('server 429: 1 / 20');
    });
    queue.resolveNext({ data: { free_model_daily_requests: DAILY } });
    // The queued refresh runs and reconciles the 429.
    await waitFor(() => {
      expect(queue.fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    queue.resolveNext({ data: { free_model_daily_requests: DAILY } });
    await waitFor(() => {
      expect(rendered.lastFrame()).not.toContain('server 429');
      expect(rendered.lastFrame()).toContain('38/50');
    });
    rendered.unmount();
  });

  it('drops server 429 state when the endpoint switches away from OpenRouter', async () => {
    const queue = createFetchQueue();
    const rendered = await renderQuota(queue);
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(1);
    });
    queue.resolveNext({ data: { free_model_daily_requests: DAILY } });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('38/50');
    });
    emitRateLimit({ limit: 20, remaining: 0 });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('server 429: 0 / 20');
    });
    // Resolve the refresh triggered by the event, then switch endpoints.
    queue.resolveNext({ data: { free_model_daily_requests: DAILY } });
    await act(async () => {
      rendered.rerender(
        <OpenRouterQuotaDisplay
          apiKey="sk-or-test-secret"
          baseUrl="https://proxy.example/v1"
          requestCount={0}
          width={60}
        />,
      );
    });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain(
        'quota unavailable for custom endpoint',
      );
      expect(rendered.lastFrame()).not.toContain('server 429');
    });
    rendered.unmount();
  });

  it('counts observed RPM from this process request telemetry', async () => {
    const queue = createFetchQueue();
    const rendered = await renderQuota(queue);
    await vi.waitFor(() => {
      expect(queue.fetchMock).toHaveBeenCalledTimes(1);
    });
    queue.resolveNext({ data: { free_model_daily_requests: DAILY } });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('M31A observed RPM 0/20');
    });
    await act(async () => {
      rendered.rerender(
        <OpenRouterQuotaDisplay
          apiKey="sk-or-test-secret"
          baseUrl="https://openrouter.ai/api/v1"
          requestCount={3}
          width={60}
        />,
      );
    });
    await waitFor(() => {
      expect(rendered.lastFrame()).toContain('M31A observed RPM 3/20');
    });
    rendered.unmount();
  });
});
