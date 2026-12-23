/** @file What the module records beyond today's `ObservabilityPort` and `AiTraceSink`.
 * Draft, see `./index.ts`.
 *
 * Requests, database work, outside calls, operations, pages and errors already have a call on
 * `ObservabilityPort`; AI turns, tokens and cost already have events on `AiTraceSink`. Those are not
 * repeated here. All times are epoch milliseconds and all durations are milliseconds. A value the
 * source cannot supply is `null`, never estimated. */

/** Which process or window a reading is from. The named ones match the local trace store. */
export type ObservabilityProcessRole =
  | 'site-server' | 'daemon' | 'renderer' | 'main' | 'cli-child' | (string & {});

/** The two times an AI run's own events do not carry. */
export interface AiRunTimingSignal {
  readonly kind: 'ai_run_timing';
  readonly traceId: string;
  readonly runId: string;
  /** From the request being accepted to the AI starting work. */
  readonly waitedMs: number | null;
  /** From the AI starting work to the first text the person sees. A model turn's `ttftMs` is
   * measured from that turn instead, so the two differ when a tool runs first. */
  readonly firstReplyMs: number | null;
}

/** One failed attempt that was tried again. The number of these is a run's retry count. */
export interface AiRunRetrySignal {
  readonly kind: 'ai_run_retry';
  readonly traceId: string;
  readonly runId: string;
  readonly at: number;
  /** The attempt that failed, from 1. */
  readonly attempt: number;
  /** A stable code, never the provider's message. */
  readonly errorCode: string | null;
  /** The wait before the next attempt. */
  readonly delayMs: number | null;
}

/** One reading of a process. Memory is in bytes, under the names the local trace store already uses. */
export interface ResourceSampleSignal {
  readonly kind: 'resource_sample';
  readonly at: number;
  readonly role: ObservabilityProcessRole;
  readonly pid: number | null;
  readonly rss: number | null;
  readonly heapUsed: number | null;
  readonly external: number | null;
  readonly arrayBuffers: number | null;
  /** Share of one processor core since the last sample: `1` is one core fully used, `2` is two. */
  readonly cpuCores: number | null;
}

/** The process could not answer for a while. `createStallWatchdog` reports the same two facts. */
export interface FreezeSignal {
  readonly kind: 'freeze';
  /** When it was noticed, which is the end of the freeze. */
  readonly at: number;
  readonly role: ObservabilityProcessRole;
  /** A code-owned label for what was running. */
  readonly operation: string | null;
  readonly durationMs: number;
}

/** Same words as a scheduled routine's run, for the states a background job can be in. */
export type JobRunState = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'interrupted';

/** One attempt of a background job, sent again each time its state changes. The latest record for a
 * `jobId` and `attempt` wins. "Stuck" is not recorded: a stuck job is the one that stops
 * reporting, so the reader decides it from these times. */
export interface JobRunSignal {
  readonly kind: 'job_run';
  readonly at: number;
  readonly jobId: string;
  /** The job's type, not text about this one job. */
  readonly name: string;
  readonly queue: string | null;
  readonly state: JobRunState;
  /** From 1. A value above 1 is a retry. */
  readonly attempt: number;
  readonly maxAttempts: number | null;
  readonly enqueuedAt: number | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly errorCode: string | null;
  readonly traceId?: string;
}

/** One piece of an app's own start-up. `StartupStage` in `../runtime/startup-timing.js` is a
 * different thing: the stages of starting one AI run. */
export interface AppStartupStepSignal {
  readonly kind: 'startup_step';
  readonly step: 'server' | 'add-on' | 'window' | (string & {});
  /** Which server, add-on or window. */
  readonly name: string;
  readonly role: ObservabilityProcessRole;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly outcome: 'ready' | 'failed' | 'skipped';
  readonly errorCode: string | null;
}

/** When a page's content appeared. Load, view and long-task times stay on
 * `ObservabilityPort.recordFinished`, whose single duration cannot hold these. */
export interface PagePaintSignal {
  readonly kind: 'page_paint';
  readonly at: number;
  /** The route pattern, never the full address. */
  readonly page: string;
  readonly firstContentMs: number | null;
  /** The largest item shown, as the browser reports it. `null` where the browser cannot. */
  readonly largestContentMs: number | null;
}

/** A process that ended without being asked to. The process saves it itself through `FatalCrashReporter`
 * when its crash handler gets to run; otherwise the next launch, or a process that outlived it, does. */
export interface ProcessCrashSignal {
  readonly kind: 'process_crash';
  /** Made once per crash and used by every copy of it, including as the `incidentId` of an
   * `ErrorReport` about it, so a crash saved twice is counted once. */
  readonly crashId: string;
  readonly at: number;
  readonly role: ObservabilityProcessRole;
  /** The launch that crashed, not the one that reported it. */
  readonly launchId: string | null;
  readonly appVersion: string | null;
  /** A stable reason code such as `oom` or `killed`. */
  readonly reason: string | null;
  readonly exitCode: number | null;
}

export type ObservabilitySignal =
  | AiRunTimingSignal
  | AiRunRetrySignal
  | ResourceSampleSignal
  | FreezeSignal
  | JobRunSignal
  | AppStartupStepSignal
  | PagePaintSignal
  | ProcessCrashSignal;

/** Where new signals go. Like `AiTraceSink.record`, it must not throw into the work it watches, and
 * a sink ignores a `kind` it does not know, so kinds can be added later. */
export interface ObservabilitySignalSink {
  record(signal: ObservabilitySignal): void;
}
