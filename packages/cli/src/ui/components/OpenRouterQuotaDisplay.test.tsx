import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../test-utils/async.js';
import { renderWithProviders } from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { OpenRouterQuotaDisplay } from './OpenRouterQuotaDisplay.js';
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
});
