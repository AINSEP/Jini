import { createContext, useContext, useState, type ReactNode } from 'react';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { PageTimings } from '../../browser/page-timings.js';

/**
 * @file The provider supplies a host observability port to UI panes.
 * The hook defaults to core's shared no-op port outside the provider.
 */

const ObservabilityContext = createContext<ObservabilityPort | null>(null);
const PageTimingsContext = createContext<PageTimings | null>(null);
const NOOP: ObservabilityPort = createNoopObservabilityPort({});

export interface ObservabilityProviderProps {
  readonly observability: ObservabilityPort;
  /** From `createPageTimings`; the host owns its `dispose`. */
  readonly pageTimings?: PageTimings | undefined;
  readonly children: ReactNode;
}

/**
 * Supplies one host-built port for the provider's mounted lifetime.
 * Stable context identity preserves route timers across parent re-renders.
 * @complexity O(1).
 */
export function ObservabilityProvider({ observability, pageTimings, children }: ObservabilityProviderProps): ReactNode {
  const [first] = useState(() => observability);
  const [timings] = useState(() => pageTimings ?? null);
  return (
    <ObservabilityContext.Provider value={first}>
      <PageTimingsContext.Provider value={timings}>{children}</PageTimingsContext.Provider>
    </ObservabilityContext.Provider>
  );
}

/** The nearest provider's port, or a shared no-op one outside any provider. @complexity O(1). */
export function useObservability(_required: Record<string, never>): ObservabilityPort {
  return useContext(ObservabilityContext) ?? NOOP;
}

/** The nearest provider's page timings, or null when it was given none. @complexity O(1). */
export function usePageTimings(_required: Record<string, never>): PageTimings | null {
  return useContext(PageTimingsContext);
}
