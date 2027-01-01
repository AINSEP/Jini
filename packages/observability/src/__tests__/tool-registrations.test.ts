import assert from "node:assert/strict";
import { test } from "vitest";
import type { ToolExecutionContext } from "@jini-ai/core";
import { DEFAULT_RUNAWAY_SETTINGS } from "../runaway/settings.js";
import { buildObservabilityRegistrations, contributeObservabilityTools, createObservabilityAgentToolCatalog, observabilityDerivedRisk } from "../tool-registrations.js";

const context = (input: unknown, signal = new AbortController().signal): ToolExecutionContext => ({ executionId: "test", principal: { id: "admin" }, run: { id: "run" }, input, signal });
const testErrorMessage = "Example test error — safe to ignore";
const passed = { errorId: "ERR-1111-2222-3333-4444", saved: "pass", readBack: "pass", secretMasked: "pass", emailMasked: "pass" } as const;

test("the self-test tool requires admin permission, runs directly, and returns the injected result", async () => {
  const authorization: unknown[] = [];
  let ran = 0;
  const [registration] = buildObservabilityRegistrations({ workspaceId: "site", authorize: async input => {
    authorization.push(input); return { allowed: true, reason: "matched" };
  }, runSelfTest: async () => { ran++; return passed; } });
  assert.equal(registration!.descriptor.id, "observability_run_self_test");
  assert.deepEqual(registration!.descriptor.metadata?.approval, { class: "edit", confirmation: "direct" });
  assert.deepEqual(await registration!.handler(context({})), passed);
  assert.equal(ran, 1);
  assert.deepEqual(authorization, [{ principalId: "admin", workspaceId: "site", permission: "system.write", entityType: "observability" }]);
});

test("the self-test tool refuses extra arguments and denied callers without running", async () => {
  let ran = 0;
  const [registration] = buildObservabilityRegistrations({ workspaceId: "site", authorize: async () => ({ allowed: false, reason: "insufficient_permission" }),
    runSelfTest: async () => { ran++; return passed; } });
  await assert.rejects(() => registration!.handler(context({ error: "untrusted error" })), { message: "observability_run_self_test takes no arguments." });
  await assert.rejects(() => registration!.handler(context({})), { message: "OBSERVABILITY_FORBIDDEN: principal 'admin' is not authorized for 'system.write' (insufficient_permission)" });
  assert.equal(ran, 0);
});

test("omitted input is accepted; a missing action and an aborted run never run it", async () => {
  const allow = async () => ({ allowed: true, reason: "matched" });
  const [unavailable] = buildObservabilityRegistrations({ workspaceId: "site", authorize: allow });
  await assert.rejects(() => unavailable!.handler(context(undefined)), { message: "Observability self-test is unavailable on this server." });
  let ran = 0;
  const [registration] = buildObservabilityRegistrations({ workspaceId: "site", authorize: allow, runSelfTest: async () => { ran++; return passed; } });
  const aborted = new AbortController();
  aborted.abort(new Error("run cancelled"));
  await assert.rejects(() => registration!.handler(context(undefined, aborted.signal)), { message: "run cancelled" });
  assert.equal(ran, 0);
  assert.deepEqual(await registration!.handler(context(undefined)), passed);
});

test("the description says nothing is sent outside and ignores a host test message", () => {
  const [entry] = createObservabilityAgentToolCatalog({ testErrorMessage });
  assert.match(entry!.description, /Nothing is sent outside: no exporter, analytics or metric\./);
  assert.doesNotMatch(entry!.description, /Example test error/);
});

test("the contributor publishes the self-test tool and the derived risk", () => {
  const contributor = contributeObservabilityTools({ testErrorMessage: "Other host message" });
  assert.equal(contributor.domain, "observability");
  assert.equal(contributor.risk, observabilityDerivedRisk);
  const [registration] = contributor.build({ workspaceId: "site", authorize: async () => ({ allowed: true, reason: "matched" }) }, {});
  assert.equal(registration!.descriptor.id, "observability_run_self_test");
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
  const machine = { arch: "arm64", computerFamily: "MacBookPro", appVersion: "2.0" };
  await tool.handler(context(machine));
  assert.deepEqual(queries[1], machine);
  await assert.rejects(() => tool.handler(context({ sinceIso: "yesterday" })), /observability_invalid_timing_filter/);
});

test("the timings tool passes minCount to the reader and refuses anything below one", async () => {
  const queries: unknown[] = [];
  const registrations = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage,
    authorize: async () => ({ allowed: true, reason: "matched" }),
    traceTimings: { readTimings: async query => { queries.push(query); return { rows: [], truncated: false }; }, readSlowest: async () => [], readExamples: async () => [] } });
  const tool = registrations.find(entry => entry.descriptor.id === "observability_read_timings")!;
  await tool.handler(context({ minCount: 20 }));
  for (const minCount of [0, 1.5, "20"]) await assert.rejects(() => tool.handler(context({ minCount })), /observability_invalid_timing_filter/);
  assert.deepEqual(queries, [{ minCount: 20 }]);
});

test("clearing the trace asks first, needs system.write and never widens a mistyped bound", async () => {
  const cleared: unknown[] = [];
  const permissions: unknown[] = [];
  const registrations = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage,
    authorize: async input => { permissions.push(input.permission); return { allowed: true, reason: "matched" }; },
    clearTrace: async query => { cleared.push(query); return { removed: 3 }; } });
  const tool = registrations.find(entry => entry.descriptor.id === "observability_clear_trace")!;
  assert.equal(tool.descriptor.requiresConfirmation, true);
  assert.deepEqual(tool.descriptor.metadata?.approval, { class: "delete", confirmation: "policy" });
  assert.deepEqual(registrations.filter(entry => entry.descriptor.requiresConfirmation), [tool]);
  assert.deepEqual(await tool.handler(context({ beforeIso: "2026-01-01T00:00:00Z" })), { removed: 3 });
  assert.deepEqual(cleared, [{ before: Date.parse("2026-01-01T00:00:00Z") }]);
  assert.deepEqual(permissions, ["system.write"]);
  await assert.rejects(() => tool.handler(context({ before: "2026-01-01T00:00:00Z" })), /observability_invalid_timing_filter/);
  assert.equal(cleared.length, 1);
});

test("the warning limits tools show and change what the host keeps, and refuse without saving", async () => {
  const saved: unknown[] = [];
  const permissions: unknown[] = [];
  const registrations = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage,
    authorize: async input => { permissions.push(input.permission); return { allowed: true, reason: "matched" }; },
    warningSettings: { read: () => DEFAULT_RUNAWAY_SETTINGS, save: changes => { saved.push(changes); } } });
  const read = registrations.find(entry => entry.descriptor.id === "observability_read_warning_settings")!;
  const tool = registrations.find(entry => entry.descriptor.id === "observability_change_warning_settings")!;
  // The description is one whole literal, so a new setting must be written into it by hand.
  for (const name of Object.keys(DEFAULT_RUNAWAY_SETTINGS)) assert.match(tool.descriptor.description ?? "", new RegExp(`\\b${name}\\b`));
  assert.deepEqual(read.descriptor.metadata?.approval, { class: "read", confirmation: "direct" });
  assert.deepEqual(await read.handler(context(undefined)), { settings: DEFAULT_RUNAWAY_SETTINGS });
  await assert.rejects(() => read.handler(context({ freezesPerHour: 5 })), /takes no arguments/);
  assert.deepEqual(permissions, ["system.read", "system.read"]);
  permissions.length = 0;
  await assert.rejects(() => tool.handler(context({})), /use observability_read_warning_settings/);
  assert.deepEqual(await tool.handler(context({ memoryLimitMb: 4000 })), { settings: { ...DEFAULT_RUNAWAY_SETTINGS, memoryLimitMb: 4000 } });
  await assert.rejects(() => tool.handler(context({ memoryLimit: 1 })), /Unknown setting: memoryLimit/);
  await assert.rejects(() => tool.handler(context({ freezesPerHour: 0 })), /Runaway setting freezesPerHour is 0/);
  assert.deepEqual(saved, [{ memoryLimitMb: 4000 }]);
  assert.deepEqual([...new Set(permissions)], ["system.write"]);
  const without = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage, authorize: async () => ({ allowed: true, reason: "matched" }) });
  assert.deepEqual(without.map(entry => entry.descriptor.id).filter(id => id.endsWith("_warning_settings")), []);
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

test("authorized assistant tools read and write the same local failure preference", async () => {
  let enabled = true;
  let allowWrite = false;
  const authorize = async ({ permission }: { permission: string }) => ({
    allowed: permission === "system.read" || allowWrite,
    reason: permission === "system.read" || allowWrite ? "matched" : "insufficient_permission",
  });
  const without = buildObservabilityRegistrations({ workspaceId: "site", authorize });
  assert.equal(without.some(entry => entry.descriptor.id.endsWith("_failure_recording")), false);
  const registrations = buildObservabilityRegistrations({ workspaceId: "site", authorize,
    failureRecordingSettings: { read: () => ({ enabled }), set: next => ({ enabled: enabled = next.enabled }) } });
  const read = registrations.find(entry => entry.descriptor.id === "observability_read_failure_recording")!;
  const change = registrations.find(entry => entry.descriptor.id === "observability_change_failure_recording")!;
  assert.deepEqual(await read.handler(context(undefined)), { enabled: true });
  await assert.rejects(() => change.handler(context({ enabled: false })), /OBSERVABILITY_FORBIDDEN/);
  assert.equal(enabled, true);
  allowWrite = true;
  await assert.rejects(() => change.handler(context({ enabled: "false" })), /boolean/);
  assert.deepEqual(await change.handler(context({ enabled: false })), { enabled: false });
  assert.deepEqual(await read.handler(context({})), { enabled: false });
});

test("product usage uses read permission, range filters and the reader result", async () => {
  const result = { rows: [{ name: "open", count: 3, firstSeenAt: 1, lastSeenAt: 2, sampled: false }], truncated: false };
  const queries: unknown[] = [];
  const registrations = buildObservabilityRegistrations({ workspaceId: "site", testErrorMessage,
    authorize: async input => { assert.equal(input.permission, "system.read"); return { allowed: true, reason: "matched" }; },
    traceTimings: { readTimings: async () => ({ rows: [], truncated: false }), readSlowest: async () => [], readExamples: async () => [],
      readProductUsage: async query => { queries.push(query); return result; } } });
  const tool = registrations.find(entry => entry.descriptor.id === "observability_read_product_usage");
  assert.ok(tool);
  const sinceIso = "2026-01-01T00:00:00Z";
  const untilIso = "2026-01-02T00:00:00Z";
  assert.deepEqual(await tool.handler(context({ sinceIso, untilIso, limit: 10, appVersion: "1" })), result);
  await assert.rejects(() => tool.handler(context({ roles: ["server"] })), /observability_invalid_read_input/);
  assert.deepEqual(queries, [{ since: Date.parse(sinceIso), until: Date.parse(untilIso), limit: 10, appVersion: "1" }]);
});
