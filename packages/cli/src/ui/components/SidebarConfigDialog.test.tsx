import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders } from '../../test-utils/render.js';
import { waitFor } from '../../test-utils/async.js';
import { SidebarConfigDialog } from './SidebarConfigDialog.js';
import { Icons } from '../icons/index.js';
import { createMockSettings } from '../../test-utils/settings.js';
import {
  ALL_ITEMS,
  DISPLAY_TOGGLES,
  resolveSidebarState,
} from '../../config/sidebarItems.js';
import { act } from 'react';

describe('<SidebarConfigDialog />', () => {
  const mockOnClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders correctly with default settings', async () => {
    const settings = createMockSettings();
    const renderResult = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings },
    );

    expect(renderResult.lastFrame()).toMatchSnapshot();
    await expect(renderResult).toMatchSvgSnapshot();
  });

  it('toggles an item when enter is pressed', async () => {
    const settings = createMockSettings();
    const { lastFrame, stdin } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings },
    );

    act(() => {
      stdin.write('\r'); // Enter to toggle
    });

    await waitFor(() => {
      expect(lastFrame()).toContain('[ ] workspace');
    });

    act(() => {
      stdin.write('\r');
    });

    await waitFor(() => {
      expect(lastFrame()).toContain(`[${Icons.success}] workspace`);
    });
  });

  it('reorders items with arrow keys', async () => {
    const settings = createMockSettings();
    const { lastFrame, stdin } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings },
    );

    // Initial order: workspace, git-branch, ...
    const output = lastFrame();
    const cwdIdx = output.indexOf('] workspace');
    const branchIdx = output.indexOf('] git-branch');
    expect(cwdIdx).toBeGreaterThan(-1);
    expect(branchIdx).toBeGreaterThan(-1);
    expect(cwdIdx).toBeLessThan(branchIdx);

    // Move workspace down (right arrow)
    act(() => {
      stdin.write('\u001b[C'); // Right arrow
    });

    await waitFor(() => {
      const outputAfter = lastFrame();
      const cwdIdxAfter = outputAfter.indexOf('] workspace');
      const branchIdxAfter = outputAfter.indexOf('] git-branch');
      expect(cwdIdxAfter).toBeGreaterThan(-1);
      expect(branchIdxAfter).toBeGreaterThan(-1);
      expect(branchIdxAfter).toBeLessThan(cwdIdxAfter);
    });
  });

  it('closes on Esc', async () => {
    const settings = createMockSettings();
    const { stdin } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings },
    );

    act(() => {
      stdin.write('\x1b'); // Esc
    });

    await waitFor(() => {
      expect(mockOnClose).toHaveBeenCalled();
    });
  });

  it('highlights the active item in the preview', async () => {
    const settings = createMockSettings();
    const renderResult = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings, width: 120 },
    );

    const { lastFrame, stdin } = renderResult;

    expect(lastFrame()).toContain('~/project/path');

    // Move focus to 'code-changes' in the effective order (the MCP entry is
    // part of the default selection, so fixed offsets are fragile).
    const codeChangesIndex = resolveSidebarState(
      settings.merged,
    ).orderedIds.indexOf('code-changes');
    expect(codeChangesIndex).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < codeChangesIndex; i++) {
      act(() => {
        stdin.write('\u001b[B'); // Down arrow
      });
    }

    await waitFor(() => {
      // The selected indicator should be next to 'code-changes'
      expect(lastFrame()).toMatch(/> \[ \] code-changes/);
    });

    // Toggle it on
    act(() => {
      stdin.write('\r');
    });

    await waitFor(() => {
      // It should now be checked and appear in the preview
      expect(lastFrame()).toMatch(
        new RegExp(`> \\[${Icons.success}\\] code-changes`),
      );
      expect(lastFrame()).toContain('+12 -4');
    });

    await expect(renderResult).toMatchSvgSnapshot();
  });

  it('shows an empty preview when all items are deselected', async () => {
    const settings = createMockSettings();
    const { lastFrame, stdin } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings },
    );

    // Default items are the first 5. We toggle them off.
    for (let i = 0; i < 5; i++) {
      act(() => {
        stdin.write('\r'); // Toggle off
      });
      act(() => {
        stdin.write('\u001b[B'); // Down arrow
      });
    }

    await waitFor(
      () => {
        const output = lastFrame();
        expect(output).toContain(`NIM · key ${Icons.success}`);
        expect(output).not.toContain('~/project/path');
        expect(output).not.toContain('all tools');
      },
      { timeout: 2000 },
    );
  });

  it('moves item correctly after trying to move up at the top', async () => {
    const settings = createMockSettings();
    const { lastFrame, stdin } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings },
    );

    // Default initial items in mock settings are 'git-branch', 'workspace', ...
    await waitFor(() => {
      const output = lastFrame();
      expect(output).toContain('] git-branch');
      expect(output).toContain('] workspace');
    });

    const output = lastFrame();
    const branchIdx = output.indexOf('] git-branch');
    const workspaceIdx = output.indexOf('] workspace');
    expect(workspaceIdx).toBeLessThan(branchIdx);

    // Try to move workspace up (left arrow) while it's at the top
    act(() => {
      stdin.write('\u001b[D'); // Left arrow
    });

    // Move workspace down (right arrow)
    act(() => {
      stdin.write('\u001b[C'); // Right arrow
    });

    await waitFor(() => {
      const outputAfter = lastFrame();
      const bIdxAfter = outputAfter.indexOf('] git-branch');
      const wIdxAfter = outputAfter.indexOf('] workspace');
      // workspace should now be after git-branch
      expect(bIdxAfter).toBeLessThan(wIdxAfter);
    });
  });

  it('updates the preview when Show sidebar labels is toggled off', async () => {
    const settings = createMockSettings();
    const renderResult = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings },
    );

    const { lastFrame, stdin } = renderResult;

    // By default labels are on, with the restrained workspace header the
    // live sidebar uses (never the raw registry header).
    expect(lastFrame()).not.toContain('workspace (/directory)');
    expect(lastFrame()).toContain('sandbox');
    expect(lastFrame()).toContain('/model');

    // Move to "Show sidebar labels" (which is the second to last item)
    for (let i = 0; i < ALL_ITEMS.length; i++) {
      act(() => {
        stdin.write('\u001b[B'); // Down arrow
      });
    }

    await waitFor(() => {
      expect(lastFrame()).toMatch(
        new RegExp(`> \\[${Icons.success}\\] Show sidebar labels`),
      );
    });

    // Toggle it off
    act(() => {
      stdin.write('\r');
    });

    await waitFor(() => {
      const frame = lastFrame();
      expect(frame).toMatch(/> \[ \] Show sidebar labels/);
      // The headers should no longer be in the preview
      expect(frame).not.toContain('workspace (/directory)');
      expect(frame).not.toContain('/model');

      // Values remain stacked vertically inside the sidebar preview
      const lines = frame.split('\n');
      const pathLineIdx = lines.findIndex((line) =>
        line.includes('~/project/path'),
      );
      const sandboxLineIdx = lines.findIndex((line) =>
        line.includes('all tools'),
      );
      const modelLineIdx = lines.findIndex((line) =>
        line.includes('nvidia/nemotron-3'),
      );
      expect(pathLineIdx).toBeGreaterThan(-1);
      expect(sandboxLineIdx).toBeGreaterThan(pathLineIdx);
      expect(modelLineIdx).toBeGreaterThan(sandboxLineIdx);
    });

    await expect(renderResult).toMatchSvgSnapshot();
  });

  it('uses Sidebar terminology and resets customized items with Reset to default sidebar', async () => {
    const settings = createMockSettings({
      ui: { sidebar: { items: ['memory-usage'] } },
    });
    const { lastFrame, stdin } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings },
    );

    const initialFrame = lastFrame();
    expect(initialFrame).toContain('Reset to default sidebar');
    expect(initialFrame).toContain('Sidebar footer');
    expect(initialFrame).toContain('[ ] workspace');

    // Navigate down to "Reset to default sidebar": registry items, then
    // Show sidebar labels, then the display toggles.
    for (let i = 0; i < ALL_ITEMS.length + 1 + DISPLAY_TOGGLES.length; i++) {
      act(() => {
        stdin.write('\u001b[B');
      });
    }

    await waitFor(() => {
      const frame = lastFrame();
      expect(frame).toMatch(/> Reset to default sidebar/);
      expect(frame).toContain('Default sidebar');
      expect(frame).toContain('uses legacy');
      expect(frame).toContain('settings)');
    });

    act(() => {
      stdin.write('\r');
    });

    await waitFor(() => {
      expect(lastFrame()).toContain(`[${Icons.success}] workspace`);
      expect(lastFrame()).toContain(`[${Icons.success}] git-branch`);
    });
  });

  it('enables Skill Activity from the sidebar editor', async () => {
    const settings = createMockSettings();
    const { lastFrame, stdin, unmount } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings, width: 120 },
    );
    const itemIndex = resolveSidebarState(settings.merged).orderedIds.indexOf(
      'skill-activity',
    );
    expect(itemIndex).toBeGreaterThanOrEqual(0);

    for (let i = 0; i < itemIndex; i++) {
      act(() => {
        stdin.write('\u001b[B');
      });
    }

    await waitFor(() => {
      expect(lastFrame()).toMatch(/> \[ \] Skill Activity/);
    });

    act(() => {
      stdin.write('\r');
    });

    await waitFor(() => {
      expect(lastFrame()).toMatch(
        new RegExp(`> \\[${Icons.success}\\] Skill Activity`),
      );
      expect(lastFrame()).toContain('react-patterns · Loaded');
    });
    unmount();
  });

  it('previews every registry item including openrouter-quota', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings: createMockSettings(), width: 120 },
    );

    const frame = lastFrame();
    // openrouter-quota is selected by default (legacy settings) and must
    // appear in the preview with its sample, not be silently dropped.
    expect(frame).toContain('OpenRouter quota');
    expect(frame).toContain('38/50 free today');
    unmount();
  });

  it('documents automatic sections as non-toggle information', async () => {
    const { lastFrame, stdin, unmount } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings: createMockSettings(), width: 120 },
    );

    // Navigate past all configurable items, Show sidebar labels, the
    // display toggles, and Reset to land on the automatic-sections row.
    for (
      let i = 0;
      i < ALL_ITEMS.length + 1 + DISPLAY_TOGGLES.length + 1;
      i++
    ) {
      act(() => {
        stdin.write('\u001b[B');
      });
    }

    await waitFor(() => {
      const frame = lastFrame();
      expect(frame).toContain('Always shown when applicable (automatic)');
      expect(frame).toContain('Transient indicators');
    });
    unmount();
  });

  it('toggles display blocks (provider badge, API keys) from the editor', async () => {
    const { lastFrame, stdin, unmount } = await renderWithProviders(
      <SidebarConfigDialog onClose={mockOnClose} />,
      { settings: createMockSettings(), width: 120 },
    );

    // Navigate past registry items + Show sidebar labels to the first
    // display toggle (provider badge).
    for (let i = 0; i < ALL_ITEMS.length + 1; i++) {
      act(() => {
        stdin.write('\u001b[B');
      });
    }
    await waitFor(() => {
      expect(lastFrame()).toMatch(
        new RegExp(`> \\[${Icons.success}\\] Provider badge`),
      );
      expect(lastFrame()).toContain(`NIM · key ${Icons.success}`);
    });

    act(() => {
      stdin.write('\r');
    });
    await waitFor(() => {
      expect(lastFrame()).toMatch(/> \[ \] Provider badge/);
      // Preview header falls back to the Preview label without the badge.
      expect(lastFrame()).toContain('Preview');
    });

    // Next toggle: API key status hides its preview line.
    act(() => {
      stdin.write('\u001b[B');
    });
    await waitFor(() => {
      expect(lastFrame()).toMatch(
        new RegExp(`> \\[${Icons.success}\\] API key status`),
      );
      expect(lastFrame()).toContain('api keys (1/7)');
    });
    act(() => {
      stdin.write('\r');
    });
    await waitFor(() => {
      expect(lastFrame()).toMatch(/> \[ \] API key status/);
      expect(lastFrame()).not.toContain('api keys (1/7)');
    });
    unmount();
  });
});
