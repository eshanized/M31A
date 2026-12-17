import type React from 'react';
import { Box, Text } from 'ink';
import { CoreToolCallStatus } from '@m31a/core';
import { ToolStatusIndicator } from './ToolShared.js';
import { theme } from '../../semantic-colors.js';
import { Icon } from '../../icons/index.js';
import type { IndividualToolCallDisplay } from '../../types.js';

export interface SkillGroupDisplayProps {
  toolCalls: IndividualToolCallDisplay[];
  terminalWidth: number;
  borderColor?: string;
  borderDimColor?: boolean;
  isFirst?: boolean;
}

function skillName(toolCall: IndividualToolCallDisplay): string {
  const name = toolCall.args?.['name'];
  return typeof name === 'string' && name.trim().length > 0
    ? name.trim()
    : 'Unknown skill';
}

function skillDescription(toolCall: IndividualToolCallDisplay): string {
  const name = skillName(toolCall);
  const prefix = `"${name}": `;
  return toolCall.description.startsWith(prefix)
    ? toolCall.description.slice(prefix.length)
    : toolCall.description;
}

function skillStatus(toolCall: IndividualToolCallDisplay): string {
  switch (toolCall.status) {
    case CoreToolCallStatus.Success:
      return 'Loaded';
    case CoreToolCallStatus.Error: {
      const error =
        typeof toolCall.resultDisplay === 'string'
          ? toolCall.resultDisplay.replace(/\s+/g, ' ').trim()
          : '';
      return error ? `Failed: ${error}` : 'Activation failed';
    }
    case CoreToolCallStatus.Cancelled:
      return 'Activation cancelled';
    case CoreToolCallStatus.AwaitingApproval:
      return 'Waiting for approval';
    case CoreToolCallStatus.Executing:
      return 'Loading';
    case CoreToolCallStatus.Validating:
    case CoreToolCallStatus.Scheduled:
      return 'Queued';
    default:
      return 'Loading';
  }
}

export const SkillGroupDisplay: React.FC<SkillGroupDisplayProps> = ({
  toolCalls,
  terminalWidth,
  borderColor,
  borderDimColor,
  isFirst,
}) => {
  if (toolCalls.length === 0) return null;

  const allFinished = toolCalls.every(
    (toolCall) =>
      toolCall.status === CoreToolCallStatus.Success ||
      toolCall.status === CoreToolCallStatus.Error ||
      toolCall.status === CoreToolCallStatus.Cancelled,
  );
  const loadedCount = toolCalls.filter(
    (toolCall) => toolCall.status === CoreToolCallStatus.Success,
  ).length;
  const failedCount = toolCalls.filter(
    (toolCall) => toolCall.status === CoreToolCallStatus.Error,
  ).length;
  const cancelledCount = toolCalls.filter(
    (toolCall) => toolCall.status === CoreToolCallStatus.Cancelled,
  ).length;
  const plural = toolCalls.length === 1 ? 'skill' : 'skills';

  let heading = `Loading ${toolCalls.length} ${plural}…`;
  let headingColor = theme.text.primary;

  if (allFinished && failedCount === 0 && cancelledCount === 0) {
    heading = `Loaded ${loadedCount} ${plural}`;
    headingColor = theme.status.success;
  } else if (
    allFinished &&
    loadedCount === 0 &&
    failedCount > 0 &&
    cancelledCount === 0
  ) {
    heading = `Failed to load ${failedCount} ${plural}`;
    headingColor = theme.status.error;
  } else if (
    allFinished &&
    loadedCount === 0 &&
    failedCount === 0 &&
    cancelledCount > 0
  ) {
    heading = `Cancelled ${cancelledCount} ${plural}`;
    headingColor = theme.status.warning;
  } else if (allFinished) {
    const summaryParts: string[] = [];
    if (loadedCount > 0) summaryParts.push(`Loaded ${loadedCount}`);
    if (failedCount > 0) summaryParts.push(`${failedCount} failed`);
    if (cancelledCount > 0) summaryParts.push(`${cancelledCount} cancelled`);
    heading = summaryParts.join(' · ');
    headingColor = theme.status.warning;
  }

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
      <Box flexDirection="row" gap={1}>
        <Icon name="skills" color={theme.text.accent} />
        <Text bold color={headingColor}>
          {heading}
        </Text>
      </Box>

      {toolCalls.map((toolCall) => {
        const name = skillName(toolCall);
        const description =
          toolCall.status === CoreToolCallStatus.Error
            ? ''
            : skillDescription(toolCall);
        const status = skillStatus(toolCall);
        const statusColor =
          toolCall.status === CoreToolCallStatus.Error
            ? theme.status.error
            : toolCall.status === CoreToolCallStatus.Cancelled
              ? theme.status.warning
              : theme.text.secondary;

        return (
          <Box key={toolCall.callId} flexDirection="row" minWidth={0}>
            <ToolStatusIndicator
              status={toolCall.status}
              name={toolCall.toolName ?? 'activate_skill'}
            />
            <Box flexDirection="column" flexGrow={1} minWidth={0}>
              <Text bold color={theme.text.primary} wrap="truncate">
                {name}
              </Text>
              <Text color={statusColor} wrap="truncate">
                {status}
                {description ? ` · ${description}` : ''}
              </Text>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
};
