/** The Sentry provider plugin against the real SDK (recording transport, `.invalid` DSN: no network). */
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { NodeClient, createTransport, getCurrentScope } from "@sentry/node";
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { combineObservabilityPorts } from '@jini-ai/observability';
import { createTracker } from '@jini-ai/observability/node';
import { OBSERVABILITY_CONTEXT, hostScope, withHost } from './observability-host.js';
import { createOtelObservabilityAdapter as rawOtelAdapter } from '../observability-opentelemetry/opentelemetry.js';

import { createSentryObservabilityAdapter as sentryAdapter, type SentryConfigEnabled } from "../observability-sentry/sentry.js";

/** The host binds diagnostics' helpers and a span scope; these tests bind the real ones the same way. */
// Correlation tests need real spans, while the independent metrics exporter belongs to its own suite.
/** In-memory span processors mean "no network"; without explicit metric readers the adapter would also build a real
 * OTLP metric reader against the fixture collector.invalid and flush it (with retry backoff) on dispose, which pushed
 * the composed-tracker test past 5s. An empty reader list is the adapter's own "no metrics I/O" seam. */
const createOtelObservabilityAdapter = (required: { config: Parameters<typeof rawOtelAdapter>[0]["config"] }, options: Parameters<typeof rawOtelAdapter>[1] = {}) =>
  rawOtelAdapter({ ...required, context: OBSERVABILITY_CONTEXT, scope: hostScope() }, options.spanProcessors ? { metricReaders: [], ...options } : options);
const CONFIG: SentryConfigEnabled = { enabled: true, dsn: "https://public@sentry.invalid/1", tracesSampleRate: 1 };
const createSentryObservabilityAdapter = (required: { config: SentryConfigEnabled }, options: Parameters<typeof sentryAdapter>[1] = {}) =>
  sentryAdapter({ ...required, context: OBSERVABILITY_CONTEXT }, { exportEnabled: true, ...options });
const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

test.each(['ftp://public@sentry.invalid/123', 'https://%ZZ@sentry.invalid/123'])
('a borrowed client advertises no crash upload for an unusable DSN %s', async dsn => {
  const close = vi.fn(async () => true);
  const resource = createSentryObservabilityAdapter({ config: { ...CONFIG, dsn } }, {
    client: { close, getOptions: () => ({}) } as never,
    nativeCrashUpload: true,
  });
  try { assert.equal(Object.hasOwn(resource.port, 'crashUpload'), false); }
  finally { await resource.dispose(); }
  assert.equal(close.mock.calls.length, 0);
});

type Item = { type: string; payload: Record<string, any> };
function recordingTransport() {
  const items: Item[] = [];
  const transport = (options: Parameters<typeof createTransport>[0]) => createTransport(options, async (request) => {
    const lines = String(request.body).split("\n").filter(Boolean);
    for (let i = 1; i + 1 < lines.length; i += 2) items.push({ type: JSON.parse(lines[i]!).type, payload: JSON.parse(lines[i + 1]!) });
    return { statusCode: 200 };
  });
  return { items, transport };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 50));

test('revoked Sentry pending spans and queued errors are dropped while a fresh client still sends', async () => {
  const { items, transport } = recordingTransport();
  for (const revoked of [true, false]) {
    const retirement = new AbortController();
    const resource = createSentryObservabilityAdapter({ config: CONFIG }, { transport, signal: retirement.signal });
    let resume!: () => void;
    const enrichment = new Promise<void>(resolve => { resume = resolve; });
    const original = NodeClient.prototype.captureException;
    // Stall real SDK event processing before transport, rather than trying to recall an in-flight send.
    const capture = vi.spyOn(NodeClient.prototype, 'captureException').mockImplementation(function (this: NodeClient, ...args) {
      this.addEventProcessor(async event => { await enrichment; return event; });
      return original.apply(this, args);
    });
    try {
      const operation = resource.port.trackOperation({ name: revoked ? 'revoked' : 'fresh' });
      // The code, not the message, is what tells the two apart at the other end.
      resource.port.reportError({ error: Object.assign(new Error('failure'), { code: revoked ? 'revoked' : 'fresh' }), context: { operation: 'fixture' } });
      if (revoked) retirement.abort();
      operation.end({ outcome: 'completed', failed: false });
    } finally { resume(); await resource.dispose(); capture.mockRestore(); }
  }
  assert.deepEqual(items.filter(item => item.type === 'event').map(item => item.payload.tags['error.code']), ['fresh']);
  assert.deepEqual(items.filter(item => item.type === 'transaction').map(item => item.payload.transaction), ['fresh']);
});

test('a composed tracker correlates Sentry errors to the actual active OTel span only', async () => {
  const { items, transport } = recordingTransport();
  const sentry = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  const exporter = new InMemorySpanExporter();
  const otel = createOtelObservabilityAdapter({ config: {
    enabled: true, serviceName: 'fixture', tracerName: 'fixture', endpoint: 'https://collector.invalid/v1/traces',
  } }, { exportEnabled: true, spanProcessors: [new SimpleSpanProcessor(exporter)] });
  try {
    const tracker = createTracker({ observability: combineObservabilityPorts({ ports: [sentry.port, otel.port] }) });
    await tracker.trace({ name: 'site.publish', run: async () => {
      await Promise.resolve();
      tracker.error({ error: new Error('inside') }, { context: { operation: 'site.publish' } });
    } });
    const span = exporter.getFinishedSpans().find(value => value.name === 'site.publish')!;
    const ids = span.spanContext();
    tracker.error({ error: new Error('outside') }, { context: { operation: 'site.publish' } });
    await sentry.dispose();
    const events = items.filter(item => item.type === 'event');
    assert.equal(events.length, 2);
    assert.deepEqual(events[0]!.payload.contexts.otel, { trace_id: ids.traceId, span_id: ids.spanId });
    assert.equal(events[1]!.payload.contexts.otel, undefined);
  } finally { await Promise.all([sentry.dispose(), otel.dispose()]); }
});

test('an OTel correlation context is explicit and independent of the Sentry trace', async () => {
  const { items, transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  const operation = port.trackOperation({ name: 'site.publish' });
  const ids = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
  operation.run(() => port.reportError({ error: new Error('publish failed'), context: { operation: 'site.publish', trace: ids } }));
  operation.end({ outcome: 'failed', failed: true });
  port.reportError({ error: new Error('outside'), context: { operation: 'site.publish' } });
  await dispose();
  const events = items.filter(item => item.type === 'event');
  assert.equal(events.length, 2);
  assert.deepEqual(events[0]!.payload.contexts.otel, { trace_id: ids.traceId, span_id: ids.spanId });
  assert.notEqual(events[0]!.payload.contexts.trace.trace_id, ids.traceId);
  assert.equal(events[1]!.payload.contexts.otel, undefined);
});

test('memory diagnostic severity is a warning in the destination envelope', async () => {
  const { items, transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  port.reportError({ error: new Error('process memory growth'), context: {
    operation: 'desktop.memory_growth', level: 'warning', attributes: { process: 'renderer', rss_0_mb: 1000, rss_1_mb: 1300 },
  } });
  await dispose();
  const events = items.filter(item => item.type === 'event');
  assert.equal(events.length, 1);
  assert.equal(events[0]!.payload.level, 'warning');
  assert.deepEqual(events[0]!.payload.contexts.operation, { process: 'renderer' }, 'a name outside the closed list is not sent');
});

test("obs2 #1: a credential-shaped error code never reaches Sentry; the type reads as the class", async () => {
  const { items, transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  assert.equal(port.supportsMetric, false);
  const code = "AKIA" + "A".repeat(16);
  port.reportError({ error: Object.assign(new Error("request failed"), { code }), context: { operation: "tool.call" } });
  await flush(); await dispose();
  const events = items.filter((item) => item.type === "event");
  assert.equal(events.length, 1);
  // An unapproved (credential-shaped) code is never printed: the label falls back to the class.
  assert.equal(events[0]?.payload.exception.values[0].type, "Error");
  assert.ok(!JSON.stringify(items).includes(code));
});

test("review #4: independent operations start distinct traces; a nested one shares its parent's", async () => {
  const { items, transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  const a = port.trackOperation({ name: "tool.call" });
  a.run(() => port.trackOperation({ name: "inner" }).end({ outcome: "completed", failed: false }));
  a.end({ outcome: "completed", failed: false });
  port.trackOperation({ name: "tool.call" }).end({ outcome: "completed", failed: false });
  await flush(); await dispose();
  const traces = items.filter((i) => i.type === "transaction").map((i) => i.payload.contexts.trace.trace_id);
  assert.equal(traces.length, 2);
  assert.notEqual(traces[0], traces[1]);
  const first = items.find((i) => i.type === "transaction")!.payload;
  assert.deepEqual(first.spans.map((s: { trace_id: string }) => s.trace_id), [traces[0]]);
});

test("review #5: the adapter neither sets the process async-context strategy nor turns on channel injection, yet still delivers", async () => {
  const carrier = (globalThis as { __SENTRY__?: Record<string, { acs?: unknown }> }).__SENTRY__;
  const before = JSON.stringify(Object.keys(carrier ?? {}).map((k) => [k, Boolean(carrier?.[k]?.acs)]));
  const { items, transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  const after = JSON.stringify(Object.keys((globalThis as any).__SENTRY__ ?? {}).map((k) => [k, Boolean((globalThis as any).__SENTRY__[k]?.acs)]));
  assert.equal(after, before);
  const error = new Error(`token ${SECRET}`); error.name = SECRET;
  port.reportError({ error, context: { operation: "tool.call", attributes: { "tool.id": SECRET } } });
  await flush(); await dispose();
  assert.equal(items.filter((i) => i.type === "event").length, 1);
  assert.ok(!JSON.stringify(items).includes(SECRET));
  assert.equal(getCurrentScope().getClient(), undefined);
});

test("review #5: a host-owned client is reused and left open by dispose", async () => {
  const { transport } = recordingTransport();
  let closed = 0;
  const hostClient = { close: async () => { closed += 1; return true; }, getOptions: () => ({}) } as never;
  const { dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport, client: hostClient });
  await dispose();
  assert.equal(closed, 0);
});

test("review #6: repeated private clients deliver, close and release only their own beforeExit listeners", async () => {
  const hostBeforeExit = vi.fn();
  process.on("beforeExit", hostBeforeExit);
  const baseline = process.listeners("beforeExit");
  const close = vi.spyOn(NodeClient.prototype, 'close');
  const init = vi.spyOn(NodeClient.prototype, 'init');
  try {
    for (let i = 0; i < 5; i += 1) {
      const { items, transport } = recordingTransport();
      const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
      try {
        // Sentry 11.6's constructor adds log/metric flush listeners even without init().
        // Those client-owned hooks must leave the host's listeners intact and close must
        // release both; init() would also replace the host's async-context strategy.

        // The constructor registers one flush listener even without init(). Closing
        // must remove it without disturbing the host listeners.
        const listeners = process.listeners("beforeExit");
        assert.deepEqual(listeners.slice(0, baseline.length), baseline);
        assert.equal(listeners.length, baseline.length + 1);
        assert.equal(new Set(listeners).size, new Set(baseline).size + 1);
        port.reportError({ error: Object.assign(new Error('failure'), { code: `lifecycle-${i}` }), context: { operation: 'fixture.lifecycle' } });
      } finally { await dispose(); }
      assert.deepEqual(items.filter(item => item.type === 'event').map(item => item.payload.tags['error.code']), [`lifecycle-${i}`]);
      assert.deepEqual(process.listeners("beforeExit"), baseline);
      assert.equal(close.mock.calls.length, i + 1);
      assert.equal(close.mock.calls[i]?.[0], 2_000);
    }
    assert.equal(init.mock.calls.length, 0);
    assert.equal(new Set(close.mock.instances).size, 5, 'each private client must be closed');
    assert.equal(hostBeforeExit.mock.calls.length, 0, 'disposing a client must not invoke host hooks');
  } finally {
    close.mockRestore(); init.mockRestore();
    process.off("beforeExit", hostBeforeExit);
  }
});

test('a tagged incident exports its label, ID, frames and masked message, without the computer name', async () => {
  const { items, transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  const error = new Error(`Export failed for jo@example.com (+1 415 555 0134) reading /Users/private-home/site.json with ${SECRET}`);
  port.reportError({ error, context: { operation: 'site.export', incidentId: 'ERR-1111-2222-3333-4444', label: 'TypeError' } });
  await dispose();
  const events = items.filter(item => item.type === 'event');
  assert.equal(events.length, 1, 'one incident produces one event');
  const exception = events[0]!.payload.exception.values[0];
  assert.equal(exception.type, 'TypeError', 'the supplied label is the exception type');
  assert.equal(events[0]!.payload.tags['incident.id'], 'ERR-1111-2222-3333-4444');
  assert.match(exception.value, /^Export failed for .* reading ~\/site\.json with /, 'the rest of the message stays readable');
  assert.ok(exception.stacktrace.frames.length > 0, 'original stack frames remain available');
  for (const hidden of ['jo@example.com', '415 555 0134', 'private-home', SECRET]) {
    assert.equal(JSON.stringify(events[0]).includes(hidden), false, hidden);
  }
  assert.equal(events[0]!.payload.server_name, undefined, 'a computer name often holds a person\'s name');
});

test('Sentry operation traceIds belong to that tracker outside its active scope', async () => {
  const { items, transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  const operation = port.trackOperation({ name: 'site.export' });
  const other = port.trackOperation({ name: 'other' });
  const ids = other.run(() => operation.traceIds?.());
  operation.end({ outcome: 'completed', failed: false });
  other.end({ outcome: 'completed', failed: false });
  await dispose();
  const span = items.find(item => item.type === 'transaction' && item.payload.transaction === 'site.export')!.payload.contexts.trace;
  assert.deepEqual(ids, { traceId: span.trace_id, spanId: span.span_id }, 'the tracker returns its own span IDs');
});

test('OTel operation traceIds belong to that tracker outside its active scope', async () => {
  const exporter = new InMemorySpanExporter();
  const resource = createOtelObservabilityAdapter({ config: {
    enabled: true, serviceName: 'fixture', tracerName: 'fixture', endpoint: 'https://collector.invalid/v1/traces',
  } }, { exportEnabled: true, spanProcessors: [new SimpleSpanProcessor(exporter)] });
  try {
    const operation = resource.port.trackOperation({ name: 'site.export' });
    const other = resource.port.trackOperation({ name: 'other' });
    const ids = other.run(() => operation.traceIds?.());
    operation.end({ outcome: 'completed', failed: false });
    other.end({ outcome: 'completed', failed: false });
    const span = exporter.getFinishedSpans().find(span => span.name === 'site.export')!.spanContext();
    assert.deepEqual(ids, { traceId: span.traceId, spanId: span.spanId }, 'the tracker returns its own span IDs');
  } finally { await resource.dispose(); }
});

test("operation end: settled attributes and failure status reach the transaction; a second end is ignored", async () => {
  const { items, transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  const tracker = port.trackOperation({ name: "site.publish", attributes: { "publish.target": "pages" } });
  tracker.end({ outcome: "AUTH_FAILED", failed: true, attributes: { jobName: "publish", attempt: 2 } });
  tracker.end({ outcome: "published", failed: false });
  port.trackOperation({ name: "plain" }).end({ outcome: "completed", failed: false });
  await flush(); await dispose();
  const transactions = items.filter((item) => item.type === "transaction").map((item) => item.payload.contexts.trace);
  assert.equal(transactions.length, 2);
  assert.equal(transactions[0].status, "internal_error");
  assert.equal(transactions[0].data["operation.outcome"], "AUTH_FAILED");
  assert.equal(transactions[0].data.jobName, "publish");
  assert.equal(transactions[0].data.attempt, undefined);
  assert.equal(transactions[0].data["publish.target"], undefined);
  assert.equal(transactions[1].status, "ok");
});

test("an error reported inside an operation's run() is attached to it; a non-Error value is reported by type with no stack", async () => {
  const { items, transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  const tracker = port.trackOperation({ name: "outbox.deliver" });
  tracker.run(() => port.reportError({ error: "plain string failure", context: { operation: "outbox.deliver", attributes: { jobName: "entry.updated", "event.name": "entry.updated" } } }));
  tracker.end({ outcome: "error", failed: true });
  await flush(); await dispose();
  const [event] = items.filter((item) => item.type === "event");
  assert.equal(event?.payload.exception.values[0].type, "string");
  assert.equal(event?.payload.contexts.operation.jobName, "entry.updated");
  assert.equal(event?.payload.contexts.operation["event.name"], undefined);
  assert.equal(event?.payload.contexts.trace.trace_id, items.find((item) => item.type === "transaction")!.payload.contexts.trace.trace_id);
});

test("a broken SDK call inside reportError never throws, and a failing close is swallowed", async () => {
  const baseline = process.listeners("beforeExit");
  const { transport } = recordingTransport();
  const { port, dispose } = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  const hostile = new Error("x");
  Object.defineProperty(hostile, "message", { get() { throw new Error("hostile"); } });
  assert.doesNotThrow(() => port.reportError({ error: hostile, context: { operation: "x" } }));
  const close = vi.spyOn(NodeClient.prototype, "close").mockRejectedValueOnce(new Error("close failed"));
  let calls = 0;
  try { await dispose(); calls = close.mock.calls.length; } finally {
    const client = close.mock.contexts[0] as NodeClient | undefined;
    close.mockRestore();
    // The rejected mock skipped SDK teardown, including its process hook.
    await client?.close(2_000);
  }
  assert.deepEqual(process.listeners("beforeExit"), baseline);
  assert.equal(calls, 1);
});

test("plugin factory: validates its card input, defaults to errors only, and reuses a host-owned client", async () => {
  const { default: plugin, createSentryProvider } = await import("../observability-sentry/index.js");
  const registered: unknown[] = [];
  plugin.definition.setup({ providers: { register: (value: unknown) => { registered.push(value); } } } as never);
  assert.deepEqual(registered, [{ contract: "observability", id: "sentry", contractVersion: 1, factory: createSentryProvider }]);
  for (const [input, message] of [
    [{}, "dsn must be a non-empty string"], [{ dsn: " " }, "dsn must be a non-empty string"], [{ dsn: 3 }, "dsn must be a non-empty string"],
    [{ dsn: CONFIG.dsn, environment: 1 }, "environment must be a string"],
    [{ dsn: CONFIG.dsn, tracesSampleRate: 2 }, "tracesSampleRate must be within 0..1"], [{ dsn: CONFIG.dsn, tracesSampleRate: -0.1 }, "tracesSampleRate must be within 0..1"],
    [{ dsn: CONFIG.dsn, tracesSampleRate: "1" }, "tracesSampleRate must be within 0..1"], [{ dsn: CONFIG.dsn, tracesSampleRate: Number.NaN }, "tracesSampleRate must be within 0..1"],
  ] as const) assert.throws(() => createSentryProvider(input as Record<string, unknown>, withHost()), { name: "TypeError", message });
  const { items, transport } = recordingTransport();
  const resource = createSentryProvider({ dsn: ` ${CONFIG.dsn} `, environment: "production" }, withHost({ exportEnabled: true, transport }));
  resource.port.trackOperation({ name: "unsampled" }).end({ outcome: "completed", failed: false });
  resource.port.reportError({ error: new Error("boom"), context: { operation: "x" } });
  await flush(); await resource.dispose({});
  assert.deepEqual(items.map((item) => item.type), ["event"], "rate 0: errors are sent, operations are not sampled");
  assert.equal(items[0]?.payload.environment, "production");
  let closed = 0;
  const hosted = createSentryProvider({ dsn: CONFIG.dsn }, withHost({ client: { close: async () => { closed += 1; return true; }, getOptions: () => ({}) } }));
  await hosted.dispose({});
  assert.equal(closed, 0);
});

test("without a test transport the private client uses the SDK's own transport (nothing sent when idle)", async () => {
  const { dispose } = createSentryObservabilityAdapter({ config: CONFIG });
  await dispose();
});

test("site attribution: every exception and transaction carries the host's attributes as tags; a blank environment defaults to deployment.environment", async () => {
  const { createSentryProvider } = await import("../observability-sentry/index.js");
  const attribution = { attributes: { "tovu.site.id": "uuid-of-site-b", "tovu.site.slug": "site-b", "deployment.environment": "desktop", "tovu.project.id": "project-x" } };
  const { items, transport } = recordingTransport();
  const resource = createSentryProvider({ dsn: CONFIG.dsn, release: 'tovu@1.2.3+abcdef0', environment: "", tracesSampleRate: 1, attribution }, withHost({ exportEnabled: true, transport }));
  const tracker = resource.port.trackOperation({ name: "site.publish" });
  tracker.run(() => resource.port.reportError({ error: new Error("inside"), context: { operation: "site.publish" } }));
  tracker.end({ outcome: "completed", failed: false });
  resource.port.reportError({ error: new Error("outside"), context: { operation: "x" } });
  await flush(); await resource.dispose({});
  const sent = items.filter((item) => item.type === "event" || item.type === "transaction");
  assert.deepEqual(sent.map((item) => item.type).sort(), ["event", "event", "transaction"]);
  for (const item of sent) {
    assert.deepEqual({ ...item.payload.tags, operation: undefined }, { ...attribution.attributes, operation: undefined }, `${item.type} carries the site tags`);
    assert.equal(item.payload.environment, "desktop");
    assert.equal(item.payload.release, 'tovu@1.2.3+abcdef0');
  }
  // An explicit card environment wins over the host's deployment environment.
  const second = recordingTransport();
  const explicit = createSentryProvider({ dsn: CONFIG.dsn, environment: "staging", attribution }, withHost({ exportEnabled: true, transport: second.transport }));
  explicit.port.reportError({ error: new Error("boom"), context: { operation: "x" } });
  await flush(); await explicit.dispose({});
  assert.equal(second.items[0]?.payload.environment, "staging");
  assert.equal(second.items[0]?.payload.tags["tovu.site.id"], "uuid-of-site-b");
  assert.throws(() => createSentryProvider({ dsn: CONFIG.dsn, attribution: { attributes: { n: 1 } } }, withHost()), { name: "TypeError" });
});

test('release reaches the private client and delivered event without global initialization or default integrations', async () => {
  const { createSentryProvider } = await import('../observability-sentry/index.js');
  const { items, transport } = recordingTransport();
  const options = vi.spyOn(NodeClient.prototype, 'getOptions');
  const init = vi.spyOn(NodeClient.prototype, 'init');
  const previousClient = getCurrentScope().getClient();
  try {
    const resource = createSentryProvider({ dsn: CONFIG.dsn, release: 'fixture-app@1.2.3' }, withHost({ exportEnabled: true, transport }));
    try {
      resource.port.reportError({ error: new Error('fixture failure'), context: { operation: 'fixture' } });
      await flush();
      const clientOptions = options.mock.results.flatMap(result => result.type === 'return' ? [result.value] : [])
        .find(value => value.release === 'fixture-app@1.2.3');
      assert.equal(clientOptions?.release, 'fixture-app@1.2.3');
      // Sentry 11.6's ServerRuntimeClient adds this internal integration even to an empty list.
      // It is set up by init(), which this private client must never call.
      assert.deepEqual(clientOptions?.integrations.map(integration => integration.name), ['SpanStreaming']);
      assert.equal(clientOptions?.enableRuntimeChannelInjection, false);
      assert.equal(init.mock.calls.length, 0);
      assert.equal(getCurrentScope().getClient(), previousClient);
    } finally { await resource.dispose({}); }
    assert.deepEqual(items.filter(item => item.type === 'event').map(item => item.payload.release), ['fixture-app@1.2.3']);
    assert.throws(() => createSentryProvider({ dsn: CONFIG.dsn, release: 42 }, withHost()), { name: 'TypeError', message: 'release must be a string' });
  } finally { options.mockRestore(); init.mockRestore(); }
});

test.each([
  'https://public@sentry.invalid/123',
  'https://public:fixture-secret@sentry.invalid/prefix/123',
  'http://public@localhost:9000/123',
  'not-a-url',
])('offers no native crash upload, which would send process memory, unless the host asks, for %s', async dsn => {
  assert.equal(Object.hasOwn(createNoopObservabilityPort({}), 'crashUpload'), false);
  const { items, transport } = recordingTransport();
  const resource = createSentryObservabilityAdapter({ config: { ...CONFIG, dsn } }, { transport, exportEnabled: true });
  try { assert.equal(Object.hasOwn(resource.port, 'crashUpload'), false); }
  finally { await resource.dispose(); }
  assert.deepEqual(items, []);
});

test('a host that asks gets the native crash upload address, and only when it may export', async () => {
  const where = { release: '1.2.3', environment: 'desktop' };
  for (const exportEnabled of [true, false]) {
    const { transport } = recordingTransport();
    const resource = createSentryObservabilityAdapter({ config: CONFIG }, { transport, exportEnabled, nativeCrashUpload: true });
    try {
      assert.deepEqual(resource.port.crashUpload?.(where), exportEnabled
        ? { submitURL: 'https://sentry.invalid/api/1/minidump/?sentry_key=public', globalExtra: { sentry: JSON.stringify(where) } }
        : undefined);
    } finally { await resource.dispose(); }
  }
});

test.each(['non-Error', 'stackless Error'])('an incident with %s exports its message and ID without inventing a label or frames', async kind => {
  const stackless = new Error('private incident detail');
  delete stackless.stack;
  const error = kind === 'non-Error' ? 'private incident detail' : stackless;
  const { items, transport } = recordingTransport();
  const capture = vi.spyOn(NodeClient.prototype, 'captureEvent');
  const resource = createSentryObservabilityAdapter({ config: CONFIG }, { transport });
  try {
    assert.equal(resource.port.reportError({ error, context: { operation: 'site.export', incidentId: 'ERR-5555-6666' } }), undefined);
    assert.equal(capture.mock.calls.length, 1);
    assert.deepEqual(capture.mock.calls[0]![0].exception, { values: [{ value: 'private incident detail' }] });
    await resource.dispose();
    const events = items.filter(item => item.type === 'event');
    assert.equal(events.length, 1);
    assert.equal(events[0]!.payload.tags['incident.id'], 'ERR-5555-6666');
    assert.equal(events[0]!.payload.exception.values[0].value, 'private incident detail');
    assert.equal(events[0]!.payload.exception.values[0].stacktrace, undefined);
  } finally { await resource.dispose(); capture.mockRestore(); }
});

test.each([true, false])('tagged=%s exports safe frames and a masked message and cause, without frame URL data or home paths', async tagged => {
  const { items, transport } = recordingTransport();
  // An older host's helper only recognizes the attribute argument.
  const context = { ...OBSERVABILITY_CONTEXT, redactOperationAttributes: (input: Parameters<typeof OBSERVABILITY_CONTEXT.redactOperationAttributes>[0]) =>
    OBSERVABILITY_CONTEXT.redactOperationAttributes(input) };
  const { port, dispose } = sentryAdapter({ config: CONFIG, context }, { exportEnabled: true, transport });
  const id = 'ERR-1111-2222-3333-4444';
  const cause = new Error(`Disk refused the write for jo@example.com with ${SECRET}, see /Users/private-home/cause.log`);
  const original = new Error('Write failed with moss', { cause });
  original.stack = [
    'Error: Write failed with moss',
    '    at privateFunction (https://secret-user:secret-pass@host.invalid/lib/network.js?query-canary=1#fragment-canary:8:2)',
    '    at open (/Users/private-home/work/secret-folder/safe-source.js:12:3)',
    '    at call (/opt/moss.js:20:3)',
  ].join('\n');
  port.reportError({ error: original, context: {
    operation: 'site.export', attributes: { moss: 'private-attribute-key', jobName: 'known-host', 'site.label': 'moss' },
    exactSecrets: ['moss'], ...(tagged ? { incidentId: id, label: 'Error' } : {}),
  } });
  await dispose();
  const events = items.filter(item => item.type === 'event');
  assert.equal(events.length, 1);
  const body = JSON.stringify(events);
  for (const secret of ['moss', 'private-attribute-key', 'privateFunction', 'secret-user', 'secret-pass', 'query-canary', 'fragment-canary', 'private-home', 'secret-folder', 'jo@example.com', SECRET]) {
    assert.equal(body.includes(secret), false, secret);
  }
  assert.ok(body.includes('Disk refused the write for '), 'the rest of the cause arrives');
  const [exception] = events[0]!.payload.exception.values;
  assert.equal(events[0]!.payload.contexts.operation.jobName, 'known-host');
  assert.equal(exception.stacktrace.frames.some((frame: { filename?: string }) => frame.filename === 'safe-source.js'), true);
  assert.match(exception.value, /^Write failed with /);
});
