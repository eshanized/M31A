import { Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { formatContextUsage, getContextUsage } from '../utils/contextUsage.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { DEFAULT_COMPRESSION_THRESHOLD } from '../constants.js';
import { hasFullLabelWidth } from '../utils/isNarrowWidth.js';

export const ContextUsageDisplay = ({
  promptTokenCount,
  model,
  terminalWidth,
  availableWidth,
  showAbsolute = true,
  showRemaining = true,
}: {
  promptTokenCount: number;
  model: string | undefined;
  terminalWidth: number;
  /**
   * Width actually available for this cell (e.g. the sidebar value column
   * after its label). Falls back to terminalWidth when not provided.
   */
  availableWidth?: number;
  /**
   * When false, render only the legacy percentage (used by the minimal
   * footer status row, which has no room for absolute figures).
   */
  showAbsolute?: boolean;
  /**
   * When false, omit the trailing "X left" suffix even when space permits.
   */
  showRemaining?: boolean;
}) => {
  const settings = useSettings();
  const contextWindowOverride = settings.merged.model?.contextWindow;
  const usage = getContextUsage(promptTokenCount, model, contextWindowOverride);
  const { percentage } = usage;

  const threshold =
    settings.merged.model?.compressionThreshold ??
    DEFAULT_COMPRESSION_THRESHOLD;

  let textColor = theme.text.secondary;
  if (percentage >= 1.0) {
    textColor = theme.status.error;
  } else if (percentage >= threshold) {
    textColor = theme.status.warning;
  }

  const text = formatContextUsage(usage, availableWidth ?? terminalWidth, {
    showAbsolute,
    fullLabel: hasFullLabelWidth(terminalWidth),
    showRemaining,
  });

  return <Text color={textColor}>{text}</Text>;
};
