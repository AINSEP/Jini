import { createContext, useContext, useState, type ReactNode } from 'react';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';

/**
 * @file The provider supplies a host observability port to UI panes.
 * The hook defaults to core's shared no-op port outside the provider.
 */

const ObservabilityContext = createContext<ObservabilityPort | null>(null);
const NOOP: ObservabilityPort = createNoopObservabilityPort({});

export interface ObservabilityProviderProps {
  readonly observability: ObservabilityPort;
  readonly children: ReactNode;
}

/**
 * Supplies one host-built port for the provider's mounted lifetime.
 * Stable context identity preserves route timers across parent re-renders.
 * @complexity O(1).
 */
export function ObservabilityProvider({ observability, children }: ObservabilityProviderProps): ReactNode {
  const [first] = useState(() => observability);
  return <ObservabilityContext.Provider value={first}>{children}</ObservabilityContext.Provider>;
}

/** The nearest provider's port, or a shared no-op one outside any provider. @complexity O(1). */
export function useObservability(_required: Record<string, never>): ObservabilityPort {
  return useContext(ObservabilityContext) ?? NOOP;
}
