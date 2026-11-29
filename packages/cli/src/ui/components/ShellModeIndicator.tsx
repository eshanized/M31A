import type React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';

export const ShellModeIndicator: React.FC = () => (
  <Box>
    <Text bold color={theme.status.warning}>
      [! shell]
    </Text>
    <Text color={theme.text.secondary}> (esc to disable)</Text>
  </Box>
);
