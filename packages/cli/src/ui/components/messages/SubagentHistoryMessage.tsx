import type React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../../semantic-colors.js';
import type { HistoryItemSubagent } from '../../types.js';
import { Icon } from '../../icons/index.js';

interface SubagentHistoryMessageProps {
  item: HistoryItemSubagent;
  terminalWidth: number;
}

export const SubagentHistoryMessage: React.FC<SubagentHistoryMessageProps> = ({
  item,
  terminalWidth,
}) => (
  <Box flexDirection="column" width={terminalWidth} marginBottom={1}>
    <Box marginBottom={1}>
      <Text bold color={theme.ui.symbol}>
        <Icon name="subagent" color={theme.ui.symbol} trailingSpace />
        {item.agentName} Trace ({item.history.length} items)
      </Text>
    </Box>

    {item.history.map((activity) => (
      <Box key={activity.id} marginLeft={2} marginBottom={0}>
        <Text
          color={
            activity.type === 'thought'
              ? theme.text.secondary
              : theme.text.primary
          }
        >
          {activity.type === 'thought' ? (
            <Icon name="thinking" trailingSpace />
          ) : (
            <Icon name="tool" trailingSpace />
          )}
          {activity.content}
          {activity.status === 'running' && ' (Running...)'}
          {activity.status === 'completed' && (
            <>
              {' '}
              <Icon name="completed" />
            </>
          )}
          {activity.status === 'error' && (
            <>
              {' '}
              <Icon name="error" />
            </>
          )}
        </Text>
      </Box>
    ))}
  </Box>
);
