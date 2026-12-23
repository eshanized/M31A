import { describe, it, expect, vi } from 'vitest';
import type { Config, PolicyUpdateConfirmationRequest } from '@m31a/core';
import { renderWithProviders } from '../../test-utils/render.js';
import { PolicyUpdateDialog } from './PolicyUpdateDialog.js';

describe('<PolicyUpdateDialog /> visual snapshots', () => {
  it('matches workspace policy update confirmation snapshot', async () => {
    const mockConfig = {
      loadWorkspacePolicies: vi.fn().mockResolvedValue(undefined),
    } as unknown as Config;

    const request = {
      scope: 'workspace',
      identifier: '/home/dev/workspace/M31A/.m31a/policies',
      policyDir: '/home/dev/workspace/M31A/.m31a/policies',
      newHash: 'sha256-fixed-hash',
    } as PolicyUpdateConfirmationRequest;

    const renderResult = await renderWithProviders(
      <PolicyUpdateDialog
        config={mockConfig}
        request={request}
        onClose={vi.fn()}
      />,
      { width: 84 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
