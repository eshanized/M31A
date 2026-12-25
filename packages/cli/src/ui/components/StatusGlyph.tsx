import React, { useEffect, useState } from 'react';
import { Text, useIsScreenReaderEnabled } from 'ink';
import type { SpinnerName } from 'cli-spinners';
import { isTmux } from '@m31a/core';
import tinygradient from 'tinygradient';
import { CliSpinner, TMUX_SPINNER_INTERVAL_MS } from './CliSpinner.js';
import { theme } from '../semantic-colors.js';
import { SCREEN_READER_LOADING } from '../textConstants.js';
import { useReducedMotion } from '../hooks/useReducedMotion.js';

const COLOR_CYCLE_DURATION_MS = 6000;
const DEFAULT_COLOR_CYCLE_INTERVAL_MS = 120;
const MAX_GRADIENT_STOPS = 3;

let cachedGradientKey = '';
let cachedGradient: ReturnType<typeof tinygradient> | null = null;
function getCachedGradient(): ReturnType<typeof tinygradient> {
  const g = theme.ui.gradient;
  const colors =
    g && g.length > 0
      ? g
      : [
          theme.text.accent,
          theme.ui.active,
          theme.ui.focus,
          theme.text.primary,
        ];
  const clean = colors.filter((c): c is string => !!c);
  // Keep the gradient restrained: a few theme stops, slowly cycled.
  const palette = (clean.length > 0 ? clean : [theme.text.primary]).slice(
    0,
    MAX_GRADIENT_STOPS,
  );
  const key = palette.join('\0');
  if (cachedGradient && cachedGradientKey === key) {
    return cachedGradient;
  }
  cachedGradientKey = key;
  cachedGradient = tinygradient([...palette, palette[0]]);
  return cachedGradient;
}

export interface StatusGlyphProps {
  /** Whether the active spinner state is shown. Defaults to true. */
  active?: boolean;
  /** Static glyph/string shown when `active` is false (or hook overrides). */
  nonRespondingDisplay?: string;
  /** Spinner animation type when `active` is true. */
  spinnerType?: SpinnerName;
  /** Color mode: 'gradient' cycles active theme tokens; 'mono' uses a single color. */
  variant?: 'gradient' | 'mono';
  /** Explicit color for mono/non-responding state. */
  color?: string;
  /** Screen-reader text when `active` is true. */
  altText?: string;
  /** Screen-reader text when `nonRespondingDisplay` is shown. */
  nonRespondingAltText?: string;
  /** Force reduced motion. Central preference (screen reader, env, setting) still wins. */
  reducedMotion?: boolean;
}

/**
 * Unified status glyph / spinner component with theme binding, tmux throttling,
 * M31A_REDUCED_MOTION support, and screen-reader altText fallback.
 */
export const StatusGlyph: React.FC<StatusGlyphProps> = React.memo(
  ({
    active = true,
    nonRespondingDisplay,
    spinnerType = 'dots',
    variant = 'mono',
    color,
    altText,
    nonRespondingAltText = SCREEN_READER_LOADING,
    reducedMotion,
  }: StatusGlyphProps) => {
    const isScreenReaderEnabled = useIsScreenReaderEnabled();
    const prefersReducedMotion = useReducedMotion();
    const [time, setTime] = useState(0);

    // An explicit true forces static rendering, but never overrides the
    // centrally resolved preference (accessibility and env override win).
    const isReducedMotion = reducedMotion === true || prefersReducedMotion;
    const intervalMs = isTmux()
      ? TMUX_SPINNER_INTERVAL_MS
      : DEFAULT_COLOR_CYCLE_INTERVAL_MS;

    const shouldCycleGradient =
      active &&
      variant === 'gradient' &&
      !isScreenReaderEnabled &&
      !isReducedMotion;

    useEffect(() => {
      if (!shouldCycleGradient) {
        return;
      }

      const interval = setInterval(() => {
        setTime((prevTime) => prevTime + intervalMs);
      }, intervalMs);

      return () => clearInterval(interval);
    }, [shouldCycleGradient, intervalMs]);

    if (!active) {
      if (!nonRespondingDisplay) {
        return null;
      }
      if (isScreenReaderEnabled) {
        return <Text>{nonRespondingAltText}</Text>;
      }
      return (
        <Text color={color ?? theme.text.primary}>{nonRespondingDisplay}</Text>
      );
    }

    if (isScreenReaderEnabled) {
      return <Text>{altText}</Text>;
    }

    if (isReducedMotion || variant === 'mono') {
      return (
        <Text color={color ?? theme.text.accent ?? theme.text.primary}>
          <CliSpinner type={spinnerType} reducedMotion={isReducedMotion} />
        </Text>
      );
    }

    const gradient = getCachedGradient();
    const progress = (time % COLOR_CYCLE_DURATION_MS) / COLOR_CYCLE_DURATION_MS;
    const currentColor = gradient.rgbAt(progress).toHexString();

    return (
      <Text color={currentColor}>
        <CliSpinner type={spinnerType} reducedMotion={false} />
      </Text>
    );
  },
);
StatusGlyph.displayName = 'StatusGlyph';
