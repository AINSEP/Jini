/** What a person typed leaves through neither exporting adapter, whichever input carries it. */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createTransport } from '@sentry/node';
import { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { OBSERVABILITY_CONTEXT, withHost } from './observability-host.js';
import { InMemorySpanExporter, createPort } from './otel-fakes.js';
import { createSentryObservabilityAdapter } from '../observability-sentry/sentry.js';
import { createOpenTelemetryProvider } from '../observability-opentelemetry/index.js';

const PRIVATE = [
  'ghp_abcdefghijklmnopqrstuvwxyz0123456789', // a secret
  'Please summarise my medical letter', // a prompt
  'sam@example.com',
  '12 Harbour Street, Springfield',
];

function attributesFrom(text: string): Record<string, string> {
  const names = ['unlisted', 'jobName', 'model', 'toolName', 'route', 'http.route', 'db.table', 'agent.run.id', 'http.request_id', 'gen_ai.agent.name'];
  return { [text]: 'value', ...Object.fromEntries(names.map(name => [name, text])) };
}

/** Every input a person's text could reach. The route template is left out: the router writes it. */
function useEveryInput(port: ObservabilityPort, text: string): void {
  const attributes = attributesFrom(text);
  const error = Object.assign(new Error(text, { cause: new Error(text) }), { code: text, name: text });
  const encoded = encodeURIComponent(text);
  port.reportError({ error, context: { operation: text, attributes, incidentId: text, label: text } });
  port.reportError({ error, context: { operation: 'jobs.run', attributes } });
  port.trackOperation({ name: text, attributes }).end({ outcome: text, failed: true, attributes });
  port.recordFinished?.({ kind: text, name: text, startedAt: 0, durationMs: 1, outcome: text, failed: true, attributes });
  port.trackRequest({ method: 'GET', path: `/x/${encoded}?q=${encoded}` }, { requestId: text }).end({ statusCode: 500, routePattern: 'unmatched' });
  port.trackDbQuery({ system: 'sqlite' }).end({ operation: text, table: text, error });
  port.trackOutboundCall({ method: 'GET', url: `https://user:${encoded}@host.invalid/${encoded}?q=${encoded}` }).end({ statusCode: 500, error });
  port.trackAgentRun({ runId: text }, { conversationId: text, agentName: text })
    .end({ status: 'failed', error, usage: { inputTokens: 1, outputTokens: 1 } });
}

function assertNothingPrivate(sent: string): void {
  for (const text of PRIVATE) {
    for (const form of [text, encodeURIComponent(text)]) assert.equal(sent.includes(form), false, form);
  }
}

test('the Sentry adapter sends none of it, with every AI field allowed', async () => {
  const bodies: string[] = [];
  const transport = (options: Parameters<typeof createTransport>[0]) => createTransport(options, async request => {
    bodies.push(String(request.body));
    return { statusCode: 200 };
  });
  const { port, dispose } = createSentryObservabilityAdapter(
    { config: { enabled: true, dsn: 'https://public@sentry.invalid/1', tracesSampleRate: 1 }, context: OBSERVABILITY_CONTEXT },
    { exportEnabled: true, transport, aiFields: { model: true, toolNames: true, tokens: true } },
  );
  for (const text of PRIVATE) useEveryInput(port, text);
  await dispose();
  assert.ok(bodies.length > 0);
  assertNothingPrivate(bodies.join('\n'));
});

test('the OpenTelemetry spans carry none of it, with every AI field allowed', () => {
  const exporter = new InMemorySpanExporter();
  const port = createPort({ enabled: true, serviceName: 'svc', tracerName: 'svc.tracer', endpoint: 'http://collector.invalid/v1/traces' },
    exporter, { aiFields: { model: true, toolNames: true, tokens: true } });
  for (const text of PRIVATE) useEveryInput(port, text);
  assert.ok(exporter.getFinishedSpans().length > 0);
  assertNothingPrivate(JSON.stringify(exporter.getFinishedSpans()));
});

test('the OpenTelemetry metric labels carry none of it', async () => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000, exportTimeoutMillis: 5000 });
  const config = { serviceName: 'svc', tracerName: 'svc.tracer', endpoint: 'https://collector.invalid/otlp', auth: 'none' };
  const { port, dispose } = createOpenTelemetryProvider(config, withHost({ exportEnabled: true, spanProcessors: [], metricReaders: [reader] }));
  try {
    for (const text of PRIVATE) await port.metric({ name: 'jobs', value: 1 }, { kind: 'counter', attributes: attributesFrom(text) });
    await reader.forceFlush();
    const sent = exporter.getMetrics().flatMap(batch => batch.scopeMetrics);
    assert.ok(sent.length > 0);
    assertNothingPrivate(JSON.stringify(sent));
  } finally { await dispose({}); }
});
