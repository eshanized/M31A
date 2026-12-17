import type React from 'react';
import { useEffect, useId } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../../semantic-colors.js';
import type { IndividualToolCallDisplay } from '../../types.js';
import {
  isSubagentProgress,
  checkExhaustive,
  type SubagentActivityItem,
  SubagentState,
} from '@m31a/core';
import {
  SubagentProgressDisplay,
  formatToolArgs,
} from './SubagentProgressDisplay.js';
import { useOverflowActions } from '../../contexts/OverflowContext.js';
import { Icon, getIconGlyph, useIconMode } from '../../icons/index.js';

export interface SubagentGroupDisplayProps {
  toolCalls: IndividualToolCallDisplay[];
  availableTerminalHeight?: number;
  terminalWidth: number;
  borderColor?: string;
  borderDimColor?: boolean;
  isFirst?: boolean;
  isExpandable?: boolean;
}

export const SubagentGroupDisplay: React.FC<SubagentGroupDisplayProps> = ({
  toolCalls,
  availableTerminalHeight,
  terminalWidth,
  borderColor,
  borderDimColor,
  isFirst,
  isExpandable = true,
}) => {
  const isExpanded = availableTerminalHeight === undefined;
  const overflowActions = useOverflowActions();
  const uniqueId = useId();
  const overflowId = `subagent-${uniqueId}`;
  const iconMode = useIconMode();
  const thinkingGlyph = getIconGlyph('thinking', iconMode);

  useEffect(() => {
    if (isExpandable && overflowActions) {
      // Register with the global overflow system so "ctrl+o to expand" shows in the sticky footer
      // and AppContainer passes the shortcut through.
      overflowActions.addOverflowingId(overflowId);
    }
    return () => {
      if (overflowActions) {
        overflowActions.removeOverflowingId(overflowId);
      }
    };
  }, [isExpandable, overflowActions, overflowId]);

  if (toolCalls.length === 0) {
    return null;
  }

  let headerText = '';
  if (toolCalls.length === 1) {
    const singleAgent = toolCalls[0].resultDisplay;
    if (isSubagentProgress(singleAgent)) {
      switch (singleAgent.state) {
        case SubagentState.COMPLETED:
          headerText = 'Agent Completed';
          break;
        case SubagentState.CANCELLED:
          headerText = 'Agent Cancelled';
          break;
        case SubagentState.TIMED_OUT:
          headerText = 'Agent Timed Out';
          break;
        case SubagentState.ERROR:
          headerText = 'Agent Error';
          break;
        case SubagentState.NEEDS_CLARIFICATION:
          headerText = 'Agent Blocked — Waiting for User Clarification';
          break;
        default:
          headerText = 'Running Agent...';
          break;
      }
    } else {
      headerText = 'Running Agent...';
    }
  } else {
    let completedCount = 0;
    let runningCount = 0;
    let failedCount = 0;
    let timedOutCount = 0;
    let cancelledCount = 0;
    let blockedCount = 0;
    for (const tc of toolCalls) {
      const progress = tc.resultDisplay;
      if (isSubagentProgress(progress)) {
        if (progress.state === SubagentState.COMPLETED) completedCount++;
        else if (progress.state === SubagentState.RUNNING) runningCount++;
        else if (progress.state === SubagentState.TIMED_OUT) timedOutCount++;
        else if (progress.state === SubagentState.CANCELLED) cancelledCount++;
        else if (progress.state === SubagentState.ERROR) failedCount++;
        else if (progress.state === SubagentState.NEEDS_CLARIFICATION)
          blockedCount++;
      } else {
        // It hasn't emitted progress yet, but it is "running"
        runningCount++;
      }
    }

    const terminalSummary = [
      completedCount > 0 ? `${completedCount} completed` : undefined,
      blockedCount > 0
        ? `${blockedCount} blocked pending clarification`
        : undefined,
      failedCount > 0 ? `${failedCount} failed` : undefined,
      timedOutCount > 0 ? `${timedOutCount} timed out` : undefined,
      cancelledCount > 0 ? `${cancelledCount} cancelled` : undefined,
    ].filter((part): part is string => part !== undefined);

    const allTerminal = runningCount === 0 && terminalSummary.length > 0;
    if (allTerminal && completedCount === toolCalls.length) {
      headerText = `${toolCalls.length} Agents Completed`;
    } else if (terminalSummary.length > 0) {
      const runningSummary =
        runningCount > 0 ? `${runningCount} running, ` : '';
      headerText =
        `${toolCalls.length} Agents (${runningSummary}${terminalSummary.join(', ')})` +
        (allTerminal ? '' : '...');
    } else {
      headerText = `Running ${toolCalls.length} Agents...`;
    }
  }
  const toggleText = `(ctrl+o to ${isExpanded ? 'collapse' : 'expand'})`;

  const renderCollapsedRow = (
    key: string,
    agentName: string,
    icon: React.ReactNode,
    content: string,
    displayArgs?: string,
  ) => (
    <Box key={key} flexDirection="row" marginLeft={0} marginTop={0}>
      <Box minWidth={2} flexShrink={0}>
        {icon}
      </Box>
      <Box flexShrink={0}>
        <Text bold color={theme.text.primary} wrap="truncate">
          {agentName}
        </Text>
      </Box>
      <Box flexShrink={0}>
        <Text color={theme.text.secondary}> · </Text>
      </Box>
      <Box flexShrink={1} minWidth={0}>
        <Text color={theme.text.secondary} wrap="truncate">
          {content}
          {displayArgs && ` ${displayArgs}`}
        </Text>
      </Box>
    </Box>
  );

  return (
    <Box
      flexDirection="column"
      width={terminalWidth}
      borderLeft={true}
      borderRight={true}
      borderTop={isFirst}
      borderBottom={false}
      borderColor={borderColor}
      borderDimColor={borderDimColor}
      borderStyle="round"
      paddingLeft={1}
      paddingTop={0}
      paddingBottom={0}
    >
      <Box flexDirection="row" gap={1} marginBottom={isExpanded ? 1 : 0}>
        <Icon name="planning" color={theme.text.secondary} />
        <Text bold color={theme.text.primary}>
          {headerText}
        </Text>
        {isExpandable && <Text color={theme.text.secondary}>{toggleText}</Text>}
      </Box>

      {toolCalls.map((toolCall) => {
        const progress = toolCall.resultDisplay;

        if (!isSubagentProgress(progress)) {
          const agentName = toolCall.name || 'agent';
          if (!isExpanded) {
            return renderCollapsedRow(
              toolCall.callId,
              agentName,
              <Text color={theme.text.primary}>!</Text>,
              'Starting...',
            );
          } else {
            return (
              <Box
                key={toolCall.callId}
                flexDirection="column"
                marginLeft={0}
                marginBottom={1}
              >
                <Box flexDirection="row" gap={1}>
                  <Text color={theme.text.primary}>!</Text>
                  <Text bold color={theme.text.primary}>
                    {agentName}
                  </Text>
                </Box>
                <Box marginLeft={2}>
                  <Text color={theme.text.secondary}>Starting...</Text>
                </Box>
              </Box>
            );
          }
        }

        const history = toolCall.subagentHistory ?? progress.recentActivity;
        const lastActivity: SubagentActivityItem | undefined =
          history[history.length - 1];

        // Collapsed View: Show single compact line per agent
        if (!isExpanded) {
          let content = 'Starting...';
          let formattedArgs: string | undefined;

          if (progress.state === SubagentState.COMPLETED) {
            if (
              progress.terminateReason &&
              progress.terminateReason !== 'GOAL'
            ) {
              content = `Finished Early (${progress.terminateReason})`;
            } else {
              content = 'Completed successfully';
            }
          } else if (progress.state === SubagentState.NEEDS_CLARIFICATION) {
            content = 'Blocked — waiting for user clarification';
          } else if (lastActivity) {
            // Match expanded view logic exactly:
            // Primary text: displayName || content
            content = lastActivity.displayName || lastActivity.content;

            // Secondary text: description || formatToolArgs(args)
            if (lastActivity.description) {
              formattedArgs = lastActivity.description;
            } else if (lastActivity.type === 'tool_call' && lastActivity.args) {
              formattedArgs = formatToolArgs(lastActivity.args);
            }
          }

          const displayArgs =
            progress.state === SubagentState.COMPLETED ? '' : formattedArgs;

          const renderStatusIcon = () => {
            const state = progress.state ?? SubagentState.RUNNING;
            switch (state) {
              case SubagentState.RUNNING:
                return <Icon name="running" color={theme.text.primary} />;
              case SubagentState.COMPLETED:
                return <Icon name="success" color={theme.status.success} />;
              case SubagentState.CANCELLED:
                return <Icon name="info" color={theme.status.warning} />;
              case SubagentState.TIMED_OUT:
                return <Icon name="timedOut" color={theme.status.warning} />;
              case SubagentState.ERROR:
                return <Icon name="error" color={theme.status.error} />;
              case SubagentState.NEEDS_CLARIFICATION:
                return (
                  <Icon
                    name="waitingForApproval"
                    color={theme.status.warning}
                  />
                );
              default:
                return checkExhaustive(state);
            }
          };

          return renderCollapsedRow(
            toolCall.callId,
            progress.agentName,
            renderStatusIcon(),
            lastActivity?.type === 'thought'
              ? `${thinkingGlyph} ${content}`
              : content,
            displayArgs,
          );
        }

        // Expanded View: Render full history
        return (
          <Box
            key={toolCall.callId}
            flexDirection="column"
            marginLeft={0}
            marginBottom={1}
          >
            <SubagentProgressDisplay
              progress={progress}
              terminalWidth={terminalWidth}
              historyOverrides={toolCall.subagentHistory}
            />
          </Box>
        );
      })}
    </Box>
  );
};
