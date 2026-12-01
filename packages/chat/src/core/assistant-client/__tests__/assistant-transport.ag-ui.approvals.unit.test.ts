import type { RunHandlers } from "../../transport.js";
import type { RunAgentInput } from "@ag-ui/core";
import { createAgUiApprovalRunClient, type AgUiClient, type AgUiDurableLocalCliBinding } from "../ag-ui-transport.js";
import { describe, expect, it, vi } from "vitest";
import { createAgUiAnswerOnce, createAgUiApprovalRelay, createAgUiResumeInput, routeApprovalToolCall } from "../ag-ui-approval-relay.js";

describe("AG-UI parked approvals", () => {
  it("resumes one parked exchange once with its original parent run", async () => {
    const resume = vi.fn(async () => ({ runId: "resumed" }));
    const approvals = createAgUiApprovalRelay({ ports: {
      resume, isAccepted: () => false,
      copy: { expired: "Expired", unsent: "Unsent" },
    } });
    approvals.beginTurn({ threadId: "thread", signal: new AbortController().signal,
      handlers: { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() } });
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
    approvals.beginTurn({ threadId: "thread", signal: new AbortController().signal,
      handlers: { onEvent: vi.fn(), onError, onDone } });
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
    const refusal = { isError: true, content: [{ type: "text", text: "Answer not sent" }] };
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
      const segment = approvals.beginTurn({ threadId: "thread", signal: new AbortController().signal, handlers });
      return { approvals, segment, handlers };
    }
    const usage = (n: number) => ({ kind: "usage", inputTokens: n }) as never;
    const text = (value: string) => ({ kind: "text", text: value }) as never;

    it("holds a parked segment's end, and a non-400 resume failure says 'Unsent' then settles one transcript with the last usage", async () => {
      const { approvals, segment, handlers } = relay(async () => { throw new Error("HTTP 503", { cause: new Error("daemon detail") }); });
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt() });
      segment.onDone([text("a"), usage(1)]);
      expect(handlers.onDone).not.toHaveBeenCalled();
      expect(await approvals.answer({ exchangeId: "exchange", allow: false })).toBe(false);
      expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(new Error("Unsent"));
      expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([text("a"), usage(1)]);
      // Settled: the exchange is forgotten and later frames are dropped.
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
      approvals.observe({ threadId: "thread", input: resumedInput, event: { type: "RUN_STARTED", runId: "resumed" } });
      segment.onDone([usage(5), text("after")]);
      expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([text("before"), usage(5), text("after")]);
      expect(handlers.onError).not.toHaveBeenCalled();
    });

    it("stop releases the bound run: returns the resumed run id and settles a turn whose segment already ended", async () => {
      const { approvals, segment, handlers } = relay(async () => ({ runId: "resumed" }));
      approvals.bindRun({ threadId: "thread", runId: "parent" });
      approvals.bindRun({ threadId: "unknown", runId: "stray" });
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

    it("a refused resume settles the held turn once, so a later stop does not deliver a second transcript", async () => {
      const { approvals, segment, handlers } = relay(async () => { throw new Error("HTTP 503"); });
      approvals.bindRun({ threadId: "thread", runId: "parent" });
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
      approvals.bindRun({ threadId: "thread", runId: "parent" });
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

    it("a second refused exchange in the same turn shows no second refusal", async () => {
      const { approvals, handlers } = relay(async () => { throw new Error("HTTP 503"); });
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt("first") });
      approvals.observe({ threadId: "thread", input: parentInput, event: interrupt("second") });
      expect(await approvals.answer({ exchangeId: "first", allow: true })).toBe(false);
      expect(await approvals.answer({ exchangeId: "second", allow: false })).toBe(false);
      expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(new Error("Unsent"));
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
      approvals.beginTurn({ threadId: "thread", signal: new AbortController().signal, handlers });
      approvals.observe({ threadId: "thread", input: parentInput, event: { type: "RUN_STARTED", runId: "canon" } });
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

function composed(durableLocalCli?: AgUiDurableLocalCliBinding) {
  const inputs: RunAgentInput[] = [];
  const observers: Parameters<ReturnType<AgUiClient["run"]>["subscribe"]>[0][] = [];
  const aborts: ReturnType<typeof vi.fn>[] = [];
  let id = 0;
  const client = createAgUiApprovalRunClient({ ports: {
    endpoint: "/wire", runIdPrefix: "ag-", customEventNames: { usage: "usage", status: "status", extensionPrefix: "ext." },
    mintId: () => String(++id), ...(durableLocalCli ? { durableLocalCli } : {}),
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

it("the cancel signal stops a resume waiting for its first frame without reporting an unsent answer", async () => {
  const { client, handlers, observers, input, aborts, inputs } = composed();
  const cancel = new AbortController();
  const started = client.startAgUiRun({ input: { ...input, cancelSignal: cancel.signal }, handlers });
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-1" });
  await started;
  observers[0]!.next(wireInterrupt("ag-1"));
  const answered = client.approvals.answer({ exchangeId: "exchange", allow: true });
  expect(inputs[1]).toMatchObject({ runId: "ag-2", parentRunId: "ag-1",
    resume: [{ interruptId: "pause", status: "resolved", payload: "allow" }] });
  cancel.abort();
  expect(aborts[0]).not.toHaveBeenCalled();
  expect(aborts[1]).toHaveBeenCalledExactlyOnceWith();
  observers[1]!.error(new DOMException("Fetch aborted", "AbortError"));
  expect(await answered).toBe(false);
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([]);
  expect(handlers.onError).not.toHaveBeenCalled();
});

it("failed or superseded turns cannot retain an answer right", async () => {
  const { client, handlers, observers, input } = composed();
  const first = client.startAgUiRun({ input, handlers });
  observers[0]!.next({ type: "RUN_STARTED", threadId: "thread", runId: "ag-1" });
  observers[0]!.next(wireInterrupt("ag-1"));
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(true);
  const next = client.startAgUiRun({ input, handlers });
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
  observers[0]!.next(wireInterrupt("ag-1", "late"));
  observers[1]!.error(new Error("pre-start failure"));
  // Log safety (log-safety-g.test.ts) forbids echoing the raw cause; the public copy is exact.
  await expect(next).rejects.toEqual(new Error("The agent run stream stopped with an error (Error); send the message again."));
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


it("latches a synchronous submission failure so a later choice cannot submit again", async () => {
  const failure = new Error("Approval service unavailable");
  const submit = vi.fn((): Promise<boolean> => { throw failure; });
  const once = createAgUiAnswerOnce<boolean, boolean>({ submit });
  const first = once.answer({ choice: true });
  const second = once.answer({ choice: false });
  expect(second).toBe(first);
  await expect(first).rejects.toBe(failure);
  await expect(second).rejects.toEqual(new Error("Approval service unavailable"));
  expect(submit).toHaveBeenCalledExactlyOnceWith({ choice: true }, {});
});

it("shares the first answer even when the submission port reenters with a different choice", async () => {
  let reentrant: Promise<string> | undefined;
  const submit = vi.fn(({ choice }: { choice: string }) => {
    reentrant = once.answer({ choice: "deny" });
    return Promise.resolve(`submitted:${choice}`);
  });
  const once = createAgUiAnswerOnce<string, string>({ submit });
  const first = once.answer({ choice: "allow" });
  expect(reentrant).toBe(first);
  expect(await first).toBe("submitted:allow");
  expect(await reentrant).toBe("submitted:allow");
  expect(submit).toHaveBeenCalledExactlyOnceWith({ choice: "allow" }, {});
});

it("forwards checkpoints and tool fragments while live, preserves stopped checkpoints, and silences settled segments", () => {
  const handlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn(), onCheckpoint: vi.fn(), onToolInputDelta: vi.fn() };
  const controller = new AbortController();
  const approvals = createAgUiApprovalRelay({ ports: { resume: vi.fn(), isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  const segment = approvals.beginTurn({ threadId: "thread", signal: controller.signal, handlers });
  const saved = { id: "message", role: "assistant" as const, content: "Saved reply" };
  segment.onCheckpoint!(saved);
  segment.onToolInputDelta!("call", "publish", '{"title":');
  expect(handlers.onCheckpoint).toHaveBeenCalledExactlyOnceWith(saved);
  expect(handlers.onToolInputDelta).toHaveBeenCalledExactlyOnceWith("call", "publish", '{"title":');
  controller.abort();
  segment.onCheckpoint!({ ...saved, content: "Final saved reply" });
  segment.onToolInputDelta!("call", "publish", '"late"}');
  expect(handlers.onCheckpoint.mock.calls).toEqual([[saved], [{ ...saved, content: "Final saved reply" }]]);
  expect(handlers.onToolInputDelta).toHaveBeenCalledTimes(1);
  segment.onDone([]);
  segment.onCheckpoint!({ ...saved, content: "Ignored" });
  segment.onToolInputDelta!("call", "publish", "ignored");
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([]);
  expect(handlers.onCheckpoint).toHaveBeenCalledTimes(2);
  expect(handlers.onToolInputDelta).toHaveBeenCalledTimes(1);
});

it.each(["detach", "cancel"] as const)("begins an already %s-aborted turn inert and stops it once", async mode => {
  const signal = new AbortController();
  const cancelSignal = new AbortController();
  (mode === "detach" ? signal : cancelSignal).abort();
  const onStop = vi.fn();
  const resume = vi.fn();
  const handlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() };
  const approvals = createAgUiApprovalRelay({ ports: { resume, isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  const segment = approvals.beginTurn({ threadId: "thread", signal: signal.signal, handlers }, { segmentRunId: "segment", cancelSignal: cancelSignal.signal, onStop });
  approvals.observe({ threadId: "thread", input: createAgUiResumeInput({ threadId: "thread", runId: "segment", parentRunId: "parent", interruptId: "pause", decision: "allow" }), event: wireInterrupt("segment") });
  segment.onEvent({ kind: "text", text: "late" });
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(false);
  expect(approvals.release({ runId: "segment" })).toBeUndefined();
  expect(resume).not.toHaveBeenCalled();
  expect(handlers.onEvent).not.toHaveBeenCalled();
});

it.each([false, true])("cancel releases a resume before its first frame (stop callback supplied=%s)", async supplied => {
  const signal = new AbortController();
  const cancelSignal = new AbortController();
  const removeDetach = vi.spyOn(signal.signal, "removeEventListener");
  const removeCancel = vi.spyOn(cancelSignal.signal, "removeEventListener");
  const stopResume = vi.fn();
  const onStop = vi.fn();
  const approvals = createAgUiApprovalRelay({ ports: { resume: async () => ({ runId: "resumed" }), isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  approvals.beginTurn({ threadId: "thread", signal: signal.signal, handlers: { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() } }, { segmentRunId: "segment", cancelSignal: cancelSignal.signal, onStop, ...(supplied ? { stopResume } : {}) });
  approvals.confirmStart({ segmentRunId: "segment", runId: "canonical" });
  const input = { threadId: "thread", runId: "segment", state: null, messages: [], tools: [], context: [] };
  approvals.observe({ threadId: "thread", input, event: wireInterrupt("canonical") });
  expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(true);
  const resumed = createAgUiResumeInput({ threadId: "thread", runId: "resumed", parentRunId: "canonical", interruptId: "pause", decision: "allow" });
  approvals.bindResume({ input: resumed });
  cancelSignal.abort();
  expect(stopResume.mock.calls).toEqual(supplied ? [["resumed"]] : []);
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(removeDetach.mock.calls.map(([name]) => name)).toEqual(["abort"]);
  expect(removeCancel.mock.calls.map(([name]) => name)).toEqual(["abort"]);
  expect(await approvals.answer({ exchangeId: "exchange", allow: false })).toBe(false);
  signal.abort();
  expect(onStop).toHaveBeenCalledTimes(1);
});

it("honors optional handlers removed while a segment is streaming", () => {
  const onCheckpoint = vi.fn();
  const onToolInputDelta = vi.fn();
  const handlers: RunHandlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn(), onCheckpoint, onToolInputDelta };
  const approvals = createAgUiApprovalRelay({ ports: { resume: vi.fn(), isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  const segment = approvals.beginTurn({ threadId: "thread", signal: new AbortController().signal, handlers });
  segment.onCheckpoint!({ id: "saved", role: "assistant", content: "First checkpoint" });
  segment.onToolInputDelta!("call", "edit", "first");
  delete handlers.onCheckpoint;
  delete handlers.onToolInputDelta;
  segment.onCheckpoint!({ id: "saved", role: "assistant", content: "Removed subscriber" });
  segment.onToolInputDelta!("call", "edit", "ignored");
  segment.onDone([]);
  expect(onCheckpoint.mock.calls).toEqual([[{ id: "saved", role: "assistant", content: "First checkpoint" }]]);
  expect(onToolInputDelta.mock.calls).toEqual([["call", "edit", "first"]]);
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([]);
});

it("a resume acknowledged after cancellation cannot resurrect its approval", async () => {
  let acknowledge!: (value: { runId: string }) => void;
  const resume = vi.fn(() => new Promise<{ runId: string }>(resolve => { acknowledge = resolve; }));
  const controller = new AbortController();
  const handlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() };
  const approvals = createAgUiApprovalRelay({ ports: { resume, isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  const segment = approvals.beginTurn({ threadId: "thread", signal: controller.signal, handlers });
  const input = { threadId: "thread", runId: "parent", state: null, messages: [], tools: [], context: [] };
  approvals.observe({ threadId: "thread", input, event: wireInterrupt("parent") });
  segment.onDone([{ kind: "text", text: "Before Stop" }]);
  const answer = approvals.answer({ exchangeId: "exchange", allow: true });
  controller.abort();
  acknowledge({ runId: "late-resume" });
  expect(await answer).toBe(false);
  expect(approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
  expect(approvals.release({ runId: "late-resume" })).toBeUndefined();
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "Before Stop" }]);
  expect(handlers.onError).not.toHaveBeenCalled();
});

it("ignores foreign confirmations and duplicate exchange frames without replacing the original pause", async () => {
  const resume = vi.fn(async () => ({ runId: "resumed" }));
  const approvals = createAgUiApprovalRelay({ ports: { resume, isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  approvals.beginTurn({ threadId: "thread", signal: new AbortController().signal, handlers: { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() } });
  const input = { threadId: "thread", runId: "parent", state: null, messages: [], tools: [], context: [] };
  approvals.observe({ threadId: "thread", input, event: wireInterrupt("foreign-parent", "wrong-parent") });
  approvals.observe({ threadId: "thread", input, event: { ...wireInterrupt("parent", "wrong-thread"), threadId: "foreign" } });
  expect(approvals.answersExchange({ exchangeId: "wrong-parent" })).toBe(false);
  expect(approvals.answersExchange({ exchangeId: "wrong-thread" })).toBe(false);
  approvals.observe({ threadId: "thread", input, event: wireInterrupt("parent") });
  approvals.observe({ threadId: "thread", input, event: { ...wireInterrupt("parent"), outcome: { type: "interrupt", interrupts: [{ id: "replacement-pause", reason: "confirmation", metadata: { exchangeId: "exchange" } }] } } });
  expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(true);
  expect(resume.mock.calls).toEqual([[{
    input: { history: [], signal: expect.any(AbortSignal), conversationId: "thread" }, handlers: expect.any(Object), threadId: "thread", parentRunId: "parent",
    resume: [{ interruptId: "pause", status: "resolved", payload: "allow" }],
  }, {}]]);
});

it("ignores unknown start and discard IDs and binds only a claimed resume with its matching parent", async () => {
  const approvals = createAgUiApprovalRelay({ ports: { resume: async () => ({ runId: "resumed" }), isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  const handlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() };
  approvals.beginTurn({ threadId: "thread", signal: new AbortController().signal, handlers }, { segmentRunId: "segment" });
  approvals.confirmStart({ segmentRunId: "missing", runId: "unrelated" });
  approvals.discard({ runId: "missing" });
  const resumeInput = createAgUiResumeInput({ threadId: "thread", runId: "resumed", parentRunId: "canonical", interruptId: "pause", decision: "allow" });
  approvals.bindResume({ input: { ...resumeInput, threadId: "unknown" } });
  approvals.bindResume({ input: resumeInput });
  approvals.confirmStart({ segmentRunId: "segment", runId: "canonical" });
  const input = { threadId: "thread", runId: "segment", state: null, messages: [], tools: [], context: [] };
  approvals.observe({ threadId: "thread", input, event: wireInterrupt("canonical") });
  approvals.bindResume({ input: resumeInput });
  expect(approvals.release({ runId: "resumed" })).toBeUndefined();
  expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(true);
  approvals.bindResume({ input: { ...resumeInput, parentRunId: "wrong", runId: "unrelated" } });
  expect(approvals.release({ runId: "unrelated" })).toBeUndefined();
  approvals.bindResume({ input: resumeInput });
  expect(approvals.release({ runId: "resumed" })).toBe("resumed");
  expect(approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
});

it("a synchronous completion during Stop settles a held transcript exactly once", async () => {
  const controller = new AbortController();
  const handlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() };
  const approvals = createAgUiApprovalRelay({ ports: { resume: async () => ({ runId: "resumed" }), isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  const segment = approvals.beginTurn({ threadId: "thread", signal: controller.signal, handlers }, { onStop: () => segment.onDone([{ kind: "text", text: "During Stop" }]) });
  const input = { threadId: "thread", runId: "parent", state: null, messages: [], tools: [], context: [] };
  approvals.observe({ threadId: "thread", input, event: wireInterrupt("parent") });
  segment.onDone([{ kind: "text", text: "Before Stop" }]);
  expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(true);
  approvals.observe({ threadId: "thread", input: { ...input, runId: "resumed", parentRunId: "parent" }, event: { type: "RUN_STARTED", threadId: "thread", runId: "resumed" } });
  controller.abort();
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "Before Stop" }, { kind: "text", text: "During Stop" }]);
  expect(approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
});

it("a resumed segment can park its own confirmation and refuses a terminal from its old parent", async () => {
  const resume = vi.fn(async () => ({ runId: "next-resume" })).mockResolvedValueOnce({ runId: "resumed" });
  const approvals = createAgUiApprovalRelay({ ports: { resume, isAccepted: () => false, copy: { expired: "Expired", unsent: "Unsent" } } });
  const controller = new AbortController();
  approvals.beginTurn({ threadId: "thread", signal: controller.signal, handlers: { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn() } });
  const input = { threadId: "thread", runId: "parent", state: null, messages: [], tools: [], context: [] };
  approvals.observe({ threadId: "thread", input, event: { type: "RUN_STARTED", threadId: "thread", runId: "parent" } });
  approvals.observe({ threadId: "thread", input, event: wireInterrupt("parent") });
  expect(await approvals.answer({ exchangeId: "exchange", allow: true })).toBe(true);
  const resumed = createAgUiResumeInput({ threadId: "thread", runId: "resumed", parentRunId: "parent", interruptId: "pause", decision: "allow" });
  approvals.bindResume({ input: resumed });
  // A stale initial terminal has the correct thread but cannot mint a second approval.
  approvals.observe({ threadId: "thread", input: resumed, event: wireInterrupt("parent", "stale") });
  approvals.observe({ threadId: "thread", input: resumed, event: wireInterrupt("resumed", "second") });
  expect(approvals.answersExchange({ exchangeId: "stale" })).toBe(false);
  expect(await approvals.answer({ exchangeId: "second", allow: false })).toBe(true);
  expect(resume.mock.calls).toEqual([
    [{ input: { history: [], signal: controller.signal, conversationId: "thread" }, handlers: expect.any(Object), threadId: "thread", parentRunId: "parent", resume: [{ interruptId: "pause", status: "resolved", payload: "allow" }] }, {}],
    [{ input: { history: [], signal: controller.signal, conversationId: "thread" }, handlers: expect.any(Object), threadId: "thread", parentRunId: "resumed", resume: [{ interruptId: "pause", status: "resolved", payload: "deny" }] }, {}],
  ]);
  controller.abort();
});
