import { useState, useEffect, useRef } from 'react';
import { WITTY_LOADING_PHRASES } from '../constants/wittyPhrases.js';
import { useReducedMotion } from './useReducedMotion.js';

export const WITTY_PHRASE_CHANGE_INTERVAL_MS = 5000;
export const INTERACTIVE_SHELL_WAITING_PHRASE =
  '! Shell awaiting input (Tab to focus)';

/**
 * Custom hook to manage cycling through witty loading phrases.
 * @param isActive Whether the phrase cycling should be active.
 * @param isWaiting Whether to show a specific waiting phrase.
 * @param shouldShowFocusHint Whether to show the shell focus hint.
 * @param showWit Whether to show witty phrases.
 * @param customPhrases Optional list of custom phrases to use instead of built-in witty phrases.
 * @param maxLength Optional maximum length for the selected phrase.
 * @returns The current waiting phrase (if any) and witty phrase.
 */
export const usePhraseCycler = (
  isActive: boolean,
  isWaiting: boolean,
  shouldShowFocusHint: boolean,
  showWit: boolean = true,
  customPhrases?: string[],
  maxLength?: number,
) => {
  const isCalmMode = useReducedMotion();
  const [currentWittyPhraseState, setCurrentWittyPhraseState] = useState<
    string | undefined
  >(undefined);

  const wittyIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const lastWittyChangeTimeRef = useRef<number>(0);
  const lastSelectedWittyPhraseRef = useRef<string | undefined>(undefined);
  const MIN_WIT_DISPLAY_TIME_MS = 5000;

  useEffect(() => {
    // Always clear on re-run
    const clearTimers = () => {
      if (wittyIntervalRef.current) {
        clearInterval(wittyIntervalRef.current);
        wittyIntervalRef.current = null;
      }
    };

    clearTimers();

    if (shouldShowFocusHint || isWaiting) {
      // These are handled by the return value directly for immediate feedback
      return clearTimers;
    }

    if (!isActive || !showWit) {
      return clearTimers;
    }

    const wittyPhrasesList =
      customPhrases && customPhrases.length > 0
        ? customPhrases
        : WITTY_LOADING_PHRASES;

    const setRandomWitty = (force: boolean = false) => {
      if (!showWit) {
        setCurrentWittyPhraseState(undefined);
        lastSelectedWittyPhraseRef.current = undefined;
        return;
      }

      const now = Date.now();
      if (
        !force &&
        now - lastWittyChangeTimeRef.current < MIN_WIT_DISPLAY_TIME_MS &&
        lastSelectedWittyPhraseRef.current
      ) {
        setCurrentWittyPhraseState(lastSelectedWittyPhraseRef.current);
        return;
      }

      const filteredWitty =
        maxLength !== undefined
          ? wittyPhrasesList.filter((p) => p.length <= maxLength)
          : wittyPhrasesList;

      if (filteredWitty.length > 0) {
        // codeql[js/insecure-randomness] false positive: used for non-sensitive UI flavor text (witty phrases)
        const selected =
          filteredWitty[Math.floor(Math.random() * filteredWitty.length)];
        setCurrentWittyPhraseState(selected);
        lastSelectedWittyPhraseRef.current = selected;
        lastWittyChangeTimeRef.current = now;
      }
    };

    // Select initial random phrase or resume previous one
    setRandomWitty(false);

    if (isCalmMode) {
      return clearTimers;
    }

    wittyIntervalRef.current = setInterval(() => {
      setRandomWitty(true);
    }, WITTY_PHRASE_CHANGE_INTERVAL_MS);

    return clearTimers;
  }, [
    isActive,
    isWaiting,
    shouldShowFocusHint,
    showWit,
    customPhrases,
    maxLength,
    isCalmMode,
  ]);

  let waitingPhrase = undefined;
  let currentWittyPhrase = undefined;

  if (shouldShowFocusHint) {
    waitingPhrase = INTERACTIVE_SHELL_WAITING_PHRASE;
  } else if (isWaiting) {
    waitingPhrase = 'Waiting for user confirmation...';
  } else if (isActive) {
    currentWittyPhrase = currentWittyPhraseState;
  }

  return { waitingPhrase, currentWittyPhrase };
};
