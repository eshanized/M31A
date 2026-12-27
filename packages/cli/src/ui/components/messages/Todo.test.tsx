import { render } from '../../../test-utils/render.js';
import { describe, it, expect } from 'vitest';
import { Box } from 'ink';
import { TodoTray } from './Todo.js';
import { CoreToolCallStatus, type Todo } from '@m31a/core';
import { UIStateContext, type UIState } from '../../contexts/UIStateContext.js';
import { type HistoryItem } from '../../types.js';

const createTodoHistoryItem = (todos: Todo[]): HistoryItem =>
  ({
    type: 'tool_group',
    id: '1',
    tools: [
      {
        name: 'write_todos',
        callId: 'tool-1',
        status: CoreToolCallStatus.Success,
        resultDisplay: {
          todos,
        },
      },
    ],
  }) as unknown as HistoryItem;

const createToolGroup = (resultDisplays: unknown[]): HistoryItem =>
  ({
    type: 'tool_group',
    id: 'group',
    tools: resultDisplays.map((resultDisplay, index) => ({
      name: 'write_todos',
      callId: `tool-${index}`,
      status: CoreToolCallStatus.Success,
      resultDisplay,
    })),
  }) as unknown as HistoryItem;

describe.each([true, false])(
  '<TodoTray /> (showFullTodos: %s)',
  async (showFullTodos: boolean) => {
    const renderWithUiState = async (uiState: Partial<UIState>) => {
      const result = await render(
        <UIStateContext.Provider value={uiState as UIState}>
          <TodoTray />
        </UIStateContext.Provider>,
      );
      return result;
    };

    it('renders null when no todos are in the history', async () => {
      const { lastFrame, unmount } = await renderWithUiState({
        history: [],
        showFullTodos,
      });
      expect(lastFrame({ allowEmpty: true })).toMatchSnapshot();
      unmount();
    });

    it('renders null when todo list is empty', async () => {
      const { lastFrame, unmount } = await renderWithUiState({
        history: [createTodoHistoryItem([])],
        showFullTodos,
      });
      expect(lastFrame({ allowEmpty: true })).toMatchSnapshot();
      unmount();
    });

    it('renders when todos exist but none are in progress', async () => {
      const { lastFrame, unmount } = await renderWithUiState({
        history: [
          createTodoHistoryItem([
            { description: 'Pending Task', status: 'pending' },
            { description: 'In Progress Task', status: 'cancelled' },
            { description: 'Completed Task', status: 'completed' },
          ]),
        ],
        showFullTodos,
      });
      expect(lastFrame()).toMatchSnapshot();
      unmount();
    });

    it('renders when todos exist and one is in progress', async () => {
      const { lastFrame, unmount } = await renderWithUiState({
        history: [
          createTodoHistoryItem([
            { description: 'Pending Task', status: 'pending' },
            { description: 'Task 2', status: 'in_progress' },
            { description: 'In Progress Task', status: 'cancelled' },
            { description: 'Completed Task', status: 'completed' },
          ]),
        ],
        showFullTodos,
      });
      expect(lastFrame()).toMatchSnapshot();
      unmount();
    });

    it('renders a todo list with long descriptions that wrap when full view is on', async () => {
      const { lastFrame, unmount } = await render(
        <Box width="50">
          <UIStateContext.Provider
            value={
              {
                history: [
                  createTodoHistoryItem([
                    {
                      description:
                        'This is a very long description for a pending task that should wrap around multiple lines when the terminal width is constrained.',
                      status: 'in_progress',
                    },
                    {
                      description:
                        'Another completed task with an equally verbose description to test wrapping behavior.',
                      status: 'completed',
                    },
                  ]),
                ],
                showFullTodos,
              } as UIState
            }
          >
            <TodoTray />
          </UIStateContext.Provider>
        </Box>,
      );
      expect(lastFrame()).toMatchSnapshot();
      unmount();
    });

    it('renders the most recent todo list when multiple write_todos calls are in history', async () => {
      const { lastFrame, unmount } = await renderWithUiState({
        history: [
          createTodoHistoryItem([
            { description: 'Older Task 1', status: 'completed' },
            { description: 'Older Task 2', status: 'pending' },
          ]),
          createTodoHistoryItem([
            { description: 'Newer Task 1', status: 'pending' },
            { description: 'Newer Task 2', status: 'in_progress' },
          ]),
        ],
        showFullTodos,
      });
      expect(lastFrame()).toMatchSnapshot();
      unmount();
    });

    it('renders full list when all todos are inactive', async () => {
      const { lastFrame, unmount } = await renderWithUiState({
        history: [
          createTodoHistoryItem([
            { description: 'Task 1', status: 'completed' },
            { description: 'Task 2', status: 'cancelled' },
          ]),
        ],
        showFullTodos,
      });
      expect(lastFrame({ allowEmpty: true })).toMatchSnapshot();
      unmount();
    });
  },
);

describe('<TodoTray /> latest-update selection', () => {
  const renderTray = async (history: HistoryItem[]) => {
    const result = await render(
      <UIStateContext.Provider
        value={{ history, showFullTodos: true } as UIState}
      >
        <TodoTray />
      </UIStateContext.Provider>,
    );
    return result;
  };

  it('selects the latest todo-producing tool within a single tool group', async () => {
    const { lastFrame, unmount } = await renderTray([
      createToolGroup([
        { todos: [{ description: 'OlderInGroup', status: 'pending' }] },
        {
          todos: [
            { description: 'NewerInGroup', status: 'in_progress' },
            { description: 'BlockedInGroup', status: 'blocked' },
          ],
        },
      ]),
    ]);
    const frame = lastFrame();
    expect(frame).toContain('NewerInGroup');
    expect(frame).toContain('BlockedInGroup');
    expect(frame).not.toContain('OlderInGroup');
    unmount();
  });

  it('lets an explicitly cleared list supersede an older populated list in the same group', async () => {
    const { lastFrame, unmount } = await renderTray([
      createToolGroup([
        { todos: [{ description: 'ClearedTask', status: 'pending' }] },
        { todos: [] },
      ]),
    ]);
    expect(lastFrame({ allowEmpty: true })).not.toContain('ClearedTask');
    unmount();
  });

  it('does not mistake unrelated later tool results for todo updates', async () => {
    const { lastFrame, unmount } = await renderTray([
      createToolGroup([
        { todos: [{ description: 'SurvivingTask', status: 'in_progress' }] },
        'plain string output',
        { fileDiff: 'diff', fileName: 'a.ts' },
      ]),
    ]);
    expect(lastFrame()).toContain('SurvivingTask');
    unmount();
  });

  it.each([
    ['null resultDisplay', null],
    ['undefined resultDisplay', undefined],
    ['string resultDisplay', 'not-an-object'],
    ['non-array todos', { todos: 'not-an-array' }],
    [
      'todo item missing status',
      { todos: [{ description: 'BadTask', status: 'bogus' }] },
    ],
    ['null todo item', { todos: [null] }],
  ])(
    'skips malformed later result (%s) and keeps the last valid list',
    async (_label, malformed) => {
      const { lastFrame, unmount } = await renderTray([
        createTodoHistoryItem([
          { description: 'ValidTask', status: 'in_progress' },
        ]),
        createToolGroup([malformed]),
      ]);
      const frame = lastFrame();
      expect(frame).toContain('ValidTask');
      expect(frame).not.toContain('BadTask');
      unmount();
    },
  );
});
