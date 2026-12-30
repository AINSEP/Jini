/**
 * @file The RSS/heap sampler behind `resource_samples`. It owns only the cadence and the run
 * context: a host injects how to read memory, SQLite's own allocation and the event log's bytes,
 * and the store writes each reading. Sampling is 10 s while a run is active, 60 s when idle, and
 * immediately at every run/turn boundary, so a peak is caught even between timers.
 */
import type { ProcessMemoryReading, ResourceSampleRecord, TraceProcessRole } from './contract.js';

/** A timer port, injected so tests advance time without waiting. Returns its cancel function. */
export type ResourceSampleSchedule = (
  required: { readonly delayMs: number; readonly work: () => void },
) => () => void;

export interface ResourceSamplerOptions {
  readonly role: TraceProcessRole;
  readonly pid?: number | undefined;
  readonly now?: (() => number) | undefined;
  /** Defaults to `process.memoryUsage()` where a Node process exists; a renderer injects its own. */
  readonly readMemory?: (() => ProcessMemoryReading | undefined) | undefined;
  /** Processor time per elapsed second for the sampled process. */
  readonly readCpuCores?: (() => number | null | undefined) | undefined;
  readonly readMachineLoad1?: (() => number | undefined) | undefined;
  readonly readSqliteMemory?: (() => number | undefined) | undefined;
  readonly readEventLogRetainedBytes?: (() => number | undefined) | undefined;
  readonly schedule?: ResourceSampleSchedule | undefined;
  /** @default 10_000 */
  readonly activeIntervalMs?: number | undefined;
  /** @default 60_000 */
  readonly idleIntervalMs?: number | undefined;
  /** Reports a throwing reader without letting it stop the sampler. */
  readonly onFailure?: ((required: { readonly error: unknown }) => void) | undefined;
}

export interface ResourceSampler {
  /** Takes and records one reading now, stamped with the active run and turn when there is one. */
  sample(required?: Record<string, never>): void;
  runStarted(required: { readonly traceId: string; readonly runId: string }): void;
  /** A turn boundary inside the active run; ignored when no run is active. */
  turnStarted(required: { readonly traceId?: string; readonly turnId: string }): void;
  turnEnded(required: { readonly traceId?: string; readonly turnId: string }): void;
  /** Samples the end of the run, returning to idle after the last run. */
  runEnded(required?: { readonly traceId?: string }): void;
  stop(required?: Record<string, never>): void;
}

interface ActiveRun { traceId: string; runId: string; turnId: string | null }

const PROCESS_ROLES: ReadonlySet<string> = new Set(['site-server', 'daemon', 'renderer', 'main', 'cli-child']);

export function describeInvalidValue(value: unknown): string {
  // Invalid host values can be huge or circular. Describe objects without serializing them.
  if (typeof value === 'string') return JSON.stringify(value.slice(0, 64));
  if (typeof value === 'number') return String(value);
  if (value === null) return 'null';
  return typeof value;
}

export class InvalidResourceSampling extends RangeError {
  readonly code = "sqlite_trace_invalid_sampling";
}

class ResourceSamplingFailure extends Error {
  readonly code = "sqlite_trace_sample_failed";
}

function positiveMs({ value, name, native }: { readonly value: number | undefined; readonly name: string; readonly native: boolean }): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new InvalidResourceSampling(`${name} must be a positive integer of milliseconds, got ${describeInvalidValue(value)}`);
  }
  // Node coerces oversized native delays to 1 ms. Custom schedulers own their limits.
  if (native && value > 2_147_483_647) {
    throw new InvalidResourceSampling(name + " must not exceed 2147483647 ms with the native scheduler");
  }
  return value;
}

function optionalFunction<Fn>({ value, name }: { readonly value: unknown; readonly name: string }): Fn | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'function') throw new InvalidResourceSampling(`${name} must be a function`);
  return value as Fn;
}

/** `process.memoryUsage()` without importing `node:process`, so a browser bundle stays importable. */
function defaultReadMemory(): ProcessMemoryReading | undefined {
  const usage = (globalThis as { process?: { memoryUsage?: () => ProcessMemoryReading } }).process?.memoryUsage;
  if (typeof usage !== 'function') return undefined;
  const memory = usage();
  return { rss: memory.rss, heapUsed: memory.heapUsed, external: memory.external, arrayBuffers: memory.arrayBuffers };
}

function samplePid(pid: number | undefined): number {
  // Validate explicit PIDs before they can be written into every batch.
  if (pid !== undefined && (!Number.isSafeInteger(pid) || pid < 0)) {
    throw new InvalidResourceSampling("resourceSampling.pid must be a non-negative safe integer");
  }
  return pid ?? (globalThis as { process?: { pid?: number } }).process?.pid ?? 0;
}

/** Unref'd native timer: sampling must never keep a process alive by itself. */
function defaultSchedule({ delayMs, work }: { readonly delayMs: number; readonly work: () => void }): () => void {
  const timer = setTimeout(work, delayMs);
  (timer as { unref?: () => void }).unref?.();
  return () => { clearTimeout(timer); };
}

function trySample<T>(step: string, work: () => T, report: (required: { readonly error: unknown }) => void): T | undefined {
  try { return work(); } catch (cause) {
    // A host failure only invalidates the reading or write that depended on that host callback.
    report({ error: new ResourceSamplingFailure('Resource sampling failed while ' + step, { cause }) });
    return undefined;
  }
}

function meterBindings(options: ResourceSamplerOptions) {
  return {
    now: optionalFunction<() => number>({ value: options.now, name: 'resourceSampling.now' }) ?? Date.now,
    readMemory: optionalFunction<() => ProcessMemoryReading | undefined>({
      value: options.readMemory, name: 'resourceSampling.readMemory',
    }) ?? defaultReadMemory,
    readCpuCores: optionalFunction<ResourceSamplerOptions['readCpuCores']>({
      value: options.readCpuCores, name: 'resourceSampling.readCpuCores',
    }),
    readMachineLoad1: optionalFunction<() => number | undefined>({
      value: options.readMachineLoad1, name: 'resourceSampling.readMachineLoad1',
    }),
    readSqliteMemory: optionalFunction<() => number | undefined>({
      value: options.readSqliteMemory, name: 'resourceSampling.readSqliteMemory',
    }),
    readEventLogRetainedBytes: optionalFunction<() => number | undefined>({
      value: options.readEventLogRetainedBytes, name: 'resourceSampling.readEventLogRetainedBytes',
    }),
  };
}

function timerBindings(options: ResourceSamplerOptions) {
  const schedule = optionalFunction<ResourceSampleSchedule>({
    value: options.schedule, name: 'resourceSampling.schedule',
  }) ?? defaultSchedule;
  const native = schedule === defaultSchedule;
  return {
    schedule,
    activeIntervalMs: positiveMs({ value: options.activeIntervalMs, name: 'resourceSampling.activeIntervalMs', native }) ?? 10_000,
    idleIntervalMs: positiveMs({ value: options.idleIntervalMs, name: 'resourceSampling.idleIntervalMs', native }) ?? 60_000,
  };
}

// Keep unsupported memory counters absent from the stored sample.
export function optionalProcessMemory(memory: ProcessMemoryReading): Omit<ProcessMemoryReading, 'rss'> {
  return {
    ...(memory.heapUsed === undefined ? {} : { heapUsed: memory.heapUsed }),
    ...(memory.external === undefined ? {} : { external: memory.external }),
    ...(memory.arrayBuffers === undefined ? {} : { arrayBuffers: memory.arrayBuffers }),
  };
}

function bindSampleReader(
  required: ResourceSamplerOptions,
  { now, readMemory, readCpuCores, readMachineLoad1, readSqliteMemory, readEventLogRetainedBytes }: ReturnType<typeof meterBindings>,
  pid: number,
  report: (input: { readonly error: unknown }) => void,
) {
  return function readSample() {
    const memory = readMemory();
    // The process meter can be unavailable in a renderer without an injected meter.
    if (memory === undefined) return undefined;
    const ts = trySample('reading the sampling clock', now, report);
    // A missing timestamp cannot identify a resource sample.
    if (ts === undefined) return undefined;
    const cpuCores = trySample('reading processor time', () => readCpuCores?.(), report);
    const machineLoad1 = trySample('reading machine load', () => readMachineLoad1?.(), report);
    const sqliteMemoryUsed = trySample('reading SQLite memory', () => readSqliteMemory?.(), report);
    const eventLogRetainedBytes = trySample('reading retained event-log bytes', () => readEventLogRetainedBytes?.(), report);
    return {
      ts, role: required.role, pid, rss: memory.rss,
      ...optionalProcessMemory(memory),
      ...(cpuCores == null ? {} : { cpuCores }),
      ...(machineLoad1 === undefined ? {} : { machineLoad1 }),
      ...(sqliteMemoryUsed === undefined ? {} : { sqliteMemoryUsed }),
      ...(eventLogRetainedBytes === undefined ? {} : { eventLogRetainedBytes }),
    };
  };
}

/**
 * @param required.record - Where a reading goes (the trace store's row writer).
 * @returns The sampler; call `stop` when its store closes.
 * @complexity O(active runs) per tick, O(1) per boundary plus the injected readers' own cost.
 */
export function createResourceSampler(required: { record: (sample: ResourceSampleRecord) => void } & ResourceSamplerOptions): ResourceSampler {
  const { record } = required;
  if (!PROCESS_ROLES.has(required.role)) {
    throw new InvalidResourceSampling(`resourceSampling.role must be one of ${[...PROCESS_ROLES].join(', ')}, got ${describeInvalidValue(required.role)}`);
  }
  const meters = meterBindings(required);
  const { schedule, activeIntervalMs, idleIntervalMs } = timerBindings(required);
  const pid = samplePid(required.pid);
  const onFailure = optionalFunction<ResourceSamplerOptions["onFailure"]>({
    value: required.onFailure, name: "resourceSampling.onFailure",
  });
  const runs = new Map<string, ActiveRun>();
  let cancel: (() => void) | undefined;
  let stopped = false;
  const report = ({ error }: { readonly error: unknown }): void => {
    try { onFailure?.({ error }); } catch { /* A failing reporter cannot stop sampling. */ }
  };

  const readSample = bindSampleReader(required, meters, pid, report);

  function sample(boundary?: ActiveRun): void {
    if (stopped) return;
    const reading = trySample('reading process memory', readSample, report);
    // Skip this reading if a required meter failed or was unavailable.
    if (reading === undefined) return;
    const write = (run?: ActiveRun) => trySample('recording a sample', () => record({ ...reading, ...run }), report);
    // All concurrent runs get the same reading except at an individual run boundary.
    if (boundary) write(boundary);
    else if (runs.size === 0) write();
    else for (const run of runs.values()) write(run);
  }

  function reschedule(): void {
    cancel?.();
    cancel = undefined;
    if (stopped) return;
    cancel = schedule({ delayMs: runs.size === 0 ? idleIntervalMs : activeIntervalMs, work: () => {
      // A throwing writer must not end the cadence; the next reading is still scheduled.
      sample();
      reschedule();
    } });
  }

  // Older callers can omit the trace only when it is unambiguous.
  function context(traceId?: string): ActiveRun | undefined {
    if (traceId !== undefined) return runs.get(traceId);
    return runs.size === 1 ? runs.values().next().value : undefined;
  }

  reschedule();
  return {
    sample: () => sample(),
    runStarted({ traceId, runId }) {
      if (stopped) return;
      const run = { traceId, runId, turnId: null };
      runs.set(traceId, run);
      if (runs.size === 1) reschedule();
      sample(run);
    },
    turnStarted({ traceId, turnId }) {
      const run = context(traceId);
      if (!run) return;
      run.turnId = turnId;
      sample(run);
    },
    turnEnded({ traceId, turnId }) {
      const run = context(traceId);
      if (!run) return;
      if (run.turnId === turnId) run.turnId = null;
      sample({ ...run, turnId });
    },
    runEnded(input) {
      const run = context(input?.traceId);
      if (!run) return;
      runs.delete(run.traceId);
      if (runs.size === 0) reschedule();
      sample(run);
    },
    stop() { stopped = true; runs.clear(); cancel?.(); cancel = undefined; },
  };
}
