import { render } from '../../test-utils/render.js';
import { UpdateNotification } from './UpdateNotification.js';
import { describe, it, expect } from 'vitest';

describe('UpdateNotification', () => {
  it('renders message', async () => {
    const { lastFrame, unmount } = await render(
      <UpdateNotification message="Update available!" />,
    );
    expect(lastFrame()).toContain('Update available!');
    unmount();
  });
});
