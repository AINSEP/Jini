import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { createFixedClock, createRecordingLogger, createSequenceIds } from '@jini-ai/core/errors/testing';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createErrorDescriber } from "@jini-ai/core";

import { InMemorySpanExporter, createAsyncScope, createPort } from "./otel-fakes.js";
import { createNoopObservabilityPort, isNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { combineObservabilityPorts } from "@jini-ai/observability";
import { describeReportedError } from "@jini-ai/observability";
import { errorType, redactOperationAttributes } from "@jini-ai/observability";
import type { ObservabilityConfigEnabled } from "@jini-ai/observability";
import { observabilityProviderContract } from "@jini-ai/observability";
import { createOtelObservabilityPort } from "../observability-opentelemetry/otel-port.js";

/** Feature-level operations and error reports: the two signals no transport names. */

const CONFIG: ObservabilityConfigEnabled = { enabled: true, serviceName: "svc", tracerName: "svc.ops", endpoint: "http://collector/v1/traces" };
class RepoLabelTestError extends Error {}

const SECRET = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

test("noop: trackOperation returns one shared frozen tracker and reportError does nothing", () => {
  const port = createNoopObservabilityPort({});
  const first = port.trackOperation({ name: "tool.call", attributes: { "tool.id": "a" } });
  const second = port.trackOperation({ name: "tool.call" });
  assert.equal(first, second);
  assert.equal(first.traceIds?.(), undefined, 'the noop tracker has no trace IDs');
  assert.ok(Object.isFrozen(first));
  assert.equal(first.run(() => 7), 7);
  assert.doesNotThrow(() => port.reportError({ error: new Error("x"), context: { operation: "tool.call" } }));
});

test("otel: an operation is one internal span carrying its attributes and outcome; a non-failed outcome leaves status unset", () => {
  const exporter = new InMemorySpanExporter();
  const port = createPort(CONFIG, exporter, { aiFields: { toolNames: true } });
  port.trackOperation({ name: "tool.call", attributes: { "tool.id": "pages_list" } }).end({ outcome: "denied", failed: false });
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.name, "tool.call");
  assert.equal(span?.kind, "internal");
  assert.deepEqual(span?.attributes, { "tool.id": "pages_list", "operation.outcome": "denied" });
  assert.equal(span?.status.code, "unset");
});

test("otel: a failed outcome sets error status and error.type to the outcome label; end is once-only", () => {
  const exporter = new InMemorySpanExporter();
  const tracker = createPort(CONFIG, exporter).trackOperation({ name: "tool.call" });
  tracker.end({ outcome: "timed-out", failed: true, attributes: { jobName: "publish", "tool.error_kind": "internal" } });
  tracker.end({ outcome: "completed", failed: false });
  assert.equal(exporter.getFinishedSpans().length, 1);
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.status.code, "error");
  assert.equal(span?.attributes["error.type"], "timed-out");
  assert.equal(span?.attributes["jobName"], "publish");
  assert.equal(span?.attributes["tool.error_kind"], undefined, "a name outside the closed list is not sent");
});

test.each([false, true])("otel: an operation records one completion with failed=%s despite repeated end", (failed) => {
  const metrics: unknown[] = [];
  const span = { updateName() {}, setAttribute() {}, setStatus() {}, addEvent() {}, end() {} };
  const port = createOtelObservabilityPort({ config: CONFIG, exporterFactory: { create: () => ({}) },
    tracerProviderFactory: { create: () => ({ getTracer: () => ({ startSpan: () => span }) }) },
  }, { helpers: observabilityProviderContract.context, metric: (...args) => { metrics.push(args); } });
  const tracker = port.trackOperation({ name: "tool.call" });
  assert.deepEqual(metrics, []);
  tracker.end({ outcome: failed ? "timed-out" : "completed", failed });
  tracker.end({ outcome: "completed", failed: !failed });
  assert.deepEqual(metrics, [[{ name: "operation.completed", value: 1 },
    { kind: "counter", attributes: { "operation.name": "tool.call", "operation.failed": failed ? 1 : 0 } }]]);
});

test("otel: reportError inside run() adds an exception event with a masked message to that operation's span", async () => {
  const exporter = new InMemorySpanExporter();
  const port = createPort(CONFIG, exporter, { scope: createAsyncScope(), includeExceptionText: true });
  const tracker = port.trackOperation({ name: "tool.call" });
  await tracker.run(async () => { port.reportError({ error: new TypeError(`token ${SECRET}`), context: { operation: "tool.call" } }); });
  tracker.end({ outcome: "failed", failed: true });
  const spans = exporter.getFinishedSpans();
  assert.equal(spans.length, 1);
  const attributes = spans[0]?.events[0]?.attributes;
  assert.deepEqual([spans[0]?.events.length, attributes?.["exception.type"], attributes?.["operation.name"]], [1, "TypeError", "tool.call"]);
  assert.match(String(attributes?.["exception.message"]), /^token /, "the message arrives");
  assert.match(String(attributes?.["exception.stacktrace"]), /\n\s+at /, "the stack arrives");
  assert.ok(!JSON.stringify(spans).includes(SECRET));
});

test('otel: a tagged incident inside an operation exports its label, ID, code and masked message', () => {
  const exporter = new InMemorySpanExporter();
  const port = createPort(CONFIG, exporter, { scope: createAsyncScope(), includeExceptionText: true });
  const tracker = port.trackOperation({ name: 'site.export' });
  const message = 'Export failed for jo@example.com (+1 415 555 0134) reading /Users/private-home/site.json';
  tracker.run(() => port.reportError({ error: Object.assign(new Error(message), { code: 'ENOENT' }), context: {
    operation: 'site.export', incidentId: 'ERR-1111-2222-3333-4444', label: 'TypeError',
  } }));
  tracker.end({ outcome: 'failed', failed: true });
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.events.length, 1, 'one tagged exception carries the label and incident ID');
  const attributes = span?.events[0]?.attributes;
  assert.deepEqual([attributes?.['exception.type'], attributes?.['error.code'], attributes?.['operation.name'], attributes?.['incident.id']],
    ['TypeError', 'ENOENT', 'site.export', 'ERR-1111-2222-3333-4444']);
  assert.match(String(attributes?.['exception.message']), /^Export failed for .* reading ~\/site\.json$/, 'the rest stays readable');
  for (const hidden of ['jo@example.com', '415 555 0134', 'private-home']) assert.ok(!JSON.stringify(span).includes(hidden), hidden);
});

test("otel: a string option does not enable exception text", () => {
  const exporter = new InMemorySpanExporter();
  const port = createPort(CONFIG, exporter, { includeExceptionText: "false" as unknown as boolean });
  port.reportError({ error: new TypeError("private detail"), context: { operation: "work" } });
  const attributes = exporter.getFinishedSpans()[0]?.events[0]?.attributes;
  assert.deepEqual(attributes, { "exception.type": "TypeError", "operation.name": "work" });
});

test.each([true, false, undefined])("otel: exports only allowed exception text (includeExceptionText=%s)", includeExceptionText => {
  const exporter = new InMemorySpanExporter();
  const port = createPort(CONFIG, exporter, includeExceptionText === undefined ? {} : { includeExceptionText });
  const exact = "private phrase";
  const deployment = "dep-tok-" + "Ab1".repeat(8);
  const shortPrefix = "sk-" + "z9B".repeat(6);
  const error = Object.assign(new Error(`Request failed: ${exact} ${deployment} ${shortPrefix} ${SECRET}`), { code: "ENOENT" });
  port.reportError({ error, context: { operation: "tool.call", exactSecrets: [exact] } });
  const attributes = exporter.getFinishedSpans()[0]?.events[0]?.attributes;
  assert.equal(attributes?.["error.code"], "ENOENT");
  for (const key of ["exception.message", "exception.stacktrace"]) {
    if (includeExceptionText) {
      assert.match(String(attributes?.[key]), /Request failed:/);
      for (const secret of [exact, deployment, shortPrefix, SECRET]) assert.ok(!String(attributes?.[key]).includes(secret));
    } else {
      assert.ok(!Object.hasOwn(attributes!, key));
    }
  }
});

test("otel: reportError outside any tracker is its own ended root span", () => {
  const exporter = new InMemorySpanExporter();
  createPort(CONFIG, exporter, { scope: createAsyncScope() }).reportError({ error: Object.assign(new Error("x"), { code: "ECONNRESET" }), context: { operation: "backup.run", attributes: { jobName: "nightly", "backup.kind": "full" } } });
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.name, "error backup.run");
  assert.equal(span?.status.code, "error");
  assert.equal(span?.attributes["jobName"], "nightly");
  assert.equal(span?.attributes["backup.kind"], undefined, "a name outside the closed list is left out");
  assert.equal(span?.events[0]?.attributes["exception.type"], "ECONNRESET");
});

test("otel: an incident outside its operation scope keeps explicit correlation", () => {
  const trace = { traceId: "a".repeat(32), spanId: "b".repeat(16) };
  const starts: unknown[] = [];
  const span = { updateName() {}, setAttribute() {}, setStatus() {}, addEvent() {}, end() {} };
  const port = createOtelObservabilityPort({ config: CONFIG, exporterFactory: { create: () => ({}) },
    tracerProviderFactory: { create: () => ({ getTracer: () => ({ startSpan: (_required, options) => {
      starts.push(options); return span;
    } }) }) },
  }, { helpers: observabilityProviderContract.context });
  assert.equal(port.reportError({ error: new Error("site publish failed"), context: { operation: "site.publish", trace } }), true);
  assert.deepEqual(starts, [{ link: trace }]);
});

test("otel: reportError never throws even when the span sink does", () => {
  const port = createPort(CONFIG, Object.assign(new InMemorySpanExporter(), { spans: { push() { throw new Error("exporter down"); } } }) as unknown as InMemorySpanExporter);
  assert.doesNotThrow(() => port.reportError({ error: new Error("x"), context: { operation: "op" } }));
});

test("fanout: operations and error reports reach the tracing adapter", () => {
  const exporter = new InMemorySpanExporter();
  const port = combineObservabilityPorts({ ports: [createPort(CONFIG, exporter)] });
  port.trackOperation({ name: "op" }).end({ outcome: "completed", failed: false });
  port.reportError({ error: new Error("x"), context: { operation: "op" } });
  assert.deepEqual(exporter.getFinishedSpans().map((s) => s.name), ["op", "error op"]);
});

test("describeReportedError redacts secret shapes from message and stack, and caps the message", () => {
  const described = describeReportedError({ error: new Error(`auth failed with ${SECRET} ${"x".repeat(5000)}`) });
  assert.equal(described.type, "Error");
  assert.ok(!described.message.includes(SECRET));
  assert.ok(!(described.stack ?? "").includes(SECRET));
  assert.ok(described.message.length <= 1024);
  assert.deepEqual(describeReportedError({ error: "plain" }), { type: "string", message: "plain" });
});

test("C61: redact multiline secrets before applying the stack line limit", () => {
  const error = new Error("request failed");
  const secretPrefix = "fixture-private-prefix";
  error.stack = [
    "Error: request failed",
    ...Array.from({ length: 28 }, () => "    at handler (fixture.ts:1:1)"),
    // The closing quote is on line 31: cutting at 30 leaves an unmatched secret value.
    `"password":"${secretPrefix}`,
    'fixture-private-suffix"',
  ].join("\n");

  const described = describeReportedError({ error });
  assert.equal(described.message, "request failed");
  assert.equal(typeof described.stack, "string");
  assert.equal(described.stack!.includes(secretPrefix), false);
  assert.match(described.stack!, /\[REDACTED:labeled_secret\]/);
  assert.ok(described.stack!.split("\n").length <= 30);
});

test('fan-out traceIds returns the first defined tracker IDs', async () => {
  const { combineObservabilityPorts } = await import('@jini-ai/observability');
  const noop = createNoopObservabilityPort({});
  const ids = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
  const later = { traceId: 'c'.repeat(32), spanId: 'd'.repeat(16) };
  const port = combineObservabilityPorts({ ports: [
    { ...noop, trackOperation: () => ({ run: fn => fn(), end() {} }) },
    { ...noop, activeTraceIds: () => later, trackOperation: () => ({ run: fn => fn(), end() {}, traceIds: () => ids }) },
    { ...noop, trackOperation: () => ({ run: fn => fn(), end() {}, traceIds: () => later }) },
  ] });
  assert.deepEqual(port.trackOperation({ name: 'site.export' }).traceIds?.(), ids, 'tracker IDs take precedence in live-adapter order');
});

test("combineObservabilityPorts: noop-only is the noop; one live port still delivers its signals", async () => {
  const { combineObservabilityPorts } = await import("@jini-ai/observability");
  assert.ok(isNoopObservabilityPort(combineObservabilityPorts({ ports: [createNoopObservabilityPort({}), createNoopObservabilityPort({})] })));
  const exporter = new InMemorySpanExporter();
  const port = combineObservabilityPorts({ ports: [createNoopObservabilityPort({}), createPort(CONFIG, exporter)] });
  port.trackOperation({ name: "tool.call" }).end({ outcome: "completed", failed: false });
  assert.deepEqual(exporter.getFinishedSpans().map((s) => s.name), ["tool.call"]);
});

test("recheck #2: a single live adapter is isolated too: its start, end and report throws never reach the caller", async () => {
  const { combineObservabilityPorts } = await import("@jini-ai/observability");
  const down = () => { throw new Error("adapter down"); };
  const throwsOnStart = combineObservabilityPorts({ ports: [{ ...createPort(CONFIG, new InMemorySpanExporter()), trackOperation: down, reportError: down }] });
  const fallback = throwsOnStart.trackOperation({ name: "tool.call" });
  assert.equal(fallback.run(() => "done"), "done");
  assert.doesNotThrow(() => fallback.end({ outcome: "completed", failed: false }));
  assert.doesNotThrow(() => throwsOnStart.reportError({ error: new Error("x"), context: { operation: "tool.call" } }));
  const throwsOnEnd = combineObservabilityPorts({ ports: [{ ...createPort(CONFIG, new InMemorySpanExporter()), trackOperation: () => ({ run: <T>(fn: () => T) => fn(), end: down }) }] });
  assert.doesNotThrow(() => throwsOnEnd.trackOperation({ name: "tool.call" }).end({ outcome: "completed", failed: false }));
});

test("combineObservabilityPorts: two live ports each get the operation, its nested report, and its end; a throwing reporter does not stop the other", async () => {
  const { combineObservabilityPorts } = await import("@jini-ai/observability");
  const a = new InMemorySpanExporter(); const b = new InMemorySpanExporter();
  const scopeA = createAsyncScope(); const scopeB = createAsyncScope();
  const broken = { ...createPort(CONFIG, a, { scope: scopeA }), reportError: () => { throw new Error("tracker down"); } };
  const port = combineObservabilityPorts({ ports: [broken, createPort(CONFIG, b, { scope: scopeB })] });
  const tracker = port.trackOperation({ name: "tool.call" });
  assert.equal(tracker.run(() => { port.reportError({ error: new RangeError("x"), context: { operation: "tool.call" } }); return 5; }), 5);
  tracker.end({ outcome: "failed", failed: true });
  assert.deepEqual(a.getFinishedSpans().map((s) => s.name), ["tool.call"]);
  assert.deepEqual(b.getFinishedSpans().map((s) => [s.name, s.events[0]?.attributes["exception.type"]]), [["tool.call", "RangeError"]]);
});

test("review #2: a secret in Error.name is redacted and capped in the error type (OTel export and describeReportedError)", () => {
  const error = new Error("boom"); error.name = `${SECRET}${"X".repeat(200)}`;
  const described = describeReportedError({ error });
  assert.ok(!described.type.includes(SECRET)); assert.ok(described.type.length <= 64);
  const exporter = new InMemorySpanExporter();
  createPort(CONFIG, exporter).reportError({ error, context: { operation: "tool.call" } });
  const exported = JSON.stringify(exporter.getFinishedSpans().map((s) => [s.status, s.events, s.attributes]));
  assert.ok(!exported.includes(SECRET));
});

test("obs2 #1: a credential-shaped error.code is redacted before OTel and error-tracker delivery", () => {
  const code = "AKIA" + "A".repeat(16);
  const error = Object.assign(new TypeError("request failed"), { code });
  const exporter = new InMemorySpanExporter();
  const port = createPort(CONFIG, exporter);
  port.reportError({ error, context: { operation: "tool.call" } });
  port.trackDbQuery({ system: "sqlite" }).end({ operation: "select", error });
  const label = "TypeError";
  assert.equal(describeReportedError({ error }).type, label);
  const spans = exporter.getFinishedSpans();
  assert.equal(spans.length, 2);
  for (const span of spans) {
    assert.equal(span.status.description, label);
    assert.equal(span.events[0]?.attributes["exception.type"], label);
  }
  assert.equal(spans[1]?.attributes["error.type"], label);
  assert.ok(!JSON.stringify(spans).includes(code));
});

test("error labels include package-supplied classes and codes through an injected describer", () => {
  const repoDescriber = createErrorDescriber({ codes: ["REPO_LABEL_TEST_CODE"], classes: [{ error: RepoLabelTestError, label: "RepoLabelTestError" }] });
  assert.equal(errorType({ error: new RepoLabelTestError("hidden") }, { describer: repoDescriber }), "RepoLabelTestError");
  assert.equal(errorType({ error: Object.assign(new Error("hidden"), { code: "REPO_LABEL_TEST_CODE" }) }, { describer: repoDescriber }), "REPO_LABEL_TEST_CODE");
  // Without the describer the same errors read as the built-in class label, never the package's name.
  assert.equal(errorType({ error: new RepoLabelTestError("hidden") }), "Error");
});

// Review jini-batch1 M2: host dashboards and alerts match `error.type = "ECONNREFUSED"`; the label
// keeps that shape (approved code, else fixed class label) and still never carries raw text.
test("error labels are an approved code, else the describer's class label, never the message, name or cause text", () => {
  assert.equal(errorType({ error: Object.assign(new TypeError("hidden"), { code: "ECONNRESET" }) }), "ECONNRESET");
  assert.equal(errorType({ error: Object.assign(new Error("hidden"), { code: "SQLITE_CONSTRAINT" }) }), "SQLITE_CONSTRAINT");
  assert.equal(errorType({ error: Object.assign(new Error("hidden"), { code: "UNLISTED_CODE" }) }), "Error");
  assert.equal(errorType({ error: Object.assign(new TypeError("hidden"), { code: "invalid code" }) }), "TypeError");
  const error = new Error("hidden");
  error.name = `${"x".repeat(60)} ${SECRET}`;
  assert.equal(errorType({ error }), "Error");
  assert.equal(errorType({ error: null }), "object");
  const secret = Object.assign(new Error("boom api_key=SECRETSECRETSECRETSECRET"), { code: "SECRETSECRETSECRETSECRET" });
  assert.equal(errorType({ error: secret }), "Error");
  assert.equal(errorType({ error: new TypeError("x", { cause: new Error("boom") }) }), "TypeError");
});

test("review #1: secret-shaped operation attribute strings are redacted before the SDK sees them", () => {
  const exporter = new InMemorySpanExporter();
  const port = createPort(CONFIG, exporter);
  port.trackOperation({ name: "tool.call", attributes: { "tool.id": SECRET } }).end({ outcome: "completed", failed: false, attributes: { note: SECRET } });
  port.reportError({ error: new Error("x"), context: { operation: "tool.call", attributes: { "tool.id": SECRET } } });
  assert.ok(!JSON.stringify(exporter.getFinishedSpans().map((s) => s.attributes)).includes(SECRET));
});

test("review #3: fan-out isolates each adapter's tracker creation and end; the caller never sees an adapter's throw", async () => {
  const { combineObservabilityPorts } = await import("@jini-ai/observability");
  const b = new InMemorySpanExporter(); const c = new InMemorySpanExporter();
  const throwsOnStart = { ...createPort(CONFIG, new InMemorySpanExporter()), trackOperation: () => { throw new Error("start down"); } };
  const throwsOnEnd = { ...createPort(CONFIG, b), trackOperation: () => ({ run: <T>(fn: () => T) => fn(), end: () => { throw new Error("end down"); } }) };
  const port = combineObservabilityPorts({ ports: [throwsOnStart, throwsOnEnd, createPort(CONFIG, c)] });
  const tracker = port.trackOperation({ name: "tool.call" });
  assert.equal(tracker.run(() => "done"), "done");
  assert.doesNotThrow(() => tracker.end({ outcome: "completed", failed: false }));
  assert.deepEqual(c.getFinishedSpans().map((s) => s.name), ["tool.call"]);
});

test("combineObservabilityPorts: a tracker whose run() throws before, after, or instead of its callback never blocks the work or later scopes; the callback runs exactly once", async () => {
  const { combineObservabilityPorts } = await import("@jini-ai/observability");
  const noop = createNoopObservabilityPort({});
  const scoped: string[] = [];
  const withRun = (run: <T>(fn: () => T) => T) => ({ ...noop, trackOperation: () => ({ run, end() {} }) });
  const recordingScope = withRun((fn) => { scoped.push("entered"); return fn(); });
  const cases = {
    before: withRun(() => { throw new Error("scope down"); }),
    after: withRun((fn) => { fn(); throw new Error("scope down after"); }),
    never: withRun(() => undefined as never),
  };
  for (const [name, broken] of Object.entries(cases)) {
    scoped.length = 0;
    let calls = 0;
    const port = combineObservabilityPorts({ ports: [broken, recordingScope] });
    const value = port.trackOperation({ name: "op" }).run!(() => { calls += 1; return `ok:${calls}`; });
    assert.equal(value, "ok:1", name);
    assert.equal(calls, 1, `${name}: exactly one callback execution`);
    assert.deepEqual(scoped, ["entered"], `${name}: the later scope still ran`);
  }
  // The work's own error reaches the caller unchanged, even when the scope throws on its way out.
  const failure = new Error("work failed");
  const rethrowing = withRun((fn) => { try { return fn(); } catch { throw new Error("adapter replaced the error"); } });
  const port = combineObservabilityPorts({ ports: [rethrowing, recordingScope] });
  let calls = 0;
  assert.throws(() => port.trackOperation({ name: "op" }).run!(() => { calls += 1; throw failure; }), (error) => error === failure);
  assert.equal(calls, 1);
});

test("combineObservabilityPorts: app work runs exactly once and its recorded outcome wins, whatever a tracker's run() does with the callback", async () => {
  const { combineObservabilityPorts } = await import("@jini-ai/observability");
  const noop = createNoopObservabilityPort({});
  const withRun = (run: <T>(fn: () => T) => T) => ({ ...noop, trackOperation: () => ({ run, end() {} }) });
  // A tracker that calls the callback twice must not run the app's mutation twice.
  const twice = withRun((fn) => { fn(); return fn(); });
  let calls = 0;
  const value = combineObservabilityPorts({ ports: [twice] }).trackOperation({ name: "op" }).run!(() => { calls += 1; return `ok:${calls}`; });
  assert.equal(calls, 1, "the second call replays the recorded outcome");
  assert.equal(value, "ok:1");
  // A tracker that swallows the callback's error and returns normally must not hide it from the caller.
  const failure = new Error("work failed");
  const swallowing = withRun(((fn: () => unknown) => { try { return fn(); } catch { return "swallowed"; } }) as never);
  let failing = 0;
  assert.throws(() => combineObservabilityPorts({ ports: [swallowing] }).trackOperation({ name: "op" }).run!(() => { failing += 1; throw failure; }), (error) => error === failure);
  assert.equal(failing, 1);
  // A tracker that replaces a successful result cannot change what the caller gets.
  const replacing = withRun((() => "replaced") as never);
  assert.equal(combineObservabilityPorts({ ports: [replacing] }).trackOperation({ name: "op" }).run!(() => "real"), "real");
  // A tracker that wraps async work in its own promise: the caller gets the work's promise, and the
  // dropped wrapper's rejection is observed (never an unhandled rejection).
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    const wrapping = withRun(((fn: () => Promise<unknown>) => fn().then(() => { throw new Error("wrapper failed"); })) as never);
    const work = Promise.resolve("async-real");
    assert.equal(combineObservabilityPorts({ ports: [wrapping] }).trackOperation({ name: "op" }).run!(() => work), work);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(unhandled, []);
  } finally { process.off("unhandledRejection", onUnhandled); }
});

test("combineObservabilityPorts: every signal fans out, and a tracker without run() is simply skipped as a scope", async () => {
  const { combineObservabilityPorts } = await import("@jini-ai/observability");
  const noop = createNoopObservabilityPort({});
  const seen: string[] = [];
  const recording = (tag: string) => ({
    metric: () => { seen.push(`${tag}:metric`); },
    trackRequest: () => { seen.push(`${tag}:request`); return { end() {} }; },
    trackDbQuery: () => { seen.push(`${tag}:db`); return { end() {} }; },
    trackOutboundCall: () => { seen.push(`${tag}:outbound`); return { end() {} }; },
    trackAgentRun: () => { seen.push(`${tag}:agent`); return { end() {} }; },
    trackOperation: () => { seen.push(`${tag}:op`); return { end() {} }; },
    reportError: () => { seen.push(`${tag}:error`); },
  });
  const port = combineObservabilityPorts({ ports: [recording("a"), noop, recording("b")] as never });
  port.trackRequest({ method: "GET", path: "/" }).end({ statusCode: 200 } as never);
  port.trackDbQuery({ operation: "select" } as never).end({} as never);
  port.trackOutboundCall({ method: "GET", url: "https://x.test" } as never).end({} as never);
  port.trackAgentRun({ agentId: "a" } as never).end({} as never);
  assert.equal(port.trackOperation({ name: "op" }).run!(() => "unscoped"), "unscoped");
  port.metric({ name: "queue.size", value: 3 });
  assert.deepEqual(seen, ["a:request", "b:request", "a:db", "b:db", "a:outbound", "b:outbound", "a:agent", "b:agent", "a:op", "b:op", "a:metric", "b:metric"]);
});


test("request targets use admitted templates and one fixed label for every miss", () => {
  const exporter = new InMemorySpanExporter();
  const port = createPort(CONFIG, exporter);
  port.trackRequest({ method: "GET", path: "/users/alice@example.test/private-value" }).end({ statusCode: 200, routePattern: "/users/:email/:id" });
  const paths = [
    "/users/123?token=hidden#secret", "/users/507f191e810c19729de860ea",
    "/users/550e8400-e29b-41d4-a716-446655440000", "/users/alice%40example.test",
    "/users/eyJhbGciOiJIUzI1NiJ9.payload.signature", "/users/opaque-bearer-value-abcdef",
    "/users/%25encoded", "/users/%ZZ", "/users/deadbeef", "/users/ivory", "/users/jade",
  ];
  for (const path of paths) port.trackRequest({ method: "GET", path }).end({ statusCode: 404, routePattern: "unmatched" });
  assert.equal(exporter.spans[0]!.attributes["http.target"], "/users/:email/:id");
  for (const span of exporter.spans.slice(1)) {
    assert.equal(span.attributes["http.target"], "unmatched");
    assert.equal(span.attributes["http.route"], "unmatched");
  }
  assert.doesNotMatch(JSON.stringify(exporter.spans), /ivory|jade/);
});

test("attribute keys follow the bounded label allow-list before SDK admission", () => {
  const safe = redactOperationAttributes({ attributes: {
    "tool.id": "publish", "person@example.test": "hidden", "https://secret.test": "hidden",
    ["x".repeat(65)]: "hidden", [SECRET]: "hidden", "line\nbreak": "hidden",
  } });
  assert.deepEqual(safe, { "tool.id": "publish" });
});


test("attribute admission caps the number of labels and their text before any provider sees them", () => {
  const attributes = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`label${i}`, "x".repeat(2000)]));
  const safe = redactOperationAttributes({ attributes });
  assert.equal(Object.keys(safe).length, 64);
  assert.ok(Object.values(safe).every(value => String(value).length <= 256));
});

test("a rejecting asynchronous tracker start is observed and the healthy sibling finishes", async () => {
  const exporter = new InMemorySpanExporter();
  const healthy = createPort(CONFIG, exporter);
  const invalid = { ...healthy, trackOperation: (() => Promise.reject(new Error("start unavailable"))) as unknown as typeof healthy.trackOperation };
  let providerFailures = 0;
  let writes = 0;
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => { unhandled.push(error); };
  const port = combineObservabilityPorts({ ports: [invalid, healthy] }, { onFailure: () => { providerFailures++; } });
  process.on("unhandledRejection", onUnhandled);
  try {
    const tracker = port.trackOperation({ name: "site.publish" });
    assert.equal(tracker.run(() => ++writes), 1);
    tracker.end({ outcome: "completed", failed: false });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, 1);
    assert.equal(providerFailures, 1);
    assert.deepEqual(unhandled, []);
    assert.deepEqual(exporter.getFinishedSpans().map(span => span.name), ["site.publish"]);
  } finally { process.off("unhandledRejection", onUnhandled); }
});

test("fan-out skips a throwing trace lookup and sends the sibling IDs to every report destination", () => {
  const noop = createNoopObservabilityPort({});
  const trace = { traceId: "sibling-trace", spanId: "sibling-span" };
  const traces: unknown[] = [];
  let providerFailures = 0;
  const reportError: typeof noop.reportError = ({ context }) => { traces.push(context.trace); };
  const port = combineObservabilityPorts({ ports: [
    { ...noop, trackOperation: () => ({ run: fn => fn(), end() {}, traceIds() { throw new Error("trace unavailable"); } }), reportError },
    { ...noop, trackOperation: () => ({ run: fn => fn(), end() {}, traceIds: () => trace }), reportError },
  ] }, { onFailure: () => { providerFailures++; } });
  const tracker = port.trackOperation({ name: "site.publish" });
  port.reportError({ error: new Error("publish failed"), context: { operation: "site.publish", trace: tracker.traceIds!()! } });
  assert.deepEqual(traces, [trace, trace]);
  assert.equal(providerFailures, 1);
});

test("private exact values in attribute names and labels are kept out of SDK fields", () => {
  const safe = redactOperationAttributes({
    attributes: { moss: 'omitted', 'operation.result': 'identity moss', 'operation.count': 3 },
  }, { exactSecrets: ['moss'] });
  assert.equal('moss' in safe, false);
  assert.match(String(safe['operation.result']), /^identity /);
  assert.equal(JSON.stringify(safe).includes('moss'), false);
  assert.equal(safe['operation.count'], 3);
});


test("fan-out warns once for all-live refusal and stays quiet for disabled or accepted delivery", async () => {
  const noop = createNoopObservabilityPort({});
  const declined = { ...noop, reportError: () => false };
  const slowDecline = { ...noop, reportError: () => Promise.resolve(false) };
  const accepted = { ...noop, reportError: () => undefined };
  const id = 'ERR-1111-2222-3333-4444';
  for (const [ports, warnCount] of [[[declined, slowDecline], 1], [[noop], 0], [[slowDecline, accepted], 0]] as const) {
    const { logger, entries } = createRecordingLogger();
    const reporter = createErrorReporter({
      catalog: createErrorCatalog({ scopes: [], sentences: [] }), observability: combineObservabilityPorts({ ports }),
      ids: createSequenceIds({ ids: [id] }), clock: createFixedClock({ iso: '2026-11-21T12:00:00.000Z' }),
      versions: { app: 'test', jini: 'test' }, logger,
    });
    reporter.record({ error: new Error('export failed'), operation: 'site.export', step: 'Export site' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(entries.map(entry => entry.meta?.errorId), Array(warnCount + 1).fill(id));
    assert.deepEqual(entries.filter(entry => entry.level === 'warn').map(entry => entry.meta?.reason), warnCount ? ['declined'] : []);
  }
});

test("otel: finished work keeps its own start and end, under the parent its traceparent names", () => {
  const calls: unknown[] = [];
  const span = { updateName() {}, setAttribute() {}, setStatus() {}, addEvent() {}, end(required: object) { calls.push(required); } };
  const { errorType, redactOperationAttributes, redactLabel } = observabilityProviderContract.context;
  const port = createOtelObservabilityPort({ config: CONFIG, exporterFactory: { create: () => ({}) },
    tracerProviderFactory: { create: () => ({ getTracer: () => ({ startSpan: (required, optional) => { calls.push({ startTime: required.startTime, ...optional }); return span; } }) }) },
  }, { helpers: { errorType, redactOperationAttributes, redactLabel } });
  const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  port.recordFinished!({ kind: "browser.page", name: "page.load", startedAt: 5_000, durationMs: 250, outcome: "completed", failed: false, traceparent });
  assert.deepEqual(calls, [{ startTime: 5_000, traceparent }, { endTime: 5_250 }]);
});
