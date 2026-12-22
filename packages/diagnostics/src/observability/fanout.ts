import { readTrackerValue, runInTracker, settleTracker, startTrackedLifecycle } from '@jini-ai/core/errors/idioms';
import type {
  ErrorReport,
  ObservabilityPort,
  OperationTracker,
  TrackerScope,
} from '@jini-ai/core/contracts/observability';
import {
  createNoopObservabilityPort,
  isNoopObservabilityPort,
  recordFinishedOperation,
} from '@jini-ai/core/contracts/observability';

type Tracker<O> = Partial<TrackerScope> & Pick<OperationTracker, 'traceIds'> & { end(outcome: O): void };
type Signal = 'trackRequest' | 'trackDbQuery' | 'trackOutboundCall' | 'trackAgentRun' | 'trackOperation';

const NOOP = createNoopObservabilityPort({});

/** One tracker over several: run() nests every scope (so each adapter sees the work as its own
 * child), end() settles all. The first tracker's extra fields (a request id) are kept. Each end() is
 * isolated: one adapter throwing at settle time must neither skip the rest nor turn work that already
 * happened (a tool call that changed state) into a failed request for the caller. */
function combine<O, T extends Tracker<O>>(trackers: readonly T[], failed: () => void): T {
 const run = <R>(fn: () => R): R => trackers.reduceRight<() => R>(
  (work, tracker) => () => runInTracker({ tracker, work }, { onFailure: failed }), fn)();
 const end = (outcome: O): void => {
  for (const tracker of trackers) settleTracker({ end: () => tracker.end(outcome) }, { onFailure: failed });
 };
 const traceIds = () => {
  for (const tracker of trackers) {
   const ids = readTrackerValue({ read: () => tracker.traceIds?.() }, { onFailure: failed });
   if (ids !== undefined) return ids;
  }
  return undefined;
 };
 const primary = readTrackerValue({ read: () => ({ ...trackers[0]! }) }, { onFailure: failed });
 return { ...primary, run, end, traceIds } as T;
}

/** Starts the same signal on every live adapter, each isolated, and combines the trackers. */
function fanOut<K extends Signal>(live: readonly ObservabilityPort[], signal: K, args: Parameters<ObservabilityPort[K]>, failed: () => void): ReturnType<ObservabilityPort[K]> {
 type Start = (...a: Parameters<ObservabilityPort[K]>) => ReturnType<ObservabilityPort[K]>;
 const trackers = live.map(port => startTrackedLifecycle({ start: () => (port[signal] as Start)(...args) }, { onFailure: failed })
  ?? (NOOP[signal] as Start)(...args));
 return combine(trackers as unknown as Tracker<unknown>[], failed) as ReturnType<ObservabilityPort[K]>;
}

/** Preserve admission through fan-out; false/noop and rejected providers never consume an incident.
 * @returns Local hand-off evidence, never an exporter delivery guarantee. @complexity O(1).
 */
function handOffError({ port, report, failed }: { port: ObservabilityPort; report: ErrorReport; failed: () => void }, _options = {}): boolean | Promise<boolean> {
 try {
  const result = port.reportError(report);
  if (result === undefined || typeof result === 'boolean') return result !== false;
  return Promise.resolve(result).then(value => value !== false, () => { failed(); return false; });
 } catch { failed(); return false; }
}

/**
 * Sends every signal to each enabled adapter: the "both configured" answer (say OpenTelemetry for
 * traces and an error tracker for incidents), with no adapter knowing about the other. Noop ports are
 * dropped; none left returns the shared noop (still zero-cost). One left is still wrapped: returning
 * the raw port would let its throws (creating a tracker, ending it, reporting) reach the caller.
 * @param required The candidate ports, in nesting order (outermost first).
 * @returns A port; every signal reaches every adapter, and one adapter throwing (creating a tracker,
 *   ending it, or reporting) never skips the rest or reaches the caller.
 * @param optional.onFailure Receives provider faults only, never application callback errors.
 * @complexity O(n) per signal for n enabled adapters.
 */
export function combineObservabilityPorts({ ports }: { ports: readonly ObservabilityPort[] }, { onFailure }: { onFailure?: () => void } = {}): ObservabilityPort {
 const failed = () => { try { onFailure?.(); } catch { /* Diagnostics never fail the caller. */ } };
 const live = ports.filter((port) => !isNoopObservabilityPort(port));
 if (live.length === 0) return createNoopObservabilityPort({});
 const firstProviderValue = <T>({ read }: { read: (port: ObservabilityPort) => T | undefined }): T | undefined => {
  for (const port of live) {
   const value = readTrackerValue({ read: () => read(port) }, { onFailure: failed });
   if (value !== undefined) return value;
  }
  return undefined;
 };
 const activeTraceIds: NonNullable<ObservabilityPort['activeTraceIds']> = (_required = {}, _optional = {}) => firstProviderValue({ read: port => port.activeTraceIds?.() });
 const activeTraceparent: NonNullable<ObservabilityPort['activeTraceparent']> = () => firstProviderValue({ read: port => port.activeTraceparent?.() });
 return {
  activeTraceIds,
  activeTraceparent,
  get supportsMetric() { return live.some(port => port.supportsMetric === true); },
  trackRequest: (...args) => fanOut(live, 'trackRequest', args, failed),
  trackDbQuery: (...args) => fanOut(live, 'trackDbQuery', args, failed),
  trackOutboundCall: (...args) => fanOut(live, 'trackOutboundCall', args, failed),
  trackAgentRun: (...args) => fanOut(live, 'trackAgentRun', args, failed),
  trackOperation: (...args) => fanOut(live, 'trackOperation', args, failed),
  recordFinished: (operation) => {
   // A provider without recordFinished gets the helper's fallback, so no adapter loses the duration.
   for (const port of live) { try { recordFinishedOperation({ port, operation }); } catch { failed(); /* keep reaching the rest */ } }
  },
  metric: (input, options = {}) => {
   for (const port of live) { try { void Promise.resolve(port.metric(input, options)).catch(failed); } catch { failed(); /* keep reaching the rest */ } }
  },
  reportError: (report) => {
   // Providers own independent traces. Carry the selected structural trace explicitly so error
   // destinations can correlate with local logs without pretending their own trace IDs match.
   const trace = report.context.trace ?? activeTraceIds();
   const correlated = trace ? { ...report, context: { ...report.context, trace } } : report;
   // reportError never throws; keep reaching the rest even when one provider refuses admission.
   const results = live.map(port => handOffError({ port, report: correlated, failed }));
   if (results.includes(true)) return true;
   if (results.every(result => result === false)) return false;
   // One fulfilled admission is enough; a stalled destination must not delay another's receipt.
   const admissions = results.map(async result => {
    if (!await result) throw new Error('Report refused');
    return true;
   });
   return Promise.any(admissions).catch(() => false);
  },
 };
}
