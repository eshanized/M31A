import { act } from 'react';
import { useIsScreenReaderEnabled } from 'ink';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderWithProviders } from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { ListeningIndicator } from './ListeningIndicator.js';

vi.mock('ink', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ink')>();
  return {
    ...actual,
    useIsScreenReaderEnabled: vi.fn(),
  };
});

describe('<ListeningIndicator />', () => {
  const mockScreenReader = vi.mocked(useIsScreenReaderEnabled);

  beforeEach(() => {
    vi.clearAllMocks();
    mockScreenReader.mockReturnValue(false);
    vi.useFakeTimers();
    vi.stubEnv('TMUX', '');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('animates the waveform by default', async () => {
    const { lastFrame, unmount } = await render(<ListeningIndicator />);
    const initial = lastFrame();
    expect(initial.trim()).not.toBe('Listening...');

    let changed = false;
    for (let tick = 0; tick < 4 && !changed; tick++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120);
      });
      changed = lastFrame() !== initial;
    }
    expect(changed).toBe(true);
    unmount();
  });

  it('renders a static, readable label when ui.reducedMotion is on', async () => {
    const settings = createMockSettings({ ui: { reducedMotion: true } });
    const { lastFrame, unmount } = await renderWithProviders(
      <ListeningIndicator />,
      { settings },
    );
    expect(lastFrame().trim()).toBe('Listening...');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(lastFrame().trim()).toBe('Listening...');
    unmount();
  });

  it('honors the M31A_REDUCED_MOTION override', async () => {
    vi.stubEnv('M31A_REDUCED_MOTION', '1');
    const { lastFrame, unmount } = await render(<ListeningIndicator />);
    expect(lastFrame().trim()).toBe('Listening...');
    unmount();
  });

  it('uses the static label in screen reader mode', async () => {
    mockScreenReader.mockReturnValue(true);
    const { lastFrame, unmount } = await render(<ListeningIndicator />);
    expect(lastFrame().trim()).toBe('Listening...');
    unmount();
  });
});
