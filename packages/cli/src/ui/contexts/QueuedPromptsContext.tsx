import type React from 'react';
import { createContext, useContext } from 'react';
import {
  useQueuedPrompts,
  type QueuedPromptsApi,
} from '../hooks/useQueuedPrompts.js';

/**
 * The queue lives in its own context so the Ink composer and the input
 * keybinding hook can share it without widening the app state contexts.
 * Consumers receive `null` outside the provider (e.g. in isolated component
 * tests) and keep their previous behaviour.
 */
const QueuedPromptsContext = createContext<QueuedPromptsApi | null>(null);

export interface QueuedPromptsProviderProps {
  readonly onSteer: (text: string) => void;
  readonly autoDrainWhenIdle?: boolean;
  readonly children: React.ReactNode;
}

export function QueuedPromptsProvider({
  onSteer,
  autoDrainWhenIdle,
  children,
}: QueuedPromptsProviderProps): React.JSX.Element {
  const queue = useQueuedPrompts({ onSteer, autoDrainWhenIdle });
  return (
    <QueuedPromptsContext.Provider value={queue}>
      {children}
    </QueuedPromptsContext.Provider>
  );
}

export function useQueuedPromptsContext(): QueuedPromptsApi | null {
  return useContext(QueuedPromptsContext);
}
