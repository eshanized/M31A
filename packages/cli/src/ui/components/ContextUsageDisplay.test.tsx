import { renderWithProviders } from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { ContextUsageDisplay } from './ContextUsageDisplay.js';
import { describe, it, expect, vi } from 'vitest';

// Mirror the real tokenLimit contract: a finite positive override wins,
// otherwise the model limit (10000 here). 'nan-model' simulates an
// unusable runtime-registered limit.
vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    tokenLimit: (model: string, override?: number) => {
      if (model === 'nan-model') {
        return Number.NaN;
      }
      if (
        typeof override === 'number' &&
        Number.isFinite(override) &&
        override > 0
      ) {
        return Math.floor(override);
      }
      return 10000;
    },
  };
});

describe('ContextUsageDisplay', () => {
  it('shows used, total, percentage, and remaining when wide', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={5000}
        model="m31a-pro"
        terminalWidth={120}
      />,
    );
    const output = lastFrame();
    expect(output).toContain('5k / 10k (50%) 5k left');
    unmount();
  });

  it('renders correctly when usage is 0%', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={0}
        model="m31a-pro"
        terminalWidth={120}
      />,
    );
    const output = lastFrame();
    expect(output).toContain('0 / 10k (0%) 10k left');
    unmount();
  });

  it('renders 100% with zero remaining when full', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={10000}
        model="m31a-pro"
        terminalWidth={120}
      />,
    );
    const output = lastFrame();
    expect(output).toContain('10k / 10k (100%) 0 left');
    unmount();
  });

  it('clamps remaining to zero when usage exceeds capacity', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={15000}
        model="m31a-pro"
        terminalWidth={120}
      />,
    );
    const output = lastFrame();
    expect(output).toContain('15k / 10k (150%) 0 left');
    expect(output).not.toContain('-5k');
    unmount();
  });

  it('omits remaining when the available width is medium', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={2000}
        model="m31a-pro"
        terminalWidth={120}
        availableWidth={19}
      />,
    );
    const output = lastFrame();
    expect(output).toContain('2k / 10k (20%)');
    expect(output).not.toContain('left');
    unmount();
  });

  it('shows a compact used/total when the available width is narrow', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={2000}
        model="m31a-pro"
        terminalWidth={120}
        availableWidth={10}
      />,
    );
    const output = lastFrame();
    expect(output).toContain('2k/10k');
    expect(output).not.toContain('(20%)');
    unmount();
  });

  it('falls back to the percentage when the available width is tiny', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={2000}
        model="m31a-pro"
        terminalWidth={120}
        availableWidth={4}
      />,
    );
    const output = lastFrame();
    expect(output).toContain('20%');
    expect(output).not.toContain('/');
    unmount();
  });

  it('honors the configured context-window override', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={5000}
        model="m31a-pro"
        terminalWidth={120}
      />,
      {
        settings: createMockSettings({
          merged: { model: { contextWindow: 20000 } },
        }),
      },
    );
    const output = lastFrame();
    expect(output).toContain('5k / 20k (25%) 15k left');
    unmount();
  });

  it('shows only the percentage when the model is missing', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={5000}
        model={undefined}
        terminalWidth={120}
      />,
    );
    const output = lastFrame();
    expect(output).toContain('0% used');
    expect(output).not.toContain('/');
    expect(output).not.toContain('NaN');
    unmount();
  });

  it('shows only the percentage when the limit is unusable', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={5000}
        model="nan-model"
        terminalWidth={120}
      />,
    );
    const output = lastFrame();
    expect(output).toContain('0% used');
    expect(output).not.toContain('NaN');
    expect(output).not.toContain('/');
    unmount();
  });

  it('preserves the legacy percentage-only rendering when absolutes are disabled', async () => {
    const wide = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={5000}
        model="m31a-pro"
        terminalWidth={120}
        showAbsolute={false}
      />,
    );
    expect(wide.lastFrame()).toContain('50% used');
    expect(wide.lastFrame()).not.toContain('/');
    wide.unmount();

    const narrow = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={5000}
        model="m31a-pro"
        terminalWidth={80}
        showAbsolute={false}
      />,
      { width: 80 },
    );
    expect(narrow.lastFrame()).toContain('50%');
    expect(narrow.lastFrame()).not.toContain('50% used');
    expect(narrow.lastFrame()).not.toContain('/');
    narrow.unmount();
  });

  it('updates when prompt token usage changes', async () => {
    const rendered = await renderWithProviders(
      <ContextUsageDisplay
        promptTokenCount={5000}
        model="m31a-pro"
        terminalWidth={120}
      />,
    );
    expect(rendered.lastFrame()).toContain('5k / 10k (50%) 5k left');

    rendered.rerender(
      <ContextUsageDisplay
        promptTokenCount={8000}
        model="m31a-pro"
        terminalWidth={120}
      />,
    );
    await rendered.waitUntilReady();
    expect(rendered.lastFrame()).toContain('8k / 10k (80%) 2k left');
    rendered.unmount();
  });
});
