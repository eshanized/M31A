import type React from 'react';
import { Text } from 'ink';
import { theme } from '../../semantic-colors.js';
import { MessageFrame } from './MessageFrame.js';
import { getIconGlyph, useIconMode } from '../../icons/index.js';

interface ErrorMessageProps {
  text: string;
}

export const ErrorMessage: React.FC<ErrorMessageProps> = ({ text }) => {
  const iconMode = useIconMode();
  const prefix = `${getIconGlyph('error', iconMode)} `;

  return (
    <MessageFrame
      prefix={prefix}
      prefixWidth={prefix.length}
      prefixColor={theme.status.error}
      ariaLabel="Error: "
      marginBottom={1}
    >
      <Text wrap="wrap" color={theme.status.error}>
        {text}
      </Text>
    </MessageFrame>
  );
};
