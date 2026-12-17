import { describe, it, expect } from 'vitest';
import { render } from '../../test-utils/render.js';
import { QueuedPrompts } from './QueuedPrompts.js';
import { Icons } from '../icons/index.js';
import type { QueuedPromptItem } from '../hooks/useQueuedPrompts.js';

const item = (
  id: string,
  text: string,
  source: QueuedPromptItem['source'] = 'queue',
): QueuedPromptItem => ({ id, text, source });

describe('QueuedPrompts', () => {
  it('renders nothing when there are no queued prompts', async () => {
    const { lastFrame, unmount } = await render(<QueuedPrompts items={[]} />);
    expect(lastFrame({ allowEmpty: true })).toBe('');
    unmount();
  });

  it('renders staged prompts with a hint and selection marker', async () => {
    const { lastFrame, unmount } = await render(
      <QueuedPrompts
        items={[item('q1', 'first prompt'), item('q2', 'second prompt')]}
        selectedId="q2"
      />,
    );

    const output = lastFrame();
    expect(output).toContain('Queued prompts');
    expect(output).toContain('Tab edit');
    expect(output).toContain('Enter steer');
    expect(output).toContain('first prompt');
    expect(output).toContain(`${Icons.expand} second prompt`);
    unmount();
  });

  it('marks steered and currently edited entries', async () => {
    const { lastFrame, unmount } = await render(
      <QueuedPrompts
        items={[item('q1', 'live steer', 'steer'), item('q2', 'being edited')]}
        editingId="q2"
      />,
    );

    const output = lastFrame();
    expect(output).toContain('live steer (steer)');
    expect(output).toContain('being edited [editing]');
    unmount();
  });

  it('truncates long prompts and summarizes overflow', async () => {
    const { lastFrame, unmount } = await render(
      <QueuedPrompts
        items={[
          item('q1', `${'a'.repeat(70)}`),
          item('q2', 'two'),
          item('q3', 'three'),
          item('q4', 'four'),
        ]}
      />,
    );

    const output = lastFrame();
    expect(output).toContain(`${'a'.repeat(64)}...`);
    expect(output).toContain('... (+1 more)');
    expect(output).not.toContain('four');
    unmount();
  });

  it('shows the confirm hint for an editing row when a handler exists', async () => {
    const base = {
      items: [item('q1', 'editable')],
      selectedId: 'q1',
      editingId: 'q1',
    };

    const withHandler = await render(
      <QueuedPrompts {...base} onEditConfirm={() => {}} />,
    );
    expect(withHandler.lastFrame()).toContain('↵ confirm');
    withHandler.unmount();

    const withoutHandler = await render(<QueuedPrompts {...base} />);
    expect(withoutHandler.lastFrame()).not.toContain('↵ confirm');
    withoutHandler.unmount();
  });
});
