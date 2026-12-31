import type { RecordedOutcome } from './outcome.js';
/** @file What a reader hands to a page, a route or an exporter. Draft, see `./index.ts`.
 * Times are epoch milliseconds. `null` means "not known", so a page can say so. */
import type { AiRunOutcome, AiTokenUsage } from '../ai-trace/types.js';
import type { ErrorOrigin, FailureFacts } from './ports.js';
import type {
  AppStartupStepSignal, FreezeSignal, JobRunSignal, ObservabilityProcessRole, PagePaintSignal, ProcessCrashSignal,
  ResourceSampleSignal,
} from './signals.js';
import type { RunawayCallKind, RunawayCause } from './runaway.js';

export type { ErrorOrigin };

/** Anonymous product event counts in the requested time range. */
export interface ProductUsageRow {
  readonly name: string;
  readonly count: number;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  readonly sampled: boolean;
}

/** Which AI did the work. */
export interface AiIdentity {
  /** The agent or command-line tool that ran, for example a local coding agent's id. */
  readonly agentId: string;
  readonly provider: string | null;
  readonly model: string | null;
}

/** One AI run, joined from its trace events and its timing signals. */
export interface AiRunRow extends AiIdentity, Partial<RecordedOutcome> {
  readonly runId: string;
  readonly traceId: string;
  readonly launchId: string | null;
  readonly startedAt: number;
  /** `null` while it runs, or when the process ended first. */
  readonly endedAt: number | null;
  readonly outcome: AiRunOutcome | null;
  readonly usage: AiTokenUsage | null;
  /** Known US-dollar cost. Omitted when the host kept cost recording off. */
  readonly costUsd?: number | null;
  readonly waitedMs: number | null;
  readonly firstReplyMs: number | null;
  /** From the run's start to its first thinking, text or tool event. Absent or `null` when unknown. */
  readonly firstActivityMs?: number | null;
  /** The part of the run spent waiting for a person's approval. Absent or `null` when not recorded,
   * which a page must not show as `0`. */
  readonly approvalWaitMs?: number | null;
  /** `null` when retries were not recorded for this run; `0` means it had none. */
  readonly retries: number | null;
  readonly turns: number;
  readonly toolCalls: number;
  readonly toolErrors: number;
  /** Evidence from completed tool calls when the trace recorded them. */
  readonly toolFailure?: FailureFacts;
  readonly errorCode: string | null;
  /** Counts inferred from steps use a bounded sample when this is true. */
  readonly stepsSampled?: true;
}

/** One line per AI over a time range. Percentiles are `null` when no run had the value. */
export interface AiTotalsRow extends AiIdentity {
  readonly runs: number;
  readonly failedRuns: number;
  /** Counts, percentiles and reasons are from the newest sample when this is true. */
  readonly sampled?: true;
  readonly usage: AiTokenUsage;
  /** Sum of the available costs across these runs. */
  readonly costUsd?: number | null;
  readonly retries: number | null;
  /** Runs with a first-text measurement. Absent on older readers. */
  readonly firstReplySamples?: number;
  /** Runs with a wait measurement. Absent on older readers. */
  readonly waitedSamples?: number;
  readonly firstReplyP50Ms: number | null;
  readonly firstReplyP95Ms: number | null;
  readonly waitedP50Ms: number | null;
  readonly waitedP95Ms: number | null;
  /** Present when `failedRuns` is above zero and the store can say more. */
  readonly failure?: FailureFacts;
}

/** Where in the app's own code an error was thrown. A path inside the app, never an absolute one. */
export interface ErrorLocation {
  readonly file: string;
  readonly line: number | null;
  readonly functionName: string | null;
}

/** Errors that look like one cause. The facts beside the group are the newest occurrence's. */
export interface ErrorGroupRow {
  /** Stable across launches and versions: a hash of the error type, and the file and function of the
   * innermost frame in the app's own code. Never the line, which moves with every edit, or the
   * message, so grouping is the same whether or not message text is saved.
   *
   * Minified code with no source map has no stable file or function name, and some errors have no
   * frame in the app's own code. There it is a hash of type, code and the report's `operation`
   * instead, and `location` is `null`. That is coarser: two faults in one operation can share a
   * group. */
  readonly groupId: string;
  /** Which of the two the id was built from. Absent means `'location'`. */
  readonly groupedBy?: 'location' | 'operation';
  /** `null` when the report did not say. */
  readonly origin: ErrorOrigin | null;
  readonly type: string;
  readonly code: string | null;
  readonly location: ErrorLocation | null;
  /** The newest saved text, redacted. `null` when the host does not save message text. */
  readonly message: string | null;
  readonly count: number;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  /** Newest first. `appVersion` is `null` for errors stored before versions were. */
  readonly versions: readonly { readonly appVersion: string | null; readonly count: number }[];
  /** The newest occurrence's trace, for a drill-down. */
  readonly lastTraceId: string | null;
}

/** One stored error of a group. The message and stack are as written: with message text not saved,
 * they hold only types, codes and code locations. */
export interface ErrorOccurrenceRow {
  readonly errorId: string;
  readonly at: number;
  readonly operation: string;
  readonly message: string | null;
  readonly stack: string | null;
  readonly traceId: string | null;
  readonly appVersion: string | null;
  readonly code?: string | null;
  readonly level?: string | null;
  readonly spanId?: string | null;
  /** What the code that failed added about it, masked when saved. Usually JSON text. */
  readonly details?: string | null;
  /** The attributes saved with it, as JSON text, masked when saved. */
  readonly attributes?: string | null;
}

/** One attempt of a job at its latest state. */
export interface JobRunRow extends JobRunSignal, Partial<RecordedOutcome> {
  /** From being queued to starting, or to now while it still waits. */
  readonly waitedMs: number | null;
  /** The reader's judgement that it has waited or run too long, from `JobsQuery.stuckAfterMs`. */
  readonly stuck: boolean;
}

/** One job name that had failures among the jobs ended in the range. */
export interface JobFailuresRow {
  readonly name: string;
  /** Jobs of this name that ended. */
  readonly runs: number;
  readonly failed: number;
  /** The counts and reasons describe a bounded sample of recent job reports. */
  readonly sampled?: true;
  readonly failure: FailureFacts;
}

/** How many jobs there are. A job counts once at its latest state within the read's bounds. */
export interface JobTotals {
  /** The backlog as it is now, including jobs from before the query's range. */
  readonly queued: number;
  readonly running: number;
  /** Those of the two above that are stuck. `null` when the store has no way to tell. */
  readonly stuck: number | null;
  readonly oldestQueuedAt: number | null;
  /** Ended inside the query's range. */
  readonly succeeded: number;
  readonly failed: number;
  readonly canceled: number;
  readonly interrupted: number;
  /** True when the backlog is larger than the store looks at. `queued`, `running` and `stuck` are then
   * at least these, and `oldestQueuedAt` covers only the newest reports. */
  readonly truncated: boolean;
  /** The terminal counts cover only the newest job reports when this is true. */
  readonly endedSampled?: true;
  /** Which names `failed` is made of, most failures first. Absent when none failed. */
  readonly failures?: readonly JobFailuresRow[];
  /** True when the store cut the failure list short. */
  readonly failuresTruncated?: boolean;
  /** As in `ObservabilityRows`. */
  readonly recording?: boolean;
}

/** The readings of one process role inside one stretch of time. Each reading is of one process, so
 * where a role has several these are not the role's total. */
export interface ResourceSeriesRow {
  readonly bucketStart: number;
  /** The width used, which can be more than was asked for. */
  readonly bucketMs: number;
  readonly role: ObservabilityProcessRole;
  readonly samples: number;
  readonly rssAverage: number | null;
  /** Kept beside the average so a short peak still shows on a long chart. */
  readonly rssMax: number | null;
  /** The lowest reading. Memory rises and falls all the time; a lowest that keeps rising is growth.
   * Absent on older readers, as is `heapUsedMin`. */
  readonly rssMin?: number | null;
  readonly heapUsedAverage: number | null;
  readonly heapUsedMax: number | null;
  readonly heapUsedMin?: number | null;
  /** Readings that included processor use. Absent on older readers. */
  readonly cpuSamples?: number;
  readonly cpuCoresAverage: number | null;
  readonly cpuCoresMax: number | null;
}

/** One measure of one process's memory, in bytes. `null` where it was not measured. */
export interface MemoryFigure {
  /** The lowest reading in the first third of the process's time. */
  readonly earlyLow: number | null;
  /** The lowest reading in the last third. */
  readonly lateLow: number | null;
  readonly high: number | null;
  /** `lateLow` less `earlyLow`: what the process holds on to now that it did not before. A process
   * also grows while it starts, so a short time says little. */
  readonly growth: number | null;
}

/** How the memory of one process moved. Readings of two processes are never put together. */
export interface ProcessMemoryRow {
  readonly role: ObservabilityProcessRole;
  /** `null` when the readings do not say; then one row can cover several processes of the role. */
  readonly pid: number | null;
  /** The launch that saved the readings, which tells two uses of one pid apart. `null` when unknown. */
  readonly launchId: string | null;
  /** The first and last reading inside the query's range. */
  readonly firstAt: number;
  readonly lastAt: number;
  readonly samples: number;
  readonly rss: MemoryFigure;
  readonly heapUsed: MemoryFigure;
  /** Memory outside the JavaScript heap that its objects hold. It includes `arrayBuffers`. */
  readonly external: MemoryFigure;
  readonly arrayBuffers: MemoryFigure;
  /** What SQLite says it holds. Only a store that samples it has this. */
  readonly sqlite: MemoryFigure;
}

/** One warning about work that does not stop: what was saved about it, from `shown` to its end. */
export interface RunawayWarningRow {
  readonly role: ObservabilityProcessRole;
  readonly cause: RunawayCause;
  readonly callKind: RunawayCallKind | null;
  readonly name: string | null;
  /** When the last thing was saved about it. */
  readonly at: number;
  /** `ongoing` means no end is saved; an app that stopped while a warning held saves none. */
  readonly state: 'ongoing' | 'ended';
  readonly interrupted: boolean;
  /** When it began, and what was seen last. `null` when only its end was saved. */
  readonly since: number | null;
  readonly value: number | null;
  readonly limit: number | null;
  readonly memoryValue: 'in_use' | 'added' | 'heap_added' | null;
}

/** Rows that are the recorded signal itself. */
export type ResourceSampleRow = ResourceSampleSignal;
export type FreezeRow = FreezeSignal;
export interface PagePaintRow extends PagePaintSignal {
  /** Most recent machine-load sample at or before this view in the same launch. */
  readonly machineLoad1?: number | undefined;
}

/** One measure over a page's views. `samples` counts the views that reported it, which not every
 * browser does, and is what a percentile is worth. */
export interface PagePaintFigure {
  readonly samples: number;
  readonly p50: number | null;
  readonly p95: number | null;
}

/** How fast one page was over every view of it in the range. */
export interface PagePaintTotalsRow {
  readonly page: string;
  readonly views: number;
  readonly firstContentMs: PagePaintFigure;
  readonly largestContentMs: PagePaintFigure;
  readonly firstByteMs: PagePaintFigure;
  readonly interactionDelayMs: PagePaintFigure;
  readonly layoutShift: PagePaintFigure;
  readonly lastSeenAt: number;
}
/** One crash, however many copies of it were saved. The error's own facts are `null` or empty for a
 * crash whose handler never ran, such as a killed process. */
export interface ProcessCrashRow extends ProcessCrashSignal {
  /** From the associated launch, when the trace could identify its computer model. */
  readonly computerModel?: string | null;
  readonly os?: string | null;
  readonly osVersion?: string | null;
  readonly arch?: string | null;
  readonly cpuModel?: string | null;
  readonly memoryBytes?: number | null;
  readonly nodeVersion?: string | null;
  readonly electronVersion?: string | null;
  readonly errorType: string | null;
  readonly errorCode: string | null;
  /** Innermost first, a bounded number of them. */
  readonly locations: readonly ErrorLocation[];
  /** Redacted. `null` when the host does not save message text. */
  readonly message: string | null;
}
/** `launchId` ties the steps of one start-up together. */
export interface AppStartupStepRow extends AppStartupStepSignal { readonly launchId: string | null }
