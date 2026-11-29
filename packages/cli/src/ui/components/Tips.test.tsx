import { render } from '../../test-utils/render.js';
import { Tips } from './Tips.js';
import { describe, it, expect, vi } from 'vitest';
import type { Config } from '@m31a/core';

describe('Tips', () => {
  it.each([
    { fileCount: 0, description: 'renders all tips including M31A.md tip' },
    { fileCount: 5, description: 'renders fewer tips when M31A.md exists' },
  ])('$description', async ({ fileCount }) => {
    const config = {
      getM31aMdFileCount: vi.fn().mockReturnValue(fileCount),
    } as unknown as Config;

    const { lastFrame, unmount } = await render(<Tips config={config} />);
    expect(lastFrame()).toMatchSnapshot();
    unmount();
  });
});
