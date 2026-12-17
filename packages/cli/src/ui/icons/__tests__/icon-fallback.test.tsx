import { afterEach, describe, expect, it, vi } from 'vitest';
import { Text, useIsScreenReaderEnabled } from 'ink';
import { render, renderWithProviders } from '../../../test-utils/render.js';
import { createMockSettings } from '../../../test-utils/settings.js';
import {
  ICON_MODE_ENV_VAR,
  Icon,
  getIconGlyph,
  resolveIconMode,
} from '../index.js';

vi.mock('ink', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ink')>();
  return {
    ...actual,
    useIsScreenReaderEnabled: vi.fn(() => false),
  };
});

describe('Icon fallback, compatibility modes, and accessibility', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.mocked(useIsScreenReaderEnabled).mockReturnValue(false);
  });

  it('defaults to nerd-font mode when unconfigured', () => {
    expect(resolveIconMode()).toBe('nerd-font');
    expect(getIconGlyph('success')).toBe('\uEAB2');
  });

  it('resolves ascii mode from ui.iconMode setting', async () => {
    const settings = createMockSettings({ ui: { iconMode: 'ascii' } });
    const { lastFrame, unmount } = await renderWithProviders(
      <Icon name="success" />,
      { settings },
    );
    expect(lastFrame()?.trim()).toBe('+');
    unmount();
  });

  it('honors M31A_ICON_MODE environment override over settings', async () => {
    vi.stubEnv(ICON_MODE_ENV_VAR, 'ascii');
    const settings = createMockSettings({ ui: { iconMode: 'nerd-font' } });
    const { lastFrame, unmount } = await renderWithProviders(
      <Icon name="error" />,
      { settings },
    );
    expect(lastFrame()?.trim()).toBe('x');
    unmount();
  });

  it('falls back safely when rendered outside SettingsProvider', async () => {
    const { lastFrame, unmount } = await render(<Icon name="warning" />);
    expect(lastFrame()?.trim()).toBe('\uEA6C');
    unmount();
  });

  it('supports screenReaderBehavior="label" and "omit" when screen reader is enabled', async () => {
    vi.mocked(useIsScreenReaderEnabled).mockReturnValue(true);

    const labelRender = await render(
      <Text>
        <Icon name="success" screenReaderBehavior="label" /> Done
      </Text>,
    );
    expect(labelRender.lastFrame()?.trim()).toBe('[Success] Done');
    labelRender.unmount();

    const omitRender = await render(
      <Text>
        <Icon name="success" screenReaderBehavior="omit" />
        Done
      </Text>,
    );
    expect(omitRender.lastFrame()?.trim()).toBe('Done');
    omitRender.unmount();
  });

  it('renders unknown icon identifiers with safe fallback', async () => {
    const { lastFrame, unmount } = await render(<Icon name="does_not_exist" />);
    expect(lastFrame()?.trim()).toBe('?');
    unmount();
  });

  it('preserves Bengali, Hindi, international filenames, and user/model emojis across icon modes', async () => {
    const multilingualSample =
      'বাংলা বাংলায় · हिन्दी पाठ · ফাইল-फ़ाइल.ts · 🎉🚀';
    const settings = createMockSettings({ ui: { iconMode: 'ascii' } });
    const { lastFrame, unmount } = await renderWithProviders(
      <Text>
        <Icon name="user" trailingSpace />
        {multilingualSample}
      </Text>,
      { settings },
    );
    const frame = lastFrame()?.trim() ?? '';
    expect(frame).toBe(`> ${multilingualSample}`);
    expect(frame).toContain('বাংলা');
    expect(frame).toContain('हिन्दी');
    expect(frame).toContain('ফাইল-फ़ाइल.ts');
    expect(frame).toContain('🎉🚀');
    unmount();
  });
});
