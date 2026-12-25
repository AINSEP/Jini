/** @file Finds the port under a counting one, for work that must not be counted. What a browser page
 * reports is not this process's own work, and a page can send any name at any rate. */
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';

const uncounted = new WeakMap<ObservabilityPort, ObservabilityPort>();

/** @returns `counting`, now known to count what it passes to `port`. */
export function rememberUncountedPort(
  { counting, port }: { counting: ObservabilityPort; port: ObservabilityPort },
): ObservabilityPort {
  uncounted.set(counting, port);
  return counting;
}

/** @returns The port that records the same without counting. The port itself when it counts nothing,
 * or when the caller has wrapped the counting port in another. */
export function uncountedPort({ port }: { port: ObservabilityPort }): ObservabilityPort {
  return uncounted.get(port) ?? port;
}
