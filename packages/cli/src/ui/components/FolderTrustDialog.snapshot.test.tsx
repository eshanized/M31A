import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeFakeConfig } from '@m31a/core';
import { renderWithProviders } from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { FolderTrustDialog } from './FolderTrustDialog.js';

const mockedCwd = vi.hoisted(() =>
  vi.fn().mockReturnValue('/home/dev/workspace/M31A'),
);

vi.mock('node:process', async () => {
  const actual =
    await vi.importActual<typeof import('node:process')>('node:process');
  return {
    ...actual,
    cwd: mockedCwd,
  };
});

describe('<FolderTrustDialog /> visual snapshots', () => {
  beforeEach(() => {
    mockedCwd.mockReturnValue('/home/dev/workspace/M31A');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches default folder trust dialog snapshot', async () => {
    const renderResult = await renderWithProviders(
      <FolderTrustDialog onSelect={vi.fn()} />,
      {
        width: 84,
        config: makeFakeConfig({ useAlternateBuffer: false }),
        settings: createMockSettings({ ui: { useAlternateBuffer: false } }),
        uiState: { terminalHeight: 24, constrainHeight: true },
      },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches folder trust dialog with discovery results and warning', async () => {
    const renderResult = await renderWithProviders(
      <FolderTrustDialog
        onSelect={vi.fn()}
        discoveryResults={{
          commands: ['lint', 'verify'],
          mcps: ['github'],
          hooks: ['format-on-write'],
          skills: ['react-patterns'],
          agents: ['reviewer'],
          settings: ['ui.sidebar'],
          discoveryErrors: [],
          securityWarnings: ['Hook executes local shell command on tool calls'],
        }}
      />,
      {
        width: 84,
        config: makeFakeConfig({ useAlternateBuffer: false }),
        settings: createMockSettings({ ui: { useAlternateBuffer: false } }),
        uiState: { terminalHeight: 32, constrainHeight: false },
      },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
