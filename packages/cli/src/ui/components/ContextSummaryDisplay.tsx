import type React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';

interface ContextSummaryDisplayProps {
  m31aMdFileCount: number;
  contextFileNames: string[];
  skillCount: number;
  backgroundProcessCount?: number;
  flush?: boolean;
}

export const ContextSummaryDisplay: React.FC<ContextSummaryDisplayProps> = ({
  m31aMdFileCount = 0,
  contextFileNames = [],
  skillCount = 0,
  backgroundProcessCount = 0,
  flush = false,
}) => {
  if (
    m31aMdFileCount === 0 &&
    skillCount === 0 &&
    backgroundProcessCount === 0
  ) {
    return null;
  }

  const m31aMdText = (() => {
    if (!m31aMdFileCount || m31aMdFileCount <= 0) {
      return '';
    }
    const safeNames = contextFileNames ?? [];
    const allNamesTheSame = safeNames.length > 0 && new Set(safeNames).size < 2;
    const name = allNamesTheSame ? safeNames[0] : 'context';
    return `${m31aMdFileCount} ${name} file${m31aMdFileCount > 1 ? 's' : ''}`;
  })();

  const skillText = (() => {
    if (skillCount === 0) {
      return '';
    }
    return `${skillCount} skill${skillCount > 1 ? 's' : ''}`;
  })();

  const backgroundText = (() => {
    if (backgroundProcessCount === 0) {
      return '';
    }
    return `${backgroundProcessCount} Background process${
      backgroundProcessCount > 1 ? 'es' : ''
    }`;
  })();

  const summaryParts = [m31aMdText, skillText, backgroundText].filter(Boolean);

  return (
    <Box paddingX={flush ? 0 : 1} flexDirection="row" flexWrap="wrap">
      {summaryParts.map((part, index) => (
        <Box key={index} flexDirection="row">
          {index > 0 && <Text color={theme.text.secondary}>{' · '}</Text>}
          <Text color={theme.text.secondary}>{part}</Text>
        </Box>
      ))}
    </Box>
  );
};
