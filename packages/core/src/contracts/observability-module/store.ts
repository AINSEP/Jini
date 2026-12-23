/** @file The port a store implements and the port everything else reads through.
 * Draft, see `./index.ts`. Both extend what the local trace store already returns, so today's
 * stores and readers fit as they are: every new member is optional. */
import type { AiTraceSink } from '../ai-trace/index.js';
import type {
  LocalTraceOpenOptions, ObservabilityPort, TraceClearRequest, TraceClearResult, TraceTimingsReader,
} from '../observability.js';
import type { AiPriceList } from './cost.js';
import type { FatalCrashReporter } from './fatal.js';
import type {
  AiRunRow, AiTotalsRow, AppStartupStepRow, ErrorGroupRow, ErrorOrigin, FreezeRow, JobRunRow, PagePaintRow,
  ProcessCrashRow, ResourceSampleRow,
} from './rows.js';
import type { JobRunState, ObservabilityProcessRole, ObservabilitySignalSink } from './signals.js';

/** The same range rule as `TraceTimingFilter`: without `since`, the 24 hours before `until`;
 * `since: 0` reads everything. */
export interface ObservabilityQuery {
  readonly since?: number;
  readonly until?: number;
  readonly appVersion?: string;
  /** Bounded by the reader. */
  readonly limit?: number;
}

export interface AiRunsQuery extends ObservabilityQuery {
  readonly agentId?: string;
  readonly model?: string;
}
export interface ErrorGroupsQuery extends ObservabilityQuery {
  readonly origins?: readonly ErrorOrigin[];
}
export interface ProcessQuery extends ObservabilityQuery {
  readonly roles?: readonly ObservabilityProcessRole[];
}
export interface JobsQuery extends ObservabilityQuery {
  readonly states?: readonly JobRunState[];
  /** How long a job may wait, or run, before its row says `stuck`. Without it none does. */
  readonly stuckAfterMs?: number;
}

/** The same two flags as `TraceTimingsReport`. */
export interface ObservabilityRows<Row> {
  readonly rows: readonly Row[];
  /** True when the limit cut rows off. */
  readonly truncated: boolean;
  /** `false` when recording is off: the empty rows mean nothing was measured. */
  readonly recording?: boolean;
}

/** Reads one kind of row. */
export type ObservabilityRead<Query, Row> = (query?: Query) => Promise<ObservabilityRows<Row>>;

/** Today's timings reader plus one optional read per new kind. An absent read means this store does
 * not keep that kind, which a page shows as "not recorded" rather than as zero. */
export interface ObservabilityReader extends TraceTimingsReader {
  readonly readAiRuns?: ObservabilityRead<AiRunsQuery, AiRunRow>;
  readonly readAiTotals?: ObservabilityRead<AiRunsQuery, AiTotalsRow>;
  readonly readErrorGroups?: ObservabilityRead<ErrorGroupsQuery, ErrorGroupRow>;
  readonly readCrashes?: ObservabilityRead<ProcessQuery, ProcessCrashRow>;
  readonly readResourceSamples?: ObservabilityRead<ProcessQuery, ResourceSampleRow>;
  readonly readFreezes?: ObservabilityRead<ProcessQuery, FreezeRow>;
  readonly readJobs?: ObservabilityRead<JobsQuery, JobRunRow>;
  readonly readStartupSteps?: ObservabilityRead<ObservabilityQuery, AppStartupStepRow>;
  readonly readPagePaints?: ObservabilityRead<ObservabilityQuery, PagePaintRow>;
}

/** An open store. A `LocalTraceOpener` result is one already. */
export interface ObservabilityStore {
  readonly observability: ObservabilityPort;
  readonly aiTraceSink: AiTraceSink;
  /** Absent on a store that keeps none of the new signals. */
  readonly signals?: ObservabilitySignalSink;
  /** Absent on a store that cannot save a crash before returning. Today's stores cannot. */
  readonly fatal?: FatalCrashReporter;
  /** Absent on a store that can only write. Named as the local trace store names it. */
  readonly timings?: ObservabilityReader;
  /** `{}` clears everything. */
  readonly clear?: (request: TraceClearRequest) => Promise<TraceClearResult>;
  /** What the store really does with error text. Absent on a store written before the option, which
   * ignores a requested `errorText`; a host that asked for `'type'` must check this. */
  readonly errorText?: StoredErrorText;
  close(): Promise<void>;
}

/** How much of an error is saved. `'type'` keeps its type, code and location and no message text;
 * `'redacted'` also keeps the message with secrets removed. */
export type StoredErrorText = 'type' | 'redacted';

/** Two of these are choices the host makes out loud, so neither has a default written here. */
export interface ObservabilityStoreOptions extends LocalTraceOpenOptions {
  /** Absent keeps what the store does today. When given it wins over `capture`, so `'type'` keeps no
   * message text even in a `'full'` capture. */
  readonly errorText?: StoredErrorText | undefined;
  /** With a list, a run without a reported cost reads back as an estimate from it. Without one it
   * reads back as `null`. Applied when reading, so what is stored is only what was reported. */
  readonly prices?: AiPriceList | undefined;
}

/** Opens a store, or returns `undefined` when it cannot, so a missing driver never stops the app. */
export type ObservabilityStoreOpener = (
  required: { readonly appName: string; readonly dataDir: string },
  options?: ObservabilityStoreOptions,
) => ObservabilityStore | undefined;
