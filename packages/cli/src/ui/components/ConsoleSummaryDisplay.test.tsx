import { render } from '../../test-utils/render.js';
import { ConsoleSummaryDisplay } from './ConsoleSummaryDisplay.js';
import { Icons } from '../icons/index.js';
import { describe, it, expect } from 'vitest';

describe('ConsoleSummaryDisplay', () => {
  it('renders nothing when errorCount is 0', async () => {
    const { lastFrame, unmount } = await render(
      <ConsoleSummaryDisplay errorCount={0} />,
    );
    expect(lastFrame({ allowEmpty: true })).toBe('');
    unmount();
  });

  it.each([
    [1, '1 error'],
    [5, '5 errors'],
  ])('renders correct message for %i errors', async (count, expectedText) => {
    const { lastFrame, unmount } = await render(
      <ConsoleSummaryDisplay errorCount={count} />,
    );
    const output = lastFrame();
    expect(output).toContain(expectedText);
    expect(output).toContain(Icons.error);
    expect(output).toContain('(F12 for details)');
    unmount();
  });
});
