import type React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { ApprovalMode } from '@m31a/core';
import { formatCommand } from '../key/keybindingUtils.js';
import { Command } from '../key/keyBindings.js';
import { getIconGlyph, useIconMode } from '../icons/index.js';

interface ApprovalModeIndicatorProps {
  approvalMode: ApprovalMode;
  allowPlanMode?: boolean;
}

export function formatApprovalModeLabel(
  approvalMode: ApprovalMode,
  iconMode = getIconGlyph('yolo') ? 'nerd-font' : 'ascii',
): string {
  switch (approvalMode) {
    case ApprovalMode.AUTO_EDIT:
      return 'auto-edit';
    case ApprovalMode.PLAN:
      return 'plan';
    case ApprovalMode.YOLO:
      return `${getIconGlyph('yolo', iconMode === 'ascii' ? 'ascii' : 'nerd-font')} YOLO`;
    case ApprovalMode.DEFAULT:
    default:
      return 'act';
  }
}

export const ApprovalModeIndicator: React.FC<ApprovalModeIndicatorProps> = ({
  approvalMode,
  allowPlanMode,
}) => {
  const iconMode = useIconMode();
  const agentGlyph = getIconGlyph('agent', iconMode);
  let textColor = '';
  let textContent = '';
  let subText = '';

  const cycleHint = formatCommand(Command.CYCLE_APPROVAL_MODE);
  const yoloHint = formatCommand(Command.TOGGLE_YOLO);

  switch (approvalMode) {
    case ApprovalMode.AUTO_EDIT:
      textColor = theme.status.warning;
      textContent = `${agentGlyph} ${formatApprovalModeLabel(approvalMode, iconMode)}`;
      subText = allowPlanMode ? `${cycleHint} to plan` : `${cycleHint} to act`;
      break;
    case ApprovalMode.PLAN:
      textColor = theme.status.success;
      textContent = `${agentGlyph} ${formatApprovalModeLabel(approvalMode, iconMode)}`;
      subText = `${cycleHint} to act`;
      break;
    case ApprovalMode.YOLO:
      textColor = theme.status.error;
      textContent = `${formatApprovalModeLabel(approvalMode, iconMode)}`;
      subText = yoloHint;
      break;
    case ApprovalMode.DEFAULT:
    default:
      textColor = theme.text.accent;
      textContent = `${agentGlyph} ${formatApprovalModeLabel(approvalMode, iconMode)}`;
      subText = `${cycleHint} to accept edits`;
      break;
  }

  return (
    <Box>
      <Text bold color={textColor}>
        {textContent}
      </Text>
      {subText ? <Text color={theme.text.secondary}> {subText}</Text> : null}
    </Box>
  );
};
