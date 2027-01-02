import { DEFAULT_REPEATED_QUERY_THRESHOLD } from './query-threshold.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { URL } from 'node:url';
import {
  createNoopObservabilityPort, SLOW_WORK_MS, leavesNoRecord, requestDatabaseWork, requestFailed, traceIdsFromTraceparent,
  type AgentRunStatus, type ErrorReport, type FinishedOperation, type ObservabilityPort, type OperationAttributes, type RequestSpanAttributes,
  type RequestTrackingOutcome, type TraceIds,
} from '@jini-ai/core/contracts/observability';
import { exportSafeName, exportSafeRoute } from '@jini-ai/core/redaction';
import type { BudgetRecord, GuardIncidentRecord, SpanEnd, TraceErrorRecord } from './contract.js';
import { assertBudget, assertGuardIncident, describeGuardIncident, guardAttributes, guardDetails } from './memory-events.js';
import { foldRepeatedSpans, type FoldingWriter, type SpanWriter } from './repeat-folding.js';
import type { SqliteTraceStore } from './store.js';
import { errorEvidence, programOutcome } from '@jini-ai/core/errors/group';

/** Host seams: a clock and an id source, so spans are deterministic in tests. */
export interface SqliteTraceObservabilityOptions {
  /** @default Date.now */
  readonly now?: (() => number) | undefined;
  /** @default cryptographically random hex from the platform */
  readonly mintId?: ((required: { readonly bytes: number }) => string) | undefined;
  /** 'all' keeps every parented query, plus standalone failures and slow queries. `'failed'` records only failed database queries; a number also records those slower than that many
   * milliseconds. The rest are never written. @default 'all' */
  readonly recordDbQueries?: 'all' | 'failed' | 'every' | number | undefined;
  /** Number of executions of a shape in one request before it is reported. @default 10 */
  readonly repeatedQueryThreshold?: number | undefined;
  /** Keep redacted outbound exception messages when the store's error text policy allows them. */
  readonly recordOutboundFailureText?: boolean;
}

/** The shared port plus the two memory-observability signals the trace file owns. */
export interface SqliteTraceObservabilityPort extends ObservabilityPort {
  /** One `budget.*` span for a cap that cut or dropped data, carrying original and kept bytes. */
  recordBudget(required: BudgetRecord): void;
  /** The errors row a host writes before an RSS-guard restart: code, last samples, top holders. */
  recordGuardIncident(required: GuardIncidentRecord): void;
}

type MintId = NonNullable<SqliteTraceObservabilityOptions['mintId']>;
type SpanAttributes = {
  kind: string; name: string; attributes?: OperationAttributes | undefined; testRunName?: string | undefined; detached?: boolean; traceparent?: string | undefined;
};
type SpanOutcome = Omit<SpanEnd, 'spanId' | 'endedAt'>;
/** Every query a request ran, kept ones and dropped ones alike. */
type QueryTotals = { count: number; ms: number; shapes: Map<string, number> };
const MAX_QUERY_SHAPES = 128;


function countShape(shapes: Map<string, number>, shape: string | undefined): void {
  // Only accept fingerprints and cap cardinality per request even when the caller supplies them.
  if (shape === undefined || !/^[0-9a-f]{16}$/.test(shape)) return;
  const previous = shapes.get(shape);
  if (previous === undefined && shapes.size >= MAX_QUERY_SHAPES) return;
  shapes.set(shape, (previous ?? 0) + 1);
}

function repeatedQueries(shapes: Map<string, number>, threshold: number): OperationAttributes {
  const repeated = [...shapes.values()].filter(count => count >= threshold);
  // The admission rules allow query measurements with a count suffix and reject text under those keys.
  return repeated.length === 0 ? {} : {
    'db.repeated_query_shape_count': repeated.length,
    'db.max_query_shape_count': Math.max(...repeated),
  };
}
type RequestScope = AsyncLocalStorage<QueryTotals>;
type StartSpan = (required: SpanAttributes) => {
  ids: TraceIds;
  run<T>(work: () => T): T;
  end(required: SpanOutcome): void;
  /** Takes back the row written at the start when the request leaves no record. */
  discardIfQuiet(required: RequestTrackingOutcome | "idle"): boolean;
};

const TRACE_ID_BYTES = 16;
const SPAN_ID_BYTES = 8;
const FAILED_AGENT_STATUSES: ReadonlySet<AgentRunStatus> = new Set(['failed', 'interrupted']);

function platformMint({ bytes }: { readonly bytes: number }): string {
  return randomBytes(bytes).toString('hex');
}

/** Lowercase hex of `bytes` bytes, forced non-zero: W3C forbids an all-zero id. */
function mintHex({ bytes, mint }: { readonly bytes: number; readonly mint: MintId }): string {
  const hex = mint({ bytes }).toLowerCase();
  if (!new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(hex)) throw new TypeError(`mintId must return ${bytes * 2} lowercase hex characters`);
  return /^0+$/.test(hex) ? `1${hex.slice(1)}` : hex;
}

function errorTypeOf({ error }: { readonly error: unknown }): string | undefined {
  if (error === undefined) return undefined;
  // A name can be assigned any text, so only one that reads as a fixed label is stored.
  return error instanceof Error ? exportSafeName(error.name) : typeof error;
}

/** Scheme and authority only: paths carry tokens and signed keys. */
function safeTarget({ url }: { readonly url: string }): OperationAttributes {
  const parsed = URL.parse(url);
  if (parsed === null) return {};
  return definedAttributes({ entries: {
    'url.scheme': parsed.protocol.slice(0, -1),
    'server.address': parsed.hostname,
    'server.port': parsed.port === '' ? undefined : Number(parsed.port),
  } });
}

function definedAttributes({ entries }: { readonly entries: Readonly<Record<string, string | number | undefined>> }): OperationAttributes {
  return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, string | number] => entry[1] !== undefined));
}

/** The label stays local. Nested spans inherit it to preserve each measurement for the test. */
type LocalTraceIds = TraceIds & { testRunName?: string | undefined; propagated?: boolean };

function localSpanOwner(active: LocalTraceIds | undefined, options: {
  detached?: boolean | undefined; traceparent?: string | undefined; testRunName?: string | undefined;
}) {
  // An explicit owner or a whole-log cut must bypass ambient run attribution.
  // A parent the caller named wins over the ambient one.
  const parent = options.detached ? undefined : traceIdsFromTraceparent({ traceparent: options.traceparent }) ?? active;
  // An explicit parent can name another trace. Only its own test label may follow it there.
  const inherited = parent?.traceId === active?.traceId ? active?.testRunName : undefined;
  return { parent, testName: options.testRunName ?? inherited };
}

function createSpanStarter({ store, now, mint, context }: {
  store: SpanWriter; now: () => number; mint: MintId; context: AsyncLocalStorage<LocalTraceIds>;
}): StartSpan {
  return ({ kind, name, attributes, testRunName, detached, traceparent }) => {
    const { parent, testName } = localSpanOwner(context.getStore(), { detached, traceparent, testRunName });
    const ids: TraceIds = {
      traceId: parent?.traceId ?? mintHex({ bytes: TRACE_ID_BYTES, mint }),
      spanId: mintHex({ bytes: SPAN_ID_BYTES, mint }),
    };
    const scope: LocalTraceIds = { ...ids, testRunName: testName };
    const startedAt = now();
    store.recordSpan({ spanId: ids.spanId, traceId: ids.traceId, parentSpanId: parent?.spanId ?? null, kind, name, startedAt, attributes, testRunName: testName });
    let ended = false;
    return {
      ids,
      run: work => context.run(scope, work),
      discardIfQuiet(outcome): boolean {
        // Once propagated, the remote span needs this parent even if the request was quiet.
        if (scope.propagated) return false;
        // The flag is checked first so that other requests do not read the clock again.
        if (ended) return false;
        if (outcome === "idle" ? now() - startedAt > SLOW_WORK_MS :
          outcome.quietWhenFast !== true || !leavesNoRecord({ outcome, durationMs: now() - startedAt })) return false;
        ended = true;
        store.discardSpan({ spanId: ids.spanId });
        return true;
      },
      end(outcome): void {
        if (ended) return;
        ended = true;
        store.finishSpan({
          ...outcome,
          spanId: ids.spanId,
          endedAt: now(),
          attributes: { ...attributes, ...outcome.attributes },
        });
      },
    };
  };
}

type StartDbSpan = (required: SpanAttributes) => Pick<ReturnType<StartSpan>, 'run' | 'end'>;

/** Writes nothing until the outcome shows the query is worth keeping. A dropped query has no span,
 * so it takes no place in the async context and an error inside it belongs to the parent. */
function createFilteredSpanStarter({ store, now, mint, context, slowerThanMs }: {
  store: SpanWriter; now: () => number; mint: MintId; context: AsyncLocalStorage<TraceIds>; slowerThanMs: number;
}): StartDbSpan {
  return ({ kind, name, attributes }) => {
    const parent = context.getStore();
    const startedAt = now();
    let ended = false;
    return {
      run: work => work(),
      end(outcome): void {
        if (ended) return;
        ended = true;
        const endedAt = now();
        if (!outcome.failed && endedAt - startedAt <= slowerThanMs) return;
        const spanId = mintHex({ bytes: SPAN_ID_BYTES, mint });
        const traceId = parent?.traceId ?? mintHex({ bytes: TRACE_ID_BYTES, mint });
        store.recordSpan({ spanId, traceId, parentSpanId: parent?.spanId ?? null, kind, name, startedAt, attributes });
        store.finishSpan({ ...outcome, spanId, endedAt, attributes: { ...attributes, ...outcome.attributes } });
      },
    };
  };
}

/** Only the two standard numbers are taken from a host, so it cannot overwrite the request's own. */
function measuredByHost(attributes: RequestSpanAttributes | undefined): OperationAttributes {
  const { dbCalls, dbTimeMs } = requestDatabaseWork({ ...attributes });
  return {
    ...(dbCalls === undefined ? {} : { 'db.query_count': dbCalls }),
    ...(dbTimeMs === undefined ? {} : { 'db.query_time_ms': dbTimeMs }),
  };
}

function requestTracking({ span, totals, spans, threshold = DEFAULT_REPEATED_QUERY_THRESHOLD }: {
  span: StartSpan; totals: RequestScope; spans: FoldingWriter; threshold?: number | undefined;
}): ObservabilityPort['trackRequest'] {
  return ({ method }, { requestId, traceparent, testRunName } = {}) => {
    const tracked = span({ kind: 'http.request', traceparent, testRunName, name: method, attributes: definedAttributes({ entries: {
      'http.method': method, 'http.request_id': requestId,
    } }) });
    const queries: QueryTotals = { count: 0, ms: 0, shapes: new Map() };
    return {
      ...(requestId === undefined ? {} : { requestId }),
      // A second scope, so a query inside a nested operation still counts towards its request.
      run: work => tracked.run(() => totals.run(queries, work)),
      end: request => {
        const repeats = repeatedQueries(queries.shapes, threshold);
        const hasRepeats = Object.keys(repeats).length > 0;
        // Repeated fast queries are actionable even on a request that would otherwise be quiet.
        if (testRunName === undefined && !hasRepeats && tracked.discardIfQuiet(request)) return;
        // The folding writer must keep the affected request even during a burst of quick successes.
        if (hasRepeats) spans.keep(tracked.ids);
        const { statusCode, routePattern, attributes } = request;
        const route = exportSafeRoute(routePattern.split(/[?#]/, 1)[0]);
        tracked.end({ outcome: exportSafeName(request.outcome) ?? String(statusCode), failed: requestFailed(request),
          ...(route === undefined ? {} : { name: `${method} ${route}` }),
          attributes: { 'http.status_code': statusCode,
            ...(route === undefined ? {} : { 'http.route': route }),
            'db.query_count': queries.count, 'db.query_time_ms': queries.ms, ...measuredByHost(attributes), ...repeats } });
      },
    };
  };
}

function sqliteErrorAttributes(system: string, error: unknown): OperationAttributes {
  // SQLite drivers expose either a symbolic code or a numeric extended result code (or both).
  if (system.toLowerCase() !== 'sqlite' || typeof error !== 'object' || error === null) return {};
  const { code, errcode } = error as { code?: unknown; errcode?: unknown };
  return definedAttributes({ entries: {
    'db.sqlite.error_code': typeof code === 'string' && /^(?:ERR_SQLITE_ERROR|SQLITE_[A-Z0-9_]{1,64})$/.test(code) ? code : undefined,
    'db.sqlite.extended_error_code': typeof errcode === 'number' && Number.isSafeInteger(errcode) && errcode >= 0
      ? errcode : undefined,
  } });
}

function queryLabel(value: string | undefined): string | undefined {
  return value !== undefined && /^[a-z_][a-z0-9_.-]{0,127}$/i.test(value) ? value : undefined;
}

/** Adds one query to the request it started in; the returned function counts it once. */
function countQuery({ totals, now }: { totals: RequestScope; now: () => number }): (shape?: string) => void {
  const request = totals.getStore();
  if (!request) return () => {};
  const startedAt = now();
  let counted = false;
  return shape => {
    if (counted) return;
    counted = true;
    request.count += 1;
    request.ms += now() - startedAt;
    countShape(request.shapes, shape);
  };
}

function databaseTracking({ span, totals, now }: {
  span: StartDbSpan; totals: RequestScope; now: () => number;
}): ObservabilityPort['trackDbQuery'] {
  return ({ system }) => {
    const count = countQuery({ totals, now });
    const tracked = span({ kind: 'db.query', name: 'db', attributes: definedAttributes({ entries: { 'db.system': queryLabel(system) } }) });
    return {
      run: tracked.run,
      end: ({ operation, table, error, shape, failed = error !== undefined }) => {
        count(shape);
        tracked.end({ outcome: queryLabel(operation) ?? 'statement', failed,
          // The query outcome may carry SQL, binds, or an error message that echoes SQL.
          attributes: { ...definedAttributes({ entries: { 'db.operation': queryLabel(operation), 'db.table': queryLabel(table) } }),
            ...sqliteErrorAttributes(system, error) },
          errorType: queryLabel(errorTypeOf({ error })) });
      },
    };
  };
}

function outboundFailureText(error: unknown): string | undefined {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : undefined;
}

function outboundTracking({ span, keepText }: { span: StartSpan; keepText: boolean }): ObservabilityPort['trackOutboundCall'] {
  return ({ method, url }) => {
    const target = safeTarget({ url });
    const tracked = span({ kind: 'http.outbound', name: `${method} ${target['server.address'] ?? 'unknown'}`, attributes: { 'http.request.method': method, ...target } });
    return {
      run: tracked.run,
      end: ({ statusCode, error, failed = error !== undefined }) => tracked.end({
        outcome: String(statusCode ?? (failed ? 'failed' : 'completed')),
        failed: failed || (statusCode ?? 0) >= 400,
        attributes: definedAttributes({ entries: { 'http.response.status_code': statusCode } }),
        errorType: errorTypeOf({ error }),
        ...(keepText && { errorMessage: outboundFailureText(error) }),
      }),
    };
  };
}

function runTracking({ span }: { span: StartSpan }): ObservabilityPort['trackAgentRun'] {
  return ({ runId }, { conversationId, agentName, traceparent } = {}) => {
    const tracked = span({ kind: 'agent.run', traceparent, name: agentName === undefined ? 'invoke_agent' : `invoke_agent ${agentName}`,
      attributes: definedAttributes({ entries: { 'agent.run.id': runId, 'gen_ai.agent.name': agentName, 'gen_ai.conversation.id': conversationId } }) });
    return {
      run: tracked.run,
      end: ({ status, error, usage }) => tracked.end({
        outcome: status, failed: FAILED_AGENT_STATUSES.has(status),
        attributes: definedAttributes({ entries: { 'agent.run.status': status, 'gen_ai.usage.input_tokens': usage?.inputTokens,
          'gen_ai.usage.output_tokens': usage?.outputTokens } }),
        errorType: errorTypeOf({ error }),
      }),
    };
  };
}

function operationTracking({ span }: { span: StartSpan }): ObservabilityPort['trackOperation'] {
  return ({ name, attributes, traceparent }) => {
    const tracked = span({ kind: 'operation', name, attributes, traceparent });
    return { run: tracked.run, traceIds: () => tracked.ids, end(result) {
      if (!result.failed && result.outcome === 'idle' && tracked.discardIfQuiet('idle')) return;
      tracked.end(result);
    } };
  };
}

/** Queries at or under this duration are dropped unless they failed; -1 keeps every one. */
function slowQueryThreshold({ recordDbQueries, parented }: { recordDbQueries: 'all' | 'failed' | 'every' | number; parented: boolean }): number {
  if (recordDbQueries === 'every') return -1;
  if (recordDbQueries === 'all') return parented ? -1 : SLOW_WORK_MS;
  return recordDbQueries === 'failed' ? Number.POSITIVE_INFINITY : recordDbQueries;
}

/** Work measured elsewhere keeps its own times. It joins only its own `traceId`, or else the trace its
 * `traceparent` names: the caller's async context is that of the delivery, not of the work. */
function finishedRecording({ store, external, mint, keepDbQuery }: {
  store: SpanWriter; external: SqliteTraceStore['recordSpan']; mint: MintId; keepDbQuery: (required: Pick<FinishedOperation, 'failed' | 'durationMs'> & { parented: boolean }) => boolean;
}): NonNullable<ObservabilityPort['recordFinished']> {
  return ({ kind, name, startedAt, durationMs, outcome, failed, attributes, traceparent, traceId: ownTraceId, spanContext }) => {
    const parent = traceIdsFromTraceparent({ traceparent });
    if (kind === 'db.query' && !keepDbQuery({ failed, durationMs, parented: parent !== undefined })) return;
    // The time columns are strict integers; a monotonic clock reports fractions of a millisecond.
    const start = Math.round(startedAt);
    const endedAt = start + Math.max(0, Math.round(durationMs));
    const row = { parentSpanId: parent?.spanId ?? null, kind, name, startedAt: start, attributes };
    // A remote request already names this span, so it must bypass repeat folding.
    if (spanContext !== undefined) return external({ ...row, ...spanContext, completion: { endedAt, outcome, failed } });
    const spanId = mintHex({ bytes: SPAN_ID_BYTES, mint });
    // The run's own timeline stays whole; its host request is still named by the parent span.
    const traceId = ownTraceId ?? parent?.traceId ?? mintHex({ bytes: TRACE_ID_BYTES, mint });
    store.recordSpan({ ...row, spanId, traceId });
    store.finishSpan({ spanId, endedAt, outcome, failed, attributes });
  };
}

/** How a failed program ended. Its stderr is text, so it follows the store's error text policy. */
function programDetails({ error, keepText }: { error: unknown; keepText: boolean }): TraceErrorRecord['details'] {
  const { stderr, ...exit } = programOutcome({ error });
  const details = { ...exit, ...(keepText && stderr !== undefined && { stderr }) };
  return Object.keys(details).length === 0 ? undefined : details;
}

function errorReporter({ store, now, mint, scope, spans }: {
  store: SqliteTraceStore; now: () => number; mint: MintId; scope: AsyncLocalStorage<TraceIds>; spans: FoldingWriter;
}): ObservabilityPort['reportError'] {
  return ({ error, context }: ErrorReport) => {
    // A thrown value can refuse to be read; the report that fails on it still counts as lost.
    try {
      // The request it happened in is kept, even when the report names another trace.
      if (!context.selfTest) spans.keep(scope.getStore() ?? {});
      // A self-test has no timeline.
      const trace = context.selfTest ? undefined : context.trace ?? scope.getStore();
      return store.recordError({
        errorId: context.incidentId ?? `local-${mintHex({ bytes: SPAN_ID_BYTES, mint })}`,
        synthetic: context.synthetic,
        keepExisting: context.keepExisting,
        selfTest: context.selfTest,
        operation: context.operation, label: context.label, level: context.level,
        traceId: trace?.traceId, spanId: trace?.spanId,
        ...errorEvidence({ error, keepMessage: store.errorText === 'redacted' }),
        details: programDetails({ error, keepText: store.errorText === 'redacted' }),
        attributes: context.attributes,
        exactSecrets: context.exactSecrets,
        occurredAt: now(),
        origin: context.origin,
        thrown: error,
      });
    } catch (failure) {
      store.countLost({ error: failure });
      return false;
    }
  };
}

/** A cut is recorded as a span, so it lines up with the work it cut and is never invisible. */
function budgetRecording({ span, scope, spans }: {
  span: StartSpan; scope: AsyncLocalStorage<TraceIds>; spans: FoldingWriter;
}): SqliteTraceObservabilityPort['recordBudget'] {
  return ({ budget, runId, originalBytes, keptBytes, attributes }) => {
    assertBudget({ budget, originalBytes, keptBytes });
    // A cut with its own owner starts a trace of its own, yet the one it happened in is kept too.
    spans.keep(scope.getStore() ?? {});
    const global = budget === 'event_log.total';
    const counts = { 'budget.original_bytes': originalBytes, 'budget.kept_bytes': keptBytes };
    // Keep measured counts authoritative while preserving their established serialization order.
    const entries: Record<string, string | number> = { ...counts, ...attributes, ...counts };
    // Caller attributes cannot assert an owner. Whole-log cuts have no owner by definition.
    delete entries['budget.run_id'];
    Object.assign(entries, definedAttributes({ entries: { 'budget.run_id': global ? undefined : runId } }));
    const tracked = span({ kind: 'budget', name: `budget.${budget}`, attributes: entries, detached: global || runId !== undefined });
    tracked.end({ outcome: keptBytes === originalBytes ? 'kept' : 'trimmed', failed: false });
  };
}

/** The guard row carries its own evidence: a code, the recent samples, and the top holders. */
function guardRecording({ store, now, mint, scope }: {
  store: SqliteTraceStore; now: () => number; mint: MintId; scope: AsyncLocalStorage<TraceIds>;
}): SqliteTraceObservabilityPort['recordGuardIncident'] {
  return ({ code, message, samples, holders, errorId, traceId, spanId, attributes }) => {
    const text = message ?? describeGuardIncident({ code, holders, samples });
    const openChatId = holders.openChatId;
    const safeText = openChatId ? text.replaceAll(openChatId, () => '[redacted]') : text;
    assertGuardIncident({ code, message: text });
    const active = scope.getStore();
    store.recordError({
      errorId: errorId ?? `local-${mintHex({ bytes: SPAN_ID_BYTES, mint })}`,
      operation: 'memory.guard', code, label: 'rss_guard', level: 'error',
      traceId: traceId ?? active?.traceId, spanId: spanId ?? active?.spanId,
      message: safeText, details: guardDetails({ holders, samples }),
      attributes: guardAttributes({ holders, samples, attributes }),
      occurredAt: now(),
    });
  };
}

/** Keep recorder bookkeeping separate from the host's work and settle each lifecycle once. */
function safeTracker<Args extends unknown[], Tracker extends { end(outcome: never): void }>(
  start: (...args: Args) => Tracker, fallback: (...args: Args) => Tracker, store: SqliteTraceStore,
): (...args: Args) => Tracker {
  return (...args) => {
    try {
      const tracker = start(...args);
      let ended = false;
      return { ...tracker, end: (outcome: never) => {
        if (ended) return;
        ended = true;
        try { tracker.end(outcome); } catch (error) { store.countLost({ error }); }
      } };
    } catch (error) {
      store.countLost({ error });
      return fallback(...args);
    }
  };
}

/**
 * One port for a process: spans share one trace id and nest through async context (a db query
 * inside an operation is its child), each finish updating its own row. Every signal has its own
 * method; no `track({ type })`. Each new root starts its own trace. A flood of identical quick
 * successes is folded, see `repeat-folding.ts`.
 * @complexity O(1) local state per span, plus one queued SQLite statement.
 */
export function createSqliteTraceObservabilityPort({ store }: { readonly store: SqliteTraceStore }, options: SqliteTraceObservabilityOptions = {}): SqliteTraceObservabilityPort {
  const now = options.now ?? Date.now;
  const mint = options.mintId ?? platformMint;
  const context = new AsyncLocalStorage<LocalTraceIds>();
  const spans = foldRepeatedSpans({ store, everyQuery: options.recordDbQueries === 'every',
    mintIds: () => ({ traceId: mintHex({ bytes: TRACE_ID_BYTES, mint }), spanId: mintHex({ bytes: SPAN_ID_BYTES, mint }) }) });
  const span = createSpanStarter({ store: spans, now, mint, context });
  const recordDbQueries = options.recordDbQueries ?? 'all';
  const filteredDbSpan = createFilteredSpanStarter({ store: spans, now, mint, context,
    slowerThanMs: slowQueryThreshold({ recordDbQueries, parented: false }) });
  const dbSpan: StartDbSpan = input => recordDbQueries === 'every' || (recordDbQueries === 'all' && context.getStore()) ? span(input) : filteredDbSpan(input);
  const totals = new AsyncLocalStorage<QueryTotals>();
  const noop = createNoopObservabilityPort({});
  const finished = finishedRecording({ store: spans, external: store.recordSpan, mint, keepDbQuery: ({ failed, durationMs, parented }) => failed || durationMs > slowQueryThreshold({ recordDbQueries, parented }) });
  return {
    activeTraceIds: () => {
      const active = context.getStore();
      // The public trace context can fan out to external exporters.
      return active === undefined ? undefined : { traceId: active.traceId, spanId: active.spanId };
    },
    activeTraceparent: () => {
      const active = context.getStore();
      if (!active) return undefined;
      // A remote child can arrive before this span ends, including during a burst of quick repeats.
      spans.keep(active);
      active.propagated = true;
      return `00-${active.traceId}-${active.spanId}-01`;
    },
    supportsMetric: false,
    // The schema has no metrics table; a no-op is the port's documented adapter behavior.
    metric: () => {},
    trackRequest: safeTracker(requestTracking({ span, totals, spans, threshold: options.repeatedQueryThreshold }), noop.trackRequest, store),
    trackDbQuery: safeTracker(databaseTracking({ span: dbSpan, totals, now }), noop.trackDbQuery, store),
    trackOutboundCall: safeTracker(outboundTracking({
      span, keepText: options.recordOutboundFailureText === true && store.errorText === 'redacted',
    }), noop.trackOutboundCall, store),
    trackAgentRun: safeTracker(runTracking({ span }), noop.trackAgentRun, store),
    trackOperation: safeTracker(operationTracking({ span }), noop.trackOperation, store),
    recordFinished: operation => {
      try { finished(operation); } catch (error) { store.countLost({ error }); }
    },
    reportError: errorReporter({ store, now, mint, scope: context, spans }),
    recordBudget: budgetRecording({ span, scope: context, spans }),
    recordGuardIncident: guardRecording({ store, now, mint, scope: context }),
  };
}
