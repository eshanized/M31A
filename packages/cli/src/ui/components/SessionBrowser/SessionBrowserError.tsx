import type React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../../semantic-colors.js';
import type { SessionBrowserState } from '../SessionBrowser.js';

/**
 * Error state component displayed when session loading fails.
 */
export const SessionBrowserError = ({
  state,
}: {
  state: SessionBrowserState;
}): React.JSX.Element => (
  <Box flexDirection="column" paddingX={1}>
    <Text color={theme.status.error}>Error: {state.error}</Text>
    <Text color={theme.text.secondary}>
      Press r to retry · q or Esc to exit
    </Text>
  </Box>
);
