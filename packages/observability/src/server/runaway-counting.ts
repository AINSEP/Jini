/** @file Counts finished work for the runaway watch, outside everything that may fold or drop a
 * record. A name is the one the saved span gets, and only text that passes as a name from code is
 * counted: never a raw path, an argument or an id. */
import type { AiTraceEvent, AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import {
  leavesNoRecord, recordFinishedOperation, type FinishedOperation, type ObservabilityPort,
} from '@jini-ai/core/contracts/observability';
import type { ObservabilitySignal, RunawayCallKind } from '@jini-ai/core/contracts/observability-module';
import { exportSafeHost, exportSafeName, exportSafeRoute } from '@jini-ai/core/redaction';
import { MAX_NAMES } from '../runaway/meters.js';
import { rememberUncountedPort } from '../uncounted-port.js';

export interface RunawayCounterDependencies {
  readonly count: (required: { kind: RunawayCallKind; name: string; calls: number }) => void;
  readonly monotonicNow: () => number;
  /** Runs a counting step. It must not throw: counting never changes what the app's work does. */
  readonly safely: (work: () => void) => void;
}

/** Longer than any name that passes, so it is not worth remembering. */
const LONGEST_REMEMBERED = 256;
const METHOD = /^[A-Z-]{1,16}$/;
const WRITES: ReadonlySet<string> = new Set(['insert', 'update', 'delete']);

/** Checking a name is too slow for every call, so the answer is kept, for a limited number a kind. */
function createNameMemory() {
  const known = new Map<RunawayCallKind, Map<string, string | undefined>>();
  return (kind: RunawayCallKind, raw: string, check: () => string | undefined): string | undefined => {
    let names = known.get(kind);
    if (names === undefined) known.set(kind, names = new Map());
    if (names.has(raw)) return names.get(raw);
    const name = check();
    if (names.size < MAX_NAMES && raw.length <= LONGEST_REMEMBERED) names.set(raw, name);
    return name;
  };
}

function createTallies({ count }: RunawayCounterDependencies) {
  const remember = createNameMemory();
  const add = (kind: RunawayCallKind, raw: string, check: () => string | undefined, calls = 1): void => {
    const name = remember(kind, raw, check);
    if (name !== undefined) count({ kind, name, calls });
  };
  return {
    named(kind: RunawayCallKind, name: string, calls?: number): void {
      add(kind, name, () => exportSafeName(name), calls);
    },
    request(method: string, routePattern: string, calls?: number): void {
      const pattern = routePattern.split(/[?#]/, 1)[0] ?? '';
      add('request', `${method} ${pattern}`, () => {
        if (!METHOD.test(method)) return undefined;
        const route = exportSafeRoute(pattern);
        return route === undefined ? method : `${method} ${route}`;
      }, calls);
    },
    outbound(method: string, host: string, calls?: number): void {
      add('outbound', `${method} ${host}`,
        () => METHOD.test(method) ? `${method} ${exportSafeHost(host) ?? 'unknown'}` : undefined, calls);
    },
    write(operation: unknown, table: unknown, calls?: number): void {
      const verb = typeof operation === 'string' ? operation.toLowerCase() : '';
      if (!WRITES.has(verb)) return;
      add('db_write', `${verb} ${String(table)}`, () => {
        const safe = exportSafeName(table);
        return safe === undefined ? verb : `${verb} ${safe}`;
      }, calls);
    },
  };
}

type Tallies = ReturnType<typeof createTallies>;

/** A record that stands for many calls says how many. */
function callsIn({ attributes }: FinishedOperation): number {
  const stated = attributes?.['repeat.count'];
  return typeof stated === 'number' && Number.isSafeInteger(stated) && stated > 0 ? stated : 1;
}

/** `GET /runs/:id` in two parts. */
function split(name: string): [string, string] {
  const space = name.indexOf(' ');
  return space === -1 ? [name, ''] : [name.slice(0, space), name.slice(space + 1)];
}

function tallyFinished(tallies: Tallies, operation: FinishedOperation): void {
  const { kind, name, attributes } = operation;
  const calls = callsIn(operation);
  if (kind === 'http.request') tallies.request(...split(name), calls);
  else if (kind === 'http.outbound') tallies.outbound(...split(name), calls);
  else if (kind === 'db.query') tallies.write(attributes?.['db.operation'], attributes?.['db.table'], calls);
  else if (kind === 'operation') tallies.named('operation', name, calls);
}

/** The tracker as it was, counting after its own `end`. Ended again, it counts nothing more. */
function counting<T extends { end(outcome: never): void }>(
  tracker: T, { safely }: RunawayCounterDependencies, tally: (outcome: Parameters<T['end']>[0]) => void,
): T {
  const end = tracker.end as (outcome: Parameters<T['end']>[0]) => void;
  let ended = false;
  return {
    ...tracker,
    end: (outcome: Parameters<T['end']>[0]) => {
      end.call(tracker, outcome);
      if (ended) return;
      ended = true;
      safely(() => tally(outcome));
    },
  };
}

type Tracked = Pick<ObservabilityPort, 'trackRequest' | 'trackDbQuery' | 'trackOutboundCall' | 'trackOperation'>;

function trackedCounts(port: ObservabilityPort, dependencies: RunawayCounterDependencies, tallies: Tallies): Tracked {
  const { monotonicNow, safely } = dependencies;
  return {
    trackRequest: (input, options) => {
      let startedAt = 0;
      safely(() => { startedAt = monotonicNow(); });
      return counting(port.trackRequest(input, options), dependencies, outcome => {
        // A request that leaves no record, as a page's own telemetry post, is not counted either.
        if (leavesNoRecord({ outcome, durationMs: monotonicNow() - startedAt })) return;
        tallies.request(input.method, outcome.routePattern);
      });
    },
    trackDbQuery: input => counting(port.trackDbQuery(input), dependencies,
      ({ operation, table }) => tallies.write(operation, table)),
    trackOutboundCall: input => counting(port.trackOutboundCall(input), dependencies,
      () => tallies.outbound(input.method, URL.parse(input.url)?.hostname ?? 'unknown')),
    trackOperation: input => counting(port.trackOperation(input), dependencies,
      () => tallies.named('operation', input.name)),
  };
}

export interface RunawayCounters {
  port(port: ObservabilityPort): ObservabilityPort;
  aiTraceSink(sink: AiTraceSink): AiTraceSink;
  /** A job is counted each time an attempt starts. */
  signal(signal: ObservabilitySignal): void;
}

/** Each wrapper does exactly what it wraps does, and then counts. */
export function createRunawayCounters(dependencies: RunawayCounterDependencies): RunawayCounters {
  const tallies = createTallies(dependencies);
  const { safely } = dependencies;
  return {
    port: port => rememberUncountedPort({
      port,
      counting: {
        ...port,
        get supportsMetric() { return port.supportsMetric === true; },
        ...trackedCounts(port, dependencies, tallies),
        recordFinished: operation => {
          // The helper keeps the fallback for a port without `recordFinished`.
          recordFinishedOperation({ port, operation });
          safely(() => tallyFinished(tallies, operation));
        },
      },
    }),
    aiTraceSink: sink => ({
      ...sink,
      get keepsErrorText() { return sink.keepsErrorText === true; },
      record: (event: AiTraceEvent) => {
        sink.record(event);
        safely(() => { if (event.kind === 'tool_call') tallies.named('tool_call', event.name); });
      },
    }),
    signal: signal => {
      safely(() => { if (signal.kind === 'job_run' && signal.state === 'running') tallies.named('job_run', signal.name); });
    },
  };
}
