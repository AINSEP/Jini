/** @file What the module records beyond today's `ObservabilityPort` and `AiTraceSink`.
 * Draft, see `./index.ts`.
 *
 * Requests, database work, outside calls, operations, pages and errors already have a call on
 * `ObservabilityPort`; AI turns and tokens already have events on `AiTraceSink`. Those are not
 * repeated here. All times are epoch milliseconds and all durations are milliseconds. A value the
 * source cannot supply is `null`, never estimated. */

import type { RunawayCallKind, RunawayCause } from './runaway.js';

/** A native crash found on disk after a previous desktop process ended. It stays local. */
export const LOCAL_NATIVE_DESKTOP_CRASH_ROLE = 'desktop-native';

/** Which process or window a reading is from. The named ones match the local trace store. */
export type ObservabilityProcessRole =
  | 'site-server' | 'daemon' | 'renderer' | 'main' | 'cli-child' | (string & {});

/** The times an AI run's own events do not carry. Sent again as more is known; the latest wins. */
export interface AiRunTimingSignal {
  readonly kind: 'ai_run_timing';
  readonly traceId: string;
  readonly runId: string;
  /** From the request being accepted to the AI starting work. */
  readonly waitedMs: number | null;
  /** From the AI starting work to the first text the person sees. A model turn's `ttftMs` is
   * measured from that turn instead, so the two differ when a tool runs first. */
  readonly firstReplyMs: number | null;
  /** Time spent waiting for a person to approve something. Waits that overlap count once. It is part
   * of the run's length, so a page shows it apart from the work. Absent when it was not measured. */
  readonly approvalWaitMs?: number | null;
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
  /** One-minute machine load average, where the sampling platform provides it. */
  readonly machineLoad1?: number | undefined;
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

/** How one page view felt. Sent once, when the page is left or hidden, because the last two figures
 * are final only then. After an in-app move the browser reports no paint or first-byte time. Load,
 * view and long-task times stay on `ObservabilityPort.recordFinished`, whose single duration cannot
 * hold these. */
export interface PagePaintSignal {
  readonly kind: 'page_paint';
  readonly at: number;
  /** The route pattern, never the full address. */
  readonly page: string;
  readonly firstContentMs: number | null;
  /** The largest item shown, as the browser reports it. `null` where the browser cannot. */
  readonly largestContentMs: number | null;
  /** Whether the browser loaded the page or the app changed it in place. */
  readonly navigation?: 'first_load' | 'in_app';
  /** Time to first byte, from the start of the navigation. Not `server_wait_ms`, which starts at
   * the request. */
  readonly firstByteMs?: number | null;
  /** Interaction to next paint: how long the page took to react to a click or key. `null` when the
   * person did neither. */
  readonly interactionDelayMs?: number | null;
  /** Cumulative layout shift: how much the content jumped. A score, not a time; `0` is steady. */
  readonly layoutShift?: number | null;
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
  /** The code-owned label of the last operation that started, never its input. */
  readonly lastOperation?: string | null;
  /** The trace that operation belonged to. */
  readonly traceId?: string | null;
}

/** One thing said about work that does not stop: shown, interrupted for, or over. */
export interface RunawayWarningSignal {
  readonly kind: 'runaway_warning';
  readonly at: number;
  readonly state: 'shown' | 'interrupted' | 'ended';
  /** The process that watches: one warning is one subject in one role. */
  readonly role: ObservabilityProcessRole;
  readonly cause: RunawayCause;
  /** `repeat` only. */
  readonly callKind: RunawayCallKind | null;
  /** The code-owned name of the call (`repeat`) or of the storage (`growth`). */
  readonly name: string | null;
  /** When it began. `null` for `ended`, as are the figures after it. See `RunawayWarning`. */
  readonly since: number | null;
  readonly value: number | null;
  readonly limit: number | null;
  readonly memoryValue: 'in_use' | 'added' | 'heap_added' | null;
}

export type ObservabilitySignal =
  | AiRunTimingSignal
  | AiRunRetrySignal
  | ResourceSampleSignal
  | FreezeSignal
  | JobRunSignal
  | AppStartupStepSignal
  | PagePaintSignal
  | ProcessCrashSignal
  | RunawayWarningSignal;

/** Where new signals go. Like `AiTraceSink.record`, it must not throw into the work it watches, and
 * a sink ignores a `kind` it does not know, so kinds can be added later. */
export interface ObservabilitySignalSink {
  record(signal: ObservabilitySignal): void;
  /** Counts records the caller had to leave out before `record`, so they show as lost. */
  readonly countLost?: (required: { count: number; source?: 'browser' | 'refused' | 'save' }) => void;
}
