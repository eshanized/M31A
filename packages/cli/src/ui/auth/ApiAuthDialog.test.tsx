import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { act } from 'react';
import { ApiAuthDialog } from './ApiAuthDialog.js';
import { useKeypress } from '../hooks/useKeypress.js';
import {
  useTextBuffer,
  type TextBuffer,
} from '../components/shared/text-buffer.js';
import { clearApiKey, getApiKeyStorageType } from '@m31a/core';

// Mocks
vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    clearApiKey: vi.fn().mockResolvedValue(undefined),
    getApiKeyStorageType: vi.fn().mockResolvedValue('keychain'),
  };
});

vi.mock('../hooks/useKeypress.js', () => ({
  useKeypress: vi.fn(),
}));

vi.mock('../components/shared/text-buffer.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../components/shared/text-buffer.js')
    >();
  return {
    ...actual,
    useTextBuffer: vi.fn(),
  };
});

vi.mock('../contexts/UIStateContext.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../contexts/UIStateContext.js')>();
  return {
    ...actual,
    useUIState: vi.fn(() => ({
      terminalWidth: 80,
    })),
  };
});

const mockedUseKeypress = useKeypress as Mock;
const mockedUseTextBuffer = useTextBuffer as Mock;

describe('ApiAuthDialog', () => {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  let mockBuffer: TextBuffer;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NVIDIA_API_KEY', '');
    mockBuffer = {
      text: '',
      lines: [''],
      cursor: [0, 0],
      visualCursor: [0, 0],
      viewportVisualLines: [''],
      handleInput: vi.fn(),
      setText: vi.fn((newText) => {
        mockBuffer.text = newText;
        mockBuffer.viewportVisualLines = [newText];
      }),
    } as unknown as TextBuffer;
    mockedUseTextBuffer.mockReturnValue(mockBuffer);
  });

  it('renders masked input and exposes the selected credential storage backend on request', async () => {
    mockBuffer.text = 'secret-key';
    mockBuffer.viewportVisualLines = ['secret-key'];
    const { lastFrame, unmount } = await renderWithProviders(
      <ApiAuthDialog onSubmit={onSubmit} onCancel={onCancel} />,
    );

    expect(lastFrame()).toContain('Press Ctrl+I to inspect');
    expect(lastFrame()).toContain('••••••••••');
    expect(lastFrame()).not.toContain('secret-key');

    const inspectStorageHandler = mockedUseKeypress.mock.calls[0][0];
    await act(async () => {
      inspectStorageHandler({
        name: 'i',
        shift: false,
        alt: false,
        ctrl: true,
        cmd: false,
        sequence: 'i',
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(lastFrame()).toContain('operating-system keychain');
    });
    expect(getApiKeyStorageType).toHaveBeenCalled();
    unmount();
  });

  it('explains the separate Cloudflare Account ID for the Cloudflare provider', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ApiAuthDialog
        onSubmit={onSubmit}
        onCancel={onCancel}
        providerId="cloudflare-workers-ai"
      />,
    );

    expect(lastFrame()).toContain('Cloudflare Workers AI');
    expect(lastFrame()).toContain(
      'Also set CLOUDFLARE_ACCOUNT_ID in your shell environment',
    );
    expect(lastFrame()).toContain('stored as an API key');
    unmount();
  });

  it('reveals and hides the API key with Ctrl+R', async () => {
    mockBuffer.text = 'secret-key';
    mockBuffer.viewportVisualLines = ['secret-key'];
    const { lastFrame, unmount } = await renderWithProviders(
      <ApiAuthDialog onSubmit={onSubmit} onCancel={onCancel} />,
    );
    const dialogKeypressHandler = mockedUseKeypress.mock.calls[0][0];

    expect(lastFrame()).not.toContain('secret-key');
    await act(async () => {
      dialogKeypressHandler({
        name: 'r',
        shift: false,
        alt: false,
        ctrl: true,
        cmd: false,
        sequence: 'r',
      });
    });
    await waitFor(() => {
      expect(lastFrame()).toContain('secret-key');
    });

    await act(async () => {
      dialogKeypressHandler({
        name: 'r',
        shift: false,
        alt: false,
        ctrl: true,
        cmd: false,
        sequence: 'r',
      });
    });
    await waitFor(() => {
      expect(lastFrame()).not.toContain('secret-key');
    });
    unmount();
  });

  it('renders with a defaultValue', async () => {
    const { unmount } = await renderWithProviders(
      <ApiAuthDialog
        onSubmit={onSubmit}
        onCancel={onCancel}
        defaultValue="test-key"
      />,
    );
    expect(mockedUseTextBuffer).toHaveBeenCalledWith(
      expect.objectContaining({
        initialText: 'test-key',
        viewport: expect.objectContaining({
          height: 4,
        }),
      }),
    );
    unmount();
  });

  it.each([
    {
      keyName: 'enter',
      sequence: '\r',
      expectedCall: onSubmit,
      args: ['submitted-key'],
    },
    { keyName: 'escape', sequence: '\u001b', expectedCall: onCancel, args: [] },
  ])(
    'calls $expectedCall.name when $keyName is pressed',
    async ({ keyName, sequence, expectedCall, args }) => {
      mockBuffer.text = 'submitted-key'; // Set for the onSubmit case
      const { unmount } = await renderWithProviders(
        <ApiAuthDialog onSubmit={onSubmit} onCancel={onCancel} />,
      );
      // calls[0] is the ApiAuthDialog's useKeypress (Ctrl+C handler)
      // calls[1] is the TextInput's useKeypress (typing handler)
      const keypressHandler = mockedUseKeypress.mock.calls[1][0];

      keypressHandler({
        name: keyName,
        shift: false,
        alt: false,
        ctrl: false,
        cmd: false,
        sequence,
      });

      expect(expectedCall).toHaveBeenCalledWith(...args);
      unmount();
    },
  );

  it('displays an error message', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ApiAuthDialog
        onSubmit={onSubmit}
        onCancel={onCancel}
        error="Invalid API Key"
      />,
    );

    expect(lastFrame()).toContain('Invalid API Key');
    unmount();
  });

  it('calls clearApiKey and clears buffer when Ctrl+C is pressed', async () => {
    const { unmount } = await renderWithProviders(
      <ApiAuthDialog onSubmit={onSubmit} onCancel={onCancel} />,
    );
    // Call 0 is ApiAuthDialog (isActive: true)
    // Call 1 is TextInput (isActive: true, priority: true)
    const keypressHandler = mockedUseKeypress.mock.calls[0][0];

    keypressHandler({
      name: 'c',
      shift: false,
      ctrl: true,
      cmd: false,
    });

    await waitFor(() => {
      expect(clearApiKey).toHaveBeenCalled();
      expect(mockBuffer.setText).toHaveBeenCalledWith('');
    });
    unmount();
  });
});
