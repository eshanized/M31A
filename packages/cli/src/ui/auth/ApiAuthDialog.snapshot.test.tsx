import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders } from '../../test-utils/render.js';
import { ApiAuthDialog } from './ApiAuthDialog.js';

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    clearApiKey: vi.fn().mockResolvedValue(undefined),
    getApiKeyStorageType: vi.fn().mockResolvedValue('keychain'),
  };
});

describe('<ApiAuthDialog /> visual snapshots', () => {
  beforeEach(() => {
    vi.stubEnv('NVIDIA_API_KEY', '');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('matches default NVIDIA NIM auth dialog snapshot', async () => {
    const renderResult = await renderWithProviders(
      <ApiAuthDialog onSubmit={vi.fn()} onCancel={vi.fn()} />,
      { width: 84, uiState: { terminalWidth: 84 } },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches Cloudflare Workers AI auth dialog with Account ID hint', async () => {
    const renderResult = await renderWithProviders(
      <ApiAuthDialog
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        providerId="cloudflare-workers-ai"
      />,
      { width: 84, uiState: { terminalWidth: 84 } },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches auth dialog with validation error message', async () => {
    const renderResult = await renderWithProviders(
      <ApiAuthDialog
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        error="API key cannot be empty. Provide a valid key to continue."
      />,
      { width: 84, uiState: { terminalWidth: 84 } },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
