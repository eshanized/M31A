import type React from 'react';
import { useMemo } from 'react';
import { type TodoList, type TodoStatus } from '@m31a/core';
import { useUIState } from '../../contexts/UIStateContext.js';
import type { HistoryItem } from '../../types.js';
import { Checklist } from '../Checklist.js';
import type { ChecklistItemData } from '../ChecklistItem.js';
import { formatCommand } from '../../key/keybindingUtils.js';
import { Command } from '../../key/keyBindings.js';

const TODO_STATUSES: readonly TodoStatus[] = [
  'pending',
  'in_progress',
  'completed',
  'cancelled',
  'blocked',
];

function isTodoList(value: unknown): value is TodoList {
  if (typeof value !== 'object' || value === null || !('todos' in value)) {
    return false;
  }
  const todos = (value as { todos: unknown }).todos;
  if (!Array.isArray(todos)) {
    return false;
  }
  return todos.every(
    (todo) =>
      typeof todo === 'object' &&
      todo !== null &&
      'description' in todo &&
      typeof todo.description === 'string' &&
      'status' in todo &&
      typeof todo.status === 'string' &&
      (TODO_STATUSES as readonly string[]).includes(todo.status),
  );
}

export function findLatestTodoList(
  history: readonly HistoryItem[],
): TodoList | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry.type !== 'tool_group') {
      continue;
    }
    for (let j = entry.tools.length - 1; j >= 0; j--) {
      const resultDisplay: unknown = entry.tools[j].resultDisplay;
      if (!isTodoList(resultDisplay)) {
        continue;
      }
      return resultDisplay;
    }
  }
  return null;
}

export const TodoTray: React.FC = () => {
  const uiState = useUIState();

  const todos: TodoList | null = useMemo(
    () =>
      // Find the most recent todo list written by tools that output a TodoList
      // (e.g., WriteTodosTool or Tracker tools). Both the history scan and the
      // scan within a tool group run newest-first, so the latest update wins —
      // including an explicitly cleared (empty) list. Malformed results are
      // skipped rather than treated as a todo update.
      findLatestTodoList(uiState.history),
    [uiState.history],
  );

  const checklistItems: ChecklistItemData[] = useMemo(() => {
    if (!todos || !todos.todos) {
      return [];
    }
    return todos.todos.map((todo) => ({
      status: todo.status,
      label: todo.description,
    }));
  }, [todos]);

  if (!todos || !todos.todos) {
    return null;
  }

  return (
    <Checklist
      title="Todo"
      items={checklistItems}
      isExpanded={uiState.showFullTodos}
      toggleHint={`${formatCommand(Command.SHOW_FULL_TODOS)} to toggle`}
    />
  );
};
