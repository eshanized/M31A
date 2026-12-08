import Spinner from 'ink-spinner';
import cliSpinners, { type SpinnerName } from 'cli-spinners';
import { Text, useIsScreenReaderEnabled } from 'ink';
import React, {
  type ComponentProps,
  useContext,
  useEffect,
  useState,
} from 'react';
import { isTmux } from '@m31a/core';
import { debugState } from '../debug.js';
import { SettingsContext } from '../contexts/SettingsContext.js';
import { useReducedMotion } from '../hooks/useReducedMotion.js';

export type SpinnerProps = ComponentProps<typeof Spinner> & {
  altText?: string;
  reducedMotion?: boolean;
};

export const TMUX_SPINNER_INTERVAL_MS = 120;

const TmuxSpinner: React.FC<{ type?: SpinnerName }> = React.memo(
  ({ type = 'dots' }: { type?: SpinnerName }) => {
    const [frame, setFrame] = useState(0);
    const spinner = cliSpinners[type] ?? cliSpinners.dots;
    const intervalMs = Math.max(spinner.interval, TMUX_SPINNER_INTERVAL_MS);

    useEffect(() => {
      const timer = setInterval(() => {
        setFrame((previousFrame) =>
          previousFrame >= spinner.frames.length - 1 ? 0 : previousFrame + 1,
        );
      }, intervalMs);

      return () => {
        clearInterval(timer);
      };
    }, [spinner, intervalMs]);

    return <Text>{spinner.frames[frame % spinner.frames.length]}</Text>;
  },
);
TmuxSpinner.displayName = 'TmuxSpinner';

export const CliSpinner: React.FC<SpinnerProps> = React.memo(
  ({ altText, reducedMotion, ...props }: SpinnerProps) => {
    const settings = useContext(SettingsContext);
    const isScreenReaderEnabled = useIsScreenReaderEnabled();
    const prefersReducedMotion = useReducedMotion();
    const shouldShow = settings?.merged.ui?.showSpinner !== false;
    const inTmux = isTmux();
    // Screen reader, env override and ui.reducedMotion are resolved centrally;
    // an explicit prop can only force reduction, never re-enable animation.
    const isReduced =
      isScreenReaderEnabled || Boolean(reducedMotion) || prefersReducedMotion;

    useEffect(() => {
      if (shouldShow && !isReduced) {
        debugState.debugNumAnimatedComponents++;
        return () => {
          debugState.debugNumAnimatedComponents--;
        };
      }
      return undefined;
    }, [shouldShow, isReduced]);

    if (!shouldShow) {
      return null;
    }

    if (isScreenReaderEnabled) {
      return altText ? <Text>{altText}</Text> : null;
    }

    if (isReduced) {
      const spinner = cliSpinners[props.type ?? 'dots'] ?? cliSpinners.dots;
      return <Text>{spinner.frames[0]}</Text>;
    }

    if (inTmux) {
      return <TmuxSpinner type={props.type} />;
    }

    return <Spinner {...props} />;
  },
);
CliSpinner.displayName = 'CliSpinner';
