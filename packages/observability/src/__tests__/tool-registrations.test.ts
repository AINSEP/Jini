import assert from "node:assert/strict";
import { test } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { buildObservabilityRegistrations, contributeObservabilityTools, createObservabilityAgentToolCatalog, observabilityDerivedRisk } from "../tool-registrations.js";

const context = (input: unknown, signal = new AbortController().signal): ToolExecutionContext => ({ executionId: "test", principal: { id: "admin" }, run: { id: "run" }, input, signal });
const testErrorMessage = "Example test error — safe to ignore";

test("diagnostic tool requires admin permission, runs directly, and shares the injected action", async () => {
  const authorization: unknown[] = [];
  const sent: unknown[] = [];
  const result = { providers: [{ providerId: "errors", signals: ["error" as const] }] };
  const [registration] = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage, authorize: async input => {
    authorization.push(input); return { allowed: true, reason: "matched" };
  }, sendTelemetryTest: async input => { sent.push(input); return result; } });
  assert.equal(registration!.descriptor.id, "observability_send_test_error");
  assert.deepEqual(registration!.descriptor.metadata?.approval, { class: "edit", confirmation: "direct" });
  assert.deepEqual(await registration!.handler(context({})), result);
  assert.deepEqual(sent, [{}]);
  assert.deepEqual(authorization, [{ principalId: "admin", workspaceId: "site", permission: "system.write", entityType: "observability" }]);
});

test("diagnostic tool refuses extra arguments and denied callers without sending", async () => {
  let sent = 0;
  const [registration] = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage, authorize: async () => ({ allowed: false, reason: "insufficient_permission" }),
    sendTelemetryTest: async () => { sent++; return { providers: [] }; } });
  await assert.rejects(() => registration!.handler(context({ error: "untrusted error" })), { message: "observability_send_test_error takes no arguments." });
  await assert.rejects(() => registration!.handler(context({})), { message: "OBSERVABILITY_FORBIDDEN: principal 'admin' is not authorized for 'system.write' (insufficient_permission)" });
  assert.equal(sent, 0);
});

test("omitted input is accepted; a missing action and an aborted run never send", async () => {
  const allow = async () => ({ allowed: true, reason: "matched" });
  const [unavailable] = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage, authorize: allow });
  await assert.rejects(() => unavailable!.handler(context(undefined)), { message: "Telemetry test is unavailable on this server." });
  let sent = 0;
  const [registration] = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage, authorize: allow, sendTelemetryTest: async () => { sent++; return { providers: [] }; } });
  const aborted = new AbortController();
  aborted.abort(new Error("run cancelled"));
  await assert.rejects(() => registration!.handler(context(undefined, aborted.signal)), { message: "run cancelled" });
  assert.equal(sent, 0);
  assert.deepEqual(await registration!.handler(context(undefined)), { providers: [] });
});

test("the description names the host-supplied test error message verbatim", () => {
  const [entry] = createObservabilityAgentToolCatalog({ testErrorMessage });
  assert.equal(entry!.description, `Send the fixed diagnostic 'Example test error — safe to ignore', one test span, one test metric, and one telemetry_test analytics event through this site's telemetry tracker.
Use when: An admin wants to verify that configured observability and telemetry providers accept error, span, metric, and analytics signals locally.
Don't use when: You want to read existing runtime errors or server output without emitting synthetic telemetry — use system_read_server_logs instead.
Arguments: Takes no arguments; omit input or pass an empty object {}.
Returns: { providers } listing each providerId and the array of signals ("error", "span", "analytics", "metric") accepted locally; local acceptance is not proof of remote delivery, and analytics still requires telemetry consent.
Side effects: Emits synthetic diagnostic error, span, metric, and telemetry_test analytics events to configured trackers (no confirmation needed); does not alter site content or user records.
Fails when: Input is not an object or contains any keys (ToolInputError), telemetry testing is not configured on this server (ToolInputError), the caller lacks admin system.write permission (OBSERVABILITY_FORBIDDEN), or the AbortSignal is aborted.
Keywords: test telemetry, send test error, verify observability. Examples: "Send a test error to make sure our error tracking is working." / "Test whether our telemetry providers are receiving diagnostic events."`);
});

test("the contributor publishes the message it was given and the derived risk", () => {
  const contributor = contributeObservabilityTools({ testErrorMessage: "Other host message" });
  assert.equal(contributor.domain, "observability");
  assert.equal(contributor.risk, observabilityDerivedRisk);
  const [registration] = contributor.build({ workspaceId: "site", authorize: async () => ({ allowed: true, reason: "matched" }) }, {});
  assert.match(registration!.descriptor.description ?? "", /^Send the fixed diagnostic 'Other host message', one test span/);
});

test("the timing tools pass parsed filters to the reader and need system.read", async () => {
  const queries: unknown[] = [];
  const permissions: unknown[] = [];
  const report = { rows: [], truncated: false };
  const registrations = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage,
    authorize: async input => { permissions.push(input.permission); return { allowed: true, reason: "matched" }; },
    traceTimings: { readTimings: async query => { queries.push(query); return report; }, readSlowest: async () => [], readExamples: async () => [] } });
  const tool = registrations.find(entry => entry.descriptor.id === "observability_read_timings")!;
  assert.deepEqual(await tool.handler(context({ sinceIso: "2026-01-01T00:00:00Z", sort: "max" })), report);
  assert.deepEqual(queries, [{ since: Date.parse("2026-01-01T00:00:00Z"), sort: "max" }]);
  assert.deepEqual(permissions, ["system.read"]);
  await assert.rejects(() => tool.handler(context({ sinceIso: "yesterday" })), /observability_invalid_timing_filter/);
});

test("clearing the trace asks first, needs system.write and never widens a mistyped bound", async () => {
  const cleared: unknown[] = [];
  const permissions: unknown[] = [];
  const registrations = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage,
    authorize: async input => { permissions.push(input.permission); return { allowed: true, reason: "matched" }; },
    clearTrace: async query => { cleared.push(query); return { removed: 3 }; } });
  const tool = registrations.find(entry => entry.descriptor.id === "observability_clear_trace")!;
  assert.equal(tool.descriptor.requiresConfirmation, true);
  assert.deepEqual(registrations.filter(entry => entry.descriptor.requiresConfirmation), [tool]);
  assert.deepEqual(await tool.handler(context({ beforeIso: "2026-01-01T00:00:00Z" })), { removed: 3 });
  assert.deepEqual(cleared, [{ before: Date.parse("2026-01-01T00:00:00Z") }]);
  assert.deepEqual(permissions, ["system.write"]);
  await assert.rejects(() => tool.handler(context({ before: "2026-01-01T00:00:00Z" })), /observability_invalid_timing_filter/);
  assert.equal(cleared.length, 1);
});

test("a read tool exists only when the reader has the read, needs system.read and parses its arguments", async () => {
  const queries: unknown[] = [];
  const permissions: unknown[] = [];
  const none = { readTimings: async () => ({ rows: [], truncated: false }), readSlowest: async () => [], readExamples: async () => [] };
  const registrations = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage,
    authorize: async input => { permissions.push(input.permission); return { allowed: true, reason: "matched" }; },
    traceTimings: { ...none, readFreezes: async query => { queries.push(query); return { rows: [], truncated: false }; } } });
  const reads = registrations.map(entry => entry.descriptor.id).filter(id => id.startsWith("observability_read_"));
  assert.deepEqual(reads.sort(), ["observability_read_examples", "observability_read_freezes", "observability_read_slowest", "observability_read_timings"]);
  const tool = registrations.find(entry => entry.descriptor.id === "observability_read_freezes")!;
  await tool.handler(context({ sinceIso: "2026-01-01T00:00:00Z", roles: ["server"] }));
  assert.deepEqual(queries, [{ since: Date.parse("2026-01-01T00:00:00Z"), roles: ["server"] }]);
  assert.deepEqual(permissions, ["system.read"]);
  await assert.rejects(() => tool.handler(context({ since: "2026-01-01T00:00:00Z" })), /observability_invalid_read_input/);
});

test("the job read tool states a missing reason on failed jobs only", async () => {
  const none = { readTimings: async () => ({ rows: [], truncated: false }), readSlowest: async () => [], readExamples: async () => [] };
  const job = (jobId: string, state: "failed" | "succeeded") => ({
    kind: "job_run" as const, at: 2, jobId, name: jobId, queue: null, state, attempt: 1, maxAttempts: null, enqueuedAt: 1,
    startedAt: 1, endedAt: 2, errorCode: null, stuck: false, waitedMs: 0,
  });
  const registrations = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage,
    authorize: async () => ({ allowed: true, reason: "matched" }),
    traceTimings: { ...none, readJobs: async () => ({ rows: [job("one", "failed"), job("two", "succeeded")], truncated: false }) } });
  const tool = registrations.find(entry => entry.descriptor.id === "observability_read_jobs")!;
  const answer = JSON.stringify(await tool.handler(context({})));
  assert.equal(answer.split("no reason given").length - 1, 1);
});
