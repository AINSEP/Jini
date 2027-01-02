/** @file Wraps the recording port so that what is saved is also offered for export. The store sees
 * exactly what it saw before; the export record is built from the closed field lists. */
import {
  leavesNoRecord, requestDatabaseWork, requestFailed, traceIdsFromTraceparent, type ErrorReport, type FinishedOperation, type ObservabilityPort, type TraceIds, type TrackerScope,
} from '@jini-ai/core/contracts/observability';
import type { AiExportFields } from '@jini-ai/core/contracts/observability-module';
import { exportSafeRequestName } from '@jini-ai/core/redaction';
import { reportedErrorType } from '@jini-ai/core/errors/group';
import { exportedGroupId, exportedThrownText, spanErrorMessage, type ExportErrorText } from './error-text.js';
import { safeName, safeRoute } from './names.js';
import type { ExportSink } from './pipeline.js';
import {
  aiDetails, errorLabels, errorRecord, hexTraceId, metricRecord, mintSpanId, mintTraceId, spanErrorCode, spanRecord,
  type SpanFields,
} from './records.js';

type Settled = Omit<SpanFields, 'traceId' | 'spanId' | 'parentSpanId' | 'durationMs'>;
type Inner<O> = Partial<TrackerScope> & { end(outcome: O): void; traceIds?(): TraceIds | undefined };

/** Export must never change what the app's own work does. */
function safely<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch {
    return undefined;
  }
}

/** The span's own ids when the store gives them inside its scope, else minted ones under the parent. */
function spanIds(port: ObservabilityPort, tracker: { traceIds?(): TraceIds | undefined }) {
  const parent = safely(() => port.activeTraceIds?.());
  let own = safely(() => tracker.traceIds?.());
  return {
    observe(): void {
      const seen = safely(() => port.activeTraceIds?.());
      if (seen !== undefined && seen.spanId !== parent?.spanId) own ??= seen;
    },
    read: () => ({
      traceId: own?.traceId ?? parent?.traceId ?? mintTraceId(), spanId: own?.spanId ?? mintSpanId(),
      parentSpanId: parent?.spanId ?? null,
    }),
  };
}

function exported<O>({ port, sink, tracker, settle, skip }: {
  port: ObservabilityPort; sink: ExportSink; tracker: Inner<O>;
  settle: (outcome: O, allowed: AiExportFields) => Settled;
  /** True for work that leaves no record, so it is not sent either. */
  skip?: ((required: { outcome: O; durationMs: number }) => boolean) | undefined;
}) {
  const startedAt = Date.now();
  const ids = spanIds(port, tracker);
  let ended = false;
  const emit = (outcome: O): void => {
    const allowed = sink.allowed();
    const durationMs = Date.now() - startedAt;
    if (allowed === undefined || skip?.({ outcome, durationMs }) === true) return;
    sink.offer(spanRecord(sink.base(startedAt), { ...settle(outcome, allowed), ...ids.read(), durationMs }));
  };
  return {
    run: <T>(work: () => T): T => {
      const observed = (): T => { ids.observe(); return work(); };
      return tracker.run === undefined ? observed() : tracker.run(observed);
    },
    traceIds: () => tracker.traceIds?.(),
    end: (outcome: O): void => {
      tracker.end(outcome);
      if (ended) return;
      ended = true;
      safely(() => emit(outcome));
    },
  };
}

type Wrapped = Pick<ObservabilityPort, 'trackRequest' | 'trackDbQuery' | 'trackOutboundCall' | 'trackAgentRun' | 'trackOperation'>;

const method = (value: string): string | undefined => (/^[A-Z]{1,16}$/.test(value) ? value : undefined);

function requestPort(port: ObservabilityPort, sink: ExportSink): Wrapped['trackRequest'] {
  return (input, options) => {
    const tracker = port.trackRequest(input, options);
    const span = exported({ port, sink, tracker, skip: leavesNoRecord, settle: ({ statusCode, routePattern, attributes, failed, outcome }) => ({
      ...requestDatabaseWork({ ...attributes }),
      operation: 'http.request',
      name: [method(input.method), safeRoute(routePattern)].filter(Boolean).join(' ') || 'http.request',
      outcome: safeName(outcome) ?? String(Number(statusCode)), failed: requestFailed({ failed, statusCode }), errorCode: null,
    }) });
    return { ...(tracker.requestId === undefined ? {} : { requestId: tracker.requestId }), run: span.run, end: span.end };
  };
}

function databasePort(port: ObservabilityPort, sink: ExportSink): Wrapped['trackDbQuery'] {
  return (input) => exported({ port, sink, tracker: port.trackDbQuery(input), settle: ({ operation, table, error }) => ({
    operation: 'db.query',
    name: [safeName(operation), safeName(table)].filter(Boolean).join(' ') || 'db.query',
    outcome: error === undefined ? 'ok' : 'failed', failed: error !== undefined, errorCode: spanErrorCode(error),
  }) });
}

/** The address is left out: there is no field for it in the closed lists. */
function outboundPort(port: ObservabilityPort, sink: ExportSink): Wrapped['trackOutboundCall'] {
  return (input) => exported({ port, sink, tracker: port.trackOutboundCall(input), settle: ({ statusCode, error }) => ({
    operation: 'http.outbound', name: method(input.method) ?? 'http.outbound',
    outcome: String(statusCode ?? (error === undefined ? 'completed' : 'failed')),
    failed: error !== undefined || (statusCode ?? 0) >= 400, errorCode: spanErrorCode(error),
  }) });
}

/** Cost is in the usage the app reports and is not copied. Which agent ran is sent on all AI work. */
function agentPort({ port, sink, text }: ExportingPortDependencies): Wrapped['trackAgentRun'] {
  return (input, options) => exported({ port, sink, tracker: port.trackAgentRun(input, options),
    settle: ({ status, error, usage }, allowed) => ({
      operation: 'agent.run', name: 'agent.run', outcome: status,
      failed: status === 'failed' || status === 'interrupted', errorCode: spanErrorCode(error),
      ...spanErrorMessage(text, { error }),
      agentId: safeName(options?.agentName),
      ai: usage === undefined ? undefined : aiDetails(allowed, {
        usage: { ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
          ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }) },
      }),
    }) });
}

function operationPort(port: ObservabilityPort, sink: ExportSink): Wrapped['trackOperation'] {
  return (input) => exported({ port, sink, tracker: port.trackOperation(input), settle: ({ outcome, failed }) => ({
    operation: 'operation', name: safeName(input.name) ?? 'operation',
    outcome: safeName(outcome) ?? (failed ? 'failed' : 'ok'), failed, errorCode: null,
  }) });
}

function finishedName(name: string): string | undefined {
  return safeName(name) ?? safeRoute(name) ?? exportSafeRequestName(name);
}

function finishedSpan(operation: FinishedOperation): SpanFields {
  const kind = safeName(operation.kind) ?? 'operation';
  const parent = traceIdsFromTraceparent({ traceparent: operation.traceparent });
  const traceId = parent?.traceId ?? operation.traceId;
  const name = finishedName(operation.name) ?? kind;
  return {
    traceId: traceId === undefined ? mintTraceId() : hexTraceId(traceId),
    spanId: mintSpanId(), parentSpanId: parent?.spanId ?? null, operation: kind,
    name, durationMs: operation.durationMs,
    outcome: safeName(operation.outcome) ?? (operation.failed ? 'failed' : 'ok'), failed: operation.failed,
    errorCode: null,
  };
}

function finishedPort(port: ObservabilityPort, sink: ExportSink): NonNullable<ObservabilityPort['recordFinished']> | undefined {
  const record = port.recordFinished?.bind(port);
  if (record === undefined) return undefined;
  return (operation) => {
    record(operation);
    safely(() => {
      if (sink.allowed() === undefined) return;
      sink.offer(spanRecord(sink.base(operation.startedAt), finishedSpan(operation)));
    });
  };
}

function offerError({ port, sink, text }: ExportingPortDependencies, { error, context }: ErrorReport): void {
  // A self-test's made-up error is never exported.
  if (context.selfTest || sink.allowed() === undefined) return;
  const trace = context.trace ?? port.activeTraceIds?.();
  const { incidentId } = context;
  const incident = incidentId && incidentId.length <= 128 ? { id: incidentId, synthetic: context.synthetic === true } : undefined;
  sink.offer(errorRecord(sink.base(), {
    ...errorLabels(error), ...exportedThrownText(text, { error, exactSecrets: context.exactSecrets }),
    type: reportedErrorType({ error }, { label: context.label, exactSecrets: context.exactSecrets }),
    groupId: exportedGroupId(text, {
      error, operation: context.operation, origin: context.origin, label: context.label,
      exactSecrets: context.exactSecrets,
    }),
    origin: context.origin, traceId: trace?.traceId,
  }), incident, context.exactSecrets);
}

export interface ExportingPortDependencies {
  readonly port: ObservabilityPort;
  readonly sink: ExportSink;
  readonly text: ExportErrorText;
  readonly onRecordingFailure?: (error: unknown) => void;
}

export function createExportingPort(required: ExportingPortDependencies): ObservabilityPort {
  const { port, sink } = required;
  const finished = finishedPort(port, sink);
  return {
    get supportsMetric() { return port.supportsMetric === true; },
    ...(port.activeTraceIds === undefined ? {} : { activeTraceIds: port.activeTraceIds.bind(port) }),
    ...(port.activeTraceparent === undefined ? {} : { activeTraceparent: port.activeTraceparent.bind(port) }),
    ...(port.crashUpload === undefined ? {} : { crashUpload: port.crashUpload }),
    ...(finished === undefined ? {} : { recordFinished: finished }),
    trackRequest: requestPort(port, sink),
    trackDbQuery: databasePort(port, sink),
    trackOutboundCall: outboundPort(port, sink),
    trackAgentRun: agentPort(required),
    trackOperation: operationPort(port, sink),
    metric: (input, options = {}) => {
      safely(() => {
        const allowed = sink.allowed();
        if (allowed !== undefined) sink.offer(metricRecord(sink.base(), allowed, { input, options }));
      });
      return port.metric(input, options);
    },
    reportError: (report) => {
      safely(() => offerError(required, report));
      const failed = (error: unknown): false => {
        safely(() => required.onRecordingFailure?.(error));
        return false;
      };
      try {
        const result = port.reportError(report);
        return result === undefined || typeof result === 'boolean' ? result : Promise.resolve(result).catch(failed);
      } catch (error) {
        return failed(error);
      }
    },
  };
}
