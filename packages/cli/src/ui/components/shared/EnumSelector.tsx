import type React from 'react';
import { useState, useEffect, useMemo, useCallback } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../../semantic-colors.js';
import type { SettingEnumOption } from '../../../config/settingsSchema.js';
import { RadioButtonSelect } from './RadioButtonSelect.js';
import { useKeypress, type Key } from '../../hooks/useKeypress.js';
import { KeypressPriority } from '../../contexts/KeypressContext.js';
import { useKeyMatchers } from '../../hooks/useKeyMatchers.js';
import { Command } from '../../key/keyMatchers.js';
import { Icon } from '../../icons/index.js';

interface EnumSelectorProps {
  options: readonly SettingEnumOption[];
  currentValue: string | number;
  isActive: boolean;
  onValueChange: (value: string | number) => void;
}

/**
 * A left-right scrolling selector for enum values
 */
export function EnumSelector({
  options,
  currentValue,
  isActive,
  onValueChange: _onValueChange,
}: EnumSelectorProps): React.JSX.Element {
  const [currentIndex, setCurrentIndex] = useState(() => {
    // Guard against empty options array
    if (!options || options.length === 0) {
      return 0;
    }
    const index = options.findIndex((option) => option.value === currentValue);
    return index >= 0 ? index : 0;
  });

  // Update index when currentValue changes externally
  useEffect(() => {
    // Guard against empty options array
    if (!options || options.length === 0) {
      return;
    }
    const index = options.findIndex((option) => option.value === currentValue);
    // Always update index, defaulting to 0 if value not found
    setCurrentIndex(index >= 0 ? index : 0);
  }, [currentValue, options]);

  // Guard against empty options array
  if (!options || options.length === 0) {
    return <Box />;
  }

  // Left/right navigation is handled by parent component
  // This component is purely for display
  // onValueChange is kept for interface compatibility but not used internally

  const currentOption = options[currentIndex] || options[0];
  const canScrollLeft = options.length > 1;
  const canScrollRight = options.length > 1;

  return (
    <Box flexDirection="row" alignItems="center">
      {canScrollLeft ? (
        <Icon
          name="back"
          color={
            isActive && canScrollLeft
              ? theme.status.success
              : theme.text.secondary
          }
        />
      ) : (
        <Text color={theme.text.secondary}> </Text>
      )}
      <Text> </Text>
      <Text
        color={isActive ? theme.status.success : theme.text.primary}
        bold={isActive}
      >
        {currentOption.label}
      </Text>
      <Text> </Text>
      {canScrollRight ? (
        <Icon
          name="delegation"
          color={
            isActive && canScrollRight
              ? theme.status.success
              : theme.text.secondary
          }
        />
      ) : (
        <Text color={theme.text.secondary}> </Text>
      )}
    </Box>
  );
}

// Export the interface for external use
export type { EnumSelectorProps };

export interface EnumOptionPickerProps {
  label: string;
  description?: string;
  options: readonly SettingEnumOption[];
  currentValue: string | number | undefined;
  isFocused?: boolean;
  maxItemsToShow?: number;
  onSelect: (value: string | number) => void;
  onCancel: () => void;
}

/**
 * Interactive option list for selecting an enum setting value.
 * Reuses RadioButtonSelect with Escape cancellation.
 */
export function EnumOptionPicker({
  label,
  description,
  options,
  currentValue,
  isFocused = true,
  maxItemsToShow = 6,
  onSelect,
  onCancel,
}: EnumOptionPickerProps): React.JSX.Element {
  const keyMatchers = useKeyMatchers();

  const items = useMemo(
    () =>
      options.map((opt) => ({
        key: String(opt.value),
        value: opt.value,
        label:
          opt.value === currentValue ? `${opt.label} (current)` : opt.label,
      })),
    [options, currentValue],
  );

  const initialIndex = useMemo(() => {
    const idx = options.findIndex((opt) => opt.value === currentValue);
    return idx >= 0 ? idx : 0;
  }, [options, currentValue]);

  const handleEscape = useCallback(
    (key: Key) => {
      if (keyMatchers[Command.ESCAPE](key)) {
        onCancel();
        return true;
      }
      return false;
    },
    [keyMatchers, onCancel],
  );

  useKeypress(handleEscape, {
    isActive: isFocused,
    priority: KeypressPriority.Critical,
  });

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.ui.focus}
      paddingX={1}
    >
      <Text bold color={theme.ui.focus} wrap="truncate">
        {label}
      </Text>
      {description && (
        <Text color={theme.text.secondary} wrap="truncate">
          {description}
        </Text>
      )}
      <Box marginTop={1}>
        <RadioButtonSelect
          items={items}
          initialIndex={initialIndex}
          onSelect={onSelect}
          isFocused={isFocused}
          showNumbers={true}
          showScrollArrows={items.length > maxItemsToShow}
          maxItemsToShow={maxItemsToShow}
          priority={true}
        />
      </Box>
      <Box marginTop={1}>
        <Text color={theme.text.secondary} wrap="truncate">
          Up/Down: Choose · Enter: Confirm · Esc: Cancel
        </Text>
      </Box>
    </Box>
  );
}
