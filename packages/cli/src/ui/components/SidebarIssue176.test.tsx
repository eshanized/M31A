import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthType, NVIDIA_NIM_PROVIDER_ID, type Config } from '@m31a/core';
import { waitFor } from '../../test-utils/async.js';
import { renderWithProviders } from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { Sidebar } from './Sidebar.js';

function createSidebarConfig(provider: string, apiKey?: string): Config {
  return {
    getTargetDir: () => '/home/user/workspace/M31A',
    getDebugMode: () => false,
    getModel: () => 'nvidia/nemotron-3-ultra-550b-a55b',
    isTrustedFolder: () => true,
    getExtensionRegistryURI: () => undefined,
    getContentGeneratorConfig: () => ({
      authType: AuthType.USE_NVIDIA_NIM,
      provider,
      apiKey,
    }),
    getSandboxEnabled: () => false,
    getSessionId: () => '12345678-abcd-ef00',
  } as unknown as Config;
}

describe('<Sidebar /> issue #176 regressions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders OpenRouter quota only for the active provider', async () => {
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const settings = createMockSettings({
      ui: { sidebar: { items: ['openrouter-quota'] } },
    });
    const inactive = await renderWithProviders(<Sidebar width={60} />, {
      config: createSidebarConfig(NVIDIA_NIM_PROVIDER_ID),
      settings,
      uiState: { history: [] },
    });

    expect(inactive.lastFrame()).not.toContain('quota unavailable');
    expect(fetchMock).not.toHaveBeenCalled();
    inactive.unmount();

    const active = await renderWithProviders(<Sidebar width={60} />, {
      config: createSidebarConfig('openrouter', 'sk-or-test-secret'),
      settings,
      uiState: { history: [] },
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(active.lastFrame()).toContain('loading quota');
    });
    expect(active.lastFrame()).not.toContain('sk-or-test-secret');
    active.unmount();
  });

  it('keeps deselected rows hidden in compact mode', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <Sidebar width={32} compact />,
      {
        config: createSidebarConfig(NVIDIA_NIM_PROVIDER_ID),
        settings: createMockSettings({
          ui: { sidebar: { items: ['workspace'] } },
        }),
        uiState: {
          currentModel: 'nvidia/nemotron-3-ultra-550b-a55b',
          history: [{ id: 1, type: 'user', text: 'hi' }],
          sessionStats: {
            sessionId: '12345678-abcd-ef00',
            sessionStartTime: new Date(),
            promptCount: 1,
            lastPromptTokenCount: 1200,
            metrics: {
              models: {},
              tools: {
                totalCalls: 0,
                totalSuccess: 0,
                totalFail: 0,
                totalDurationMs: 0,
                totalDecisions: {
                  accept: 0,
                  reject: 0,
                  modify: 0,
                  auto_accept: 0,
                },
                byName: {},
              },
              files: { totalLinesAdded: 0, totalLinesRemoved: 0 },
            },
          },
        },
      },
    );

    const frame = lastFrame();
    expect(frame).toContain('M31A');
    expect(frame).not.toContain('nemotron');
    expect(frame).not.toContain('ses:12345678');
    expect(frame).not.toContain('context');
    unmount();
  });
});
