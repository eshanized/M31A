import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders } from '../../test-utils/render.js';
import { RewindConfirmation } from './RewindConfirmation.js';

describe('<RewindConfirmation /> visual snapshots', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T10:10:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('matches rewind confirmation with file change stats snapshot', async () => {
    const renderResult = await renderWithProviders(
      <RewindConfirmation
        stats={{
          addedLines: 14,
          removedLines: 6,
          fileCount: 2,
          details: [
            { fileName: 'src/ui/Sidebar.tsx', diff: '' },
            { fileName: 'src/ui/App.tsx', diff: '' },
          ],
        }}
        onConfirm={vi.fn()}
        terminalWidth={80}
        timestamp="2026-12-16T10:00:00.000Z"
      />,
      { width: 80 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches conversation-only rewind confirmation snapshot', async () => {
    const renderResult = await renderWithProviders(
      <RewindConfirmation
        stats={null}
        onConfirm={vi.fn()}
        terminalWidth={80}
      />,
      { width: 80 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
