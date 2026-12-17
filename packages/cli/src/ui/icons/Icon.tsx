import React from 'react';
import { Text, useIsScreenReaderEnabled } from 'ink';
import {
  formatScreenReaderIconText,
  getAccessibleIconLabel,
  resolveIconThemeColor,
} from './accessibility.js';
import { resolveIcon, type IconName } from './registry.js';
import type { IconMode } from './types.js';
import { useIconMode } from './useIconMode.js';

export interface IconProps {
  /** Semantic icon identifier from the centralized registry. */
  name: IconName | string;
  /** Override the resolved icon mode ('nerd-font' | 'ascii'). */
  mode?: IconMode;
  /** Explicit color override; defaults to the icon's semantic theme color. */
  color?: string;
  /** Render the icon bold. */
  bold?: boolean;
  /** Render the icon dimmed. */
  dimColor?: boolean;
  /** Append a trailing space after the glyph (e.g. prefix icons). */
  trailingSpace?: boolean;
  /** Custom screen-reader label; defaults to the icon definition's label. */
  ariaLabel?: string;
  /** When true, marks the icon as decorative (omits aria-label). */
  decorative?: boolean;
  /**
   * Controls output when a screen reader is active:
   * - 'aria' (default): renders glyph with `aria-label`
   * - 'label': renders `[Label]` text instead of the glyph
   * - 'omit': renders nothing when a screen reader is active
   */
  screenReaderBehavior?: 'aria' | 'label' | 'omit';
}

/**
 * Shared Ink icon rendering component backed by M31A's centralized Nerd Font
 * icon registry, reactive `ui.iconMode` setting, semantic theme colors, and
 * screen-reader accessibility attributes.
 */
export const Icon: React.FC<IconProps> = React.memo(
  ({
    name,
    mode: explicitMode,
    color,
    bold,
    dimColor,
    trailingSpace = false,
    ariaLabel,
    decorative = false,
    screenReaderBehavior = 'aria',
  }: IconProps) => {
    const mode = useIconMode(explicitMode);
    const isScreenReaderEnabled = useIsScreenReaderEnabled();
    const resolved = resolveIcon(name, mode);
    const effectiveColor =
      color ?? resolveIconThemeColor(resolved.definition.colorRole);
    const suffix = trailingSpace ? ' ' : '';

    if (isScreenReaderEnabled) {
      if (screenReaderBehavior === 'omit') {
        return null;
      }
      if (screenReaderBehavior === 'label') {
        const text = formatScreenReaderIconText(resolved.definition, ariaLabel);
        if (!text) {
          return null;
        }
        return (
          <Text color={effectiveColor} bold={bold} dimColor={dimColor}>
            {text}
            {suffix}
          </Text>
        );
      }
    }

    const effectiveAriaLabel = decorative
      ? undefined
      : getAccessibleIconLabel(resolved.definition, ariaLabel);

    return (
      <Text
        color={effectiveColor}
        bold={bold}
        dimColor={dimColor}
        aria-label={effectiveAriaLabel}
      >
        {resolved.glyph}
        {suffix}
      </Text>
    );
  },
);
Icon.displayName = 'Icon';
