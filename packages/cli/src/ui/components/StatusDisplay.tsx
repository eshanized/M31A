import React from 'react';
import { Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { useConfig } from '../contexts/ConfigContext.js';
import { ContextSummaryDisplay } from './ContextSummaryDisplay.js';

export interface StatusDisplayProps {
  hideContextSummary: boolean;
  flush?: boolean;
}

const StatusDisplayInner: React.FC<StatusDisplayProps> = ({
  hideContextSummary,
  flush = false,
}) => {
  const uiState = useUIState();
  const settings = useSettings();
  const config = useConfig();

  if (process.env['M31A_SYSTEM_MD']) {
    return <Text color={theme.status.error}>|⌐■_■|</Text>;
  }

  if (!settings.merged.ui.hideContextSummary && !hideContextSummary) {
    return (
      <ContextSummaryDisplay
        m31aMdFileCount={uiState.m31aMdFileCount}
        contextFileNames={uiState.contextFileNames}
        skillCount={
          config.getSkillManager?.()?.getSkills?.().length ??
          config.getSkillManager?.()?.getDisplayableSkills().length ??
          0
        }
        backgroundProcessCount={uiState.backgroundTaskCount}
        flush={flush}
      />
    );
  }

  return null;
};

export const StatusDisplay = React.memo(StatusDisplayInner);
