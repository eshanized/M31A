import { describe, it, expect } from 'vitest';
import { SubagentState } from '@m31a/core';
import { renderWithProviders } from '../../../test-utils/render.js';
import { UserMessage } from './UserMessage.js';
import { M31aMessage } from './M31aMessage.js';
import { ErrorMessage } from './ErrorMessage.js';
import { WarningMessage } from './WarningMessage.js';
import { InfoMessage } from './InfoMessage.js';
import { HintMessage } from './HintMessage.js';
import { DiffRenderer } from './DiffRenderer.js';
import { TodoTray } from './Todo.js';
import { SubagentProgressDisplay } from './SubagentProgressDisplay.js';

describe('Message & Tool visual SVG snapshots', () => {
  it('matches UserMessage snapshot', async () => {
    const renderResult = await renderWithProviders(
      <UserMessage
        text="Audit all UI components and add deterministic visual snapshots."
        width={76}
      />,
      { width: 76 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches M31aMessage markdown (heading, list, code block, table) snapshot', async () => {
    const markdown = [
      '## Snapshot Summary',
      '',
      '- **Sidebar**: full, compact, narrow, short',
      '- **Dialogs**: model, agent, theme, auth',
      '',
      '```ts',
      'await expect(renderResult).toMatchSvgSnapshot();',
      '```',
      '',
      '| Area | Status |',
      '| ---- | ------ |',
      '| Sidebar | Covered |',
      '| MCP | Covered |',
    ].join('\n');

    const renderResult = await renderWithProviders(
      <M31aMessage text={markdown} isPending={false} terminalWidth={78} />,
      { width: 78 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches streaming M31aMessage pending snapshot', async () => {
    const renderResult = await renderWithProviders(
      <M31aMessage
        text="Inspecting generated SVG snapshots for color and truncation fidelity..."
        isPending={true}
        terminalWidth={78}
      />,
      { width: 78 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches ErrorMessage, WarningMessage, InfoMessage, and HintMessage snapshots', async () => {
    const errRes = await renderWithProviders(
      <ErrorMessage text="Failed to connect to MCP server 'jira' (timeout)." />,
      { width: 76 },
    );
    await expect(errRes).toMatchSvgSnapshot();
    errRes.unmount();

    const warnRes = await renderWithProviders(
      <WarningMessage text="Active provider API key is missing; run /auth." />,
      { width: 76 },
    );
    await expect(warnRes).toMatchSvgSnapshot();
    warnRes.unmount();

    const infoRes = await renderWithProviders(
      <InfoMessage text="Saved 12 visual snapshot baselines." />,
      { width: 76 },
    );
    await expect(infoRes).toMatchSvgSnapshot();
    infoRes.unmount();

    const hintRes = await renderWithProviders(
      <HintMessage text="Tip: Press Alt+S to toggle the sidebar." />,
      { width: 76 },
    );
    await expect(hintRes).toMatchSvgSnapshot();
    hintRes.unmount();
  });

  it('matches DiffRenderer snapshot', async () => {
    const diff = [
      '--- a/src/ui/Sidebar.tsx',
      '+++ b/src/ui/Sidebar.tsx',
      '@@ -10,4 +10,5 @@',
      ' export const Sidebar = () => {',
      '-  const compact = false;',
      '+  const compact = terminalHeight < 22;',
      '+  const showLabels = width >= 24;',
      '   return null;',
      ' };',
    ].join('\n');

    const renderResult = await renderWithProviders(
      <DiffRenderer
        diffContent={diff}
        filename="src/ui/Sidebar.tsx"
        terminalWidth={78}
      />,
      { width: 78 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches TodoTray checklist snapshot', async () => {
    const renderResult = await renderWithProviders(<TodoTray />, {
      width: 72,
      uiState: {
        showFullTodos: true,
        history: [
          {
            id: 1,
            type: 'tool_group',
            tools: [
              {
                callId: 'todo-1',
                name: 'write_todos',
                description: 'Update checklist',
                status: 'success' as never,
                resultDisplay: {
                  todos: [
                    {
                      description: 'Audit UI architecture',
                      status: 'completed',
                    },
                    { description: 'Add SVG snapshots', status: 'in_progress' },
                    {
                      description: 'Run typecheck and lint',
                      status: 'pending',
                    },
                  ],
                },
                confirmationDetails: undefined,
              },
            ],
          },
        ],
      },
    });

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches SubagentProgressDisplay snapshot', async () => {
    const renderResult = await renderWithProviders(
      <SubagentProgressDisplay
        terminalWidth={76}
        progress={{
          isSubagentProgress: true,
          agentName: 'codebase_investigator',
          state: SubagentState.RUNNING,
          recentActivity: [
            {
              id: 'act-1',
              type: 'tool_call',
              content: 'read_file',
              args: JSON.stringify({
                file_path: 'src/ui/components/Sidebar.tsx',
              }),
              status: SubagentState.COMPLETED,
            },
            {
              id: 'act-2',
              type: 'thought',
              content: 'Checking responsive width handling in Sidebar.',
              status: SubagentState.RUNNING,
            },
          ],
        }}
      />,
      { width: 76 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
