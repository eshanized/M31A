import { renderWithProviders } from '../../test-utils/render.js';
import { createMockSettings } from '../../test-utils/settings.js';
import { AboutBox } from './AboutBox.js';
import { Icons } from '../icons/index.js';
import { describe, it, expect, vi } from 'vitest';

// Mock GIT_COMMIT_INFO
vi.mock('../../generated/git-commit.js', () => ({
  GIT_COMMIT_INFO: 'mock-commit-hash',
}));

describe('AboutBox', () => {
  const defaultProps = {
    cliVersion: '1.0.0',
    osVersion: 'macOS',
    sandboxEnv: 'default',
    modelVersion: 'm31a-pro',
    selectedAuthType: 'nvidia-nim',
  };

  it('renders with required props', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <AboutBox {...defaultProps} />,
    );
    const output = lastFrame();
    expect(output).toContain('About M31A');
    expect(output).toContain('1.0.0');
    expect(output).toContain('mock-commit-hash');
    expect(output).toContain('m31a-pro');
    expect(output).toContain('default');
    expect(output).toContain('macOS');
    expect(output).toContain('nvidia-nim');
    unmount();
  });

  it('renders the branded hero and grouped sections', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <AboutBox {...defaultProps} />,
    );
    const output = lastFrame();
    expect(output).toContain('▟██▖'); // long M31A wordmark
    expect(output).toContain(`${Icons.agent} M31A v1.0.0`);
    expect(output).toContain('Build');
    expect(output).toContain('Runtime');
    expect(output).toContain('Connection');
    unmount();
  });

  it('renders Provider and Endpoint correctly', async () => {
    const props = { ...defaultProps, selectedAuthType: 'api-key' };
    const { lastFrame, unmount } = await renderWithProviders(
      <AboutBox {...props} />,
    );
    const output = lastFrame();
    expect(output).toContain('Provider');
    expect(output).toContain('api-key');
    expect(output).toContain('Endpoint');
    unmount();
  });

  it('hides connection details when user identity is hidden', async () => {
    const settings = createMockSettings({
      merged: { ui: { showUserIdentity: false } },
    });
    const { lastFrame, unmount } = await renderWithProviders(
      <AboutBox {...defaultProps} />,
      { settings },
    );
    const output = lastFrame();
    expect(output).not.toContain('Connection');
    expect(output).not.toContain('Endpoint');
    expect(output).toContain('Runtime');
    unmount();
  });

  it('falls back to the mascot on narrow terminals', async () => {
    const { lastFrame, unmount } = await renderWithProviders(
      <AboutBox {...defaultProps} />,
      { width: 40 },
    );
    const output = lastFrame();
    expect(output).not.toContain('▟██▖');
    expect(output).toContain(`${Icons.agent} M31A v1.0.0`);
    unmount();
  });
});
