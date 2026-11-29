import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { render } from '../../test-utils/render.js';
import {
  createQueuedPromptsState,
  getSelectedQueuedPrompt,
  queuedPromptsReducer,
  useQueuedPrompts,
  type QueuedPromptsApi,
} from './useQueuedPrompts.js';

describe('queuedPromptsReducer', () => {
  it('starts with an empty queue', () => {
    expect(createQueuedPromptsState()).toEqual({
      items: [],
      selectedId: null,
      editingId: null,
      editingOriginal: null,
      nextId: 1,
    });
  });

  it('enqueues trimmed prompts in order with stable ids', () => {
    let state = createQueuedPromptsState();
    state = queuedPromptsReducer(state, {
      type: 'enqueue',
      text: '  first prompt  ',
    });
    state = queuedPromptsReducer(state, {
      type: 'enqueue',
      text: 'second prompt',
      source: 'steer',
    });

    expect(state.items).toEqual([
      { id: 'q1', text: 'first prompt', source: 'queue' },
      { id: 'q2', text: 'second prompt', source: 'steer' },
    ]);
    expect(state.nextId).toBe(3);
  });

  it('ignores blank prompts without changing the state identity', () => {
    const initial = createQueuedPromptsState();
    const state = queuedPromptsReducer(initial, {
      type: 'enqueue',
      text: '   \n  ',
    });
    expect(state).toBe(initial);
  });

  it('moves selection with wrap-around and ignores an empty queue', () => {
    let state = createQueuedPromptsState();
    expect(
      queuedPromptsReducer(state, { type: 'moveSelection', direction: 1 }),
    ).toBe(state);

    state = queuedPromptsReducer(state, { type: 'enqueue', text: 'one' });
    state = queuedPromptsReducer(state, { type: 'enqueue', text: 'two' });

    state = queuedPromptsReducer(state, {
      type: 'moveSelection',
      direction: 1,
    });
    expect(state.selectedId).toBe('q1');
    state = queuedPromptsReducer(state, {
      type: 'moveSelection',
      direction: 1,
    });
    expect(state.selectedId).toBe('q2');
    state = queuedPromptsReducer(state, {
      type: 'moveSelection',
      direction: 1,
    });
    expect(state.selectedId).toBe('q1');
    state = queuedPromptsReducer(state, {
      type: 'moveSelection',
      direction: -1,
    });
    expect(state.selectedId).toBe('q2');
  });

  it('removes an entry and moves selection to a neighbour', () => {
    let state = createQueuedPromptsState();
    for (const text of ['one', 'two', 'three']) {
      state = queuedPromptsReducer(state, { type: 'enqueue', text });
    }
    state = queuedPromptsReducer(state, { type: 'select', id: 'q2' });

    state = queuedPromptsReducer(state, { type: 'remove', id: 'q2' });
    expect(state.items.map((item) => item.id)).toEqual(['q1', 'q3']);
    expect(state.selectedId).toBe('q3');

    const unchanged = queuedPromptsReducer(state, {
      type: 'remove',
      id: 'missing',
    });
    expect(unchanged).toBe(state);
  });

  it('supports begin/cancel/commit edit flows', () => {
    let state = createQueuedPromptsState();
    state = queuedPromptsReducer(state, {
      type: 'enqueue',
      text: 'original prompt',
    });
    state = queuedPromptsReducer(state, {
      type: 'beginEdit',
      id: 'q1',
    });
    expect(state.editingId).toBe('q1');
    expect(state.editingOriginal).toBe('original prompt');

    state = queuedPromptsReducer(state, { type: 'cancelEdit' });
    expect(state.editingId).toBeNull();
    expect(state.items[0]?.text).toBe('original prompt');

    state = queuedPromptsReducer(state, { type: 'beginEdit', id: 'q1' });
    state = queuedPromptsReducer(state, {
      type: 'commitEdit',
      id: 'q1',
      text: '  edited prompt  ',
    });
    expect(state.items[0]?.text).toBe('edited prompt');
    expect(state.editingId).toBeNull();

    // Committing an empty edit deletes the entry.
    state = queuedPromptsReducer(state, { type: 'beginEdit', id: 'q1' });
    state = queuedPromptsReducer(state, {
      type: 'commitEdit',
      id: 'q1',
      text: '  ',
    });
    expect(state.items).toHaveLength(0);
  });

  it('promotes an item by removing it from the queue', () => {
    let state = createQueuedPromptsState();
    state = queuedPromptsReducer(state, { type: 'enqueue', text: 'steer me' });
    state = queuedPromptsReducer(state, { type: 'select', id: 'q1' });
    const promoted = getSelectedQueuedPrompt(state);

    state = queuedPromptsReducer(state, { type: 'promote', id: 'q1' });
    expect(promoted?.text).toBe('steer me');
    expect(state.items).toHaveLength(0);
    expect(state.selectedId).toBeNull();
  });
});

describe('useQueuedPrompts', () => {
  const renderQueue = async (options: {
    onSteer: (text: string) => void;
    autoDrainWhenIdle?: boolean;
  }) => {
    let api: QueuedPromptsApi | undefined;
    function TestComponent(props: typeof options) {
      api = useQueuedPrompts(props);
      return null;
    }
    const rendered = await render(<TestComponent {...options} />);
    return {
      result: {
        // Getter must stay live: each state update produces a new API object.
        get current() {
          return api!;
        },
      },
      rerender: (next: Partial<typeof options>) =>
        rendered.rerender(<TestComponent {...options} {...next} />),
    };
  };

  it('steers promoted prompts and drops them from the queue', async () => {
    const onSteer = vi.fn();
    const { result } = await renderQueue({ onSteer });

    act(() => {
      result.current.enqueue('  first  ');
      result.current.enqueue('second');
    });
    expect(result.current.items.map((item) => item.text)).toEqual([
      'first',
      'second',
    ]);

    let steered: string | null = null;
    act(() => {
      steered = result.current.promote('q1');
    });
    expect(steered).toBe('first');
    expect(onSteer).toHaveBeenCalledExactlyOnceWith('first');
    expect(result.current.items.map((item) => item.text)).toEqual(['second']);
  });

  it('promotes with the edited text without re-staging it', async () => {
    const onSteer = vi.fn();
    const { result } = await renderQueue({ onSteer });

    act(() => {
      result.current.enqueue('old text');
      result.current.beginEdit('q1');
    });
    let steered: string | null = null;
    act(() => {
      steered = result.current.promote('q1', '  new text  ');
    });

    expect(steered).toBe('new text');
    expect(onSteer).toHaveBeenCalledExactlyOnceWith('new text');
    expect(result.current.items).toHaveLength(0);
  });

  it('steers directly without adding a queue entry', async () => {
    const onSteer = vi.fn();
    const { result } = await renderQueue({ onSteer });

    act(() => {
      result.current.steer('  live steering  ');
      result.current.steer('   ');
    });

    expect(onSteer).toHaveBeenCalledTimes(1);
    expect(onSteer).toHaveBeenCalledWith('live steering');
    expect(result.current.items).toHaveLength(0);
  });

  it('returns the original text when cancelling an edit', async () => {
    const onSteer = vi.fn();
    const { result } = await renderQueue({ onSteer });
    act(() => {
      result.current.enqueue('original');
      result.current.beginEdit('q1');
    });

    let restored: string | null = null;
    act(() => {
      restored = result.current.cancelEdit();
    });
    expect(restored).toBe('original');
    expect(result.current.editingId).toBeNull();
    expect(result.current.items[0]?.text).toBe('original');
  });

  it('drains one staged prompt at a time when the turn goes idle', async () => {
    const onSteer = vi.fn();
    const { result, rerender } = await renderQueue({
      onSteer,
      autoDrainWhenIdle: false,
    });

    act(() => {
      result.current.enqueue('queued one');
      result.current.enqueue('queued two');
    });
    expect(onSteer).not.toHaveBeenCalled();

    await act(async () => {
      rerender({ autoDrainWhenIdle: true });
    });

    expect(onSteer).toHaveBeenCalledWith('queued one');
    expect(onSteer).toHaveBeenCalledWith('queued two');
    expect(result.current.items).toHaveLength(0);
  });
});
