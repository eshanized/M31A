import type React from 'react';
import { memo, useMemo } from 'react';
import { Box, Text } from 'ink';
import type { ThoughtSummary } from '@m31a/core';
import { theme } from '../../semantic-colors.js';
import { normalizeEscapedNewlines } from '../../utils/textUtils.js';
import { Icon } from '../../icons/index.js';

interface ThinkingMessageProps {
  thought: ThoughtSummary;
  terminalWidth: number;
  isFirstThinking?: boolean;
  tokenCount?: number;
  compact?: boolean;
}

const THINKING_LEFT_PADDING = 1;

function formatThinkingTokenLabel(tokenCount?: number): string | undefined {
  if (tokenCount === undefined || tokenCount <= 0) {
    return undefined;
  }
  return `${tokenCount.toLocaleString()} ${tokenCount === 1 ? 'token' : 'tokens'}`;
}

function isNoiseLine(trimmed: string): boolean {
  if (!trimmed) {
    return true;
  }
  return trimmed.charCodeAt(0) === 46 /* . */ && /^\.+$/.test(trimmed);
}

function normalizeThoughtLines(thought: ThoughtSummary): string[] {
  const subject = normalizeEscapedNewlines(thought.subject).trim();
  const description = normalizeEscapedNewlines(thought.description).trim();

  const lines: string[] = [];

  if (subject && !isNoiseLine(subject)) {
    lines.push(subject);
  }

  if (description) {
    let start = 0;
    while (start <= description.length) {
      const nl = description.indexOf('\n', start);
      const end = nl === -1 ? description.length : nl;
      const trimmed = description.slice(start, end).trim();
      if (!isNoiseLine(trimmed)) {
        lines.push(trimmed);
      }
      if (nl === -1) {
        break;
      }
      start = nl + 1;
    }
  }

  return lines;
}

/**
 * Renders a model's thought as a distinct bubble.
 * Leverages Ink layout for wrapping and borders.
 */
const ThinkingMessageImpl: React.FC<ThinkingMessageProps> = ({
  thought,
  terminalWidth,
  isFirstThinking,
  tokenCount,
  compact = false,
}) => {
  const fullLines = useMemo(
    () => (compact && !isFirstThinking ? [] : normalizeThoughtLines(thought)),
    [thought, compact, isFirstThinking],
  );
  const tokenLabel = formatThinkingTokenLabel(tokenCount);

  if (compact) {
    if (!isFirstThinking || (fullLines.length === 0 && !tokenLabel)) {
      return null;
    }

    const normalizedSubject = normalizeEscapedNewlines(thought.subject).trim();
    const hasMeaningfulSubject =
      Boolean(normalizedSubject) &&
      !/^\.+$/.test(normalizedSubject) &&
      !/^thinking\.{0,3}$/i.test(normalizedSubject);

    return (
      <Box width={terminalWidth} flexDirection="row">
        <Text color={theme.text.secondary} italic wrap="truncate-end">
          {' '}
          <Icon name="thinking" color={theme.text.secondary} trailingSpace />
          {hasMeaningfulSubject ? `Thinking: ${normalizedSubject}` : 'Thinking'}
          {tokenLabel ? ` (${tokenLabel})` : '...'}
        </Text>
      </Box>
    );
  }

  if (fullLines.length === 0) {
    return null;
  }

  const bodyText =
    fullLines.length > 1 ? fullLines.slice(1).join('\n') : undefined;

  return (
    <Box width={terminalWidth} flexDirection="column">
      {isFirstThinking &&
        (tokenLabel ? (
          <Text color={theme.text.primary} italic>
            {' '}
            Thinking... <Text color={theme.text.secondary}>({tokenLabel})</Text>
          </Text>
        ) : (
          <Text color={theme.text.primary} italic>
            {' '}
            Thinking...{' '}
          </Text>
        ))}

      <Box
        marginLeft={THINKING_LEFT_PADDING}
        paddingLeft={1}
        borderStyle="single"
        borderLeft={true}
        borderRight={false}
        borderTop={false}
        borderBottom={false}
        borderColor={theme.text.secondary}
        flexDirection="column"
      >
        <Text> </Text>
        {fullLines.length > 0 && (
          <Text color={theme.text.primary} bold italic>
            {fullLines[0]}
          </Text>
        )}
        {bodyText !== undefined && (
          <Text color={theme.text.secondary} italic>
            {bodyText}
          </Text>
        )}
      </Box>
    </Box>
  );
};

export const ThinkingMessage = memo(ThinkingMessageImpl);
