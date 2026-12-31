export { captureTraceContext, runTracedMessage } from './trace-message.js';
import type { AiTraceSink } from './ai-trace/types.js';

/** Vendor-neutral inbound request lifecycle. Route patterns, rather than raw paths, label metrics. */
/**
 * Consumers speak in request lifecycle terms rather than Span/Tracer SDK types. That permits
 * replacing the instrumentation system itself, not merely its exporter backend. Add signals
 * only against real instrumentation call sites; guessed DB/outbound/agent shapes would couple
 * consumers to contracts whose lifecycle has not yet been established.
 * The DB/outbound/agent signals below were each shaped after their first real call site: the
 * storage kernel's run/transaction body, the guarded HTTP client's send, and a host's agent-run
 * watcher. Inputs carry ids and fixed labels only; adapters own redaction of anything raw.
 */
export interface RequestTrackingInput { method: string; path: string; }
export interface RequestTrackingOptions {
 requestId?: string;
 /** The caller's W3C parent, when the request carried one. */
 traceparent?: string;
 /** A fixed test label forwarded only by a host that enables test-run correlation. */
 testRunName?: string;
}
export const TEST_RUN_NAME_HEADER = 'x-observability-test-name';

export function validTestRunName(value: unknown): value is string {
 return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/i.test(value);
}

export function validTestRunId(value: unknown): value is string {
 return typeof value === 'string' && /^(?!0{32}$)[a-f0-9]{32}$/.test(value);
}

/** Both fields are required so an ordinary distributed trace never becomes a test run. */
export function readTestRunHeaders(traceparent: unknown, name: unknown): { traceparent: string; name: string; trace: TraceIds } | undefined {
 if (typeof traceparent !== 'string' || !validTestRunName(name)) return undefined;
 const trace = traceIdsFromTraceparent({ traceparent });
 return trace === undefined ? undefined : { traceparent, name, trace };
}

/** The mount-aware pattern is available only after routing; raw paths are known at request start.
 * Use a fixed 'unmatched' label for misses: attacker-controlled paths would make grouping unbounded. */
export interface RequestTrackingOutcome {
 statusCode: number; routePattern: string; attributes?: RequestSpanAttributes;
 /** Set for a post to the telemetry package's own ingress. See {@link leavesNoRecord}. */
 quietWhenFast?: boolean | undefined;
}
/** The telemetry package's own ingress sets this response header, and request tracking reads it, so
 * the route is recognised wherever a host mounts it. */
export const QUIET_REQUEST_HEADER = 'x-jini-quiet-request';
/** Work that took longer than this many milliseconds is slow. */
export const SLOW_WORK_MS = 50;
/** True for a request that asked to be quiet, succeeded and was not slow. It leaves no record, so a
 * page's own telemetry posts do not push useful rows out of a capped store. */
export function leavesNoRecord({ outcome, durationMs }: { outcome: RequestTrackingOutcome; durationMs: number }): boolean {
 return outcome.quietWhenFast === true && outcome.statusCode < 400 && durationMs <= SLOW_WORK_MS;
}
/** Two standard numbers on a request span: the database work that request did. A host that measures
 * them sets them when the request ends; its values replace any a port counted itself. */
export interface RequestSpanAttributes { readonly 'db.query_count'?: number; readonly 'db.query_time_ms'?: number; }
export const REQUEST_DB_CALLS_ATTRIBUTE = 'db.query_count';
export const REQUEST_DB_TIME_ATTRIBUTE = 'db.query_time_ms';
/** A span's database work, or nothing when it was not measured. Zero of both is left out too: a port
 * that counts queries writes zero for an app that never reports any. */
export function requestDatabaseWork(attributes: Readonly<Record<string, unknown>> | undefined): {
 dbCalls?: number; dbTimeMs?: number;
} {
 const read = (name: string) => {
  const value = attributes?.[name];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
 };
 const calls = read(REQUEST_DB_CALLS_ATTRIBUTE);
 const time = read(REQUEST_DB_TIME_ATTRIBUTE);
 if (!calls && !time) return {};
 return { ...(calls === undefined ? {} : { dbCalls: calls }), ...(time === undefined ? {} : { dbTimeMs: time }) };
}
/** Runs work inside a tracker's scope, so signals that work starts are attributed to it. */
export interface TrackerScope { run<T>(fn: () => T): T; }
export interface RequestTracker {
 readonly requestId?: string;
 // The response lifecycle owns completion; callers should end once when the response finishes.
 end(outcome: RequestTrackingOutcome): void;
 /** Optional so adapters written before scoping still satisfy the port; callers fall back to fn(). */
 run?<T>(fn: () => T): T;
}
/** `system` is the engine family (`sqlite`, `postgresql`); statement text never crosses the port. */
export interface DbQueryTrackingInput { system: string; }
/** Like a route pattern, the operation and table are known only once the query has been built. */
export interface DbQueryTrackingOutcome {
 operation: string;
 table?: string;
 error?: unknown;
 /** Opaque fingerprint of a statement shape, for local aggregation only. */
 shape?: string;
}
export interface DbQueryTracker extends TrackerScope { end(outcome: DbQueryTrackingOutcome): void; }
/** The raw URL is handed over whole; adapters keep scheme/host/port and drop path, query and userinfo. */
export interface OutboundCallTrackingInput { method: string; url: string; }
/** `statusCode` when a response arrived, `error` when the call failed before one did. */
export interface OutboundCallTrackingOutcome { statusCode?: number; error?: unknown; }
export interface OutboundCallTracker extends TrackerScope { end(outcome: OutboundCallTrackingOutcome): void; }
export interface AgentRunTrackingInput { runId: string; }
export interface AgentRunTrackingOptions {
  /** Local correlation only. SQLite stores an alias and browser events and exports omit it. */
  conversationId?: string;
  agentName?: string;
  traceparent?: string;
}
/** `interrupted`: the run vanished (its process restarted). `abandoned`: the watcher gave up unproven. */
export type AgentRunStatus = 'succeeded' | 'failed' | 'canceled' | 'interrupted' | 'abandoned';
export interface AgentRunTrackingOutcome { status: AgentRunStatus; error?: unknown; usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number }; }
export interface AgentRunTracker extends TrackerScope { end(outcome: AgentRunTrackingOutcome): void; }
/** Fixed labels and ids only (a tool id, a run id): never user text, paths, or values a caller sent. */
export { admitTelemetryAttributes, createTelemetryAttributeDiagnostic, isTelemetryAlias, telemetryAliasScope } from './telemetry-attributes.js';

export type OperationAttributes = Readonly<Record<string, string | number>>;
/**
 * A feature-level unit of work (one tool call, one publish, one backup) that no transport signal
 * names: the HTTP request, DB queries and outbound calls it makes nest under it. `name` is a fixed
 * dotted label (`tool.call`), never per-call text, so grouping stays bounded.
 */
export interface OperationTrackingInput { name: string; attributes?: OperationAttributes; traceparent?: string; }
/** `outcome` is the feature's own fixed label (`completed`, `denied`, `timed-out`); `failed` says
 * whether that outcome is a failure, which only the feature can judge (a denial is not one). */
export interface OperationTrackingOutcome { outcome: string; failed: boolean; attributes?: OperationAttributes; }
export interface OperationTracker extends TrackerScope { end(outcome: OperationTrackingOutcome): void; traceIds?(): TraceIds | undefined; }
/** Correlation assigned by an active tracing implementation; readers never generate IDs. */
export interface TraceIds { readonly traceId: string; readonly spanId: string; }
const TRACEPARENT = /^00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-[0-9a-f]{2}$/;
/** The ids of a version-00 W3C `traceparent`, which is untrusted input. Undefined for anything else,
 * including the all-zero ids the standard forbids. */
export function traceIdsFromTraceparent({ traceparent }: { traceparent: string | undefined }): TraceIds | undefined {
 const match = TRACEPARENT.exec(traceparent ?? '');
 return match ? { traceId: match[1]!, spanId: match[2]! } : undefined;
}
/** Work that already happened, measured where it ran (a browser page, a child process). Calling a
 * tracker's start and end back to back would time the delivery instead, so the times are handed over.
 * `kind` and `name` are fixed labels, bounded like every other signal: a route pattern, never a raw path. */
export interface FinishedOperation {
 kind: string;
 name: string;
 /** Epoch milliseconds. */
 startedAt: number;
 durationMs: number;
 outcome: string;
 failed: boolean;
 attributes?: OperationAttributes;
 traceparent?: string;
 /** The trace to save it under when there is no `traceparent`, for work whose trace id is the app's
  * own (a run's id). Optional to honor: a port that only understands `traceparent` ignores it. */
 traceId?: string;
 /** IDs already propagated by this completed span. A receiver must preserve any existing row. */
 spanContext?: TraceIds;
}
/** Which part of the app an error came from. */
export type ErrorOrigin = 'server' | 'page' | 'window' | 'ai' | 'job' | 'outside' | (string & {});
/**
 * An error worth an incident report (an error tracker's issue; a trace's exception event), as
 * opposed to an expected failure a tracker's outcome already records. `error` is handed over raw:
 * adapters own redaction (see `describeReportedError`), exactly as they do for request targets.
 */
export interface ErrorReport { error: unknown; context: {
 operation: string; attributes?: OperationAttributes; level?: 'warning' | 'error'; trace?: TraceIds; incidentId?: string; label?: string;
 /** Absent is stored as not known. A server that accepts a browser's reports sets this itself. */
 origin?: ErrorOrigin;
 /** The producer has an incident ID but only a placeholder for its underlying cause. */
 synthetic?: boolean;
 /** `incidentId` came from outside, such as a page: the report is saved only when nothing is saved under it,
  * and the saved row gives way to a later report without this flag. */
 keepExisting?: boolean;
 /** A self-test's own made-up error. A store saves it marked, leaves it out of lists, counts and export,
  * and still returns it to a lookup by its id. */
 selfTest?: boolean;
 /** Private, in-process redaction input: exact values (a token the request carried) the adapter
  * blanks from the error before export. An adapter consumes it before projecting provider-bound
  * context and never serializes, logs or forwards the array itself. */
 exactSecrets?: readonly string[];
}; }
/** Native crash upload configuration. Provider-specific field names stay opaque to hosts. */
export interface CrashUpload { submitURL: string; globalExtra: Readonly<Record<string, string>>; }
/** Vendor-neutral numeric measurement; names and units are fixed labels, never user text. */
export interface MetricInput { name: string; value: number; }
export interface MetricOptions {
 kind?: 'counter' | 'gauge' | 'histogram';
 unit?: string;
 attributes?: OperationAttributes;
}
/** One local preference shared by the host's settings screen and authorized assistant tools. */
export interface FailureRecordingSettings {
 read(): { enabled: boolean };
 set(required: { enabled: boolean }): { enabled: boolean };
}

export interface ObservabilityPort {
 /** Current structural tracing scope, absent outside a trace. Never generates an ID. */
 activeTraceIds?(required?: Record<string, never>, optional?: Record<string, never>): TraceIds | undefined;
 activeTraceparent?(): string | undefined;
 /** Explicit capability: a callable noop metric does not imply local metric admission. */
 readonly supportsMetric?: boolean;
 /** Records one measurement; adapters without a metrics backend use a no-op. */
 metric(input: MetricInput, options?: MetricOptions): void | Promise<void>;
 trackRequest(input: RequestTrackingInput, options?: RequestTrackingOptions): RequestTracker;
 trackDbQuery(input: DbQueryTrackingInput): DbQueryTracker;
 trackOutboundCall(input: OutboundCallTrackingInput): OutboundCallTracker;
 trackAgentRun(input: AgentRunTrackingInput, options?: AgentRunTrackingOptions): AgentRunTracker;
 trackOperation(input: OperationTrackingInput): OperationTracker;
 /** Stores already finished work with its own times. Optional, so ports written before it still
  * satisfy the contract: call {@link recordFinishedOperation}, which falls back for them. */
 recordFinished?(operation: FinishedOperation): void;
 /** Called inside a tracker's run() it is attributed to that tracker's work. False refuses local admission; void accepts it. */
 reportError(report: ErrorReport): boolean | void | Promise<boolean | void>;
 /** Configuration only; the host owns crash collection, consent and upload lifecycle. */
 crashUpload?(required: { release: string; environment: string }, optional?: Record<string, never>): CrashUpload;
}
/** What a vendor provider subpath returns: the port plus the host-owned lifecycle hook. The host
 * registers `dispose` with its teardown (a closed site, a stopped process) so SDK clients, timers
 * and exit listeners are released (review 2026-10-25 #6). `dispose` never throws. */
export interface ObservabilityAdapter { port: ObservabilityPort; dispose(): Promise<void>; }

/* ---------- product analytics port ---------- */
export type ProductEventProperties = Readonly<Record<string, string | number | boolean>>;

/** One thing a user did. `name` is a fixed snake_case label (`assistant_tool_call`), never user text. */
export interface ProductEvent { name: string; userId: string; properties?: ProductEventProperties; }
/** Who the user is, in pseudonymous traits only (a plan, a role, a locale — never a name or e-mail). */
export interface ProductIdentity { userId: string; traits?: ProductEventProperties; }

/** A model generation's neutral metadata. Text is separate so metadata-only providers cannot leak it. */
export interface ProductAiGeneration { userId: string; properties: ProductEventProperties; input?: string; output?: string; }

/** The port features call. Never throws, never blocks: delivery is the adapter's background job. */
export interface ProductAnalyticsPort {
  /** Optional trusted browser contribution; it contains only publishable browser configuration. */
  browserAnalytics?(required: { surface: 'site' | 'admin' }, optional?: Record<string, never>): BrowserAnalyticsContribution;
  /** Resolves after local consent/admission only; remote delivery remains in the background. */
  capture(event: ProductEvent): void | Promise<void>;
  identify(identity: ProductIdentity): void;
  /** Optional capability; providers without LLM analytics keep their existing contract. */
  captureAiGeneration?(required: ProductAiGeneration, optional?: Record<string, never>): void;
  /** Explicit provider opt-in only. The default records counts and metadata, never transcript text. */
  readonly includeAiContent?: boolean;
}

/** What a vendor provider subpath returns: the port plus the host-owned teardown (flush + close). */
export interface ProductAnalyticsAdapter { port: ProductAnalyticsPort; dispose(): Promise<void>; }

/** Browser contribution of a product-analytics provider; the port's `browserAnalytics` returns it, so it lives with the port. */
export interface BrowserAnalyticsContribution {
  /** Trusted plugin code: a function expression returning a `(mode) => void` controller. */
  readonly source: string;
  /** Exact origins required by this contribution, including anonymous delivery. */
  readonly origins: readonly string[];
  readonly supportsStatic: boolean;
  /** Server-only same-origin asset/collection adapter. Never serialized into page source.
   * The host admits collection with its existing consent owner before invoking this port. */
  readonly http?: {
    readonly path: string;
    handle(required: { method: string; path: string; body: Uint8Array; contentType: string }, optional?: Record<string, never>): Promise<{ status: number; body: string | Uint8Array; contentType?: string; cacheControl?: string }>;
  };
  /** Mode changes retire identities/replay synchronously before starting the next mode. */
  readonly supportsLiveConsent?: boolean;
  /** Host-owned live check; a changed revision retires this page's SDKs until reload. */
  readonly configuration?: { readonly url: string; readonly revision: string };
}

/* ---------- the disabled port ---------- */
const run = <T>(fn: () => T): T => fn();
const NOOP_TRACKER: RequestTracker = Object.freeze({ end(): void {}, run });
// One frozen tracker serves every non-request signal too: their end() outcomes differ only in type.
const NOOP_SIGNAL_TRACKER: DbQueryTracker & OutboundCallTracker & AgentRunTracker & OperationTracker = Object.freeze({ end(): void {}, run });
// One frozen port, built at module load: identity is the test for "telemetry is off", so no registry of built ports is kept.
// No `recordFinished`: a host that spreads this port and replaces the trackers must still receive
// finished work through the fallback to `trackOperation`.
const NOOP_PORT: ObservabilityPort = Object.freeze({
 supportsMetric: false,
 activeTraceIds: () => undefined,
 activeTraceparent: () => undefined,
 trackRequest: () => NOOP_TRACKER,
 trackDbQuery: () => NOOP_SIGNAL_TRACKER,
 trackOutboundCall: () => NOOP_SIGNAL_TRACKER,
 trackAgentRun: () => NOOP_SIGNAL_TRACKER,
 trackOperation: () => NOOP_SIGNAL_TRACKER,
 reportError: () => false,
 metric: () => {},
});
/** Creates disabled telemetry; every request shares one frozen tracker without allocation. */
export function createNoopObservabilityPort(_required: Record<string, never>): ObservabilityPort {
 return NOOP_PORT;
}
/** True for a port this module built. Decorators use it to skip wrapping entirely when telemetry is
 * off, so a disabled install pays no per-query or per-call indirection, not merely no export. */
export function isNoopObservabilityPort(port: ObservabilityPort): boolean {
 return port === NOOP_PORT;
}

/** Hands finished work to a port. One without `recordFinished` gets an operation that carries the
 * measured duration as `duration_ms`, because its own clock only sees this call.
 * @complexity O(1) plus the number of attributes. */
export function recordFinishedOperation({ port, operation }: { port: Pick<ObservabilityPort, 'trackOperation' | 'recordFinished'>; operation: FinishedOperation }): void {
 if (port.recordFinished) { port.recordFinished(operation); return; }
 const { name, durationMs, outcome, failed, traceparent } = operation;
 const attributes = { ...operation.attributes, duration_ms: durationMs };
 port.trackOperation({ name, attributes, ...(traceparent === undefined ? {} : { traceparent }) }).end({ outcome, failed, attributes });
}

/* ---------- timing reports over a local trace store ---------- */
export type TraceTimingSort = 'count' | 'failed' | 'p50' | 'p90' | 'p95' | 'p99' | 'max' | 'total' | 'lastSeen';
export interface TraceTimingFilter extends TraceLaunchFilter {
 /** Epoch milliseconds, inclusive, compared with each row's start. Without `since` a reader covers
  * the 24 hours before `until` (or now); `0` reads everything. */
 since?: number;
 until?: number;
 /** Span kinds (`http.request`, `db.query`, ...) plus `tool_call`, `turn` and `run`. */
 kinds?: readonly string[];
 /** Case-sensitive substring of the grouped name. */
 nameContains?: string;
 /** Bounded by the reader. */
 limit?: number;
}
export interface TraceTimingsQuery extends TraceTimingFilter {
 sort?: TraceTimingSort;
 /** Limit the result to names whose latest settled operation failed. */
 activeFailures?: boolean;
 /** Minimum recorded samples per group, applied before the limit. */
 minCount?: number;
}
/** One thing a failure said went wrong. */
export interface FailureReason {
  /** The stored error text, masked when it was saved. */
  readonly text: string;
  readonly count: number;
  readonly lastAt: number;
  /** Masked stack of the newest failure that gave this text, when one was recorded. */
  readonly stack?: string;
}

/** Why the runs of one name failed, and whether they still do. */
export interface FailureFacts {
  readonly lastFailedAt: number;
  /** The newest run of the name that succeeded or failed, failed. */
  readonly stillFailing: boolean;
  /** The app version of the newest failure, when recorded. */
  readonly appVersion?: string;
  /** Most frequent first; only the first few. Empty when nothing says why. */
  readonly reasons: readonly FailureReason[];
}

/** One kind and name. Percentiles are nearest-rank: the smallest recorded duration that at least
 * that share of the rows does not exceed. */
export interface TraceTimingRow {
 kind: string;
 name: string;
 count: number;
 failed: number;
  /** Counts, percentiles and reasons are from the newest sample when this is true. */
  readonly sampled?: true;
 p50Ms: number;
 p90Ms: number;
 p95Ms: number;
 p99Ms: number;
 maxMs: number;
 totalMs: number;
 /** Start of the newest row, epoch milliseconds. */
 lastSeenAt: number;
  /** Present when `failed` is above zero and the store can say more. */
  readonly failure?: FailureFacts;
}
export interface TraceTimingsReport {
 rows: readonly TraceTimingRow[];
 /** True when the limit cut groups off, or the reader left out older rows to stay bounded. */
 truncated: boolean;
 /** `false` from a reader over a trace that is off: the empty rows mean nothing was measured. */
 recording?: boolean;
}
export interface TimedTraceSpan {
 spanId: string;
 parentSpanId: string | null;
 kind: string;
 name: string;
 startedAt: number;
 /** Null while the work is still running. */
 durationMs: number | null;
 failed: boolean;
 /** A diagnostic explicitly recorded for a failed step. */
 reason?: string;
 /** A request span's database work. Absent when it was not measured. */
 dbCalls?: number;
 dbTimeMs?: number;
 dbRepeatedShapes?: number;
 dbMaxQueriesPerShape?: number;
}
/** One slow span with what ran under it (its queries and calls), oldest first. */
export interface SlowTrace {
 traceId: string | null;
 span: TimedTraceSpan;
 children: readonly TimedTraceSpan[];
 childrenTruncated: boolean;
}
export interface TraceTimingExampleQuery extends TraceLaunchFilter {
  kind: string;
  /** The grouped name exactly as a report row gives it. */
  name: string;
  since?: number;
  until?: number;
  /** Bounded by the reader. */
  limit?: number;
}
export interface TraceTimingExample {
  /** Start, epoch milliseconds. */
  at: number;
  durationMs: number;
  outcome: string | null;
  failed: boolean;
  /** Stored span attributes; empty for tool calls, turns and runs. */
  attributes: OperationAttributes;
  traceId: string | null;
}
/** The spans stored under one trace id, oldest first. A span whose parent is not in the list is one of
 * its roots; `parentSpanId` rebuilds the tree. */
export interface TraceSpans {
 spans: readonly TimedTraceSpan[];
 /** True when the limit cut spans off; the oldest are kept. */
 truncated: boolean;
}
export interface TraceSpansQuery {
 traceId: string;
 /** Bounded by the reader. */
 limit?: number;
}
/** Narrows a read to the launches of one host version or processor architecture. */
export interface TraceLaunchFilter {
 /** The host's own version, exactly as it was recorded. */
 appVersion?: string;
 /** As `process.arch` names it, e.g. `arm64`. */
 arch?: string;
 /** Literal model prefix, e.g. MacBookPro for MacBookPro18,3. */
 computerFamily?: string;
}
/** `ended_unexpectedly`: no clean stop and its process is gone. `unknown`: it cannot be told. */
export type TraceLaunchStatus = 'stopped' | 'running' | 'ended_unexpectedly' | 'unknown';
/** One process start. */
export interface TraceLaunch {
 launchId: string;
 app: string;
 scenario: string;
 commit: string;
 appVersion: string | null;
 os: string;
 osVersion: string;
 arch: string;
 cpuModel: string | null;
 computerModel: string | null;
 memoryBytes: number;
 nodeVersion: string;
 electronVersion: string | null;
 /** Epoch milliseconds, as are the two times after it. */
 startedAt: number;
 /** Last sign of life, refreshed about once a minute. */
 lastSeenAt: number;
 /** Null without a clean stop. */
 stoppedAt: number | null;
 status: TraceLaunchStatus;
}
export interface TraceLaunchesQuery extends TraceLaunchFilter {
 /** A launch is listed when it was alive at any time between these two. */
 since?: number;
 until?: number;
 /** Bounded by the reader. */
 limit?: number;
}
export interface TraceLaunches {
 /** Newest start first. */
 launches: readonly TraceLaunch[];
 truncated: boolean;
 /** `false` from a reader over a trace that is off. */
 recording?: boolean;
}
/** The reads a host hands to the timing tools; a trace store implements it over its own file. */
export interface TraceTimingsReader {
 /** Absent on a reader that keeps no launch records. */
 readLaunches?(query?: TraceLaunchesQuery): Promise<TraceLaunches>;
 /** One trace for a drill-down, whatever its age. Absent on a reader that cannot look one up. */
 readTraceSpans?(query: TraceSpansQuery): Promise<TraceSpans>;
 readExamples(query: TraceTimingExampleQuery): Promise<readonly TraceTimingExample[]>;
 readTimings(query?: TraceTimingsQuery): Promise<TraceTimingsReport>;
 readSlowest(filter?: TraceTimingFilter): Promise<readonly SlowTrace[]>;
}

/** Empties a local trace. */
export interface TraceClearRequest {
  /** Only what is from before this time, in epoch milliseconds. Without it, everything. */
  before?: number;
}
export interface TraceClearResult {
  /** Rows removed. */
  removed: number;
}

/** Shared limits for the browser-to-host observability transport. */
export const browserObservabilityBatchSize = 16;
export const browserObservabilityBatchBytes = 64 * 1024;

/** SQLite synchronous modes for the host's diagnostics store. */
export type TraceSqliteSynchronous = 'off' | 'normal' | 'full' | 'extra';

/** Host boundary for an optional local diagnostics store. */
export interface LocalTraceOpenOptions {
 /** Opt in to local anonymous event counts. Remote analytics has its own consent. */
 localProductAnalytics?: boolean;
 /** Opt in to provider-reported or host-estimated model costs in local trace reads. */
 recordAiCost?: boolean;
 path?: string;
 /** SQLite commit durability. Defaults to 'normal' for the bundled driver. */
 synchronous?: TraceSqliteSynchronous;
 /** `false` keeps every record: no age or size pruning. */
 retention?: { maxAgeMs?: number; maxBytes?: number; strictOldestFirst?: boolean } | false;
 /** Called for every storage failure, so a host's own failure reporter sees them. */
 onFailure?: (failure: { error: Error }) => void;
 /** Tags stored with every record; the store defaults them to `default` and `unknown`. */
 scenario?: string;
 commit?: string;
 /** `'metadata'` keeps names, times and outcomes but no prompt, result or message text. It does not
  * govern error messages. The store's default is `'full'`. The host decides; Jini reads no
  * environment variable for it. */
 capture?: 'full' | 'metadata';
}

export type LocalTraceOpener = ((
 required: { appName: string; dataDir: string },
 options?: LocalTraceOpenOptions,
) => { observability: ObservabilityPort; aiTraceSink: AiTraceSink; productAnalytics?: ProductAnalyticsPort; close(): Promise<void> } | undefined) & {
 /** Optional companion supplied by providers with a separate local failure store. */
 openFailureRecord?(required: { appName: string; dataDir: string }, options?: {
   exactSecrets?: readonly string[] | undefined; homeDir?: string | undefined; appRoot?: string | undefined;
   onFailure?: (failure: { error: Error }) => void;
 }): ObservabilityAdapter & {
   aiTraceSink: AiTraceSink;
   timings: import('./observability-module/store.js').ObservabilityReader;
   settings: FailureRecordingSettings;
 };
};
