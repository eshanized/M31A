import { useCallback, useEffect, useReducer, useRef } from 'react';

/**
 * A prompt staged by the user while the agent is working. `steer` marked items
 * were submitted with the steer command; `queue` marked items were staged for
 * the next turn.
 */
export interface QueuedPromptItem {
  readonly id: string;
  readonly text: string;
  readonly source: 'queue' | 'steer';
}

export interface QueuedPromptsState {
  readonly items: readonly QueuedPromptItem[];
  readonly selectedId: string | null;
  readonly editingId: string | null;
  readonly editingOriginal: string | null;
  readonly nextId: number;
}

export type QueuedPromptsAction =
  | {
      readonly type: 'enqueue';
      readonly text: string;
      readonly source?: QueuedPromptItem['source'];
    }
  | { readonly type: 'remove'; readonly id: string }
  | { readonly type: 'clear' }
  | { readonly type: 'select'; readonly id: string | null }
  | { readonly type: 'moveSelection'; readonly direction: 1 | -1 }
  | { readonly type: 'beginEdit'; readonly id: string }
  | { readonly type: 'cancelEdit' }
  | {
      readonly type: 'commitEdit';
      readonly id: string;
      readonly text: string;
    }
  | { readonly type: 'promote'; readonly id: string };

export function normalizeQueuedPrompt(text: string): string {
  return text.trim();
}

export function createQueuedPromptsState(): QueuedPromptsState {
  return {
    items: [],
    selectedId: null,
    editingId: null,
    editingOriginal: null,
    nextId: 1,
  };
}

/** Picks a neighbour after an item is removed so keyboard focus is not lost. */
function selectionAfterRemoval(
  items: readonly QueuedPromptItem[],
  removedIndex: number,
  currentSelectedId: string | null,
): string | null {
  if (currentSelectedId === null || items.length === 0) {
    return null;
  }
  const next = items[removedIndex] ?? items[removedIndex - 1];
  return next?.id ?? null;
}

function withoutItem(
  state: QueuedPromptsState,
  id: string,
): {
  items: readonly QueuedPromptItem[];
  selectedId: string | null;
  editingId: string | null;
  editingOriginal: string | null;
} {
  const index = state.items.findIndex((item) => item.id === id);
  if (index === -1) {
    return {
      items: state.items,
      selectedId: state.selectedId,
      editingId: state.editingId,
      editingOriginal: state.editingOriginal,
    };
  }

  const items = state.items.filter((item) => item.id !== id);
  return {
    items,
    selectedId: selectionAfterRemoval(items, index, state.selectedId),
    editingId: state.editingId === id ? null : state.editingId,
    editingOriginal: state.editingId === id ? null : state.editingOriginal,
  };
}

/**
 * Pure store for prompts staged during a running turn. Kept side-effect free
 * so queue behaviour (ordering, editing, promotion, selection) is testable
 * without mounting the Ink UI.
 */
export function queuedPromptsReducer(
  state: QueuedPromptsState,
  action: QueuedPromptsAction,
): QueuedPromptsState {
  switch (action.type) {
    case 'enqueue': {
      const text = normalizeQueuedPrompt(action.text);
      if (!text) {
        return state;
      }
      const item: QueuedPromptItem = {
        id: `q${state.nextId}`,
        text,
        source: action.source ?? 'queue',
      };
      return {
        ...state,
        items: [...state.items, item],
        nextId: state.nextId + 1,
      };
    }
    case 'remove': {
      const removed = withoutItem(state, action.id);
      if (removed.items === state.items) {
        return state;
      }
      return { ...state, ...removed };
    }
    case 'clear':
      return state.items.length === 0
        ? state
        : {
            ...state,
            items: [],
            selectedId: null,
            editingId: null,
            editingOriginal: null,
          };
    case 'select':
      if (state.selectedId === action.id) {
        return state;
      }
      return {
        ...state,
        selectedId: action.id,
        editingId: null,
        editingOriginal: null,
      };
    case 'moveSelection': {
      if (state.items.length === 0) {
        return state;
      }
      const currentIndex = state.items.findIndex(
        (item) => item.id === state.selectedId,
      );
      const nextIndex =
        currentIndex === -1
          ? action.direction === 1
            ? 0
            : state.items.length - 1
          : (currentIndex + action.direction + state.items.length) %
            state.items.length;
      const nextId = state.items[nextIndex]?.id ?? null;
      if (nextId === state.selectedId) {
        return state;
      }
      return {
        ...state,
        selectedId: nextId,
        editingId: null,
        editingOriginal: null,
      };
    }
    case 'beginEdit': {
      const item = state.items.find((entry) => entry.id === action.id);
      if (!item || state.editingId === action.id) {
        return state;
      }
      return {
        ...state,
        selectedId: action.id,
        editingId: action.id,
        editingOriginal: item.text,
      };
    }
    case 'cancelEdit':
      if (state.editingId === null) {
        return state;
      }
      return { ...state, editingId: null, editingOriginal: null };
    case 'commitEdit': {
      const item = state.items.find((entry) => entry.id === action.id);
      if (!item) {
        return state;
      }
      const text = normalizeQueuedPrompt(action.text);
      if (!text) {
        return { ...state, ...withoutItem(state, action.id) };
      }
      if (item.text === text && state.editingId === null) {
        return state;
      }
      return {
        ...state,
        items: state.items.map((entry) =>
          entry.id === action.id ? { ...entry, text } : entry,
        ),
        editingId: state.editingId === action.id ? null : state.editingId,
        editingOriginal:
          state.editingId === action.id ? null : state.editingOriginal,
      };
    }
    case 'promote': {
      const removed = withoutItem(state, action.id);
      if (removed.items === state.items) {
        return state;
      }
      return { ...state, ...removed };
    }
    default:
      return state;
  }
}

export function getSelectedQueuedPrompt(
  state: QueuedPromptsState,
): QueuedPromptItem | undefined {
  return state.items.find((item) => item.id === state.selectedId);
}

export interface UseQueuedPromptsOptions {
  /** Delivers a promoted prompt into the active turn (or a new turn when idle). */
  onSteer: (text: string) => void;
  /** When true, staged prompts are promoted one by one once the turn goes idle. */
  autoDrainWhenIdle?: boolean;
}

export interface QueuedPromptsApi {
  readonly items: readonly QueuedPromptItem[];
  readonly selectedId: string | null;
  readonly editingId: string | null;
  readonly editingOriginal: string | null;
  enqueue: (text: string, source?: QueuedPromptItem['source']) => void;
  clear: () => void;
  remove: (id: string) => void;
  select: (id: string | null) => void;
  moveSelection: (direction: 1 | -1) => void;
  beginEdit: (id: string) => void;
  cancelEdit: () => string | null;
  commitEdit: (id: string, text: string) => void;
  /** Removes an item and steers its text; returns the steered text, if any. */
  promote: (id: string, overrideText?: string) => string | null;
  /** Sends text straight to the active turn without staging it. */
  steer: (text: string) => void;
}

/**
 * React binding for the queued prompt store. All mutations go through the
 * pure reducer; `promote`/`steer` are the only paths that touch the agent.
 */
export function useQueuedPrompts({
  onSteer,
  autoDrainWhenIdle = false,
}: UseQueuedPromptsOptions): QueuedPromptsApi {
  const [state, dispatch] = useReducer(
    queuedPromptsReducer,
    undefined,
    createQueuedPromptsState,
  );
  const stateRef = useRef(state);
  stateRef.current = state;
  const onSteerRef = useRef(onSteer);
  onSteerRef.current = onSteer;
  const drainingRef = useRef<Set<string>>(new Set());

  const enqueue = useCallback(
    (text: string, source?: QueuedPromptItem['source']) => {
      if (!normalizeQueuedPrompt(text)) {
        return;
      }
      dispatch({ type: 'enqueue', text, source });
    },
    [],
  );

  const clear = useCallback(() => dispatch({ type: 'clear' }), []);
  const remove = useCallback(
    (id: string) => dispatch({ type: 'remove', id }),
    [],
  );
  const select = useCallback(
    (id: string | null) => dispatch({ type: 'select', id }),
    [],
  );
  const moveSelection = useCallback(
    (direction: 1 | -1) => dispatch({ type: 'moveSelection', direction }),
    [],
  );
  const beginEdit = useCallback(
    (id: string) => dispatch({ type: 'beginEdit', id }),
    [],
  );
  const commitEdit = useCallback(
    (id: string, text: string) => dispatch({ type: 'commitEdit', id, text }),
    [],
  );
  const cancelEdit = useCallback(() => {
    const original = stateRef.current.editingOriginal;
    dispatch({ type: 'cancelEdit' });
    return original;
  }, []);

  const steer = useCallback((text: string) => {
    const normalized = normalizeQueuedPrompt(text);
    if (normalized) {
      onSteerRef.current(normalized);
    }
  }, []);

  const promote = useCallback((id: string, overrideText?: string) => {
    const item = stateRef.current.items.find((entry) => entry.id === id);
    if (!item) {
      return null;
    }
    const text = normalizeQueuedPrompt(overrideText ?? item.text);
    if (overrideText !== undefined) {
      dispatch({ type: 'commitEdit', id, text: overrideText });
    }
    dispatch({ type: 'promote', id });
    if (text) {
      onSteerRef.current(text);
    }
    return text || null;
  }, []);

  useEffect(() => {
    if (!autoDrainWhenIdle) {
      return;
    }
    const first = stateRef.current.items[0];
    if (!first || drainingRef.current.has(first.id)) {
      return;
    }
    drainingRef.current.add(first.id);
    promote(first.id);
    // Each promotion removes an item, which re-runs this effect for the next.
  }, [autoDrainWhenIdle, state.items.length, promote]);

  return {
    items: state.items,
    selectedId: state.selectedId,
    editingId: state.editingId,
    editingOriginal: state.editingOriginal,
    enqueue,
    clear,
    remove,
    select,
    moveSelection,
    beginEdit,
    cancelEdit,
    commitEdit,
    promote,
    steer,
  };
}
