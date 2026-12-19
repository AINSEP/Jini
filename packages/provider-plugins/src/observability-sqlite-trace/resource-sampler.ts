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

function positiveMs({ value, name }: { readonly value: number | undefined; readonly name: string }): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer of milliseconds, got ${String(value)}`);
  }
  return value;
}

function optionalFunction<Fn>({ value, name }: { readonly value: unknown; readonly name: string }): Fn | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'function') throw new TypeError(`${name} must be a function`);
  return value as Fn;
}

/** `process.memoryUsage()` without importing `node:process`, so a browser bundle stays importable. */
function defaultReadMemory(): ProcessMemoryReading | undefined {
  const usage = (globalThis as { process?: { memoryUsage?: () => ProcessMemoryReading } }).process?.memoryUsage;
  if (typeof usage !== 'function') return undefined;
  const memory = usage();
  return { rss: memory.rss, heapUsed: memory.heapUsed, external: memory.external, arrayBuffers: memory.arrayBuffers };
}

function defaultPid(): number {
  return (globalThis as { process?: { pid?: number } }).process?.pid ?? 0;
}

/** Unref'd native timer: sampling must never keep a process alive by itself. */
function defaultSchedule({ delayMs, work }: { readonly delayMs: number; readonly work: () => void }): () => void {
  const timer = setTimeout(work, delayMs);
  (timer as { unref?: () => void }).unref?.();
  return () => { clearTimeout(timer); };
}

function readOnce({ read, report }: {
  readonly read: (() => number | undefined) | undefined;
  readonly report: (required: { readonly error: unknown }) => void;
}): number | undefined {
  if (read === undefined) return undefined;
  try { return read(); } catch (error) { report({ error }); return undefined; }
}

// Keep unsupported memory counters absent from the stored sample.
export function optionalProcessMemory(memory: ProcessMemoryReading): Omit<ProcessMemoryReading, 'rss'> {
  return {
    ...(memory.heapUsed === undefined ? {} : { heapUsed: memory.heapUsed }),
    ...(memory.external === undefined ? {} : { external: memory.external }),
    ...(memory.arrayBuffers === undefined ? {} : { arrayBuffers: memory.arrayBuffers }),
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
    throw new TypeError(`resourceSampling.role must be one of ${[...PROCESS_ROLES].join(', ')}, got ${JSON.stringify(required.role)}`);
  }
  const now = optionalFunction<() => number>({ value: required.now, name: 'resourceSampling.now' }) ?? Date.now;
  const readMemory = optionalFunction<() => ProcessMemoryReading | undefined>({ value: required.readMemory, name: 'resourceSampling.readMemory' }) ?? defaultReadMemory;
  const schedule = optionalFunction<ResourceSampleSchedule>({ value: required.schedule, name: 'resourceSampling.schedule' }) ?? defaultSchedule;
  const activeIntervalMs = positiveMs({ value: required.activeIntervalMs, name: 'resourceSampling.activeIntervalMs' }) ?? 10_000;
  const idleIntervalMs = positiveMs({ value: required.idleIntervalMs, name: 'resourceSampling.idleIntervalMs' }) ?? 60_000;
  const readSqliteMemory = optionalFunction<() => number | undefined>({ value: required.readSqliteMemory, name: 'resourceSampling.readSqliteMemory' });
  const readEventLogRetainedBytes = optionalFunction<() => number | undefined>({ value: required.readEventLogRetainedBytes, name: 'resourceSampling.readEventLogRetainedBytes' });
  const pid = required.pid ?? defaultPid();
  const runs = new Map<string, ActiveRun>();
  let cancel: (() => void) | undefined;
  let stopped = false;
  const report = ({ error }: { readonly error: unknown }): void => {
    try { required.onFailure?.({ error }); } catch { /* A failing reporter cannot stop sampling. */ }
  };

  function sample(boundary?: ActiveRun): void {
    if (stopped) return;
    let memory: ProcessMemoryReading | undefined;
    try { memory = readMemory(); } catch (error) { report({ error }); return; }
    if (memory === undefined) return;
    const sqliteMemoryUsed = readOnce({ read: readSqliteMemory, report });
    const eventLogRetainedBytes = readOnce({ read: readEventLogRetainedBytes, report });
    const reading = {
      ts: now(), role: required.role, pid, rss: memory.rss,
      ...optionalProcessMemory(memory),
      ...(sqliteMemoryUsed === undefined ? {} : { sqliteMemoryUsed }),
      ...(eventLogRetainedBytes === undefined ? {} : { eventLogRetainedBytes }),
    };
    if (boundary) record({ ...reading, ...boundary });
    else if (runs.size === 0) record(reading);
    else for (const run of runs.values()) record({ ...reading, ...run });
  }

  function reschedule(): void {
    cancel?.();
    cancel = undefined;
    if (stopped) return;
    cancel = schedule({ delayMs: runs.size === 0 ? idleIntervalMs : activeIntervalMs, work: () => {
      // A throwing writer must not end the cadence; the next reading is still scheduled.
      try { sample(); } finally { reschedule(); }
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
