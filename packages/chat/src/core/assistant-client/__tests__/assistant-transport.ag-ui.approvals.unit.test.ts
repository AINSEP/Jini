import type { RunAgentInput } from "@ag-ui/core";
import { createAgUiApprovalRunClient, type AgUiClient, type AgUiDurableLocalCliBinding } from "../ag-ui-transport.js";
import { describe, expect, it, vi } from "vitest";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createAgUiApprovalRelay, createAgUiResumeInput, routeApprovalToolCall } from "../ag-ui-approval-relay.js";

describe("AG-UI parked approvals", () => {
  it("resumes one parked exchange once with its original parent run", async () => {
    const resume = vi.fn(async () => ({ runId: "resumed" }));
    const approvals = createAgUiApprovalRelay({ ports: {
      resume, isAccepted: () => false,
      copy: { expired: "Expired", unsent: "Unsent" },
    } });
    approvals.beginTurn({ threadId: "thread", segmentRunId: "parent", signal: new AbortController().signal,
      handlers: { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() } });
    approvals.confirmStart({ segmentRunId: "parent", runId: "parent" });
    approvals.observe({ threadId: "thread", input: { threadId: "thread", runId: "parent" } as RunAgentInput,
      event: { type: "RUN_FINISHED", threadId: "thread", runId: "parent", outcome: { type: "interrupt",
        interrupts: [{ id: "pause", reason: "confirmation", metadata: { exchangeId: "exchange" } }] } } });
    expect(await Promise.all([
      approvals.answer({ exchangeId: "exchange", allow: true }),
      approvals.answer({ exchangeId: "exchange", allow: true }),
    ])).toEqual([true, true]);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({
      threadId: "thread", parentRunId: "parent",
      resume: [{ interruptId: "pause", status: "resolved", payload: "allow" }],
    }), {});
  });

  it("an expired resume shows the plain refusal once and never acknowledges a repeat as sent", async () => {
    let refuse!: (error: unknown) => void;
    const resume = vi.fn(() => new Promise<{ runId: string }>((_resolve, reject) => { refuse = reject; }));
    const onError = vi.fn();
    const approvals = createAgUiApprovalRelay({ ports: {
      resume, isAccepted: () => true, copy: { expired: "Expired", unsent: "Unsent" },
    } });
    const onDone = vi.fn();
    approvals.beginTurn({ threadId: "thread", segmentRunId: "parent", signal: new AbortController().signal,
      handlers: { onEvent: vi.fn(), onError, onDone } });
    approvals.confirmStart({ segmentRunId: "parent", runId: "parent" });
    approvals.observe({ threadId: "thread", input: { threadId: "thread", runId: "parent" } as RunAgentInput,
      event: { type: "RUN_STARTED", runId: "parent" } });
    approvals.observe({ threadId: "thread", input: { threadId: "thread", runId: "parent" } as RunAgentInput,
      event: { type: "RUN_FINISHED", threadId: "thread", runId: "parent", outcome: { type: "interrupt",
        interrupts: [{ id: "pause", reason: "confirmation", metadata: { exchangeId: "exchange" } }] } } });
    // An accepted (durable) turn's segment never reports onDone at an interrupt: ag-ui-transport's
    // settleRunOnce leaves the one onDone to the checkpoint follower, which fires at the run's real end.
    const fallback = vi.fn(async () => ({ content: [{ type: "text" as const, text: "fallback" }] }));
    const route = routeApprovalToolCall({ approvals, fallback, copy: { sent: "Answer sent", notSent: "Answer not sent" } });
    const call = { name: "approval", arguments: { __exchangeId: "exchange", decision: "confirm" } };
    const first = route(call);
    const concurrent = route(call);
    await Promise.resolve();
    refuse(Object.assign(new Error("refused"), { status: 400 }));
    const refusal = { isError: true, content: [{ type: "text", text: "Expired" }] };
    expect(await first).toEqual(refusal);
    expect(await concurrent).toEqual(refusal);
    expect(await route(call)).toEqual(refusal);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("Expired"));
    expect(onDone).not.toHaveBeenCalled();
  });

  it("routes an unmatched exchange to the original fallback", async () => {
    const fallback = vi.fn(async () => ({ content: [{ type: "text" as const, text: "fallback" }] }));
    const answer = vi.fn(async () => true);
    const route = routeApprovalToolCall({ approvals: { answersExchange: () => false, answer }, fallback,
      copy: { sent: "Sent", notSent: "Not sent" } });
    const call = { name: "approval", arguments: { __exchangeId: "foreign", decision: "confirm" } };
    expect(await route(call)).toEqual({ content: [{ type: "text", text: "fallback" }] });
    expect(fallback).toHaveBeenCalledWith(call);
    expect(answer).not.toHaveBeenCalled();
  });

  describe("delivery-only turns, refusals and stop", () => {
    const parentInput = { threadId: "thread", runId: "parent" } as RunAgentInput;
    const interrupt = (exchangeId = "exchange") => ({ type: "RUN_FINISHED", threadId: "thread", runId: "parent", outcome: { type: "interrupt",
      interrupts: [{ id: "other", reason: "confirmation" }, { id: "pause", reason: "confirmation", metadata: { exchangeId } }] } });
    function relay(resume: (...args: never[]) => Promise<{ runId: string }>) {
      const handlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() };
      const approvals = createAgUiApprovalRelay({ ports: { resume: resume as never, isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
      const segment = approvals.beginTurn({ threadId: "thread", segmentRunId: "parent", signal: new AbortController().signal, handlers });
      approvals.confirmStart({ segmentRunId: "parent", runId: "parent" });
      return { approvals, segment, handlers };
    }
    const usage = (n: number) => ({ kind: "usage", inputTokens: n }) as never;
    const text = (value: string) => ({ kind: "text", text: value }) as never;

    it("holds a parked segment's end, and an expired resume settles one transcript with the last usage", async () => {
      const { approvals, segment, handlers } = relay(async () => { throw new Error("HTTP 400", { cause: new Error("daemon detail") }); });
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt() });
      segment.onDone([text("a"), usage(1)]);
      expect(handlers.onDone).not.toHaveBeenCalled();
      expect(await approvals.answer({ exchangeId: "exchange", allow: false })).toBe(false);
      expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(new Error("Expired"));
      expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([text("a"), usage(1)]);
      // Settled: no answer right remains. The expired card still belongs to AG-UI.
      const fallback = vi.fn();
      const route = routeApprovalToolCall({ approvals, fallback, copy: { sent: "Sent", notSent: "Answer not sent" } });
      expect(await route({ name: "approval", arguments: { __exchangeId: "exchange", decision: "confirm" } }))
        .toEqual({ isError: true, content: [{ type: "text", text: "Expired" }] });
      expect(fallback).not.toHaveBeenCalled();
      expect(approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
      expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(false);
      segment.onEvent(text("late"));
      segment.onError(new Error("late"));
      segment.onDone([]);
      expect(handlers.onEvent).not.toHaveBeenCalled();
      expect(handlers.onError).toHaveBeenCalledTimes(1);
      expect(handlers.onDone).toHaveBeenCalledTimes(1);
    });

    it("an 'HTTP 400' anywhere in the cause chain is the expiry refusal", async () => {
      const { approvals, segment, handlers } = relay(async () => { throw new Error("resume failed", { cause: new Error("POST /runs: HTTP 400 Bad Request") }); });
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt() });
      segment.onDone([]);
      expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(false);
      expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(new Error("Expired"));
    });

    it("a resumed segment answers the pause, sends a deny decision, and its own end settles the carried transcript", async () => {
      const resume = vi.fn(async () => ({ runId: "resumed" }));
      const { approvals, segment, handlers } = relay(resume);
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt() });
      segment.onDone([usage(1), text("before")]);
      expect(await approvals.answer({ exchangeId: "exchange", allow: false })).toBe(true);
      expect(resume).toHaveBeenCalledWith(expect.objectContaining({ parentRunId: "parent", resume: [{ interruptId: "pause", status: "resolved", payload: "deny" }],
        input: { history: [], signal: expect.any(AbortSignal), conversationId: "thread" } }), {});
      const resumedInput = { threadId: "thread", runId: "resumed", parentRunId: "parent" } as RunAgentInput;
      approvals.bindResume({ input: resumedInput });
      approvals.observe({ threadId: "thread", input: resumedInput, event: { type: "RUN_STARTED", runId: "resumed" } });
      segment.onDone([usage(5), text("after")]);
      expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([text("before"), usage(5), text("after")]);
      expect(handlers.onError).not.toHaveBeenCalled();
    });

    it("stop releases the bound run: returns the resumed run id and settles a turn whose segment already ended", async () => {
      const { approvals, segment, handlers } = relay(async () => ({ runId: "resumed" }));
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt() });
      segment.onDone([text("held")]);
      expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(true);
      expect(approvals.release({ runId: "stray" })).toBeUndefined();
      expect(approvals.release({ runId: "parent" })).toBe("resumed");
      expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([text("held")]);
      expect(approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
      expect(approvals.release({ runId: "parent" })).toBeUndefined();
    });

    it("parks nothing for a finish without a confirmation interrupt, or for an unknown thread", async () => {
      const { approvals, segment, handlers } = relay(async () => ({ runId: "resumed" }));
      approvals.observe({ threadId: "thread", input: parentInput, event: { type: "RUN_FINISHED", threadId: "thread", runId: "parent", outcome: { type: "interrupt", interrupts: "none" } } });
      approvals.observe({ threadId: "thread", input: parentInput, event: { type: "RUN_FINISHED", threadId: "thread", runId: "parent", outcome: { type: "success" } } });
      approvals.observe({ threadId: "elsewhere", input: parentInput, event: interrupt("foreign") });
      approvals.observe({ threadId: "thread", input: parentInput, event: null });
      expect(approvals.answersExchange({ exchangeId: "foreign" })).toBe(false);
      segment.onDone([text("done")]);
      expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([text("done")]);
    });

    it("a live segment forwards its events and errors to the turn until it settles", () => {
      const { segment, handlers } = relay(async () => ({ runId: "resumed" }));
      segment.onEvent(text("live"));
      segment.onError(new Error("segment failed"));
      expect(handlers.onEvent).toHaveBeenCalledExactlyOnceWith(text("live"));
      expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(new Error("segment failed"));
    });

    it("an expired resume settles the held turn once, so a later stop does not deliver a second transcript", async () => {
      const { approvals, segment, handlers } = relay(async () => { throw new Error("HTTP 400"); });
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt() });
      segment.onDone([text("held")]);
      expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(false);
      expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([text("held")]);
      expect(approvals.release({ runId: "parent" })).toBeUndefined();
      expect(handlers.onDone).toHaveBeenCalledTimes(1);
    });

    it("a resume refused after stop already settled the turn reports no refusal", async () => {
      let reject!: (error: unknown) => void;
      const { approvals, segment, handlers } = relay(() => new Promise<{ runId: string }>((_resolve, fail) => { reject = fail; }));
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt() });
      segment.onDone([text("held")]);
      const answered = approvals.answer({ exchangeId: "exchange", allow: true });
      expect(approvals.release({ runId: "parent" })).toBeUndefined();
      expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([text("held")]);
      reject(new Error("HTTP 503"));
      expect(await answered).toBe(false);
      expect(handlers.onError).not.toHaveBeenCalled();
      expect(handlers.onDone).toHaveBeenCalledTimes(1);
    });

    it("a superseded card cannot send on either route while the current card can retry", async () => {
      const resume = vi.fn(async () => { throw new Error("HTTP 503"); });
      const { approvals, handlers } = relay(resume);
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt("first") });
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt("second") });
      const fallback = vi.fn();
      const route = routeApprovalToolCall({ approvals, fallback, copy: { sent: "Sent", notSent: "Answer not sent" } });
      expect(await route({ name: "approval", arguments: { __exchangeId: "first", decision: "confirm" } }))
        .toEqual({ isError: true, content: [{ type: "text", text: "Unsent" }] });
      expect(resume).not.toHaveBeenCalled();
      expect(fallback).not.toHaveBeenCalled();
      expect(await approvals.answer({ exchangeId: "second", allow: false })).toBe(false);
      expect(await approvals.answer({ exchangeId: "second", allow: true })).toBe(false);
      expect(resume).toHaveBeenCalledTimes(2);
      expect(handlers.onError).not.toHaveBeenCalled();
      expect(handlers.onDone).not.toHaveBeenCalled();
    });

    it("a durable turn's resume segment frames never reach the turn: its follower renders the resumed run", async () => {
      const handlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() };
      const resume = vi.fn(async ({ handlers: segment }: { handlers: { onEvent: (e: never) => void; onError: (e: Error) => void; onDone: (f: never[]) => void } }) => {
        segment.onEvent(text("duplicate"));
        segment.onError(new Error("segment noise"));
        segment.onDone([text("duplicate")]);
        return { runId: "resumed" };
      });
      const approvals = createAgUiApprovalRelay({ ports: { resume: resume as never, isAccepted: ({ runId }) => runId === "canon", copy: { expired: "Expired", unsent: "Unsent" } } });
      approvals.beginTurn({ threadId: "thread", segmentRunId: "parent", signal: new AbortController().signal, handlers });
      approvals.confirmStart({ segmentRunId: "parent", runId: "canon" });
      approvals.observe({ threadId: "thread", input: parentInput, event: { ...interrupt(), runId: "canon" } });
      expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(true);
      expect(resume).toHaveBeenCalledTimes(1);
      expect(handlers.onEvent).not.toHaveBeenCalled();
      expect(handlers.onError).not.toHaveBeenCalled();
      expect(handlers.onDone).not.toHaveBeenCalled();
    });

    it("routes a cancel decision as deny and acknowledges a sent answer", async () => {
      const answer = vi.fn(async () => true);
      const fallback = vi.fn();
      const route = routeApprovalToolCall({ approvals: { answersExchange: () => true, answer }, fallback, copy: { sent: "Sent", notSent: "Not sent" } });
      expect(await route({ name: "approval", arguments: { __exchangeId: "exchange", decision: "cancel" } }))
        .toEqual({ isError: false, content: [{ type: "text", text: "Sent" }] });
      expect(answer).toHaveBeenCalledWith({ exchangeId: "exchange", allow: false }, {});
      const noId = { name: "approval", arguments: { decision: "confirm" } };
      await route(noId);
      expect(fallback).toHaveBeenCalledWith(noId);
    });
  });
});

const wireInterrupt = (runId: string, exchangeId = "exchange") => ({ type: "RUN_FINISHED", threadId: "thread", runId,
  outcome: { type: "interrupt", interrupts: [{ id: "pause", reason: "confirmation", metadata: { exchangeId } }] } });

it("keeps only a bounded window of retired exchanges and settles each turn once", async () => {
  const resume = vi.fn(async () => { throw Object.assign(new Error("request expired"), { status: 400 }); });
  const handlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() };
  const approvals = createAgUiApprovalRelay({ ports: { resume, isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  const count = 320;
  const retained = 256;
  for (let index = 0; index < count; index++) {
    const runId = `run-${index}`;
    const exchangeId = `exchange-${index}`;
    const input = { threadId: "thread", runId } as RunAgentInput;
    const segment = approvals.beginTurn({
      threadId: input.threadId, segmentRunId: runId, signal: new AbortController().signal, handlers,
    });
    approvals.confirmStart({ segmentRunId: runId, runId });
    approvals.observe({ threadId: input.threadId, input, event: wireInterrupt(runId, exchangeId) });
    segment.onDone([]);

    if (index % 2 === 0) expect(await approvals.answer({ exchangeId, allow: true })).toBe(false);
    approvals.release({ runId });
    segment.onDone([]);
  }
  expect(handlers.onDone).toHaveBeenCalledTimes(count);
  expect(handlers.onError).toHaveBeenCalledTimes(count / 2);

  const fallback = vi.fn(async () => ({ content: [{ type: "text" as const, text: "fallback" }] }));
  const route = routeApprovalToolCall({ approvals, fallback, copy: { sent: "Sent", notSent: "Not sent" } });
  for (let index = count - retained; index < count; index++) {
    const call = { name: "approval", arguments: { __exchangeId: `exchange-${index}`, decision: "confirm" } };
    expect(await route(call)).toEqual({ isError: true, content: [{ type: "text", text: index % 2 === 0 ? "Expired" : "Unsent" }] });
  }
  expect(fallback).not.toHaveBeenCalled();
  // Probe every older ID through the public routing behavior, without exposing the map.
  for (let index = 0; index < count - retained; index++) {
    await route({ name: "approval", arguments: { __exchangeId: `exchange-${index}`, decision: "confirm" } });
  }
  expect(fallback).toHaveBeenCalledTimes(count - retained);
  expect(resume).toHaveBeenCalledTimes(count / 2);
  expect(handlers.onDone).toHaveBeenCalledTimes(count);
});

function composed(durableLocalCli?: AgUiDurableLocalCliBinding, { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {}) {
  const inputs: RunAgentInput[] = [];
  const observers: Parameters<ReturnType<AgUiClient["run"]>["subscribe"]>[0][] = [];
  const aborts: ReturnType<typeof vi.fn>[] = [];
  let id = 0;
  const client = createAgUiApprovalRunClient({ ports: {
    endpoint: "/wire", runIdPrefix: "ag-", customEventNames: { usage: "usage", status: "status", extensionPrefix: "ext." },
    mintId: () => String(++id), ...(durableLocalCli ? { durableLocalCli } : {}), ...(reporter ? { reporter } : {}),
    createAgent: () => {
      const controller = new AbortController();
      const abortRun = vi.fn(() => controller.abort());
      aborts.push(abortRun);
      return { abortController: controller, abortRun,
        run: input => { inputs.push(input); return { subscribe: observer => { observers.push(observer); } }; } };
    },
  }, copy: { noReply: "No reply", expired: "Expired", unsent: "Unsent" } });
  const handlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  const input = { history: [], conversationId: "thread", signal: new AbortController().signal };
  return { client, handlers, observers, inputs, input, aborts };
}

it("one answer wins across double click and Stop", async () => {
  const { client, handlers, observers, inputs, input, aborts } = composed();
  const started = client.startAgUiRun({ input, handlers });
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-1" });
  observers[0]!.next(wireInterrupt("ag-1"));
  const clicked = client.approvals.answer({ exchangeId: "exchange", allow: true });
  expect(client.approvals.answer({ exchangeId: "exchange", allow: false })).toBe(clicked);
  expect(inputs[1]).toEqual({ threadId: "thread", runId: "ag-2", parentRunId: "ag-1", state: null,
    messages: [], context: [], tools: [], forwardedProps: {}, resume: [{ interruptId: "pause", status: "resolved", payload: "allow" }] });
  expect(createAgUiResumeInput({ threadId: "thread", runId: "ag-3", parentRunId: "ag-1", interruptId: "pause", decision: "cancelled" }))
    .toStrictEqual({ threadId: "thread", runId: "ag-3", parentRunId: "ag-1", state: null, messages: [], context: [], tools: [],
      resume: [{ interruptId: "pause", status: "cancelled" }] });
  await client.stopAgUiRun({ runId: "ag-1" });
  expect(aborts[1]).toHaveBeenCalledOnce();
  observers[1]!.error(new Error("late failure"));
  expect(await clicked).toBe(false);
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
  await expect(started).resolves.toEqual({ runId: "ag-1" });
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([]);
  expect(handlers.onError).not.toHaveBeenCalled();
});

it("the cancel signal aborts an approval resume waiting for its first frame and finishes without a missing-reply error", async () => {
  const { client, handlers, observers, input, aborts, inputs } = composed();
  const cancel = new AbortController();
  const started = client.startAgUiRun({ input: { ...input, cancelSignal: cancel.signal }, handlers });
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-1" });
  observers[0]!.next(wireInterrupt("ag-1"));
  await expect(started).resolves.toEqual({ runId: "ag-1" });
  const answer = client.approvals.answer({ exchangeId: "exchange", allow: true });
  expect(inputs[1]).toEqual({ threadId: "thread", runId: "ag-2", parentRunId: "ag-1", state: null,
    messages: [], context: [], tools: [], forwardedProps: {}, resume: [{ interruptId: "pause", status: "resolved", payload: "allow" }] });
  cancel.abort();
  expect(aborts[0]).not.toHaveBeenCalled();
  expect(aborts[1]).toHaveBeenCalledExactlyOnceWith();
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
  observers[1]!.error(new DOMException("Request aborted", "AbortError"));
  expect(await answer).toBe(false);
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([]);
  expect(handlers.onError).not.toHaveBeenCalled();
  expect(handlers.onEvent).not.toHaveBeenCalled();
});

it.each(["transport", "run error frame"] as const)("lets the card retry a %s failure with one new resume and no callback fallback", async (kind) => {
  const { client, handlers, observers, inputs, input } = composed();
  const started = client.startAgUiRun({ input, handlers });
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-1" });
  observers[0]!.next(wireInterrupt("ag-1"));
  await started;

  const fallback = vi.fn(async () => ({ content: [{ type: "text" as const, text: "fallback" }] }));
  const route = routeApprovalToolCall({ approvals: client.approvals, fallback, copy: { sent: "Sent", notSent: "Answer not sent" } });
  const call = { name: "approval", arguments: { __exchangeId: "exchange", decision: "confirm" } };
  const first = route(call);
  const simultaneous = route(call);
  expect(inputs).toHaveLength(2);
  if (kind === "transport") observers[1]!.error(new Error("HTTP 503", { cause: new Error("private server detail") }));
  else observers[1]!.next({ type: "RUN_ERROR", message: "private server detail" });
  const unsent = { isError: true, content: [{ type: "text", text: "Unsent" }] };
  expect(await Promise.all([first, simultaneous])).toEqual([unsent, unsent]);
  expect(handlers.onError).not.toHaveBeenCalled();
  expect(handlers.onDone).not.toHaveBeenCalled();

  const retry = route({ ...call, arguments: { ...call.arguments, decision: "cancel" } });
  expect(inputs).toHaveLength(3);
  expect(inputs[2]).toMatchObject({ runId: "ag-3", parentRunId: "ag-1", resume: [{ interruptId: "pause", payload: "deny" }] });
  observers[2]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-3" });
  expect(await retry).toEqual({ isError: false, content: [{ type: "text", text: "Sent" }] });
  expect(fallback).not.toHaveBeenCalled();
});

it("failed or superseded turns cannot retain an answer right", async () => {
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
  const { client, handlers, observers, input } = composed(undefined, { reporter });
  const first = client.startAgUiRun({ input, handlers });
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-1" });
  observers[0]!.next(wireInterrupt("ag-1"));
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(true);
  const next = client.startAgUiRun({ input, handlers });
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
  observers[0]!.next(wireInterrupt("ag-1", "late"));
  observers[1]!.error(new Error("pre-start failure"));
  // Log safety (log-safety-g.test.ts) forbids echoing the raw cause; the public copy is exact.
  await expect(next).rejects.toEqual(new Error("The assistant connection stopped. Send the message again. (error ERR-1111-1111-1111-0001)"));
  expect(reports).toHaveLength(1);
  await expect(first).resolves.toEqual({ runId: "ag-1" });
  expect(client.approvals.answersExchange({ exchangeId: "late" })).toBe(false);
  expect(await client.approvals.answer({ exchangeId: "exchange", allow: true })).toBe(false);
  expect(handlers.onDone).not.toHaveBeenCalled();
});

it("durable observation still relays an interrupt before its frames are dropped", async () => {
  let follow!: Parameters<AgUiDurableLocalCliBinding["followAcceptedRun"]>[0]["handlers"];
  const { client, handlers, observers, input } = composed({
    prepareRunInput: ({ wire }) => wire,
    readAcceptedRun: ({ event }) => event.runId === "canonical" ? { runId: "canonical", messageId: "m", conversationId: "thread" } : undefined,
    followAcceptedRun: ({ handlers: durable }) => { follow = durable; },
    cancelAcceptedRun: async () => {}, cancelPendingRun: async () => {},
  });
  const started = client.startAgUiRun({ input, handlers, durable: {
    launch: { contextRef: {}, messageId: "m", conversationId: "thread" }, bindRun: () => {},
  } });
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "unaccepted" });
  observers[0]!.next(wireInterrupt("unaccepted", "unaccepted-exchange"));
  expect(client.approvals.answersExchange({ exchangeId: "unaccepted-exchange" })).toBe(false);
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "canonical" });
  observers[0]!.next({ type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "discard" });
  observers[0]!.next(wireInterrupt("canonical"));
  await expect(started).resolves.toEqual({ runId: "canonical" });
  const answer = client.approvals.answer({ exchangeId: "exchange", allow: true });
  observers[1]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-2", parentRunId: "canonical" });
  observers[1]!.next({ type: "CUSTOM", name: "usage", value: { kind: "usage", inputTokens: 1 } });
  observers[1]!.complete();
  expect(await answer).toBe(true);
  follow.onDone([{ kind: "usage", inputTokens: 1 }, { kind: "text", text: "saved" }, { kind: "usage", inputTokens: 6 }]);
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "saved" }, { kind: "usage", inputTokens: 6 }]);
  expect(handlers.onEvent).not.toHaveBeenCalled();
  expect(handlers.onError).not.toHaveBeenCalled();
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
});

it.each(["detach", "cancel"] as const)("a parked turn loses its answer right on %s", async (action) => {
  const { client, handlers, observers, input } = composed();
  const detach = new AbortController();
  const cancel = new AbortController();
  const started = client.startAgUiRun({ input: { ...input, signal: detach.signal, cancelSignal: cancel.signal }, handlers });
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-1" });
  observers[0]!.next(wireInterrupt("ag-1"));
  await started;
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(true);
  (action === "detach" ? detach : cancel).abort();
  expect(await client.approvals.answer({ exchangeId: "exchange", allow: false })).toBe(false);
  expect(observers).toHaveLength(1);
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([]);
  expect(handlers.onError).not.toHaveBeenCalled();
});

it("an answer that may have been delivered is its own refusal, never retried or called expired", async () => {
  const { client, handlers, observers, inputs, input } = composed();
  const started = client.startAgUiRun({ input, handlers });
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-1" });
  observers[0]!.next(wireInterrupt("ag-1"));
  await started;

  const fallback = vi.fn(async () => ({ content: [{ type: "text" as const, text: "fallback" }] }));
  const route = routeApprovalToolCall({ approvals: client.approvals, fallback, copy: { sent: "Sent", notSent: "Answer not sent" } });
  const call = { name: "approval", arguments: { __exchangeId: "exchange", decision: "confirm" } };
  const first = route(call);
  observers[1]!.error(Object.assign(new Error("HTTP 409"), { status: 409, payload: { error: { code: "APPROVAL_DELIVERY_UNKNOWN" } } }));
  const lost = { isError: true, structuredContent: { mayHaveBeenDelivered: true },
    content: [{ type: "text", text: "Your answer may have been delivered. Check the conversation before answering again." }] };
  expect(await first).toEqual(lost);
  expect(await route(call)).toEqual(lost);
  expect(inputs).toHaveLength(2);
  expect(fallback).not.toHaveBeenCalled();
});
