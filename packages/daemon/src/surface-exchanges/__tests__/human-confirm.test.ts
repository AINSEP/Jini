import { frontendCallIds } from '../../frontend-call-ids.js';
import { createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { withAiTracing } from '../../ai-trace-lifecycle.js';
import { withRunApprovalTiming } from '../../run-approval-timing.js';
import { expect, it, vi } from "vitest";
import type { HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import type { ToolExecutionContext, SurfaceEmitter } from "@jini-ai/core";
import { ToolInputError } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "../../surface-exchanges.js";
import { createToolRegistry } from "@jini-ai/core";
import { createToolExecutor } from "../../tool-executor.js";
import { MCP_UI_ACTION_PLAN_META_KEY } from "@jini-ai/protocol/mcp-ui";
import { approvalToolHandler, requireHumanConfirm } from "../human-confirm.js";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";

const CARD = { type: "resource", resource: { uri: "ui://confirm", mimeType: "text/html", text: "" } } as const satisfies UIResource;

const spec: HumanConfirmSpec = { toolId: "delete", errorCode: "DELETE", title: "Delete", details: [], confirmLabel: "Confirm",
  access: { resources: [{ id: "r", label: "r", scope: { personId: "person" }, previous: null, proposed: null, revision: null }] },
  alternatives: [{ id: "once", label: "Once", choice: "once" }] };

it("does not resume after the grant or approving person changes while the card is open", async () => {
  for (const revoked of ["grant", "person"]) {
    let displayed = false;
    const store = createSurfaceExchangeStore({ scheduler: { schedule: () => () => {} }, clock: { nowMs: () => 0 }, idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui" });
    const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "person" }, run: { id: "run" }, input: {}, signal: new AbortController().signal };
    const grant = vi.fn(async () => { if (displayed && revoked === "grant") throw new Error("revoked grant"); });
    const approver = vi.fn(async () => { if (displayed && revoked === "person") throw new Error("changed person"); });
    const surfaces: HumanConfirmSurfaceDeps = { surfaceExchanges: store, assertAccessApprover: approver };
    const writer = vi.fn();
    const promise = requireHumanConfirm({ ctx, surfaces, spec, requireDeleteGrant: grant, render: () => CARD }, {
      emitSurface: async () => { displayed = true; store.deliver({ exchangeId: "exchange", principalId: "person", params: { decision: "confirm" } }, { toolId: "delete" }); },
    }).then(writer);
    await expect(promise).rejects.toThrow(revoked === "grant" ? "revoked grant" : "changed person");
    expect(writer).not.toHaveBeenCalled();
    expect(approver).toHaveBeenCalledTimes(2);
    expect(grant).toHaveBeenCalledTimes(revoked === "grant" ? 2 : 1);
  }
});

it("opens no exchange when already aborted and balances the abort listener", async () => {
  for (const preAborted of [true, false]) {
    const controller = new AbortController();
    if (preAborted) controller.abort();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const store = createSurfaceExchangeStore({ scheduler: { schedule: () => () => {} }, clock: { nowMs: () => 0 }, idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui" });
    const open = vi.spyOn(store, "open");
    const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "person" }, run: { id: "run" }, input: {}, signal: controller.signal };
    const closes: (() => number)[] = [];
    const outcome = await requireHumanConfirm({ ctx, surfaces: { surfaceExchanges: store }, spec: { toolId: spec.toolId, errorCode: spec.errorCode, title: spec.title, details: [], confirmLabel: spec.confirmLabel }, requireDeleteGrant: async () => {}, render: ({ exchange }) => { const close = vi.spyOn(exchange, "close"); closes.push(() => close.mock.calls.length); return CARD; } }, { emitSurface: async () => { controller.abort(); controller.abort(); } });
    expect(outcome).toEqual({ confirmed: false, reason: "abandoned" });
    expect(open).toHaveBeenCalledTimes(preAborted ? 0 : 1);
    expect(add).toHaveBeenCalledTimes(preAborted ? 0 : 1);
    expect(remove).toHaveBeenCalledTimes(preAborted ? 0 : 1);
    if (!preAborted) {
      expect(remove.mock.calls[0]?.slice(0, 2)).toEqual(add.mock.calls[0]?.slice(0, 2));
      expect(add.mock.calls[0]?.[2]).toEqual({ once: true });
    }
    expect(closes[0]?.()).toBe(preAborted ? undefined : 2);
    expect(store.size()).toBe(0);
  }
});

it("does not select an unoffered choice and observes non-restorable receipts", async () => {
  const store = createSurfaceExchangeStore({ scheduler: { schedule: () => () => {} }, clock: { nowMs: () => 0 }, idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui" });
  const open = vi.spyOn(store, "open");
  const controller = new AbortController();
  const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "person" }, run: { id: "run" }, input: {}, signal: controller.signal };
  const receipt = vi.fn();
  const retry = vi.fn(async () => {});
  const emit: SurfaceEmitter = Object.assign(async () => { store.deliver({ exchangeId: "exchange", principalId: "person", params: { decision: "confirm", choice: "unoffered" } }, { toolId: "delete" }); },
    { exchangeLifetime: { signal: controller.signal, runId: "run", toolId: "delete", principalId: "person", retry } });
  const outcome = await requireHumanConfirm({ ctx, surfaces: { surfaceExchanges: store, assertAccessApprover: async () => {}, approvalReceiptsFor: () => ({ onApprovalReceipt: receipt, restorable: false }) }, spec, requireDeleteGrant: async () => {}, render: () => CARD }, { emitSurface: emit });
  expect(outcome).toEqual({ confirmed: true });
  expect(receipt).toHaveBeenCalled();
  const wrapped = open.mock.calls[0]?.[0].emit;
  expect(wrapped?.exchangeLifetime).toMatchObject({ signal: controller.signal, runId: "run", toolId: "delete", principalId: "person" });
  if (!wrapped?.exchangeLifetime) throw new Error("missing exchange lifetime");
  await wrapped.exchangeLifetime.retry({ emit, signal: controller.signal });
  expect(retry).not.toHaveBeenCalled();
});

it("traces the approval policy, emitted card and authenticated decision against the same tool call", async () => {
  const store = createSurfaceExchangeStore({ scheduler: { schedule: () => () => {} }, clock: { nowMs: () => 0 },
    idGenerator: { newId: () => "card" }, defaultChannel: "mcp-ui" });
  const recordFinished = vi.fn();
  const traced = withAiTracing({
    lifecycle: createRunLifecycle({ eventLog: createInMemoryEventLog({}) }), sink: createRecordingAiTraceSink(),
  }, { observability: { recordFinished } });
  const { run } = await traced.start({ contextRef: "approval-test" });
  const ctx: ToolExecutionContext = { executionId: "execute", principal: { id: "person" },
    run: withRunApprovalTiming(traced, { id: run.id }),
    input: { value: "private value" }, signal: new AbortController().signal };
  frontendCallIds.set(ctx.run, "tool-call");
  const emitSurface: SurfaceEmitter = Object.assign(async () => {
    expect(store.deliver({ exchangeId: "card", principalId: "person", params: {
      decision: "confirm", extra: "private response",
    } }, { toolId: spec.toolId, respondedBy: "human" })).toEqual({ ok: true });
  }, { exchangeLifetime: { signal: ctx.signal, runId: run.id, toolId: spec.toolId,
    principalId: "person", retry: async () => {} } });

  await expect(requireHumanConfirm({ ctx, surfaces: { surfaceExchanges: store, assertAccessApprover: async () => {} },
    spec, requireDeleteGrant: async () => {}, render: () => CARD }, { emitSurface })).resolves.toMatchObject({ confirmed: true });
  await traced.finish({ runId: run.id, status: "succeeded", code: null, signal: null, resumable: false });

  const spans = recordFinished.mock.calls.map(([span]) => span);
  expect(spans).toEqual([
    expect.objectContaining({ name: "approval.policy", outcome: "required" }),
    expect.objectContaining({ name: "approval.card", outcome: "emitted" }),
    expect.objectContaining({ name: "approval.decision", outcome: "approved",
      attributes: expect.objectContaining({ "approval.responded_by": "human" }) }),
  ]);
  for (const span of spans) {
    expect(span).toMatchObject({ traceId: run.id, attributes: {
      "tool.id": spec.toolId, "tool.execution_id": "execute", "tool.use_id": "tool-call",
    } });
  }
  expect(JSON.stringify(spans)).not.toMatch(/private value|private response/);
});

it("passes a non-restorable emitter with no exchange lifetime through unchanged", async () => {
  const store = createSurfaceExchangeStore({ scheduler: { schedule: () => () => {} }, clock: { nowMs: () => 0 }, idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui" });
  const open = vi.spyOn(store, "open");
  const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "person" }, run: { id: "run" }, input: {}, signal: new AbortController().signal };
  const receipt = vi.fn();
  const emit: SurfaceEmitter = async () => { store.deliver({ exchangeId: "exchange", principalId: "person", params: { decision: "confirm" } }, { toolId: "delete" }); };
  const outcome = await requireHumanConfirm({ ctx, surfaces: { surfaceExchanges: store, assertAccessApprover: async () => {}, approvalReceiptsFor: () => ({ onApprovalReceipt: receipt, restorable: false }) }, spec, requireDeleteGrant: async () => {}, render: () => CARD }, { emitSurface: emit });
  expect(outcome).toEqual({ confirmed: true });
  expect(open.mock.calls[0]?.[0].emit).toBe(emit);
  expect(open.mock.calls[0]?.[0].emit.exchangeLifetime).toBeUndefined();
});

function approvalFixture(input: unknown = {}) {
  const surfaceExchanges = createSurfaceExchangeStore({
    scheduler: { schedule: () => () => {} }, clock: { nowMs: () => 0 },
    idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui",
  });
  const surfaces = { surfaceExchanges, assertAccessApprover: async () => {} };
  const ctx: ToolExecutionContext = {
    executionId: "ex", principal: { id: "person" }, run: { id: "r" },
    signal: new AbortController().signal, input,
  };
  const { access: _access, ...ordinary } = spec;
  return { surfaces, ctx, ordinary };
}

it.each([
  { respondedBy: "human", outcome: { confirmed: true, respondedBy: "human" } },
  { respondedBy: "agent", outcome: { confirmed: false, reason: "declined" } },
] as const)("requires a visible card even with scheduled approval and handles an answer from $respondedBy", async ({ respondedBy, outcome }) => {
  const { ctx, surfaces, ordinary } = approvalFixture();
  const claim = vi.fn(() => true);
  const { alternatives: _alternatives, ...card } = ordinary;
  const emitSurface = vi.fn(async () => {
    expect(surfaces.surfaceExchanges.deliver({
      exchangeId: "exchange", principalId: "person", params: { decision: "confirm" },
    }, { toolId: "delete", respondedBy })).toEqual({ ok: true });
  });
  const result = await requireHumanConfirm({
    ctx: { ...ctx, run: { ...ctx.run, scheduled: true, actionGate: { claim } } },
    surfaces, spec: { ...card, humanOnly: true },
    requireDeleteGrant: async () => {}, render: () => CARD,
  }, { emitSurface });
  expect(result).toEqual(outcome);
  expect(claim).not.toHaveBeenCalled();
  expect(emitSurface).toHaveBeenCalledTimes(1);
});

it("an abandoned approval cannot restart the tool through a late card reply", async () => {
  const { ctx, surfaces, ordinary } = approvalFixture();
  const controller = new AbortController();
  const retry = vi.fn(async () => {});
  const emit: SurfaceEmitter = Object.assign(async () => { controller.abort(); }, {
    exchangeLifetime: { signal: controller.signal, runId: "r", toolId: "delete", principalId: "person", retry },
  });
  const outcome = await requireHumanConfirm({ ctx: { ...ctx, signal: controller.signal }, surfaces,
    spec: ordinary, requireDeleteGrant: async () => {}, render: () => CARD }, { emitSurface: emit });
  expect(outcome).toEqual({ confirmed: false, reason: "abandoned" });
  expect(surfaces.surfaceExchanges.size()).toBe(0);
  expect(await surfaces.surfaceExchanges.restore!({ exchangeId: "exchange", principalId: "person", emit },
    { toolId: "delete", params: { decision: "confirm" } })).toEqual({ ok: false, reason: "unknown-or-closed" });
  expect(retry).not.toHaveBeenCalled();
});

it("refuses a headless confirmation without rendering a card", async () => {
  const { ctx, surfaces, ordinary } = approvalFixture();
  const render = vi.fn(() => CARD);
  const result = requireHumanConfirm({ ctx, surfaces, spec: ordinary, requireDeleteGrant: async () => {}, render });
  await expect(result).rejects.toBeInstanceOf(ToolInputError);
  await expect(result).rejects.toThrow("DELETE_NO_CONFIRMATION_CHANNEL: delete: this execution context has no interactive confirmation channel (no emitSurface), so a human cannot approve this action here. Nothing was changed.");
  expect(render.mock.calls).toEqual([]);
  expect(surfaces.surfaceExchanges.size()).toBe(0);
});

it("uses an explicit offered alternative from the real exchange and reports its receipt", async () => {
  const { ctx, surfaces } = approvalFixture();
  let openId = "";
  const receipt = vi.fn();
  const assertAccessApprover = vi.fn(async () => {});
  const emitSurface: SurfaceEmitter = Object.assign(async () => {
    expect(surfaces.surfaceExchanges.deliver({
      exchangeId: openId, principalId: "person", params: { decision: "confirm", choice: "once" },
    }, { toolId: "delete" })).toEqual({ ok: true });
    expect(surfaces.surfaceExchanges.deliver({
      exchangeId: openId, principalId: "person", params: { decision: "cancel" },
    }, { toolId: "delete", respondedBy: "agent" })).toEqual({ ok: false, reason: "unknown-or-closed" });
  }, { exchangeLifetime: { signal: ctx.signal, runId: "r", toolId: "delete", principalId: "person", retry: async () => {} } });
  const outcome = await requireHumanConfirm({
    ctx, spec,
    surfaces: { ...surfaces, assertAccessApprover, approvalReceiptsFor: () => ({ onApprovalReceipt: receipt }) },
    requireDeleteGrant: async () => {},
    render: ({ exchange, alternatives }) => {
      openId = exchange.id;
      expect(alternatives).toEqual([{ id: "once", label: "Once", choice: "once" }]);
      return CARD;
    },
  }, { emitSurface });
  expect(outcome).toEqual({ confirmed: true, choice: "once" });
  expect(assertAccessApprover.mock.calls).toEqual([
    [{ principalId: "person", toolId: "delete" }], [{ principalId: "person", toolId: "delete" }],
  ]);
  expect(receipt.mock.calls).toEqual([
    [{ receipt: { exchangeId: "exchange", kind: "open" }, runId: "r", principalId: "person" }, {}],
    [{ receipt: { exchangeId: "exchange", kind: "answered", confirmed: true, respondedBy: "human" }, runId: "r", principalId: "person" }, {}],
  ]);
  expect(surfaces.surfaceExchanges.size()).toBe(0);
});

it.each([
  { principalId: "visitor", canVerify: true, error: "delete: this access proposal belongs to another person. Nothing was changed. Request access for your own signed-in session." },
  { principalId: "person", canVerify: false, error: "delete: this chat cannot verify the person approving access. Nothing was changed. Reopen the chat in your signed-in admin session." },
])("does not render access details for $principalId (verified host available: $canVerify)", async ({ principalId, canVerify, error }) => {
  const { ctx, surfaces: { surfaceExchanges } } = approvalFixture();
  const verify = vi.fn(async () => {});
  const render = vi.fn(() => CARD);
  const emitSurface = vi.fn(async () => {});
  const result = requireHumanConfirm({
    ctx: { ...ctx, principal: { id: principalId } }, spec,
    surfaces: { surfaceExchanges, ...(canVerify ? { assertAccessApprover: verify } : {}) },
    requireDeleteGrant: async () => {}, render,
  }, { emitSurface });
  await expect(result).rejects.toBeInstanceOf(ToolInputError);
  await expect(result).rejects.toThrow(error);
  expect(surfaceExchanges.size()).toBe(0);
  expect(render.mock.calls).toEqual([]);
  expect(emitSurface.mock.calls).toEqual([]);
  expect(verify.mock.calls).toEqual([]);
});

it("returns a default cancellation result without calling the domain writer", async () => {
  const { ctx, surfaces, ordinary } = approvalFixture();
  const confirm = vi.fn(async () => ({ confirmed: false, reason: "declined" } as const));
  const run = vi.fn(async () => "changed");
  const handler = approvalToolHandler({
    surfaces, prepare: async () => "draft", describe: () => ordinary, run, confirm,
    combineDescriptions: () => { throw new Error("single item must not be combined"); },
  });
  const options = { emitSurface: async () => {} };
  expect(await handler(ctx, options)).toEqual({ executed: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
  expect(confirm.mock.calls).toEqual([[{ ctx, surfaces, spec: ordinary }, options]]);
  expect(run.mock.calls).toEqual([]);
});

it("reuses a grant only for the prepared item and records the approving actor", async () => {
  const { ctx, surfaces, ordinary } = approvalFixture();
  const confirm = vi.fn(async () => ({ confirmed: true, choice: "once" } as const));
  const keys = new Set<string>();
  const run = vi.fn(async ({ prepared, confirmer, choice }: {
    prepared: string; confirmer: { id: string }; choice?: string;
  }) => ({ item: prepared, actor: confirmer.id, choice }));
  const has = vi.fn(async ({ key }: { key: string }) => keys.has(key));
  const grant = vi.fn(async ({ key }: { key: string }) => { keys.add(key); });
  const handler = approvalToolHandler({
    surfaces, prepare: async () => "draft-7", describe: () => ordinary, run, confirm,
    combineDescriptions: () => { throw new Error("single item must not be combined"); },
  }, { remembered: { has, grant }, rememberKey: ({ prepared }) => `remove:${prepared}` });
  expect(await handler(ctx)).toEqual({ item: "draft-7", actor: "person", choice: "once" });
  expect(await handler(ctx)).toEqual({ item: "draft-7", actor: "person", choice: undefined });
  expect(confirm.mock.calls).toEqual([[{ ctx, surfaces, spec: ordinary }, {}]]);
  expect(has.mock.calls).toEqual([[{ ctx, key: "remove:draft-7" }], [{ ctx, key: "remove:draft-7" }]]);
  expect(grant.mock.calls).toEqual([[{ ctx, key: "remove:draft-7", confirmer: { id: "person", kind: "user" } }]]);
});

it("requires a decision for an access change even when ordinary changes would not ask", async () => {
  const { ctx, surfaces } = approvalFixture();
  const confirm = vi.fn(async () => ({ confirmed: false, reason: "expired" } as const));
  const run = vi.fn(async () => "changed");
  const handler = approvalToolHandler({
    surfaces, prepare: async () => "change-3", describe: () => spec, run, confirm,
    combineDescriptions: () => { throw new Error("single item must not be combined"); },
  }, { ask: () => false, declined: ({ reason, prepared }) => ({ refused: reason, item: prepared }) });
  expect(await handler(ctx)).toEqual({ refused: "expired", item: "change-3" });
  expect(confirm.mock.calls).toEqual([[{ ctx, surfaces, spec }, {}]]);
  expect(run.mock.calls).toEqual([]);
});

it("asks once for a combined batch and applies the offered choice in input order", async () => {
  const { ctx, surfaces, ordinary } = approvalFixture({ items: [{ id: "b" }, { id: "a" }] });
  const confirm = vi.fn(async () => ({ confirmed: true, choice: "once" } as const));
  const handler = approvalToolHandler({
    surfaces,
    prepare: async ({ ctx: itemCtx }) => (itemCtx.input as { id: string }).id,
    describe: ({ prepared }) => ({ ...ordinary, title: `Remove ${prepared}` }),
    combineDescriptions: ({ descriptions }) => ({ ...ordinary, title: descriptions.map(({ title }) => title).join(" and ") }),
    confirm,
    run: async ({ prepared, confirmer, choice }) => ({ id: prepared, actor: confirmer.id, mode: choice }),
  }, { batch: true });
  expect(await handler(ctx)).toEqual({
    batch: true, total: 2, results: [{ id: "b", actor: "person", mode: "once" }, { id: "a", actor: "person", mode: "once" }],
  });
  expect(confirm.mock.calls).toEqual([[{ ctx, surfaces, spec: { ...ordinary, title: "Remove b and Remove a" } }, {}]]);
});

it("lets the exchange handle rejected receipt observers without changing confirmation", async () => {
  const { surfaces, ordinary, ctx } = approvalFixture();
  const failure = Promise.reject(new Error("observer unavailable"));
  // Keep the failure handled even if the wrapper drops the promise.
  await failure.catch(() => {});
  const handled = vi.spyOn(failure, "catch");
  const emitSurface: SurfaceEmitter = Object.assign(async () => {
    surfaces.surfaceExchanges.deliver({
      exchangeId: "exchange", principalId: "person", params: { decision: "confirm" },
    }, { toolId: "delete" });
  }, { exchangeLifetime: { signal: ctx.signal, runId: "r", toolId: "delete", principalId: "person", retry: async () => {} } });
  const outcome = await requireHumanConfirm({
    ctx, spec: ordinary, requireDeleteGrant: async () => {}, render: () => CARD,
    surfaces: { ...surfaces, approvalReceiptsFor: () => ({ onApprovalReceipt: () => failure }) },
  }, { emitSurface });
  expect(outcome).toEqual({ confirmed: true });
  expect(handled).toHaveBeenCalledTimes(2);
});

it.each([
  ["confirm", undefined, "confirmed", "Publish policy"],
  ["cancel", undefined, "declined", "Keep draft"],
  ["confirm", "always", "confirmed", "Always publish"],
] as const)("puts the card's own buttons and the pressed one on the tool result (%s %s)", async (decision, choice, expected, pressed) => {
  const store = createSurfaceExchangeStore({ scheduler: { schedule: () => () => {} }, clock: { nowMs: () => 0 }, idGenerator: { newId: () => "exchange" }, defaultChannel: "mcp-ui" });
  const registry = createToolRegistry({});
  registry.register({
    descriptor: { id: "publish" },
    handler: async (ctx, options) => {
      const outcome = await requireHumanConfirm({ ctx, surfaces: { surfaceExchanges: store },
        spec: { toolId: "publish", errorCode: "PUBLISH", title: "Publish?", details: [], confirmLabel: "Unused spec label",
          ...(choice ? { alternatives: [{ id: "always", label: "Always publish", choice: "always" }] } : {}) },
        requireDeleteGrant: async () => {}, render: () => ({ ...CARD, resource: { ...CARD.resource, _meta: { [MCP_UI_ACTION_PLAN_META_KEY]: { title: "Publish?",
          actions: [{ id: "confirm", label: "Publish policy" }, { id: "always", label: "Always publish" }, { id: "cancel", label: "Keep draft" }] } } } }) }, options);
      return { published: outcome.confirmed };
    },
    policy: { authorize: () => "allow" },
  });
  const result = await createToolExecutor({ registry }).execute({ principal: { id: "person" }, run: { id: "run" }, toolId: "publish", input: {} }, {
    emitSurface: async () => { store.deliver({ exchangeId: "exchange", principalId: "person", params: { decision, ...(choice ? { choice: "always" } : {}) } }, { toolId: "publish" }); },
  });
  expect(result.output).toEqual({ published: decision === "confirm", approvalCard: {
    decision: expected, buttons: ["Publish policy", "Always publish", "Keep draft"], pressed,
    note: "This approval card is closed. Do not ask the person to press a button on it.",
  } });
});

/** A run-bound card (its emitter carries the executor's lease) on a hand-driven scheduler. */
function cardFixture(input: unknown = {}) {
  const timers: { delayMs: number; callback: () => void }[] = [];
  let now = 0, nextId = 0;
  const store = createSurfaceExchangeStore({
    scheduler: { schedule: (timer) => { timers.push(timer); return () => { timers.splice(timers.indexOf(timer) >>> 0, 1); }; } },
    clock: { nowMs: () => now }, idGenerator: { newId: () => `card-${++nextId}` }, defaultChannel: "mcp-ui",
  });
  const controller = new AbortController();
  const ctx: ToolExecutionContext = { executionId: "ex", principal: { id: "person" }, run: { id: "r" }, signal: controller.signal, input };
  const receipt = vi.fn();
  const surfaces: HumanConfirmSurfaceDeps = { surfaceExchanges: store, approvalReceiptsFor: () => ({ onApprovalReceipt: receipt }) };
  const rendered: HumanConfirmSpec[] = [];
  const confirm = (required: { ctx: ToolExecutionContext; surfaces: HumanConfirmSurfaceDeps; spec: HumanConfirmSpec }, options: Parameters<typeof requireHumanConfirm>[1]) =>
    requireHumanConfirm({ ...required, requireDeleteGrant: async () => {}, render: ({ spec: drawn }) => { rendered.push(drawn); return CARD; } }, options);
  let shown!: () => void;
  const opened = new Promise<void>((resolve) => { shown = resolve; });
  const emitSurface: SurfaceEmitter = Object.assign(async () => { shown(); },
    { exchangeLifetime: { signal: controller.signal, runId: "r", toolId: "delete", principalId: "person", retry: async () => {} } });
  const { access: _access, alternatives: _alternatives, ...card } = spec;
  return { store, ctx, surfaces, rendered, confirm, emitSurface, opened, controller, receipt, timers, card,
    expire: () => { now += Math.min(...timers.map((timer) => timer.delayMs)); timers.at(-1)!.callback(); },
    answer: () => store.deliver({ exchangeId: "card-1", principalId: "person", params: { decision: "confirm" } }, { toolId: "delete" }) };
}

function cardHandler(f: ReturnType<typeof cardFixture>, options: Parameters<typeof approvalToolHandler>[1] = {}) {
  return approvalToolHandler({
    surfaces: f.surfaces, confirm: f.confirm, prepare: async ({ ctx }) => ctx.input,
    describe: () => ({ ...f.card, title: "Delete the page", description: "Host words" }),
    combineDescriptions: () => ({ ...f.card, title: "Delete two pages", description: "Host words" }),
    run: async () => "deleted",
  }, options);
}

it("expires an idle timed card and reports that in its receipt", async () => {
  const f = cardFixture();
  const result = cardHandler(f, { timed: true })(f.ctx, { emitSurface: f.emitSurface });
  await f.opened;
  expect(f.timers).toHaveLength(2);
  await vi.waitFor(() => expect(f.receipt).toHaveBeenCalled());
  f.expire();
  expect(await result).toMatchObject({ executed: false, reason: "expired" });
  expect(f.receipt.mock.calls.map(([{ receipt }]) => [receipt.kind, receipt.reason])).toEqual([["open", undefined], ["ended", "expired"]]);
});

it("still closes a timed card when its run is cancelled", async () => {
  const f = cardFixture();
  const result = cardHandler(f, { timed: true })(f.ctx, { emitSurface: f.emitSurface });
  await f.opened;
  f.controller.abort();
  expect(await result).toMatchObject({ executed: false, reason: "abandoned" });
  expect(f.store.size()).toBe(0);
});

it("leaves a default run-bound card waiting with no timers", async () => {
  const f = cardFixture();
  const result = cardHandler(f)(f.ctx, { emitSurface: f.emitSurface });
  await f.opened;
  expect(f.timers).toEqual([]);
  expect(f.answer()).toEqual({ ok: true });
  expect(await result).toBe("deleted");
});

it.each([
  { name: "a single card", input: {}, keepHostCopy: true, title: "Delete the page", description: "Host words" },
  { name: "a batched card", input: { items: [{ id: "a" }, { id: "b" }] }, keepHostCopy: true, title: "Delete two pages", description: "Host words" },
  { name: "a card by default", input: {}, keepHostCopy: false, title: "Assistant title", description: "Assistant words" },
])("words $name as the host asked", async ({ input, keepHostCopy, title, description }) => {
  const f = cardFixture(input);
  const ctx = { ...f.ctx, assistantApproval: { title: "Assistant title", explanation: "Assistant words" } };
  const result = cardHandler(f, { batch: true, ...(keepHostCopy ? { keepHostCopy } : {}) })(ctx, { emitSurface: f.emitSurface });
  await f.opened;
  f.answer();
  await result;
  expect(f.rendered.map((drawn) => [drawn.title, drawn.description])).toEqual([[title, description]]);
});
