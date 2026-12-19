import type { ReactNode } from 'react';
import { KitErrorBoundary, type KitErrorBoundaryProps } from '../components/KitErrorBoundary.js';
import { useObservability } from './context.js';

/** The pane's fixed incident labels. */
export interface TracedIncident {
  readonly step: string;
  readonly operation: string;
}

export interface TracedErrorBoundaryProps {
  readonly title: string;
  readonly incident: TracedIncident;
  readonly children: ReactNode;
  readonly retryLabel?: string;
  readonly fallback?: KitErrorBoundaryProps['fallback'];
  /** Suppress recovery UI while still recording the incident and failed operation. */
  readonly hidden?: boolean;
  /** Change on route navigation or when requesting a fresh attempt at the same route. */
  readonly resetKey?: string | number;
  readonly onRetry?: (() => void) | undefined;
  /** Injected for tests and hosts; defaults to the real hook. */
  readonly useObservabilityHook?: typeof useObservability;
}

function renderNothing(): null {
  return null;
}

/**
 * Records a failed operation when `KitErrorBoundary` catches a render error.
 * The boundary's incident reporter owns the human-facing reference.
 * @complexity O(1) beyond the boundary's render.
 */
export function TracedErrorBoundary({
  title, incident, retryLabel, fallback, hidden, resetKey, onRetry, children,
  useObservabilityHook = useObservability,
}: TracedErrorBoundaryProps): ReactNode {
  const observability = useObservabilityHook({});
  return (
    <KitErrorBoundary
      key={resetKey}
      title={title}
      fallback={hidden ? renderNothing : fallback}
      incident={incident}
      {...(retryLabel === undefined ? {} : { retryLabel })}
      {...(onRetry === undefined ? {} : { onRetry })}
      onError={(error) => {
        const tracker = observability.trackOperation({ name: incident.operation, attributes: { 'error.step': incident.step } });
        tracker.end({ outcome: 'failed', failed: true, attributes: { 'error.type': error instanceof Error ? error.name : typeof error } });
      }}
    >
      {children}
    </KitErrorBoundary>
  );
}
