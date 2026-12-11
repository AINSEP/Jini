import { useEffect, useRef } from 'react';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { settleTracker } from '@jini-ai/core/errors/idioms';

export interface UseRouteChangeTimingOptions {
  /** The port, usually `useObservability({})`. */
  readonly observability: Pick<ObservabilityPort, 'trackOperation'>;
  /** The committed route pattern, with dynamic segments and query values omitted. */
  readonly route: string;
  /** Fixed span name; defaults to `ui.route`. */
  readonly name?: string | undefined;
  /** Monotonic clock, injectable for tests. */
  readonly now?: (() => number) | undefined;
}

/**
 * Records time spent on a committed route when the route changes.
 */
export function useRouteChangeTiming({ observability, route, name = 'ui.route', now = () => performance.now() }: UseRouteChangeTimingOptions): void {
  const previous = useRef<{ route: string; at: number } | null>(null);
  useEffect(() => {
    const before = previous.current;
    if (before?.route === route) return;
    const at = now();
    previous.current = { route, at };
    if (before === null) return;
    settleTracker({ end: () => observability.trackOperation({ name, attributes: { 'route.from': before.route, 'route.to': route } })
      .end({ outcome: 'navigated', failed: false, attributes: { 'route.duration_ms': Math.max(0, at - before.at) } }) });
  }, [observability, route, name, now]);
}
