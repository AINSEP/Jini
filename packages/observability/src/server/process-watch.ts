/** @file Memory and processor samples, and event-loop freezes, of the process this runs in. */
import { loadavg } from 'node:os';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import type {
  ObservabilityProcessRole, ObservabilitySignalSink, ResourceSampleSignal,
} from '@jini-ai/core/contracts/observability-module';
import { createStallWatchdog } from '../stall-watchdog.js';
import { createAgentProcessSampler, type ReadAgentProcesses } from './agent-process-sampling.js';

export interface ProcessSamplingOptions {
  /** @default 30_000 */
  readonly intervalMs?: number | undefined;
  /** Live agents known to the host, with cumulative processor time and RSS per process. */
  readonly agentProcesses?: ReadAgentProcesses | undefined;
}

export interface FreezeWatchOptions {
  /** How often the event loop is checked. @default 1_000 */
  readonly intervalMs?: number | undefined;
  /** A delay longer than this is saved as a freeze. @default 500 */
  readonly thresholdMs?: number | undefined;
}

/** What the watch reads from its process. Every member has a Node default; tests replace them. */
export interface ProcessWatchHost {
  readonly pid: number;
  /** Epoch milliseconds, for the saved record. */
  readonly now: () => number;
  /** Milliseconds that never go backwards, for durations. */
  readonly monotonicNow: () => number;
  readonly memoryUsage: () => { rss: number; heapUsed: number; external: number; arrayBuffers: number };
  /** Total processor time of this process so far, in microseconds. */
  readonly cpuUsage: () => { user: number; system: number };
  readonly machineLoad1?: (() => number | undefined) | undefined;
  /** Repeats `work` without keeping the process alive; returns the cancel function. */
  readonly every: (required: { readonly intervalMs: number; readonly work: () => void }) => () => void;
}

export interface ProcessWatch {
  /** Runs `work`, naming it as the cause when it blocks the event loop past the threshold. */
  measure<T>(input: { readonly operation: string; readonly work: () => T }): T;
  stop(): void;
}

/** A setting that cannot be used. Thrown while the server part is being created. */
export class InvalidObservabilityInterval extends RangeError {
  readonly code = 'observability_invalid_interval';
}

// Node turns a longer delay into 1 ms, which would sample continuously.
const LONGEST_DELAY_MS = 2_147_483_647;

function milliseconds({ value, name }: { value: number; name: string }): number {
  if (Number.isSafeInteger(value) && value > 0 && value <= LONGEST_DELAY_MS) return value;
  throw new InvalidObservabilityInterval(`${name} must be a whole number of milliseconds from 1 to ${LONGEST_DELAY_MS}, got ${String(value)}`);
}

export function nodeHost(overrides: Partial<ProcessWatchHost>): ProcessWatchHost {
  return {
    pid: process.pid,
    now: Date.now,
    monotonicNow: () => performance.now(),
    memoryUsage: () => process.memoryUsage(),
    cpuUsage: () => process.cpuUsage(),
    machineLoad1: () => process.platform === "win32" ? undefined : loadavg()[0],
    every: ({ intervalMs, work }) => {
      const timer = setInterval(work, intervalMs);
      timer.unref();
      return () => { clearInterval(timer); };
    },
    ...overrides,
  };
}

interface WatchContext {
  readonly signals: ObservabilitySignalSink;
  readonly role: ObservabilityProcessRole;
  readonly host: ProcessWatchHost;
  /** Runs a step of the watch, reporting a failure instead of letting it end the process. */
  readonly safely: (work: () => void) => void;
}

/** Processor use is what was spent since the previous reading, as a share of one core.
 *
 * `null` when no time has passed. Each reader keeps its own previous reading. */
export function createCpuShareReader({ host }: { host: Pick<ProcessWatchHost, 'cpuUsage' | 'monotonicNow'> }): () => number | null {
  const spent = () => {
    const { user, system } = host.cpuUsage();
    return { micros: user + system, at: host.monotonicNow() };
  };
  let previous = spent();
  return () => {
    const current = spent();
    const elapsed = current.at - previous.at;
    const cpuCores = elapsed > 0 ? (current.micros - previous.micros) / 1_000 / elapsed : null;
    previous = current;
    return cpuCores;
  };
}

function createSampleReader({ role, host }: WatchContext): () => ResourceSampleSignal {
  const cpuShare = createCpuShareReader({ host });
  return () => {
    const cpuCores = cpuShare();
    const { rss, heapUsed, external, arrayBuffers } = host.memoryUsage();
    return { kind: 'resource_sample', at: host.now(), role, pid: host.pid, rss, heapUsed, external, arrayBuffers, cpuCores, machineLoad1: host.machineLoad1?.() };
  };
}

function startSampling(context: WatchContext, options: ProcessSamplingOptions, sampleCurrent: boolean): () => void {
  if (!sampleCurrent && options.agentProcesses === undefined) return () => {};
  const intervalMs = milliseconds({ value: options.intervalMs ?? 30_000, name: 'sampling.intervalMs' });
  const read = sampleCurrent ? createSampleReader(context) : undefined;
  const agents = options.agentProcesses === undefined ? undefined
    : createAgentProcessSampler({ ...context, read: options.agentProcesses });
  const cancel = context.host.every({ intervalMs, work: () => {
    if (read !== undefined) context.safely(() => { context.signals.record(read()); });
    agents?.sample();
  } });
  return () => { cancel(); agents?.stop(); };
}

function startFreezeWatch(context: WatchContext, options: FreezeWatchOptions) {
  const { signals, role, host } = context;
  const intervalMs = milliseconds({ value: options.intervalMs ?? 1_000, name: 'freezes.intervalMs' });
  const watchdog = createStallWatchdog({
    now: host.monotonicNow,
    intervalMs,
    thresholdMs: milliseconds({ value: options.thresholdMs ?? 500, name: 'freezes.thresholdMs' }),
    report: ({ operation, durationMs }) => {
      context.safely(() => { signals.record({ kind: 'freeze', at: host.now(), role, operation, durationMs }); });
    },
  });
  const cancel = host.every({ intervalMs, work: () => { context.safely(() => { watchdog.sample(); }); } });
  return { measure: watchdog.measure, cancel };
}

/** Samples and watches this process until `stop`. Nothing is watched without somewhere to save it.
 * @returns The watch; with `signals` absent it only runs the work given to `measure`. */
export function createProcessWatch(
  required: { readonly signals: ObservabilitySignalSink | undefined; readonly role: ObservabilityProcessRole },
  optional: {
    readonly sampling?: ProcessSamplingOptions | false | undefined;
    readonly freezes?: FreezeWatchOptions | false | undefined;
    readonly sampleCurrent?: boolean | undefined;
    readonly host?: Partial<ProcessWatchHost> | undefined;
    readonly onFailure?: ((failure: { error: Error }) => void) | undefined;
  } = {},
): ProcessWatch {
  const { signals, role } = required;
  const off: ProcessWatch = { measure: ({ work }) => work(), stop: () => {} };
  if (signals === undefined) return off;
  const safely = (work: () => void) => {
    try { work(); } catch (cause) {
      try { optional.onFailure?.({ error: new Error('OBSERVABILITY_PROCESS_WATCH_FAILED: a memory, processor or freeze reading was lost', { cause }) }); }
      catch { /* A failing diagnostics listener cannot stop sampling. */ }
    }
  };
  const context: WatchContext = { signals, role, host: nodeHost(optional.host ?? {}), safely };
  const stopSampling = optional.sampling === false ? undefined : startSampling(context, optional.sampling ?? {}, optional.sampleCurrent !== false);
  const freezes = optional.freezes === false ? undefined : startFreezeWatch(context, optional.freezes ?? {});
  return {
    measure: freezes?.measure ?? off.measure,
    stop: () => { stopSampling?.(); freezes?.cancel(); },
  };
}
