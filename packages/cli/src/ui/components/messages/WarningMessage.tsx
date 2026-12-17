import type React from 'react';
import { Text } from 'ink';
import { theme } from '../../semantic-colors.js';
import { RenderInline } from '../../utils/InlineMarkdownRenderer.js';
import { MessageFrame } from './MessageFrame.js';
import { getIconGlyph, useIconMode } from '../../icons/index.js';

interface WarningMessageProps {
  text: string;
}

export const WarningMessage: React.FC<WarningMessageProps> = ({ text }) => {
  const iconMode = useIconMode();
  const prefix = `${getIconGlyph('warning', iconMode)} `;

  return (
    <MessageFrame
      prefix={prefix}
      prefixWidth={prefix.length}
      prefixColor={theme.status.warning}
      ariaLabel="Warning: "
      marginTop={1}
    >
      <Text wrap="wrap">
        <RenderInline text={text} defaultColor={theme.status.warning} />
      </Text>
    </MessageFrame>
  );
};
