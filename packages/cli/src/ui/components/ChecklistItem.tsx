import type React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { checkExhaustive } from '@m31a/core';
import { Icon } from '../icons/index.js';

export type ChecklistStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'blocked';

export interface ChecklistItemData {
  status: ChecklistStatus;
  label: string;
}

const ChecklistStatusDisplay: React.FC<{ status: ChecklistStatus }> = ({
  status,
}) => {
  switch (status) {
    case 'completed':
      return (
        <Icon
          name="completed"
          color={theme.status.success}
          ariaLabel="Completed"
        />
      );
    case 'in_progress':
      return (
        <Icon
          name="running"
          color={theme.text.accent}
          ariaLabel="In Progress"
        />
      );
    case 'pending':
      return (
        <Icon name="pending" color={theme.text.secondary} ariaLabel="Pending" />
      );
    case 'cancelled':
      return (
        <Icon
          name="cancelled"
          color={theme.status.error}
          ariaLabel="Cancelled"
        />
      );
    case 'blocked':
      return (
        <Icon name="blocked" color={theme.status.warning} ariaLabel="Blocked" />
      );
    default:
      checkExhaustive(status);
  }
};

export interface ChecklistItemProps {
  item: ChecklistItemData;
  wrap?: 'truncate';
  role?: 'listitem';
}

export const ChecklistItem: React.FC<ChecklistItemProps> = ({
  item,
  wrap,
  role: ariaRole,
}) => {
  const textColor = (() => {
    switch (item.status) {
      case 'in_progress':
        return theme.text.accent;
      case 'completed':
      case 'cancelled':
      case 'blocked':
        return theme.text.secondary;
      case 'pending':
        return theme.text.primary;
      default:
        checkExhaustive(item.status);
    }
  })();
  const strikethrough = item.status === 'cancelled';

  return (
    <Box flexDirection="row" columnGap={1} aria-role={ariaRole}>
      <ChecklistStatusDisplay status={item.status} />
      <Box flexShrink={1}>
        <Text color={textColor} wrap={wrap} strikethrough={strikethrough}>
          {item.label}
        </Text>
      </Box>
    </Box>
  );
};
