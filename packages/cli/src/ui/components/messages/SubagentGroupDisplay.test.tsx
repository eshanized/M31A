import { waitFor } from '../../../test-utils/async.js';
import { renderWithProviders } from '../../../test-utils/render.js';
import { SubagentGroupDisplay } from './SubagentGroupDisplay.js';
import { Icons } from '../../icons/index.js';
import { Kind, CoreToolCallStatus, SubagentState } from '@m31a/core';
import type { IndividualToolCallDisplay } from '../../types.js';
import { describe, it, expect, vi } from 'vitest';
import { Text } from 'ink';

vi.mock('../../utils/MarkdownDisplay.js', () => ({
  MarkdownDisplay: ({ text }: { text: string }) => <Text>{text}</Text>,
}));

describe('<SubagentGroupDisplay />', () => {
  const mockToolCalls: IndividualToolCallDisplay[] = [
    {
      callId: 'call-1',
      name: 'agent_1',
      description: 'Test agent 1',
      confirmationDetails: undefined,
      status: CoreToolCallStatus.Executing,
      kind: Kind.Agent,
      resultDisplay: {
        isSubagentProgress: true,
        agentName: 'api-monitor',
        state: SubagentState.RUNNING,
        recentActivity: [
          {
            id: 'act-1',
            type: 'tool_call',
            status: SubagentState.RUNNING,
            content: '',
            displayName: 'Action Required',
            description: 'Verify server is running',
          },
        ],
      },
    },
    {
      callId: 'call-2',
      name: 'agent_2',
      description: 'Test agent 2',
      confirmationDetails: undefined,
      status: CoreToolCallStatus.Success,
      kind: Kind.Agent,
      resultDisplay: {
        isSubagentProgress: true,
        agentName: 'db-manager',
        state: SubagentState.COMPLETED,
        result: 'Database schema validated',
        recentActivity: [
          {
            id: 'act-2',
            type: 'thought',
            status: SubagentState.COMPLETED,
            content: 'Database schema validated',
          },
        ],
      },
    },
  ];

  const renderSubagentGroup = async (
    toolCallsToRender: IndividualToolCallDisplay[],
    height?: number,
  ) =>
    renderWithProviders(
      <SubagentGroupDisplay
        toolCalls={toolCallsToRender}
        terminalWidth={80}
        availableTerminalHeight={height}
        isExpandable={true}
      />,
    );

  it('renders nothing if there are no agent tool calls', async () => {
    const { lastFrame } = await renderSubagentGroup([], 40);
    expect(lastFrame({ allowEmpty: true })).toBe('');
  });

  it('renders collapsed view by default with correct agent counts and states', async () => {
    const { lastFrame } = await renderSubagentGroup(mockToolCalls, 40);
    expect(lastFrame()).toMatchSnapshot();
  });

  it('summarizes failed and timed-out children instead of counting them as running', async () => {
    const toolCalls: IndividualToolCallDisplay[] = [
      {
        callId: 'call-timeout',
        name: 'api-monitor',
        description: 'Timed out agent',
        confirmationDetails: undefined,
        status: CoreToolCallStatus.Error,
        kind: Kind.Agent,
        resultDisplay: {
          isSubagentProgress: true,
          agentName: 'api-monitor',
          state: SubagentState.TIMED_OUT,
          recentActivity: [],
        },
      },
      {
        callId: 'call-error',
        name: 'db-manager',
        description: 'Failed agent',
        confirmationDetails: undefined,
        status: CoreToolCallStatus.Error,
        kind: Kind.Agent,
        resultDisplay: {
          isSubagentProgress: true,
          agentName: 'db-manager',
          state: SubagentState.ERROR,
          recentActivity: [],
        },
      },
    ];

    const { lastFrame } = await renderSubagentGroup(toolCalls, 40);
    expect(lastFrame()).toContain('2 Agents (1 failed, 1 timed out)');
  });

  it('renders a timed-out icon and label for a single collapsed agent', async () => {
    const timedOutAgent: IndividualToolCallDisplay = {
      ...mockToolCalls[0],
      status: CoreToolCallStatus.Error,
      resultDisplay: {
        isSubagentProgress: true,
        agentName: 'api-monitor',
        state: SubagentState.TIMED_OUT,
        recentActivity: [],
      },
    };

    const { lastFrame } = await renderSubagentGroup([timedOutAgent], 40);
    expect(lastFrame()).toContain('Agent Timed Out');
    expect(lastFrame()).toContain(Icons.timedOut);
  });

  it('expands when availableTerminalHeight is undefined', async () => {
    const { lastFrame, rerender } = await renderSubagentGroup(
      mockToolCalls,
      40,
    );

    // Default collapsed view
    await waitFor(() => {
      expect(lastFrame()).toContain('(ctrl+o to expand)');
    });

    // Expand view
    rerender(
      <SubagentGroupDisplay
        toolCalls={mockToolCalls}
        terminalWidth={80}
        availableTerminalHeight={undefined}
        isExpandable={true}
      />,
    );
    await waitFor(() => {
      expect(lastFrame()).toContain('(ctrl+o to collapse)');
    });

    // Collapse view
    rerender(
      <SubagentGroupDisplay
        toolCalls={mockToolCalls}
        terminalWidth={80}
        availableTerminalHeight={40}
        isExpandable={true}
      />,
    );
    await waitFor(() => {
      expect(lastFrame()).toContain('(ctrl+o to expand)');
    });
  });
});
