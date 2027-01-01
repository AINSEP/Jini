/** @file The port a store implements and the port everything else reads through.
 * Draft, see `./index.ts`. Both extend what the local trace store already returns, so today's
 * stores and readers fit as they are: every new member is optional. */
import type { AiRunOutcome, AiTraceSink } from '../ai-trace/types.js';
import type {
  LocalTraceOpenOptions, ObservabilityPort, ProductAnalyticsPort, TraceClearRequest, TraceClearResult, TraceSpans, TraceTimingsReader,
} from './ports.js';
import type { ObservabilityBaselineWriter, RecordedVersion, VersionComparison, VersionComparisonQuery } from './version-comparison.js';
import type { TestRunEvidence, TestRunQuery } from './test-run-evidence.js';
import type { FatalCrashReporter } from './fatal.js';
import type {
  AiRunRow, AiTotalsRow, AppStartupStepRow, ErrorGroupRow, ErrorOccurrenceRow, ErrorOrigin, FreezeRow, JobRunRow, JobTotals,
  PagePaintRow, PagePaintTotalsRow, ProcessCrashRow, ProcessMemoryRow, ProductUsageRow, ResourceSampleRow, ResourceSeriesRow,
  RunawayWarningRow,
} from './rows.js';
import type { JobRunState, ObservabilityProcessRole, ObservabilitySignalSink } from './signals.js';

/** The same range rule as `TraceTimingFilter`: without `since`, the 24 hours before `until`;
 * `since: 0` reads everything. */
export interface ObservabilityQuery {
  readonly since?: number;
  readonly until?: number;
  readonly appVersion?: string;
  readonly arch?: string;
  readonly computerFamily?: string;
  /** Bounded by the reader. */
  readonly limit?: number;
}

export interface AiRunsQuery extends ObservabilityQuery {
  /** For totals, return only groups whose latest settled run failed. */
  readonly activeFailures?: boolean;
  readonly agentId?: string;
  readonly model?: string;
  /** Only runs that ended this way. A run with no result recorded matches none. */
  readonly outcome?: AiRunOutcome;
}
export interface ErrorGroupsQuery extends ObservabilityQuery {
  readonly origins?: readonly ErrorOrigin[];
  /** Leaves these origins out. An error with no origin stays. */
  readonly excludeOrigins?: readonly ErrorOrigin[];
}
export interface ErrorOccurrencesQuery extends ObservabilityQuery {
  /** `ErrorGroupRow.groupId` of the group to list. */
  readonly groupId: string;
}
export interface ProcessQuery extends ObservabilityQuery {
  readonly roles?: readonly ObservabilityProcessRole[];
}
export interface StartupStepsQuery extends ProcessQuery {
  /** One launch's steps. The time range still applies, so an old launch needs `since`. */
  readonly launchId?: string;
}
export interface JobsQuery extends ObservabilityQuery {
  readonly states?: readonly JobRunState[];
  /** How long a job may wait, or run, before its row says `stuck`. A job name with its own limit in
   * the store's `jobStuckLimits` keeps that one; without either, the store's default applies. */
  readonly stuckAfterMs?: number;
}
/** A total has no row limit, and always covers every state. */
export type JobTotalsQuery = Omit<JobsQuery, 'limit' | 'states'> & {
  /** Limit the failure list to names whose latest settled job failed. */
  readonly activeFailures?: boolean;
};
export interface ResourceSeriesQuery extends ProcessQuery {
  /** The width of one point. A reader that would pass its row limit uses wider ones; it never drops
   * part of the range. */
  readonly bucketMs: number;
}

export interface ErrorLookupQuery {
  /** The incident id an app showed or returned, such as `ERR-1A2B-3C4D-5E6F-7A8B`. */
  readonly errorId: string;
}
/** `expired`: the age or size limit removed it. `unknown`: the store holds nothing under the id and
 * cannot tell whether it was ever saved. */
export type ErrorLookupOutcome = 'found' | 'expired' | 'unknown';
export interface ErrorLookup {
  /** `null` when the store holds nothing under the id. */
  readonly row: ErrorOccurrenceRow | null;
  /** Absent from a store that does not say. */
  readonly outcome?: ErrorLookupOutcome;
  /** The steps of the found error's trace. */
  readonly steps?: TraceSpans;
  /** `false` when recording is off: the empty answer means nothing was measured. */
  readonly recording?: boolean;
}

/** The same two flags as `TraceTimingsReport`. */
export interface ObservabilityRows<Row> {
  readonly rows: readonly Row[];
  /** True when the limit cut rows off. */
  readonly truncated: boolean;
  /** `false` when recording is off: the empty rows mean nothing was measured. */
  readonly recording?: boolean;
  /** This range contains page timing samples from launches that recorded no page views. */
  readonly pageTimingHistoryOnly?: true;
}

/** Reads one kind of row. */
export type ObservabilityRead<Query, Row> = (query?: Query) => Promise<ObservabilityRows<Row>>;

/** Today's timings reader plus one optional read per new kind. An absent read means this store does
 * not keep that kind, which a page shows as "not recorded" rather than as zero.
 * A read that refuses the caller's query throws an error with the code `observability_invalid_query`,
 * which the routes answer as a bad request. */
export interface ObservabilityReader extends TraceTimingsReader {
  readonly readTestRun?: (query: TestRunQuery) => Promise<TestRunEvidence>;
  /** Distinct launch versions, most recent first. Defaults to all retained launches. */
  readonly readVersions?: ObservabilityRead<Pick<ObservabilityQuery, 'since' | 'until' | 'limit'>, RecordedVersion>;
  readonly readVersionComparison?: (query: VersionComparisonQuery) => Promise<VersionComparison>;
  readonly readAiRuns?: ObservabilityRead<AiRunsQuery, AiRunRow>;
  readonly readAiTotals?: ObservabilityRead<AiRunsQuery, AiTotalsRow>;
  readonly readErrorGroups?: ObservabilityRead<ErrorGroupsQuery, ErrorGroupRow>;
  readonly readErrorOccurrences?: ObservabilityRead<ErrorOccurrencesQuery, ErrorOccurrenceRow>;
  /** One saved error by its own id, including a self-test's, which the lists leave out. */
  readonly readError?: (query: ErrorLookupQuery) => Promise<ErrorLookup>;
  readonly readCrashes?: ObservabilityRead<ProcessQuery, ProcessCrashRow>;
  /** Single readings, for a short range. A row limit cuts a long one, so a chart uses the next read. */
  readonly readResourceSamples?: ObservabilityRead<ProcessQuery, ResourceSampleRow>;
  readonly readResourceSeries?: (query: ResourceSeriesQuery) => Promise<ObservabilityRows<ResourceSeriesRow>>;
  /** Memory growth, one row per process, the newest reading first. Never work it out from the series,
   * which puts processes of one role together. */
  readonly readProcessMemory?: ObservabilityRead<ProcessQuery, ProcessMemoryRow>;
  readonly readFreezes?: ObservabilityRead<ProcessQuery, FreezeRow>;
  /** Warnings about work that does not stop, newest first. An `ongoing` one is returned for every range
   * that does not end before it began, however long ago anything was saved about it. */
  readonly readWarnings?: ObservabilityRead<ObservabilityQuery, RunawayWarningRow>;
  readonly readJobs?: ObservabilityRead<JobsQuery, JobRunRow>;
  /** The backlog. Never count `readJobs` rows for it. */
  readonly readJobTotals?: (query?: JobTotalsQuery) => Promise<JobTotals>;
  readonly readProductUsage?: ObservabilityRead<ObservabilityQuery, ProductUsageRow>;
  readonly readStartupSteps?: ObservabilityRead<StartupStepsQuery, AppStartupStepRow>;
  readonly readPagePaints?: ObservabilityRead<ObservabilityQuery, PagePaintRow>;
  /** Page speed per page. Never work it out from `readPagePaints` rows, which a row limit cuts. */
  readonly readPagePaintTotals?: ObservabilityRead<ObservabilityQuery, PagePaintTotalsRow>;
}

/** An open store. A `LocalTraceOpener` result is one already. */
export interface ObservabilityStore {
  readonly observability: ObservabilityPort;
  readonly aiTraceSink: AiTraceSink;
  /** Optional local storage of anonymous product events. */
  readonly productAnalytics?: ProductAnalyticsPort;
  /** Absent on a store that keeps none of the new signals. */
  readonly signals?: ObservabilitySignalSink;
  /** Absent on a store that cannot save a crash before returning. Today's stores cannot. */
  readonly fatal?: FatalCrashReporter;
  /** True on a store that samples memory by itself. The server part then takes no samples of its own,
   * which would be counted twice. */
  readonly samplesResources?: boolean;
  /** Absent on a store that can only write. Named as the local trace store names it. */
  readonly timings?: ObservabilityReader & Partial<ObservabilityBaselineWriter>;
  /** `{}` clears everything. */
  readonly clear?: (request: TraceClearRequest) => Promise<TraceClearResult>;
  /** What the store really does with error text. Absent on a store written before the option, which
   * ignores a requested `errorText`; a host that asked for `'type'` must check this. */
  readonly errorText?: StoredErrorText;
  /** How many records this process made and then lost before saving them. Absent on a store that
   * does not count them. */
  readonly recordingStats?: () => Pick<ObservabilityLosses, 'lastSavedAt' | 'dropped' | 'refused' | 'cutShort' | 'failedToSave'>;
  readonly droppedWrites?: () => number;
  /** The same count as written in the store, from every run since it was last cleared, so it is
   * still there after a restart. */
  readonly storedLosses?: () => Promise<number>;
  /** Opens the store now rather than on first use. Rejects when it cannot. */
  readonly open?: () => Promise<void>;
  /** Whether the store has really opened. Absent on a store that is open once it is returned. */
  readonly opened?: () => boolean;
  close(): Promise<void>;
}

/** What was recorded and then not saved since the app started. Records lost on the way to an outside
 * service are on `ObservabilityExportStatus.dropped`. */
export interface ObservabilityLosses {
  readonly notSaved: number;
  readonly lastSavedAt?: number | null;
  readonly dropped?: number;
  readonly refused?: number;
  readonly cutShort?: number;
  readonly failedToSave?: number;
  readonly browserDropped?: number;
  readonly recorders?: Readonly<Record<string, string>>;
  /** What the count cannot include. */
  readonly note?: string | undefined;
  /** The count written in the store, from every run since it was last cleared. It is not part of
   * `notSaved` and can overlap it. Absent when the store does not keep or cannot read one. */
  readonly inStore?: number | undefined;
  /** True when the store keeps that count and it could not be read. */
  readonly inStoreUnread?: boolean | undefined;
}

/** How much of an error is saved. `'type'` keeps its type, code and location and no message text;
 * `'redacted'` also keeps the message with secrets removed. */
export type StoredErrorText = 'type' | 'redacted';

/** How long a job may wait, or run, before it is called stuck. */
export interface JobStuckLimits {
  /** For every job name with no limit of its own. */
  readonly afterMs?: number | undefined;
  /** By job name, for job types that are slower or faster than the rest. */
  readonly byName?: Readonly<Record<string, number>> | undefined;
}

export interface ObservabilityStoreOptions extends LocalTraceOpenOptions {
  /** The module's server part always passes this: `'metadata'`, unless the host asks for `'full'`,
   * which also keeps prompts and results. Openers called directly keep their own default. */
  readonly capture?: 'full' | 'metadata';
  /** The app's version, stored with the launch so that every launch, error and crash has one. */
  readonly appVersion?: string | undefined;
  /** What this process is, kept on its launch record. A later start under the same role reports a
   * launch that ended unexpectedly. The module's server part passes its `role`. */
  readonly processRole?: ObservabilityProcessRole | undefined;
  /** The user's home folder, hidden in saved error messages and stacks. */
  readonly homeDir?: string | undefined;
  /** The app's own folder. A saved crash keeps code locations relative to it. */
  readonly appRoot?: string | undefined;
  /** Secrets the app holds, such as its own tokens, masked in every saved text. */
  readonly exactSecrets?: readonly string[] | undefined;
  /** Origins whose code is minified with no source map to read it by. Their errors are grouped by
   * operation; see `ErrorGroupRow.groupId`. Code with a map is resolved to its own names first. */
  readonly minifiedOrigins?: readonly ErrorOrigin[] | undefined;
  /** Absent applies the store's one default limit to every job. */
  readonly jobStuckLimits?: JobStuckLimits | undefined;
  /** Absent is `'redacted'`: the server part asks for it, and the local trace store applies it on its
   * own. `capture` has no say here, so `'type'` keeps no message text even in a `'full'` capture. */
  readonly errorText?: StoredErrorText | undefined;
  /** Called once when a new crash from a waiting file or another process has been saved. Never
   * from a crash handler. */
  readonly onCrashImported?: ((crash: ImportedCrash) => void) | undefined;
}

/** A crash of an earlier launch. */
export interface ImportedCrash {
  /** When it happened, in epoch milliseconds. */
  readonly at: number;
  readonly role: ObservabilityProcessRole;
  readonly appVersion: string | null;
  readonly errorType: string | null;
  readonly errorCode: string | null;
  readonly traceId: string | null;
  /** As saved: masked. `null` when the app saves no error text. */
  readonly message: string | null;
  /** Code locations under each error's type, never the message. `null` with `message`. */
  readonly stack: string | null;
  /** The group the saved crash is listed under. Absent from a store written before it. */
  readonly groupId?: string | undefined;
}

/** Opens a store, or returns `undefined` when it cannot, so a missing driver never stops the app. */
export type ObservabilityStoreOpener = (
  required: { readonly appName: string; readonly dataDir: string },
  options?: ObservabilityStoreOptions,
) => ObservabilityStore | undefined;
