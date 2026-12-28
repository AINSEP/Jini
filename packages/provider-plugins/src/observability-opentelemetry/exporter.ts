/**
 * @file The observability module's exporter for any OTLP/HTTP collector: what the export settings
 * card turns on. Spans go to `/v1/traces`, metrics to `/v1/metrics` and errors to `/v1/logs` under the
 * configured address, encoded by the OpenTelemetry SDK's own JSON serializers.
 *
 * Each record's fields are copied by name, so nothing else on a record can leave. Text is masked once
 * more here, because an exporter is the last code that sees it. No redirect is followed (it would
 * carry the secret elsewhere), and a failure never quotes the response or a header.
 *
 * Do not run this together with `createOpenTelemetryProvider` for the same service: both send, and
 * everything arrives twice.
 */
import { SpanKind, SpanStatusCode, ValueType } from '@opentelemetry/api';
import { JsonLogsSerializer, JsonMetricsSerializer, JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes, type Resource } from '@opentelemetry/resources';
import { AggregationTemporality, DataPointType, type ResourceMetrics } from '@opentelemetry/sdk-metrics';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import type {
  ExportedError, ExportedMetric, ExportedRecord, ExportedRecordBase, ExportedSpan, ObservabilityExporter,
  ObservabilityExporterFactory, ObservabilityExportTarget, MonitoringLogExporter, MonitoringLogRecord,
} from '@jini-ai/core/contracts/observability-module';
import { exportSafeName, redactErrorText, redactSecrets } from '@jini-ai/core/redaction';
import { trimCharsEnd } from '@jini-ai/core/text';

export interface OtlpExporterDependencies {
  /** The host's own `fetch`, for a proxy or a test. */
  readonly fetch?: typeof globalThis.fetch | undefined;
}

type Resolve = (ref: string) => Promise<string | undefined>;
type Attributes = Record<string, string | number | boolean>;
type Time = [number, number];

const SCOPE = { name: '@jini-ai/observability' };
const AUTH_SCHEME = /^(?:basic|bearer|token|apikey) /i;

const time = (ms: number): Time => [Math.floor(ms / 1000), Math.round((ms % 1000) * 1e6)];

/** The listed values that are known. Text goes through the masking rules. */
function attributes(listed: Readonly<Record<string, unknown>>): Attributes {
  return Object.fromEntries(Object.entries(listed).flatMap(([name, value]): (readonly [string, string | number | boolean])[] => {
    if (typeof value === 'string') return [[name, redactSecrets({ input: value })] as const];
    return typeof value === 'number' || typeof value === 'boolean' ? [[name, value] as const] : [];
  }));
}

const masked = (text: string | null | undefined): string | undefined => (typeof text === 'string' ? redactErrorText({ text }) : undefined);

const common = (record: ExportedRecordBase) => ({ 'app.version': record.appVersion, 'process.role': record.role });

function spanAttributes(record: ExportedSpan): Attributes {
  const usage = record.ai?.usage;
  return attributes({
    ...common(record), operation: record.operation, outcome: record.outcome, failed: record.failed,
    'db.query_count': record.dbCalls, 'db.query_time_ms': record.dbTimeMs,
    'error.code': record.errorCode, 'error.message': masked(record.errorMessage), agentId: record.agentId, provider: record.ai?.provider, model: record.ai?.model,
    toolName: record.ai?.toolName,
    'gen_ai.usage.input_tokens': usage?.inputTokens, 'gen_ai.usage.output_tokens': usage?.outputTokens,
    'gen_ai.usage.cache_read_tokens': usage?.cacheReadTokens, 'gen_ai.usage.cache_write_tokens': usage?.cacheWriteTokens,
    'gen_ai.usage.reasoning_tokens': usage?.reasoningTokens,
  });
}

function spanStatus(record: ExportedSpan) {
  const message = masked(record.errorMessage);
  return {
    code: record.failed ? SpanStatusCode.ERROR : SpanStatusCode.UNSET,
    ...(record.failed && message !== undefined ? { message } : {}),
  };
}

function span(record: ExportedSpan, resource: Resource): ReadableSpan {
  const context = (spanId: string) => ({ traceId: record.traceId, spanId, traceFlags: 1 });
  return {
    name: redactSecrets({ input: record.name }), kind: SpanKind.INTERNAL, spanContext: () => context(record.spanId),
    ...(record.parentSpanId === null ? {} : { parentSpanContext: context(record.parentSpanId) }),
    startTime: time(record.at), endTime: time(record.at + record.durationMs), duration: time(record.durationMs),
    status: spanStatus(record),
    attributes: spanAttributes(record), links: [], events: [], ended: true, resource, instrumentationScope: SCOPE,
    droppedAttributesCount: 0, droppedEventsCount: 0, droppedLinksCount: 0,
  };
}

/** One record is one measurement, so a counter is sent as the amount added, not a running total. */
function metric(record: ExportedMetric) {
  const d = record.dimensions ?? {};
  const point = {
    startTime: time(record.at), endTime: time(record.at),
    attributes: attributes({
      ...common(record), agentId: d.agentId, provider: d.provider, model: d.model, toolName: d.toolName,
      operation: d.operation, route: d.route, jobName: d.jobName, outcome: d.outcome, origin: d.origin,
    }),
  };
  const descriptor = { name: record.name, description: '', unit: record.unit ?? '', valueType: ValueType.DOUBLE, advice: {} };
  const shared = { descriptor, aggregationTemporality: AggregationTemporality.DELTA };
  const { value } = record;
  if (record.type === 'histogram') {
    const histogram = { count: 1, sum: value, min: value, max: value, buckets: { boundaries: [], counts: [1] } };
    return { ...shared, dataPointType: DataPointType.HISTOGRAM, dataPoints: [{ ...point, value: histogram }] };
  }
  const dataPoints = [{ ...point, value }];
  return record.type === 'counter'
    ? { ...shared, dataPointType: DataPointType.SUM, isMonotonic: value >= 0, dataPoints }
    : { ...shared, dataPointType: DataPointType.GAUGE, dataPoints };
}

/** An error is a log record holding the OpenTelemetry exception attributes. */
function log(record: ExportedError, resource: Resource) {
  const message = masked(record.message);
  return {
    hrTime: time(record.at), hrTimeObserved: time(record.at), severityNumber: 17, severityText: 'ERROR',
    body: message ?? record.type, resource, instrumentationScope: SCOPE, droppedAttributesCount: 0,
    ...(record.traceId === null ? {} : { spanContext: { traceId: record.traceId, traceFlags: 1 } }),
    attributes: attributes({
      ...common(record), 'exception.type': record.type, 'exception.message': message,
      'exception.stacktrace': masked(record.stack), 'error.code': record.code, 'error.group_id': record.groupId,
      'error.origin': record.origin,
    }),
  };
}

const LOG_SEVERITY = { debug: 5, info: 9, warn: 13, error: 17 } as const;

function monitoringLog(record: MonitoringLogRecord, resource: Resource) {
  return {
    hrTime: time(record.at), hrTimeObserved: time(record.at),
    severityNumber: LOG_SEVERITY[record.level], severityText: record.level.toUpperCase(),
    body: redactErrorText({ text: record.message }).slice(0, 8192),
    attributes: attributes({ subsystem: exportSafeName(record.subsystem) }),
    resource, instrumentationScope: SCOPE, droppedAttributesCount: 0,
  };
}

const of = <Kind extends ExportedRecord['kind']>(batch: readonly ExportedRecord[], kind: Kind) =>
  batch.filter((record): record is Extract<ExportedRecord, { kind: Kind }> => record.kind === kind);

/** The requests one batch needs: a path and an encoded body for each signal that has records. */
function requests(batch: readonly ExportedRecord[], resource: Resource): readonly (readonly [string, Uint8Array | undefined])[] {
  const [spans, metrics, errors] = [of(batch, 'span'), of(batch, 'metric'), of(batch, 'error')];
  const out: (readonly [string, Uint8Array | undefined])[] = [];
  if (spans.length > 0) out.push(['/v1/traces', JsonTraceSerializer.serializeRequest(spans.map(record => span(record, resource)))]);
  if (metrics.length > 0) {
    const data = { resource, scopeMetrics: [{ scope: SCOPE, metrics: metrics.map(metric) }] } as ResourceMetrics;
    out.push(['/v1/metrics', JsonMetricsSerializer.serializeRequest(data)]);
  }
  if (errors.length > 0) {
    const records = errors.map(record => log(record, resource));
    out.push(['/v1/logs', JsonLogsSerializer.serializeRequest(records as unknown as Parameters<typeof JsonLogsSerializer.serializeRequest>[0])]);
  }
  return out;
}

async function secret(ref: string, resolve: Resolve): Promise<string> {
  const value = await resolve(ref).catch(() => undefined);
  if (value === undefined || value === '') throw new Error('The stored export secret could not be read.');
  return value;
}

/** Read at each send, so a changed or removed secret takes effect at once. A target's own
 * `authorization` header wins over `credentialRef`, which is otherwise sent as a bearer token. */
async function headers(target: ObservabilityExportTarget, resolve: Resolve): Promise<Record<string, string>> {
  const out: Record<string, string> = { 'content-type': 'application/json' };
  for (const [name, header] of Object.entries(target.headers ?? {})) {
    out[name.toLowerCase()] = 'value' in header ? header.value : await secret(header.credentialRef, resolve);
  }
  if (target.credentialRef !== null && out['authorization'] === undefined) {
    const value = await secret(target.credentialRef, resolve);
    out['authorization'] = AUTH_SCHEME.test(value) ? value : `Bearer ${value}`;
  }
  return out;
}

/** Fixed text only: a transport error can hold the address, and a response body what was sent. */
async function post(send: typeof globalThis.fetch, url: string, init: RequestInit): Promise<void> {
  let response: Response;
  try {
    response = await send(url, { ...init, method: 'POST', redirect: 'error' });
  } catch {
    throw new Error('The export request did not reach the service.');
  }
  await response.body?.cancel().catch(() => {});
  if (!response.ok) {
    throw Object.assign(new Error(`The export service answered with status ${response.status}.`), { statusCode: response.status });
  }
}

/** The one setting this exporter knows. An unknown name is refused, so a secret cannot be saved there. */
function serviceName(options: ObservabilityExportTarget['options'] = {}): string {
  const { serviceName: name = 'unknown_service', ...unknown } = options;
  if (Object.keys(unknown).length > 0 || exportSafeName(name) === undefined) {
    throw new TypeError('The only export option is serviceName, a short name without spaces.');
  }
  return name;
}

/** Makes the exporter for `createObservabilityServer`'s `exporter` option.
 * @throws TypeError An unknown option, or a `serviceName` that is not a name. */
export function createOtlpExporter(
  { target, resolveCredential }: Parameters<ObservabilityExporterFactory>[0],
  { fetch: send = globalThis.fetch }: OtlpExporterDependencies = {},
): ObservabilityExporter & MonitoringLogExporter {
  const resource = resourceFromAttributes({ [ATTR_SERVICE_NAME]: serviceName(target.options) });
  const base = trimCharsEnd({ text: target.endpoint, chars: '/' });
  const closed = new AbortController();
  return {
    providerId: 'otlp',
    async export(batch) {
      const signed = await headers(target, resolveCredential);
      // Each signal is sent even when another is refused, so a collector without /v1/metrics still
      // gets the errors. Nothing is sent twice: the caller drops a failed batch.
      const results = await Promise.allSettled(requests(batch, resource).map(([path, bytes]) =>
        post(send, `${base}${path}`, { headers: signed, body: new TextDecoder().decode(bytes), signal: closed.signal })));
      const refused = results.find(result => result.status === 'rejected');
      if (refused !== undefined) throw refused.reason;
    },
    async exportLogs({ records }) {
      // Hosts call this explicitly for logs admitted by their export policy.
      if (records.length === 0) return;
      const logs = records.map(record => monitoringLog(record, resource));
      const body = JsonLogsSerializer.serializeRequest(logs as unknown as Parameters<typeof JsonLogsSerializer.serializeRequest>[0]);
      await post(send, `${base}/v1/logs`, { headers: await headers(target, resolveCredential), body: new TextDecoder().decode(body), signal: closed.signal });
    },
    async shutdown() { closed.abort(); },
  };
}
