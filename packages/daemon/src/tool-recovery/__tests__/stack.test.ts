/** The assembled assistant tool executor: registry execution, then failure redaction, then (optionally)
 * per-attempt audit — wired once so every host gets the same order. */
import { expect, test, vi } from "vitest";
import { createToolRegistry, withBatchInput, ToolInputError, type BatchResult, type ToolRegistration } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "../../surface-exchanges.js";
import { createTimeoutScheduler } from "../../scheduler.js";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import type { ExecutionDelegate, ToolOutputValidation } from "../../tool-executor-types.js";
import { createAssistantToolExecutor, issueCredentialSetup, type RedactedToolFailuresDeps } from "../index.js";

const call = { principal: { id: "operator" }, run: { id: "run-1" }, toolId: "deploy", input: {} };
const readOnlyMessages = { unverifiableMessage: "cannot verify", toolRefusalMessage: () => "write refused", unknownToolMessage: () => "unknown tool" };

function assemble({ delegate, audit, guided, toolFailures, outputValidation }: { delegate?: ExecutionDelegate; audit?: { appended: unknown[]; sinkErrors?: unknown[] }; guided?: string[]; toolFailures?: Partial<RedactedToolFailuresDeps>; outputValidation?: ToolOutputValidation } = {}) {
  const registry = createToolRegistry({});
  const failing: ToolRegistration = {
    descriptor: { id: "deploy", metadata: { guidanceCapabilities: ["deploy-checklist"] } },
    handler: async () => { throw new Error("upstream 500"); },
    policy: { authorize: () => "allow" },
  };
  registry.register(failing);
  // The reporter mints only for an unstamped failure; every failure here is stamped by redaction first.
  const recorded = createRecordingReporter({ ids: [], iso: "2026-11-25T00:00:00.000Z" });
  /** The host records the reporter wrote: one per incident (the reporter's logger gets nothing else here). */
  const failures = recorded.entries;
  let ids = 0;
  const executor = createAssistantToolExecutor({
    registry,
    ...(delegate ? { delegate } : {}),
    surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}, {}), clock: { nowMs: () => Date.now() },
      idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui" }),
    newExecutionId: () => `exec-${++ids}`,
    recoveryToolId: "host-recovery",
    containsSecret: () => false,
    assertCredentialFreeField: () => {},
    readOnlyMessages,
    formatReadOnlyRemedyRefusal: ({ refusal }) => refusal,
    buildRecoveryForm: () => ({}),
    toolFailures: { mintErrorId: () => "ERR-AAAA-BBBB-CCCC-DDDD", redactSecretShapes: ({ text }) => ({ text, redactions: 0 }), ...toolFailures },
    reporter: recorded.reporter,
    ...(outputValidation ? { outputValidation } : {}),
    ...(guided ? { prepareGuidance: async ({ tool }: { tool: { id: string } }) => { guided.push(tool.id); return ""; } } : {}),
    ...(audit ? { toolAttemptAudit: {
      sink: { append: async (event: unknown) => { audit.appended.push(event); } },
      workspaceId: "ws-1", now: () => "2026-10-21T00:00:00Z", newAttemptId: () => "attempt-1",
      ...(audit.sinkErrors ? { onSinkError: (error: unknown) => { audit.sinkErrors!.push(error); } } : {}),
    } } : {}),
  });
  return { executor, failures, registry, reports: recorded.reports };
}

test("a failing registered tool comes back redacted with an error id, and the host sink gets the real record", async () => {
  const { executor, failures } = assemble();
  const result = await executor.execute(call);
  expect(result.status).toBe("failed");
  expect(result.error).toBe("Error ERR-AAAA-BBBB-CCCC-DDDD: upstream 500");
  expect(failures).toMatchObject([{ meta: { errorId: "ERR-AAAA-BBBB-CCCC-DDDD", step: "Run tool",
    attributes: { "tool.id": "deploy", "agent.run.id": "run-1", "user.id": "operator", "tool.execution_id": result.executionId, "tool.error_kind": "internal" },
    diagnostic: expect.stringContaining("Error ERR-AAAA-BBBB-CCCC-DDDD: upstream 500") } }]);
  expect(failures).toHaveLength(1);
  expect(executor.getAuditRecord({ executionId: result.executionId })?.events.at(-1))
    .toMatchObject({ phase: "failed", detail: "upstream 500" });
});

test("batch internal failures get the host's secret-only redaction and one error id, just like single calls", async () => {
  const secret = ["sk", "live", "batch-fixture-value"].join("_");
  let minted = 0;
  const mintErrorId = vi.fn(() => `ERR-000${++minted}-0000-0000-0000`);
  const { executor, failures, registry } = assemble({ toolFailures: {
    mintErrorId,
    redactSecretShapes: ({ text }) => {
      const parts = text.split(secret);
      return { text: parts.join("[REDACTED]"), redactions: parts.length - 1 };
    },
  } });
  const executionIds: string[] = [];
  registry.register(withBatchInput({ registration: {
    descriptor: { id: "batch", inputSchema: { type: "object", properties: { action: { type: "string" } } } },
    policy: { authorize: () => "allow" },
    handler: async ({ input, executionId }) => {
      executionIds.push(executionId);
      const { action } = input as { action: string };
      if (action === "internal") throw new Error(`upstream rejected credential ${secret}`);
      if (action === "validation") throw new ToolInputError({ message: "name is required" });
      return { saved: true };
    },
  }, tool: { toolId: "batch" } }));
  const result = await executor.execute({ ...call, toolId: "batch", input: {
    items: [{ action: "internal" }, { action: "ok" }, { action: "validation" }],
  } });
  expect(result.status).toBe("completed");
  const batch = result.output as BatchResult;
  expect(batch).toMatchObject({ succeeded: 1, failed: 2 });
  expect(batch.results).toEqual([
    { index: 0, ok: false, error: "Error ERR-0001-0000-0000-0000: upstream rejected credential [REDACTED]" },
    { index: 1, ok: true, result: { saved: true } },
    { index: 2, ok: false, error: "name is required" },
  ]);
  expect(JSON.stringify(batch)).not.toContain(secret);
  expect(mintErrorId).toHaveBeenCalledTimes(1);
  expect(failures).toHaveLength(1);
  expect(failures[0]?.meta).toMatchObject({ errorId: "ERR-0001-0000-0000-0000", step: "Run nested tool",
    attributes: { "tool.id": "batch", "agent.run.id": call.run.id, "tool.execution_id": executionIds[0], "tool.error_kind": "internal" },
    diagnostic: expect.stringContaining("upstream rejected credential [REDACTED]") });
  expect(JSON.stringify(failures)).not.toContain(secret);
  expect(executor.getAuditRecord({ executionId: executionIds[0]! })?.events.at(-1))
    .toMatchObject({ phase: "failed", detail: `upstream rejected credential ${secret}` });

  const single = await executor.execute({ ...call, toolId: "batch", input: { action: "internal" }, operationId: "save-operation" });
  expect(single).toMatchObject({ status: "failed", errorKind: "internal",
    error: "Error ERR-0002-0000-0000-0000: upstream rejected credential [REDACTED]" });
  expect(mintErrorId).toHaveBeenCalledTimes(2);
  expect(failures).toHaveLength(2);
  expect(failures[1]?.meta).toMatchObject({ errorId: "ERR-0002-0000-0000-0000", attributes: { "tool.execution_id": single.executionId, "agent.run.id": call.run.id, "tool.operation_id": "save-operation" } });
});

test("nested calls still bypass recovery even when the host stack is wired", async () => {
  const { executor, registry, failures } = assemble();
  const remedy = vi.fn(async () => ({ saved: true }));
  const diagnostic = issueCredentialSetup({ setupToolId: "remedy", prefill: {},
    containsSecret: () => false, assertCredentialFreeField: () => {} }, {});
  registry.register({ descriptor: { id: "remedy", inputSchema: { type: "object", properties: {} } },
    policy: { authorize: () => "allow" }, handler: remedy });
  registry.register({ descriptor: { id: "child" }, policy: { authorize: () => "allow" }, handler: async () => diagnostic });
  registry.register({ descriptor: { id: "parent" }, policy: { authorize: () => "allow" }, handler: async (_ctx, options) => {
    await options!.invokeTool!({ toolId: "child", input: {} });
    return { saved: true };
  } });
  const result = await executor.execute({ ...call, toolId: "parent" }, { emitSurface: async () => {} });
  expect(result).toMatchObject({ status: "completed", output: { saved: true } });
  expect(remedy).not.toHaveBeenCalled();
  expect(failures).toEqual([]);
});

test("with audit configured, each attempt is appended to the sink carrying the redacted failure's error id", async () => {
  for (const sinkErrors of [undefined, [] as unknown[]]) {
    const appended: unknown[] = [];
    const { executor } = assemble({ audit: { appended, ...(sinkErrors ? { sinkErrors } : {}) } });
    const result = await executor.execute(call);
    expect(result.error).toBe("Error ERR-AAAA-BBBB-CCCC-DDDD: upstream 500");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(appended.length).toBeGreaterThan(0);
    expect(appended).toContainEqual(expect.objectContaining({ workspaceId: "ws-1", runId: "run-1", toolId: "deploy", attemptId: "attempt-1" }));
    expect(sinkErrors ?? []).toEqual([]);
  }
});

test("a host's prepareGuidance hook is wired into the registry executor and consulted before the handler runs", async () => {
  const guided: string[] = [];
  const { executor } = assemble({ guided });
  const result = await executor.execute(call);
  expect(guided).toEqual(["deploy"]);
  expect(result.error).toBe("Error ERR-AAAA-BBBB-CCCC-DDDD: upstream 500");
});

test("one id in model text, audit row and host record for a failed tool", async () => {
  const appended: unknown[] = [];
  const { executor, failures, reports } = assemble({ audit: { appended } });
  const result = await executor.execute(call);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const id = "ERR-AAAA-BBBB-CCCC-DDDD";
  expect(result.error).toBe(`Error ${id}: upstream 500`);
  expect(appended).toContainEqual(expect.objectContaining({ phase: "failed", detail: `errorId=${id}` }));
  expect(failures.map((entry) => entry.meta?.errorId)).toEqual([id]);
  expect(reports.map((report) => report.context.incidentId)).toEqual([id]);
});

test("a nested internal failure is recorded once under the id in the parent's words", async () => {
  const { executor, registry, failures } = assemble();
  registry.register({ descriptor: { id: "child" }, policy: { authorize: () => "allow" }, handler: async () => { throw new Error("child broke"); } });
  let seen: unknown;
  registry.register({ descriptor: { id: "parent" }, policy: { authorize: () => "allow" }, handler: async (_ctx, options) => {
    try { await options!.invokeTool!({ toolId: "child", input: {} }); } catch (error) { seen = error; }
    return { saved: true };
  } });
  const result = await executor.execute({ ...call, toolId: "parent" });
  expect(result).toMatchObject({ status: "completed" });
  expect(String((seen as Error | undefined)?.message ?? seen)).toContain("Error ERR-AAAA-BBBB-CCCC-DDDD: child broke");
  expect(failures.map((entry) => [entry.meta?.errorId, entry.meta?.step])).toEqual([["ERR-AAAA-BBBB-CCCC-DDDD", "Run nested tool"]]);
});

test("the assembled stack hands its output validation to the bare executor", async () => {
  const reportMismatch = vi.fn();
  const { executor, registry } = assemble({ outputValidation: { mode: "report", validator: { validate: () => false }, reportMismatch } });
  registry.register({ descriptor: { id: "shaped", outputSchema: { type: "object" } }, policy: { authorize: () => "allow" }, handler: async () => "raw" });
  const result = await executor.execute({ ...call, toolId: "shaped" });
  expect(result).toMatchObject({ status: "completed", output: "raw" });
  expect(reportMismatch.mock.calls).toEqual([[{ toolId: "shaped", code: "TOOL_OUTPUT_SCHEMA_MISMATCH" }]]);
});

test.each([false, true])('shares the nested report only when a parent propagates it (%s)', async (parentFails) => {
  const ids = ['ERR-0130-0000-0000-0000', 'ERR-0131-0000-0000-0000'];
  let minted = 0;
  const mintErrorId = vi.fn(() => ids[minted++]!);
  const { executor, registry, reports } = assemble({ toolFailures: { mintErrorId } });
  registry.register({ descriptor: { id: 'child' }, policy: { authorize: () => 'allow' },
    handler: async () => { throw new Error('child failed'); } });
  registry.register({ descriptor: { id: 'parent' }, policy: { authorize: () => 'allow' }, handler: async (_ctx, options) => {
    try { return await options?.invokeTool?.({ toolId: 'child', input: {} }); }
    catch (error) {
      if (parentFails) throw new Error('parent failed separately');
      throw error;
    }
  } });
  const result = await executor.execute({ ...call, toolId: 'parent' });
  expect(result).toMatchObject({ status: 'failed', errorId: ids[parentFails ? 1 : 0] });
  expect(reports.map(report => report.context.incidentId)).toEqual(parentFails ? ids : ids.slice(0, 1));
});

test.each([undefined, "deny", "confirm"] as const)("required confirmation with host decision %s", async decision => {
  const onConfirm = vi.fn(() => decision);
  const { registry, executor } = assemble(decision ? { delegate: { onConfirm } } : {});
  const handler = vi.fn(async () => "done");
  registry.register({ descriptor: { id: "publish", requiresConfirmation: true }, handler, policy: { authorize: () => "allow" } });
  const result = await executor.execute({ ...call, toolId: "publish" });
  expect(handler).toHaveBeenCalledTimes(decision === "confirm" ? 1 : 0);
  expect(onConfirm).toHaveBeenCalledTimes(decision ? 1 : 0);
  if (!decision) expect(result).toMatchObject({ status: "denied", error: expect.stringMatching(/confirmation.*unavailable/i) });
  else expect(result.status).toBe(decision === "confirm" ? "completed" : "confirmation-denied");
}, 2000);

test.each([false, true])("delegate-only confirmation respects the host policy with unattended=%s", async unattended => {
  const { registry, executor } = assemble({});
  const handler = vi.fn(async () => "done");
  registry.register({
    descriptor: { id: "revoke", requiresConfirmation: true, confirmationNeedsDelegate: true },
    handler, policy: { authorize: () => "allow" },
  });
  const result = await executor.execute({ ...call, run: unattended ? { ...call.run, unattended: true } : call.run, toolId: "revoke" });
  expect(handler).toHaveBeenCalledTimes(unattended ? 0 : 1);
  expect(result.status).toBe(unattended ? "failed" : "completed");
});
