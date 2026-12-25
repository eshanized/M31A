import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import {
  CommandPaletteDialog,
  type CommandPaletteAction,
} from './CommandPaletteDialog.js';

describe('<CommandPaletteDialog /> visual snapshots', () => {
  const actions: CommandPaletteAction[] = [
    {
      id: 'quick:theme',
      label: 'Switch Theme',
      description: 'Choose UI color theme',
      category: 'Quick Actions',
      shortcut: 'Alt+X t',
      suggested: true,
      onSelect: vi.fn(),
    },
    {
      id: 'quick:sidebar',
      label: 'Configure Sidebar',
      description: 'Reorder or toggle sidebar telemetry sections',
      category: 'Quick Actions',
      shortcut: 'Alt+S',
      suggested: true,
      onSelect: vi.fn(),
    },
    {
      id: 'slash:model',
      label: '/model',
      description: 'Select active provider and model',
      category: 'Commands',
      onSelect: vi.fn(),
    },
    {
      id: 'slash:mcp',
      label: '/mcp',
      description: 'Inspect MCP server status and auth',
      category: 'Commands',
      onSelect: vi.fn(),
    },
  ];

  it('matches default palette snapshot with Suggested section', async () => {
    const renderResult = await renderWithProviders(
      <CommandPaletteDialog actions={actions} onClose={vi.fn()} />,
      { width: 90 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches filtered results snapshot', async () => {
    const renderResult = await renderWithProviders(
      <CommandPaletteDialog actions={actions} onClose={vi.fn()} />,
      { width: 90 },
    );

    await act(async () => {
      renderResult.stdin.write('mcp');
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('/mcp');
      expect(renderResult.lastFrame()).not.toContain('Switch Theme');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches empty search results snapshot', async () => {
    const renderResult = await renderWithProviders(
      <CommandPaletteDialog actions={actions} onClose={vi.fn()} />,
      { width: 90 },
    );

    await act(async () => {
      renderResult.stdin.write('zzzz-no-match');
    });
    await waitFor(() => {
      expect(renderResult.lastFrame()).toContain('zzzz-no-match');
      expect(renderResult.lastFrame()).toContain('No matching commands found.');
    });
    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
