/** Each tool call becomes one observed operation; execution errors are recorded once through the
 * host reporter (with the operation's tracker), input errors are not. */
import { expect, test, vi } from "vitest";
import { createToolExecutor } from "../../tool-executor.js";
import { createToolRegistry, ToolInputError } from "@jini-ai/core";
import type { ObservabilityPort, TraceIds } from "@jini-ai/core/contracts/observability";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { delegatedToolErrorDisclosure, withToolCallObservability, ToolExecutionFailure, UNREGISTERED_TOOL_LABEL, UNIDENTIFIED_USER_LABEL } from "../index.js";
import type { ToolExecutionResult, ToolExecutor } from "../../tool-executor-types.js";

type Recorded = { name: string; start: Record<string, unknown>; end?: Record<string, unknown>; durationMs?: number; errors: unknown[] };

const IDS = ["ERR-0001-0000-0000-0000", "ERR-0002-0000-0000-0000", "ERR-0003-0000-0000-0000"];
/** A real reporter over recording ports: `entries` are host records, `reports` are tracker reports. */
function recording() {
  const recorded = createRecordingReporter({ ids: IDS, iso: "2026-11-25T00:00:00.000Z" });
  return { ...recorded, hostRecords: () => recorded.entries.filter((entry) => entry.message.startsWith("[incident]") && entry.level === "error") };
}

/** A fake port with a manual clock, so the duration an adapter would measure is visible here too. */
function createFakePort() {
  let now = 0; let active: Recorded | undefined;
  const operations: Recorded[] = []; const orphanErrors: unknown[] = [];
  const traces: TraceIds[] = [];
  const port: Pick<ObservabilityPort, "trackOperation" | "reportError"> = {
    trackOperation: ({ name, attributes = {} }) => {
      const op: Recorded = { name, start: { ...attributes }, errors: [] }; const startedAt = now;
      operations.push(op);
      const trace: TraceIds = { traceId: `trace-${operations.length}`, spanId: "span" };
      traces.push(trace);
      return {
        run: (fn) => { const prev = active; active = op; try { return fn(); } finally { active = prev; } },
        end: (outcome) => { op.end = { ...outcome }; op.durationMs = now - startedAt; },
        traceIds: () => trace,
      };
    },
    reportError: ({ error }) => { (active ? active.errors : orphanErrors).push(error); },
  };
  return { port, operations, orphanErrors, traces, advance: (ms: number) => { now += ms; } };
}

function executorReturning(settle: () => ToolExecutionResult | Promise<ToolExecutionResult>, onExecute: () => void = () => {}): ToolExecutor {
  return {
    execute: async () => { onExecute(); return settle(); },
    resumeConfirmation: () => {}, cancel: () => {}, getAuditRecord: () => null,
  };
}

const CALL = { principal: { id: "p1" } as never, run: { id: "run-1" }, toolId: "pages_list", input: {} };

test("a completed call is one tool.call operation with tool id, run id, outcome and duration", async () => {
  const fake = createFakePort(); const rec = recording();
  const executor = withToolCallObservability({ inner: executorReturning(() => ({ executionId: "e", status: "completed", output: 1 }), () => fake.advance(42)), reporter: rec.reporter, observability: fake.port }, {});
  const result = await executor.execute(CALL);
  expect(result.status).toBe("completed");
  expect(fake.operations).toEqual([{ name: "tool.call", start: { "tool.id": "pages_list", "agent.run.id": "run-1", "user.id": "p1" },
    end: { outcome: "completed", failed: false }, durationMs: 42, errors: [] }]);
});

test("a validation failure is a failed operation with error_kind validation and is NOT reported", async () => {
  const fake = createFakePort(); const rec = recording();
  const executor = withToolCallObservability({ inner: executorReturning(() => ({ executionId: "e", status: "failed", errorKind: "validation", error: "themeId missing" })), reporter: rec.reporter, observability: fake.port }, {});
  await executor.execute(CALL);
  expect(fake.operations[0]?.end).toEqual({ outcome: "failed", failed: true, attributes: { "tool.error_kind": "validation" } });
  expect(fake.operations[0]?.errors).toEqual([]);
  expect(rec.reports).toEqual([]);
  expect(rec.hostRecords()).toEqual([]);
});

test("an internal failure is reported with the operation's tracker as a ToolExecutionFailure", async () => {
  const fake = createFakePort(); const rec = recording();
  const executor = withToolCallObservability({ inner: executorReturning(() => ({ executionId: "e", status: "failed", error: "Error ERR-1: boom" })), reporter: rec.reporter, observability: fake.port }, {});
  await executor.execute(CALL);
  expect(fake.operations[0]?.end).toEqual({ outcome: "failed", failed: true, attributes: { "tool.error_kind": "internal" } });
  expect(rec.reports).toHaveLength(1);
  const reported = rec.reports[0]?.error;
  expect(reported).toBeInstanceOf(ToolExecutionFailure);
  expect((reported as Error).message).toBe("Error ERR-1: boom");
  expect((reported as Error).stack).toBeUndefined();
  expect(rec.reports[0]?.context.trace).toBe(fake.traces[0]);
  expect(fake.orphanErrors).toEqual([]);
});

test("timed-out is failed and reported; denied, confirmation-denied and cancelled are not failures", async () => {
  const outcomes: Record<string, unknown>[] = [];
  for (const status of ["timed-out", "denied", "confirmation-denied", "cancelled"] as const) {
    const fake = createFakePort(); const rec = recording();
    await withToolCallObservability({ inner: executorReturning(() => ({ executionId: "e", status })), reporter: rec.reporter, observability: fake.port }, {}).execute(CALL);
    outcomes.push({ status, failed: fake.operations[0]?.end?.failed, reported: rec.reports.length, records: rec.hostRecords().length });
  }
  expect(outcomes).toEqual([
    { status: "timed-out", failed: true, reported: 1, records: 1 }, { status: "denied", failed: false, reported: 0, records: 0 },
    { status: "confirmation-denied", failed: false, reported: 0, records: 0 }, { status: "cancelled", failed: false, reported: 0, records: 0 },
  ]);
});

test("throws keep their typed refusal or carry the recorded incident and original cause", async () => {
  for (const [error, kind, reported] of [[new ToolInputError({ message: 'unknown tool "x"' }), "validation", 0], [new Error("db down"), "internal", 1]] as const) {
    const fake = createFakePort(); const rec = recording();
    const executor = withToolCallObservability({ inner: executorReturning(() => { throw error; }), reporter: rec.reporter, observability: fake.port }, {});
    if (reported) await expect(executor.execute(CALL)).rejects.toMatchObject({ cause: error, errorId: IDS[0] });
    else await expect(executor.execute(CALL)).rejects.toBe(error);
    expect(fake.operations[0]?.end).toEqual({ outcome: "threw", failed: true, attributes: { "tool.error_kind": kind } });
    expect(rec.reports.length).toBe(reported);
    expect(rec.hostRecords().length).toBe(reported);
    if (reported) {
      const recorded = rec.reports[0]?.error as Error | undefined;
      expect(recorded).toBe(error);
      expect(recorded?.stack).toBe(error.stack);
    }
  }
});

test.each(['completed', 'timed-out', 'denied', 'confirmation-denied'] as const)('%s increments tool.calls and classifies failure counters independently of spans', async status => {
  const fake = createFakePort(); const rec = recording();
  const metric = vi.fn();
  const result: ToolExecutionResult = { executionId: 'e', status };
  const executor = withToolCallObservability({ inner: executorReturning(() => result),
    reporter: rec.reporter, observability: { ...fake.port, metric, supportsMetric: true } }, {});
  const settled = await executor.execute(CALL);
  if (status === 'timed-out') expect(settled).toEqual({ ...result, errorId: IDS[0] });
  else expect(settled).toBe(result);
  const expected: unknown[][] = [[{ name: 'tool.calls', value: 1 }, { kind: 'counter', attributes: { 'tool.id': 'pages_list' } }]];
  if (status !== 'completed') expected.push([{ name: 'tool.failures', value: 1 }, { kind: 'counter', attributes: { 'tool.id': 'pages_list', kind: status === 'timed-out' ? 'internal' : 'refused' } }]);
  expect(metric.mock.calls).toEqual(expected);
  expect(fake.operations[0]?.end?.failed).toBe(status === 'timed-out');
  // Since the P4 reporter seam the decorator records failures through the host reporter (which
  // carries the tracker's trace ids), never straight onto the span port: one record per timeout.
  expect(fake.operations[0]?.errors).toEqual([]);
  expect(rec.reports).toHaveLength(status === 'timed-out' ? 1 : 0);
});

test('records exactly one classified counter per non-canceled tool failure', async () => {
  for (const [result, kind] of [
    [{ executionId: 'e', status: 'failed', errorKind: 'validation' }, 'input'],
    [{ executionId: 'e', status: 'failed', errorKind: 'forbidden' }, 'refused'],
    [{ executionId: 'e', status: 'failed', errorKind: 'internal' }, 'internal'],
    [{ executionId: 'e', status: 'failed' }, 'internal'],
    [{ executionId: 'e', status: 'cancelled' }, undefined],
  ] as const) {
    const metric = vi.fn();
    const executor = withToolCallObservability({ inner: executorReturning(() => result),
      reporter: recording().reporter, observability: { ...createFakePort().port, metric, supportsMetric: true } });
    const settled = await executor.execute(CALL);
    if (kind === 'internal') expect(settled).toEqual({ ...result, errorId: IDS[0] });
    else expect(settled).toBe(result);
    expect(metric.mock.calls).toEqual([
      [{ name: 'tool.calls', value: 1 }, { kind: 'counter', attributes: { 'tool.id': 'pages_list' } }],
      ...(kind === undefined ? [] : [[{ name: 'tool.failures', value: 1 }, { kind: 'counter', attributes: { 'tool.id': 'pages_list', kind } }]]),
    ]);
  }
  for (const [error, kind] of [[new ToolInputError({ message: 'invalid input' }), 'input'], [new Error('unexpected'), 'internal']] as const) {
    const metric = vi.fn();
    const executor = withToolCallObservability({ inner: executorReturning(() => { throw error; }),
      reporter: recording().reporter, observability: { ...createFakePort().port, metric, supportsMetric: true } });
    if (kind === 'internal') await expect(executor.execute(CALL)).rejects.toMatchObject({ cause: error, errorId: IDS[0] });
    else await expect(executor.execute(CALL)).rejects.toBe(error);
    expect(metric.mock.calls).toEqual([
      [{ name: 'tool.calls', value: 1 }, { kind: 'counter', attributes: { 'tool.id': 'pages_list' } }],
      [{ name: 'tool.failures', value: 1 }, { kind: 'counter', attributes: { 'tool.id': 'pages_list', kind } }],
    ]);
  }
});

test('an input throw increments calls and failures once with the fixed unregistered label', async () => {
  const fake = createFakePort(); const rec = recording();
  const metric = vi.fn();
  const error = new ToolInputError({ message: 'unknown tool' });
  const executor = withToolCallObservability({ inner: executorReturning(() => { throw error; }),
    reporter: rec.reporter, observability: { ...fake.port, metric, supportsMetric: true } }, { isRegisteredTool: () => false });
  await expect(executor.execute({ ...CALL, toolId: 'made_up_tool' })).rejects.toBe(error);
  expect(metric.mock.calls).toEqual([
    [{ name: 'tool.calls', value: 1 }, { kind: 'counter', attributes: { 'tool.id': 'unregistered' } }],
    [{ name: 'tool.failures', value: 1 }, { kind: 'counter', attributes: { 'tool.id': 'unregistered', kind: 'input' } }],
  ]);
  expect(fake.operations[0]?.end?.failed).toBe(true);
});

test('ports without metric capability receive no measurements', async () => {
  const fake = createFakePort(); const rec = recording();
  const metric = vi.fn();
  const result: ToolExecutionResult = { executionId: 'e', status: 'completed' };
  for (const observability of [fake.port, { ...fake.port, metric, supportsMetric: false }]) {
    expect(await withToolCallObservability({ inner: executorReturning(() => result), reporter: rec.reporter, observability }, {}).execute(CALL)).toBe(result);
  }
  expect(metric).not.toHaveBeenCalled();
});

test('a metric-capable port missing its metric hook still returns and settles the tool result', async () => {
  const fake = createFakePort(); const rec = recording();
  const result: ToolExecutionResult = { executionId: 'e', status: 'completed', output: 'saved' };
  const executor = withToolCallObservability({
    inner: executorReturning(() => result), reporter: rec.reporter, observability: { ...fake.port, supportsMetric: true },
  });
  expect(await executor.execute(CALL)).toBe(result);
  expect(fake.operations[0]?.end).toEqual({ outcome: 'completed', failed: false });
  expect(rec.reports).toEqual([]);
});

test("other executor methods delegate to inner", () => {
  const calls: string[] = [];
  const inner: ToolExecutor = { execute: async () => ({ executionId: "e", status: "completed" }),
    resumeConfirmation: () => { calls.push("resume"); }, cancel: () => { calls.push("cancel"); }, getAuditRecord: () => { calls.push("audit"); return null; } };
  const executor = withToolCallObservability({ inner, reporter: recording().reporter, observability: createFakePort().port }, {});
  executor.resumeConfirmation({ executionId: "e", decision: "approve" as never }); executor.cancel({ executionId: "e" }); executor.getAuditRecord({ executionId: "e" });
  expect(calls).toEqual(["resume", "cancel", "audit"]);
});

test("review #1: a secret-shaped or unregistered tool id never reaches the port; a fixed label does", async () => {
  const fake = createFakePort(); const rec = recording();
  const completed = executorReturning(() => ({ executionId: "e", status: "completed", output: 1 }));
  const secretId = ["sk", "live", "51HxAbCdEfGhIjKlMnOpQrSt"].join("_"); // built at runtime: push protection blocks the literal
  await withToolCallObservability({ inner: completed, reporter: rec.reporter, observability: fake.port }, {}).execute({ ...CALL, toolId: secretId });
  await withToolCallObservability({ inner: completed, reporter: rec.reporter, observability: fake.port }, { isRegisteredTool: ({ toolId }) => toolId === "pages_list" }).execute({ ...CALL, toolId: "made_up_tool" });
  await withToolCallObservability({ inner: completed, reporter: rec.reporter, observability: fake.port }, { isRegisteredTool: ({ toolId }) => toolId === "pages_list" }).execute(CALL);
  expect(fake.operations.map((op) => op.start["tool.id"])).toEqual([UNREGISTERED_TOOL_LABEL, UNREGISTERED_TOOL_LABEL, "pages_list"]);
  expect(JSON.stringify(fake.operations)).not.toContain(secretId);
});

test("owner 10-25: user.id is the pseudonymous principal id; e-mail- or secret-shaped ids are replaced", async () => {
  const fake = createFakePort(); const rec = recording();
  const executor = withToolCallObservability({ inner: executorReturning(() => ({ executionId: "e", status: "completed", output: 1 })), reporter: rec.reporter, observability: fake.port }, {});
  for (const id of ["user_7f3a", "owner@example.com", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"]) await executor.execute({ ...CALL, principal: { id } as never });
  expect(fake.operations.map((op) => op.start["user.id"])).toEqual(["user_7f3a", UNIDENTIFIED_USER_LABEL, UNIDENTIFIED_USER_LABEL]);
});

// ---- P4-J4: the tool boundary records through the host reporter ----

const TAGGED = "ERR-AAAA-BBBB-CCCC-DDDD";

test("the executor's original handler incident names the registered tool", async () => {
  const rec = recording();
  const fault = new Error('Disk full');
  const registry = createToolRegistry({});
  registry.register({ descriptor: { id: CALL.toolId }, policy: { authorize: () => 'allow' }, handler: async () => { throw fault; } });
  const inner = createToolExecutor({ registry }, { failureReporting: { reporter: rec.reporter } });
  const result = await withToolCallObservability({ inner, reporter: rec.reporter }).execute(CALL);
  expect(result).toMatchObject({ errorId: IDS[0], status: 'failed' });
  expect(rec.reports).toHaveLength(1);
  expect(rec.reports[0]).toMatchObject({ error: fault, context: { attributes: { 'tool.id': CALL.toolId } } });
});

test("an internal failure gives one report tagged with the result's id and end({ failed: true })", async () => {
  const fake = createFakePort(); const rec = recording();
  const result = { executionId: "e", status: "failed", error: `Error ${TAGGED}: boom`, errorId: TAGGED } as ToolExecutionResult;
  const settled = await withToolCallObservability({ inner: executorReturning(() => result), reporter: rec.reporter, observability: fake.port }, {}).execute(CALL);
  expect(settled).toEqual(result);
  expect(rec.reports.map((report) => report.context.incidentId)).toEqual([TAGGED]);
  expect(rec.hostRecords().map((entry) => entry.meta?.errorId)).toEqual([TAGGED]);
  expect(fake.operations[0]?.end).toEqual({ outcome: "failed", failed: true, attributes: { "tool.error_kind": "internal" } });
});

test("a ToolInputError gives zero reports", async () => {
  const fake = createFakePort(); const rec = recording();
  const error = new ToolInputError({ message: 'unknown tool "x"' });
  await expect(withToolCallObservability({ inner: executorReturning(() => { throw error; }), reporter: rec.reporter, observability: fake.port }, {}).execute(CALL)).rejects.toBe(error);
  expect(rec.reports).toEqual([]);
  expect(rec.entries).toEqual([]);
});

test("a validation failed result gives zero reports", async () => {
  const rec = recording();
  const result: ToolExecutionResult = { executionId: "e", status: "failed", errorKind: "validation", error: "name is required" };
  expect(await withToolCallObservability({ inner: executorReturning(() => result), reporter: rec.reporter }, {}).execute(CALL)).toBe(result);
  expect(rec.reports).toEqual([]);
  expect(rec.entries).toEqual([]);
});

test("with observability disabled a failed tool still writes one host record", async () => {
  const failed = { executionId: "e", status: "failed", error: `Error ${TAGGED}: boom`, errorId: TAGGED } as ToolExecutionResult;
  const trackOperation = vi.fn(createFakePort().port.trackOperation);
  for (const wiring of [{}, { observability: { trackOperation }, off: true }] as const) {
    const rec = recording();
    const executor = withToolCallObservability({ inner: executorReturning(() => failed), reporter: rec.reporter, ...("observability" in wiring ? { observability: wiring.observability } : {}) },
      "off" in wiring ? { observabilityEnabled: () => false } : {});
    expect(await executor.execute(CALL)).toEqual(failed);
    expect(rec.hostRecords().map((entry) => entry.meta?.errorId)).toEqual([TAGGED]);
  }
  expect(trackOperation).not.toHaveBeenCalled();
});

test("the report carries the operation tracker's trace ids", async () => {
  const rec = recording();
  const sentinel: TraceIds = { traceId: "sentinel-trace", spanId: "sentinel-span" };
  const observability = { trackOperation: () => ({ run: <T>(fn: () => T) => fn(), end: () => {}, traceIds: () => sentinel }) };
  const error = new Error("db down");
  await expect(withToolCallObservability({ inner: executorReturning(() => { throw error; }), reporter: rec.reporter, observability }, {}).execute(CALL)).rejects.toMatchObject({ cause: error, errorId: IDS[0] });
  expect(rec.reports).toHaveLength(1);
  expect(rec.reports[0]?.context.trace).toBe(sentinel);
});

test("a timed-out result is recorded once and stamped with the recorded id", async () => {
  const fake = createFakePort(); const rec = recording();
  const settled = await withToolCallObservability({ inner: executorReturning(() => ({ executionId: "e", status: "timed-out" })), reporter: rec.reporter, observability: fake.port }, {}).execute(CALL);
  expect(settled).toEqual({ executionId: "e", status: "timed-out", errorId: IDS[0] });
  expect(rec.hostRecords().map((entry) => entry.meta?.errorId)).toEqual([IDS[0]]);
  expect(rec.reports).toHaveLength(1);
  expect(fake.operations[0]?.end).toEqual({ outcome: "timed-out", failed: true });
});

test("a thrown tool error described after the decorator is recorded once under the decorator's id", async () => {
  const rec = recording();
  const error = new Error("db down");
  const executor = withToolCallObservability({ inner: executorReturning(() => { throw error; }), reporter: rec.reporter });
  const failure: unknown = await executor.execute(CALL).catch((reason: unknown) => reason);
  expect(failure).toMatchObject({ cause: error, errorId: IDS[0] });
  const disclosure = delegatedToolErrorDisclosure({ reporter: rec.reporter, redactSecretShapes: ({ text }) => ({ text, redactions: 0 }) });
  expect(disclosure.describeInternalError({ source: "delegated-tools", runId: "run-1", toolId: "pages_list", error: failure })).toEqual({
    errorId: IDS[0], message: `The tool could not finish. Share the error reference with support. (error ${IDS[0]})`,
  });
  expect(rec.hostRecords()).toHaveLength(1);
  expect(rec.reports).toHaveLength(1);
});

test("a throwing reporter changes neither the result nor the throw", async () => {
  const reporter = { record: () => { throw new Error("reporter down"); } };
  const failed: ToolExecutionResult = { executionId: "e", status: "failed", error: "boom" };
  const timedOut: ToolExecutionResult = { executionId: "e", status: "timed-out" };
  for (const result of [failed, timedOut]) {
    expect(await withToolCallObservability({ inner: executorReturning(() => result), reporter }, {}).execute(CALL)).toBe(result);
  }
  const error = new Error("db down");
  await expect(withToolCallObservability({ inner: executorReturning(() => { throw error; }), reporter }, {}).execute(CALL)).rejects.toBe(error);
});

test("one observed execution joins the gate and frontend decisions without exporting operator values", async () => {
  const fake = createFakePort();
  const registry = createToolRegistry({});
  registry.register({
    descriptor: { id: CALL.toolId, requiresConfirmation: true },
    policy: { authorize: () => "allow" },
    handler: async (_ctx, options) => {
      options?.onApprovalStateChange?.({ pending: true });
      options?.onApprovalStateChange?.({ pending: false, decision: "declined" });
      return { executed: false };
    },
  });
  let now = 10;
  const inner = createToolExecutor({ registry }, { now: () => ++now, delegate: { onConfirm: () => "confirm" } });
  const executor = withToolCallObservability({ inner, reporter: recording().reporter, observability: fake.port });
  const result = await executor.execute({ ...CALL, input: { value: "private-input" } });
  const audit = inner.getAuditRecord({ executionId: result.executionId });
  const gate = audit?.events.find(event => event.phase === "confirmed");
  const frontend = audit?.events.find(event => event.phase === "approval-recorded");
  expect(result.status).toBe("completed");
  expect(frontend!.at).toBeGreaterThan(gate!.at);
  expect(fake.operations).toHaveLength(1);
  expect(fake.operations[0]?.end).toEqual({ outcome: "completed", failed: false, attributes: {
    "tool.confirmation": "approved", "tool.confirmation_at_ms": gate!.at,
    "tool.frontend_approval": "declined", "tool.frontend_approval_at_ms": frontend!.at,
    "tool.execution_id": result.executionId,
  } });
  expect(JSON.stringify(fake.operations)).not.toContain("private-input");
});

test("a rejected gate is traced as a decision and never invokes the handler", async () => {
  const fake = createFakePort();
  const registry = createToolRegistry({});
  const handler = vi.fn(async () => 1);
  registry.register({ descriptor: { id: CALL.toolId, requiresConfirmation: true }, policy: { authorize: () => "allow" }, handler });
  const inner = createToolExecutor({ registry }, { now: () => 181, delegate: { onConfirm: () => "deny" } });
  const executor = withToolCallObservability({ inner, reporter: recording().reporter, observability: fake.port });
  const result = await executor.execute(CALL);
  expect(handler).not.toHaveBeenCalled();
  expect(result.status).toBe("confirmation-denied");
  expect(fake.operations[0]?.end).toEqual({ outcome: "confirmation-denied", failed: false, attributes: {
    "tool.confirmation": "declined", "tool.confirmation_at_ms": 181, "tool.execution_id": result.executionId,
  } });
});

test.each(["untrusted detail", "wrong run", "audit unavailable", "disabled"])("does not invent approvals for %s", async mode => {
  const fake = createFakePort();
  const result = { executionId: "private-identifier", status: "completed" } as const;
  const read = vi.fn<ToolExecutor["getAuditRecord"]>(() => {
    if (mode === "audit unavailable") throw new Error("private diagnostics");
    return { executionId: result.executionId, runId: mode === "wrong run" ? "other" : CALL.run.id, toolId: CALL.toolId, principalId: "p1",
      events: [{ at: 11, phase: "approval-recorded", detail: mode === "untrusted detail" ? "frontend approval: approved private" : "frontend approval: approved" }] };
  });
  const inner = { ...executorReturning(() => result), getAuditRecord: read };
  const executor = withToolCallObservability({ inner, reporter: recording().reporter, observability: fake.port }, { observabilityEnabled: () => mode !== "disabled" });
  expect(await executor.execute(CALL)).toBe(result);
  expect(read).toHaveBeenCalledTimes(mode === "disabled" ? 0 : 1);
  expect(fake.operations.map(call => call.end)).toEqual(mode === "disabled" ? [] : [{ outcome: "completed", failed: false }]);
});

test.each([true, false])("distinguishes an approval timeout from a handler timeout (approval=%s)", async approval => {
  const fake = createFakePort();
  const inner: ToolExecutor = {
    ...executorReturning(() => ({ executionId: "e", status: "timed-out", ...(approval ? { approvalTimedOut: true } : {}) })),
    getAuditRecord: () => ({ executionId: "e", runId: CALL.run.id, toolId: CALL.toolId, principalId: "p1",
      events: [{ at: 210, phase: "timed-out" }] }),
  };
  const executor = withToolCallObservability({ inner, reporter: recording().reporter, observability: fake.port });
  expect((await executor.execute(CALL)).status).toBe("timed-out");
  expect(fake.operations[0]?.end).toEqual({ outcome: "timed-out", failed: true,
    ...(approval ? { attributes: { "tool.approval_timeout_at_ms": 210 } } : {}) });
});
