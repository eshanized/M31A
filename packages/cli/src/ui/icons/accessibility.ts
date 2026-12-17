import { theme } from '../semantic-colors.js';
import { getCachedStringWidth } from '../utils/textUtils.js';
import type { IconColorRole, IconDefinition, IconMode } from './types.js';

/**
 * Resolves a semantic color role from the active M31A theme.
 */
export function resolveIconThemeColor(role?: IconColorRole): string {
  switch (role) {
    case 'accent':
      return theme.text.accent;
    case 'secondary':
      return theme.text.secondary;
    case 'success':
      return theme.status.success;
    case 'warning':
      return theme.status.warning;
    case 'error':
      return theme.status.error;
    case 'link':
      return theme.text.link;
    case 'comment':
      return theme.ui.comment;
    case 'primary':
    default:
      return theme.text.primary;
  }
}

/**
 * Returns the screen-reader label for an icon definition.
 */
export function getAccessibleIconLabel(
  definition: IconDefinition,
  customLabel?: string,
): string {
  if (customLabel !== undefined) {
    return customLabel;
  }
  return definition.label;
}

/**
 * Formats a screen-reader-safe status string without relying on visual glyphs.
 */
export function formatScreenReaderIconText(
  definition: IconDefinition,
  customLabel?: string,
): string {
  const label = getAccessibleIconLabel(definition, customLabel);
  return label ? `[${label}]` : '';
}

/**
 * Computes the terminal column width of a rendered icon glyph using the
 * shared cached string-width utility.
 */
export function measureIconWidth(
  definition: IconDefinition,
  mode: IconMode,
): number {
  const text = mode === 'ascii' ? definition.ascii : definition.glyph;
  const measured = getCachedStringWidth(text);
  return Math.max(1, measured || definition.slotWidth);
}
