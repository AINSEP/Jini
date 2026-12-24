import type { Clock } from "@jini-ai/core/primitives";
import type { RequestIdGenerator, RequestLogPort, RequestMetricsPort } from './ports.js';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createNoopObservabilityPort, recordFinishedOperation } from '@jini-ai/core/contracts/observability';
export interface RequestHookOptions {
 logger?: RequestLogPort; metrics?: RequestMetricsPort; tracing?: ObservabilityPort;
}
/** Adds request correlation and completed-request hooks using explicit ID and clock ports.
 * @param required Clock and request ID generator, scoped by the host.
 * @param options Optional logging, metrics and tracing adapters.
 * @returns Request tracking with exactly one completion event per request; DB, outbound,
 *   agent-run and operation signals, numeric metrics and error reports go straight to the tracing adapter (the no-op without one).
 * @throws Hook errors propagate to the caller; adapters choose their own error policy.
 */
export function createHookObservabilityPort(
 { clock, requestIdGenerator }: { clock: Clock; requestIdGenerator: RequestIdGenerator },
 { logger, metrics, tracing }: RequestHookOptions = {},
): ObservabilityPort {
 const signals = tracing ?? createNoopObservabilityPort({});
 return {
  get supportsMetric() { return signals.supportsMetric === true; },
  activeTraceIds: (_required = {}, _optional = {}) => signals.activeTraceIds?.(),
  activeTraceparent: () => signals.activeTraceparent?.(),
  trackRequest(input, options = {}) {
   const requestId = options.requestId ?? requestIdGenerator.generate({});
   const startedAt = clock.nowMs();
   const tracker = tracing?.trackRequest(input, { ...options, requestId });
   let ended = false;
   return { requestId, run: <T>(fn: () => T): T => (tracker?.run ? tracker.run(fn) : fn()), end(outcome) {
    if (ended) return;
    ended = true;
    const event = { requestId, method: input.method, ...outcome, durationMs: Math.max(0, clock.nowMs() - startedAt) };
    tracker?.end(outcome);
    logger?.log(event);
    metrics?.recordRequest(event);
   } };
  },
  trackDbQuery: (input) => signals.trackDbQuery(input),
  trackOutboundCall: (input) => signals.trackOutboundCall(input),
  trackAgentRun: (input, options) => signals.trackAgentRun(input, options),
  trackOperation: (input) => signals.trackOperation(input),
  // Already measured elsewhere, so it is not a request this process served: no log or request metric.
  recordFinished: (operation) => recordFinishedOperation({ port: signals, operation }),
  metric: (input, options = {}) => signals.metric(input, options),
  reportError: (report) => signals.reportError(report),
 };
}
