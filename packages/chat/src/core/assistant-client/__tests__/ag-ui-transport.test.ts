import { describe, expect, it, vi } from "vitest";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { trackFetch } from "@jini-ai/diagnostics/observability";
import { EventType, type RunAgentInput } from "@ag-ui/core";
import { guardTerminalOutcome, createAgUiApprovalRunClient, createAgUiRunClient, type AgUiClient, type AgUiDurableLocalCliBinding, type LocalRunLaunch } from "../ag-ui-transport.js";
import { createAssistantTransportClient } from "../transport.js";
import { notices } from "../../run-events/__tests__/fixture.js";
import { createAgUiToAgentTranslationState } from "../../ag-ui/event-reduction.js";
import type { ChatMessage } from "../../messages.js";
import type { RunHandlers, StartRunInput } from "../../transport.js";

type Observer = { next: (event: unknown) => void; error: (error: unknown) => void; complete: () => void };

/** A hand-written HttpAgent stand-in: records the run input and hands the test its observer. */
function fakeAgent() {
  const abortController = new AbortController();
  const agent = {
    abortController,
    inputs: [] as RunAgentInput[],
    observer: undefined as Observer | undefined,
    abortRun: vi.fn(() => abortController.abort()),
    run(input: RunAgentInput) {
      agent.inputs.push(input);
      return { subscribe: (observer: Observer) => { agent.observer = observer; return {}; } };
    },
  };
  return agent;
}

const NAMES = { usage: "u", status: "s", extensionPrefix: "x." };
const STOPPED = "The assistant connection stopped. Send the message again. (error ERR-1111-1111-1111-0001)";
/** A real reporter over recording ports with one deterministic incident ID. */
const recording = () => createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });

function setup({ reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {}) {
  const agents: ReturnType<typeof fakeAgent>[] = [];
  const created: { url: string; threadId: string }[] = [];
  let id = 0;
  const client = createAgUiRunClient({ ports: {
    endpoint: "/api/ag-ui", runIdPrefix: "agui-", customEventNames: NAMES,
    mintId: () => `id${(id += 1)}`, ...(reporter ? { reporter } : {}),
    createAgent: (input) => { created.push(input); const agent = fakeAgent(); agents.push(agent); return agent as AgUiClient; },
  } });
  const handlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() } as unknown as RunHandlers & { onEvent: ReturnType<typeof vi.fn>; onDone: ReturnType<typeof vi.fn>; onError: ReturnType<typeof vi.fn> };
  return { client, agents, created, handlers };
}

const REDACTED = { secretRedacted: true } as NonNullable<ChatMessage["secretRedaction"]>;
const history: ChatMessage[] = [
  { id: "u1", role: "user", content: "hi", secretRedaction: REDACTED },
  { id: "a1", role: "assistant", content: "hello" },
  { id: "a2", role: "assistant", content: "   " },
];

describe("createAgUiRunClient", () => {
  it("observes one HTTP refusal without changing the AG-UI failure", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("private refusal", { status: 403 }));
    const end = vi.fn();
    const observability = { ...createNoopObservabilityPort({}),
      trackOutboundCall: vi.fn(() => ({ run: <T>(work: () => T): T => work(), end })) };
    const client = createAgUiRunClient({ ports: {
      endpoint: "/api/ag-ui", runIdPrefix: "agui-", customEventNames: NAMES,
      mintId: () => "fixture-id", fetch, trackFetch: send => trackFetch({ fetch: send, observability }),
    } });

    // Tracking must not change the default fetch agent's own failure: same status, no upstream body.
    const rejection = await client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers: setup().handlers }).catch((error: unknown) => error);
    expect(rejection).toHaveProperty("status", 403);
    expect(String((rejection as Error).message)).not.toContain("private refusal");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(observability.trackOutboundCall).toHaveBeenCalledExactlyOnceWith({ method: "POST", url: "/api/ag-ui" });
    expect(end).toHaveBeenCalledExactlyOnceWith({ statusCode: 403 });
  });
  it("starts a run on the first event, streams translated events, and settles once on RUN_FINISHED", async () => {
    const { client, agents, created, handlers } = setup();
    const started = client.startAgUiRun({ input: { history, agentId: "agent-7", conversationId: "conv-1", signal: new AbortController().signal }, handlers });
    const agent = agents[0]!;
    expect(created).toEqual([{ url: "/api/ag-ui", threadId: "conv-1" }]);
    expect(agent.inputs[0]).toMatchObject({
      // The daemon owns tool registrations; only the originating tab token crosses this transport.
      threadId: "conv-1", runId: "agui-id1", state: null, tools: [], context: [],
      messages: [{ id: "u1", role: "user", content: "hi" }, { id: "a1", role: "assistant", content: "hello" }],
      forwardedProps: { agentId: "agent-7", secretRedacted: true },
    });
    agent.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "Hi" });
    await expect(started).resolves.toEqual({ runId: "agui-id1" });
    agent.observer!.next({ type: EventType.RUN_FINISHED, threadId: "conv-1", runId: "agui-id1" });
    agent.observer!.complete();
    expect(handlers.onEvent).toHaveBeenCalledWith({ kind: "text", text: "Hi" });
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
    expect(handlers.onDone).toHaveBeenCalledWith([{ kind: "text", text: "Hi" }]);
    expect(client.isAgUiRunId({ runId: "agui-id1" })).toBe(true);
    expect(client.isAgUiRunId({ runId: "run-9" })).toBe(false);
  });

  it("mints a thread for a first turn and sends no optional forwarded props", async () => {
    const { client, agents, created, handlers } = setup();
    const started = client.startAgUiRun({ input: { history: [{ id: "u", role: "user", content: "x" }], signal: new AbortController().signal }, handlers });
    expect(created[0]!.threadId).toBe("id2");
    expect(agents[0]!.inputs[0]!.forwardedProps).toEqual({});
    agents[0]!.observer!.next({ type: EventType.RUN_FINISHED });
    agents[0]!.observer!.complete();
    agents[0]!.observer!.next({ type: EventType.RUN_FINISHED });
    await expect(started).resolves.toEqual({ runId: "agui-id1" });
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
  });

  it("treats RUN_ERROR abort as a clean finish and any other RUN_ERROR as a failure", async () => {
    const { client, agents, handlers } = setup();
    void client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers });
    agents[0]!.observer!.next({ type: EventType.RUN_ERROR, code: "abort", message: "stopped" });
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onDone).toHaveBeenCalledWith([]);
    const order: string[] = [];
    handlers.onError.mockImplementation(() => order.push("error"));
    handlers.onDone.mockImplementation(() => order.push("done"));
    void client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers });
    agents[1]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "partial" });
    agents[1]!.observer!.next({ type: EventType.RUN_ERROR, message: "" });
    expect(handlers.onError.mock.calls[0]![0]).toEqual(new Error("AG-UI run failed"));
    agents[1]!.observer!.next({ type: EventType.RUN_ERROR, message: "quota" });
    agents[1]!.observer!.error(new Error("late reset"));
    agents[1]!.observer!.complete();
    expect(order).toEqual(["error", "done"]);
    expect(handlers.onDone).toHaveBeenLastCalledWith([{ kind: "text", text: "partial" }]);
  });

  it("rejects the start when the stream errors before any event, wrapping a non-Error", async () => {
    const { reporter, reports } = recording();
    const record = vi.spyOn(reporter, "record");
    const { client, agents, handlers } = setup({ reporter });
    const started = client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers });
    agents[0]!.observer!.error("401 unauthorized");
    agents[0]!.observer!.error(new Error("late reset"));
    expect(record).toHaveBeenCalledTimes(1);
    expect(reports[0]?.context.incidentId).toBe("ERR-1111-1111-1111-0001");
    await expect(started).rejects.toEqual(new Error(STOPPED));
    expect(reports).toHaveLength(1);
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it("retains the HTTP status without exposing the upstream error", async () => {
    const { reporter, reports } = recording();
    const { client, agents, handlers } = setup({ reporter });
    const started = client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers });
    const failure = Object.assign(new Error("HTTP 502: upstream refused"), { status: 502 });
    agents[0]!.observer!.error(failure);
    const rejection = await started.then(() => undefined, (error: unknown) => error);
    expect(rejection).toHaveProperty("message", STOPPED);
    expect(reports).toHaveLength(1);
    expect(rejection).toHaveProperty("status", 502);
    expect(rejection).not.toHaveProperty("cause");
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it("reports a mid-stream failure and still hands the collected events to onDone", async () => {
    const { reporter, reports } = recording();
    const record = vi.spyOn(reporter, "record");
    const { client, agents, handlers } = setup({ reporter });
    void client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "partial" });
    const failure = new Error("socket reset");
    agents[0]!.observer!.error(failure);
    agents[0]!.observer!.error(failure);
    agents[0]!.observer!.complete();
    expect(handlers.onError).toHaveBeenCalledWith(new Error(STOPPED));
    expect(handlers.onError).toHaveBeenCalledTimes(1);
    // The shown reference is the first recorded incident. The repeated error after the run settled
    // previously recorded a second, unshown incident (`failed` records before `finish` checks
    // `turn.settled`). That is a known product defect, deliberately not pinned here as expected
    // behavior until `failed` learned to return once the turn settled; a single attempt is pinned now.
    // Count attempts even if the reporter deduplicates the failure.
    expect(record).toHaveBeenCalledTimes(1);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.context.incidentId).toBe("ERR-1111-1111-1111-0001");
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
    expect(handlers.onError.mock.calls[0]![0]).not.toHaveProperty("cause");
    expect(handlers.onDone).toHaveBeenCalledWith([{ kind: "text", text: "partial" }]);
  });

  it("stops through the host signal or stopAgUiRun, finishing cleanly when the fetch then rejects", async () => {
    const { reporter, reports } = recording();
    const record = vi.spyOn(reporter, "record");
    const { client, agents, handlers } = setup({ reporter });
    const signal = new AbortController();
    void client.startAgUiRun({ input: { history, signal: signal.signal }, handlers });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_START, messageId: "m", role: "assistant" });
    signal.abort();
    expect(agents[0]!.abortRun).toHaveBeenCalledTimes(1);
    agents[0]!.observer!.error(new DOMException("aborted", "AbortError"));
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onDone).toHaveBeenCalledWith([{ kind: 'status', code: 'step_start', label: '', data: { messageId: 'm' } }]);

    const stopped = client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers });
    await client.stopAgUiRun({ runId: "agui-id3" });
    expect(agents[1]!.abortRun).toHaveBeenCalledTimes(1);
    agents[1]!.observer!.error(new DOMException("aborted", "AbortError"));
    await expect(stopped).rejects.toHaveProperty("name", "AbortError");
    await client.stopAgUiRun({ runId: "agui-unknown" });
    expect(record).not.toHaveBeenCalled();
    expect(reports).toHaveLength(0);
  });

  it("answers reattach and status honestly: there is no server-side run to resume", async () => {
    const { client, handlers } = setup();
    await client.reattachAgUiRun({ handlers });
    expect(handlers.onDone).toHaveBeenCalledWith([]);
    await expect(client.fetchAgUiRunStatus({})).resolves.toBeNull();
  });

  it("exposes the event dispatcher for a caller that drives its own context", () => {
    const { client, handlers } = setup();
    const finish = vi.fn();
    const ctx = { collected: [], handlers, state: createAgUiToAgentTranslationState({ customEventNames: NAMES }), finish };
    client.handleAgUiEvent({ event: { type: EventType.CUSTOM, name: "x.card", value: 1 }, ctx });
    expect(ctx.collected).toEqual([{ kind: "ext", name: "card", data: 1 }]);
    client.handleAgUiEvent({ event: { type: EventType.RUN_FINISHED, threadId: "t", runId: "r" }, ctx });
    expect(finish).toHaveBeenCalledOnce();
  });
});


it("forwards the current originating tab token without client tool definitions", async () => {
  const { client, agents, handlers } = setup();
  const started = client.startAgUiRun({ input: { history, context: { frontendBindToken: "tab-B-current", frontendTabId: "tab-B" }, signal: new AbortController().signal }, handlers });
  expect(agents[0]!.inputs[0]!.forwardedProps).toMatchObject({ frontendBindToken: "tab-B-current", frontendTabId: "tab-B" });
  expect(agents[0]!.inputs[0]!.tools).toEqual([]);
  agents[0]!.observer!.next({ type: EventType.RUN_FINISHED });
  agents[0]!.observer!.complete();
  await started;
});

it.each([undefined, "", 17])("omits an absent or malformed originating tab id (%s)", async frontendTabId => {
  const { client, agents, handlers } = setup();
  const started = client.startAgUiRun({ input: { history, context: { frontendBindToken: "token", frontendTabId }, signal: new AbortController().signal }, handlers });
  expect(agents[0]!.inputs[0]!.forwardedProps).toMatchObject({ frontendBindToken: "token" });
  expect(agents[0]!.inputs[0]!.forwardedProps).not.toHaveProperty("frontendTabId");
  agents[0]!.observer!.next({ type: EventType.RUN_FINISHED });
  agents[0]!.observer!.complete();
  await started;
});

/** Pins for the A3 split: each one names a line the split moves between functions. */
describe("createAgUiRunClient run lifetime", () => {
  it.each(["run", "subscribe"] as const)("rejects a synchronous SDK %s failure and releases the run", async failurePoint => {
    const failure = new Error("SDK failed before connecting");
    const controller = new AbortController();
    const abortRun = vi.fn(() => controller.abort());
    const handlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
    const { reporter, reports } = recording();
    const client = createAgUiRunClient({ ports: {
      endpoint: "/wire", runIdPrefix: "ag-", customEventNames: NAMES, mintId: () => "sync", reporter,
      createAgent: () => ({ abortController: controller, abortRun, run: () => {
        if (failurePoint === "run") throw failure;
        return { subscribe: () => { throw failure; } };
      } }),
    } });
    const detach = new AbortController();
    await expect(client.startAgUiRun({ input: { history, conversationId: "thread", signal: detach.signal }, handlers }))
      .rejects.toMatchObject({ message: STOPPED, });
    expect(reports).toHaveLength(1);
    detach.abort();
    await client.stopAgUiRun({ runId: "ag-sync" });
    expect(abortRun).not.toHaveBeenCalled();
    expect(handlers.onEvent).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it("ignores a buffered content frame after host detach and completes with only the earlier reply", async () => {
    const { client, agents, handlers } = setup();
    const detach = new AbortController();
    const started = client.startAgUiRun({ input: { history, conversationId: "thread", signal: detach.signal }, handlers });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "reply", delta: "Before detach." });
    await expect(started).resolves.toEqual({ runId: "agui-id1" });
    detach.abort();
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "reply", delta: "Buffered after detach." });
    expect(agents[0]!.abortRun).toHaveBeenCalledTimes(1);
    expect(handlers.onEvent).toHaveBeenCalledExactlyOnceWith({ kind: "text", text: "Before detach." });
    expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "Before detach." }]);
    expect(handlers.onError).not.toHaveBeenCalled();
    agents[0]!.observer!.complete();
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
  });

  it("rejects a first RUN_STARTED frame if the SDK has already aborted its request", async () => {
    const { client, agents, handlers } = setup();
    const started = client.startAgUiRun({ input: { history, conversationId: "thread", signal: new AbortController().signal }, handlers });
    agents[0]!.abortController.abort();
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "thread", runId: "agui-id1" });
    await expect(started).rejects.toMatchObject({ name: "AbortError", message: "Run cancelled" });
    expect(handlers.onEvent).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it("refuses a run whose signal is already aborted, before the agent runs or is registered", async () => {
    const { client, agents, handlers } = setup();
    const signal = new AbortController();
    signal.abort();
    const failure = await client.startAgUiRun({ input: { history, signal: signal.signal }, handlers }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DOMException);
    expect((failure as DOMException).name).toBe("AbortError");
    expect((failure as DOMException).message).toBe("Run cancelled");
    expect(agents[0]!.inputs).toEqual([]);
    await client.stopAgUiRun({ runId: "agui-id1" });
    expect(agents[0]!.abortRun).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it("forgets a finished run: neither the host signal nor stopAgUiRun reaches its agent afterwards", async () => {
    const { client, agents, handlers } = setup();
    const signal = new AbortController();
    const started = client.startAgUiRun({ input: { history, signal: signal.signal }, handlers });
    agents[0]!.observer!.next({ type: EventType.RUN_FINISHED, threadId: "t", runId: "agui-id1" });
    await expect(started).resolves.toEqual({ runId: "agui-id1" });
    signal.abort();
    await client.stopAgUiRun({ runId: "agui-id1" });
    expect(agents[0]!.abortRun).not.toHaveBeenCalled();
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
  });

  it("forgets a run that failed before its first event, without calling onError or onDone", async () => {
    const { reporter, reports } = recording();
    const { client, agents, handlers } = setup({ reporter });
    const signal = new AbortController();
    const started = client.startAgUiRun({ input: { history, signal: signal.signal }, handlers });
    const failure = new Error("503 unavailable");
    agents[0]!.observer!.error(failure);
    await expect(started).rejects.toEqual(new Error(STOPPED));
    expect(reports).toHaveLength(1);
    signal.abort();
    await client.stopAgUiRun({ runId: "agui-id1" });
    expect(agents[0]!.abortRun).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it("reports a mid-stream failure before it settles, wraps a non-Error, and forgets the run", async () => {
    const { reporter, reports } = recording();
    const { client, agents, handlers } = setup({ reporter });
    const signal = new AbortController();
    const order: string[] = [];
    handlers.onError.mockImplementation(() => order.push("error"));
    handlers.onDone.mockImplementation(() => order.push("done"));
    void client.startAgUiRun({ input: { history, signal: signal.signal }, handlers });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "partial" });
    agents[0]!.observer!.error("socket reset");
    expect(order).toEqual(["error", "done"]);
    expect(handlers.onError.mock.calls[0]![0]).toEqual(new Error(STOPPED));
    expect(reports).toHaveLength(1);
    signal.abort();
    await client.stopAgUiRun({ runId: "agui-id1" });
    expect(agents[0]!.abortRun).not.toHaveBeenCalled();
  });

  it("settles once: a stream that errors after RUN_FINISHED ignores the late error", async () => {
    const { client, agents, handlers } = setup();
    void client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "a" });
    agents[0]!.observer!.next({ type: EventType.RUN_FINISHED, threadId: "t", runId: "agui-id1" });
    const failure = new Error("late reset");
    agents[0]!.observer!.error(failure);
    agents[0]!.observer!.complete();
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
    expect(handlers.onDone).toHaveBeenCalledWith([{ kind: "text", text: "a" }]);
  });

  it("keeps two runs apart: stopping one aborts only its own agent and each keeps its own events", async () => {
    const { client, agents, handlers } = setup();
    const second = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
    void client.startAgUiRun({ input: { history, conversationId: "c1", signal: new AbortController().signal }, handlers });
    void client.startAgUiRun({ input: { history, conversationId: "c2", signal: new AbortController().signal }, handlers: second as unknown as RunHandlers });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "one" });
    agents[1]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "two" });
    await client.stopAgUiRun({ runId: "agui-id2" });
    expect(agents[0]!.abortRun).not.toHaveBeenCalled();
    expect(agents[1]!.abortRun).toHaveBeenCalledTimes(1);
    agents[0]!.observer!.complete();
    agents[1]!.observer!.complete();
    expect(handlers.onDone).toHaveBeenCalledWith([{ kind: "text", text: "one" }]);
    expect(second.onDone).toHaveBeenCalledWith([{ kind: "text", text: "two" }]);
  });
});

/** A durable Local CLI binding whose hooks record what the AG-UI client hands them. The host owns
 *  the wire projection and accepted-ID interpretation; these fakes stand in for both. */
function durableSetup(extra: { follow?: AgUiDurableLocalCliBinding["followAcceptedRun"]; onLiveEvent?: ({ event }: { event: unknown }) => boolean } = {}) {
  const order: string[] = [];
  const agents: ReturnType<typeof fakeAgent>[] = [];
  const created: { url: string; threadId: string }[] = [];
  let id = 0;
  const binding = {
    prepareRunInput: vi.fn<AgUiDurableLocalCliBinding["prepareRunInput"]>(({ wire, launch }) => {
      order.push("prepare");
      return { ...wire, forwardedProps: { ...wire.forwardedProps, launch: { contextRef: launch.contextRef, agentId: launch.agentId, messageId: launch.messageId, conversationId: launch.conversationId } } };
    }),
    readAcceptedRun: vi.fn<AgUiDurableLocalCliBinding["readAcceptedRun"]>(({ event }) =>
      event.runId === "run-canon" ? { runId: "run-canon", messageId: "a-1", conversationId: "conv-1" } : undefined),
    followAcceptedRun: vi.fn<AgUiDurableLocalCliBinding["followAcceptedRun"]>((required) => { order.push("follow"); extra.follow?.(required); }),
    cancelAcceptedRun: vi.fn<AgUiDurableLocalCliBinding["cancelAcceptedRun"]>(async () => { order.push("cancel"); }),
    cancelPendingRun: vi.fn<AgUiDurableLocalCliBinding["cancelPendingRun"]>(async () => { order.push("pending-cancel"); }),
  };
  const client = createAgUiRunClient({ ports: {
    endpoint: "/api/ag-ui", runIdPrefix: "agui-", customEventNames: NAMES,
    mintId: () => `id${(id += 1)}`,
    createAgent: (input) => { created.push(input); const agent = fakeAgent(); agents.push(agent); return agent as AgUiClient; },
    durableLocalCli: binding,
    ...(extra.onLiveEvent ? { onLiveEvent: extra.onLiveEvent } : {}),
  } });
  const handlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() } as unknown as RunHandlers & { onEvent: ReturnType<typeof vi.fn>; onDone: ReturnType<typeof vi.fn>; onError: ReturnType<typeof vi.fn> };
  const bindRun = vi.fn((required: { runId: string; binding: { messageId: string; conversationId: string } }) => { order.push(`bind:${required.runId}`); });
  return { client, agents, created, handlers, binding, order, bindRun };
}

const LAUNCH: LocalRunLaunch = { contextRef: { prompt: "hi", assistantMessageId: "a-1", conversationId: "conv-1" }, agentId: "agent-7", messageId: "a-1", conversationId: "conv-1" };
const flushAll = () => new Promise(resolve => setTimeout(resolve, 0));

describe("durable AG-UI Local CLI binding", () => {
  it("repeated Stop by the pending segment id shares cancellation across acceptance", async () => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    let finishCancel!: () => void;
    binding.cancelPendingRun.mockImplementation(() => new Promise<void>(resolve => { finishCancel = resolve; }));
    const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: new AbortController().signal },
      handlers, durable: { launch: LAUNCH, bindRun } });
    const firstStop = client.stopAgUiRun({ runId: "agui-id1" });
    const secondStop = client.stopAgUiRun({ runId: "agui-id1" });
    expect(binding.cancelPendingRun).toHaveBeenCalledExactlyOnceWith({ messageId: "a-1", conversationId: "conv-1" }, {});
    expect(agents[0]!.abortRun).not.toHaveBeenCalled();
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await expect(started).resolves.toEqual({ runId: "run-canon" });
    const acceptedStop = client.stopAgUiRun({ runId: "run-canon" });
    finishCancel();
    await Promise.all([firstStop, secondStop, acceptedStop]);
    expect(binding.cancelPendingRun).toHaveBeenCalledTimes(1);
    expect(binding.cancelAcceptedRun).not.toHaveBeenCalled();
    binding.followAcceptedRun.mock.calls[0]![0].handlers.onDone([{ kind: "text", text: "Saved before Stop." }]);
    expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "Saved before Stop." }]);
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(client.isAcceptedAgUiRun?.({ runId: "run-canon" })).toBe(false);
  });

  it("Stop by an accepted segment id and its canonical id cancel the same durable run once", async () => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: new AbortController().signal },
      handlers, durable: { launch: LAUNCH, bindRun } });
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await expect(started).resolves.toEqual({ runId: "run-canon" });
    await client.stopAgUiRun({ runId: "agui-id1" });
    expect(binding.cancelAcceptedRun).toHaveBeenCalledExactlyOnceWith({ runId: "run-canon", messageId: "a-1", conversationId: "conv-1" }, {});
    await client.stopAgUiRun({ runId: "run-canon" });
    expect(binding.cancelAcceptedRun).toHaveBeenCalledExactlyOnceWith({ runId: "run-canon", messageId: "a-1", conversationId: "conv-1" }, {});
    expect(binding.cancelPendingRun).not.toHaveBeenCalled();
    expect(agents[0]!.abortRun).not.toHaveBeenCalled();
    binding.followAcceptedRun.mock.calls[0]![0].handlers.onDone([]);
    expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([]);
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it.each([undefined, "a-1"])("keeps delivery-only starts after an explicit segment acknowledgment (%s)", async (messageId) => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    const started = client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers, durable: { launch: { ...LAUNCH, messageId }, bindRun } });
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "agui-id1" });
    await expect(started).resolves.toEqual({ runId: "agui-id1" });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "legacy" });
    agents[0]!.observer!.next({ type: EventType.RUN_FINISHED });
    expect(binding.followAcceptedRun).not.toHaveBeenCalled();
    expect(bindRun).not.toHaveBeenCalled();
    expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "legacy" }]);
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it("rejects a RUN_ERROR before start without stream callbacks", async () => {
    const { client, agents, handlers } = setup();
    const started = client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers });
    agents[0]!.observer!.next({ type: EventType.RUN_ERROR, message: "refused" });
    agents[0]!.observer!.complete();
    await expect(started).rejects.toThrow("refused");
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it("an AG-UI stream ending without a terminal verdict is not success", async () => {
    const { client, agents, handlers } = setup();
    const order: string[] = [];
    handlers.onError.mockImplementation(() => order.push("error"));
    handlers.onDone.mockImplementation(() => order.push("done"));
    const started = client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "partial" });
    await started;
    agents[0]!.observer!.complete();
    expect(order).toEqual(["error", "done"]);
    expect(handlers.onError.mock.calls[0]![0].message).toBe("The assistant stopped before replying. Send your message again.");
    expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "partial" }]);
  });

  it("rejects and forgets an AG-UI start when the stream completes without events", async () => {
    const durable = durableSetup();
    const pending = durable.client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers: durable.handlers, durable: { launch: LAUNCH, bindRun: durable.bindRun } });
    const agent = durable.agents[0]!;
    agent.observer!.complete();
    await expect(pending).rejects.toThrow(/^The assistant stopped before replying\. Send your message again\.$/);
    await durable.client.stopAgUiRun({ runId: agent.inputs[0]!.runId });
    expect(agent.abortRun).not.toHaveBeenCalled();
    agent.observer!.error(new Error("late reset"));
    agent.observer!.complete();
    expect(durable.bindRun).not.toHaveBeenCalled();
    expect(durable.binding.followAcceptedRun).not.toHaveBeenCalled();
    expect(durable.handlers.onError).not.toHaveBeenCalled();
    expect(durable.handlers.onDone).not.toHaveBeenCalled();
  });

  it("an accepted interrupt reaches the live observer without replaying the transcript", async () => {
    const live = vi.fn(() => false);
    const { client, agents, handlers, binding, bindRun } = durableSetup({ onLiveEvent: live });
    const started = client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await started;
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "segment" });
    const interrupt = { type: EventType.RUN_FINISHED, threadId: "conv-1", runId: "run-canon", outcome: { type: "interrupt", interrupts: [{ id: "pause", reason: "confirmation", metadata: { exchangeId: "exchange" } }] } };
    agents[0]!.observer!.next(interrupt);
    agents[0]!.observer!.error(new Error("segment lost"));
    agents[0]!.observer!.complete();
    expect(live).toHaveBeenCalledWith({ event: interrupt });
    expect(handlers.onEvent).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
    binding.followAcceptedRun.mock.calls[0]![0].handlers.onDone([{ kind: "text", text: "canonical" }]);
    expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "canonical" }]);
    expect(client.isAcceptedAgUiRun?.({ runId: "run-canon" })).toBe(false);
  });

  it("releases a detached accepted run without affecting another live follower", async () => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    const detach = new AbortController();
    const first = client.startAgUiRun({ input: { history, signal: detach.signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await first;
    binding.readAcceptedRun.mockImplementation(({ event }) => ({ runId: event.runId, messageId: "a-2", conversationId: "conv-2" }));
    const second = client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    agents[1]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-2", runId: "run-other" });
    await second;
    agents[0]!.observer!.complete();
    // Unload/detach aborts the delivery segment only. It is not Stop.
    detach.abort();
    expect(client.isAcceptedAgUiRun?.({ runId: "run-canon" })).toBe(false);
    expect(client.isAcceptedAgUiRun?.({ runId: "run-other" })).toBe(true);
    expect(binding.cancelAcceptedRun).not.toHaveBeenCalled();
    binding.followAcceptedRun.mock.calls[1]![0].handlers.onDone([]);
    expect(client.isAcceptedAgUiRun?.({ runId: "run-other" })).toBe(false);
  });

  it("AG-UI detach closes only the reader and explicit Stop cancels the canonical run once", async () => {
    const { client, agents, handlers, binding, bindRun, order } = durableSetup();
    const detach = new AbortController();
    const stop = new AbortController();
    const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: detach.signal, cancelSignal: stop.signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    // The canonical accepted ID reaches ChatTransport; the client segment ID stays on the wire.
    await expect(started).resolves.toEqual({ runId: "run-canon" });
    expect(agents[0]!.inputs[0]!.runId).toBe("agui-id1");
    expect(order).toEqual(["prepare", "bind:run-canon", "follow"]);
    expect(binding.followAcceptedRun.mock.calls[0]![0]).toMatchObject({ runId: "run-canon", messageId: "a-1", conversationId: "conv-1", signal: detach.signal });
    agents[0]!.observer!.complete();
    // Explicit Stop, through the cancel signal, detach and ChatTransport.stopRun, cancels once.
    let finishCancel!: () => void;
    binding.cancelAcceptedRun.mockImplementation(() => new Promise<void>(resolve => { finishCancel = resolve; }));
    stop.abort();
    detach.abort();
    expect(agents[0]!.abortRun).toHaveBeenCalledTimes(1);
    const stopping = client.stopAgUiRun({ runId: "run-canon" });
    expect(client.isAcceptedAgUiRun?.({ runId: "run-canon" })).toBe(true);
    finishCancel();
    await stopping;
    expect(binding.cancelAcceptedRun).toHaveBeenCalledTimes(1);
    stop.abort();
    expect(binding.cancelAcceptedRun).toHaveBeenCalledTimes(1);
    expect(binding.cancelAcceptedRun).toHaveBeenCalledWith({ runId: "run-canon", messageId: "a-1", conversationId: "conv-1" }, {});
    expect(client.isAcceptedAgUiRun?.({ runId: "run-canon" })).toBe(false);
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it.each([false, true])("a Stop before acceptance shares the pending result, falling back only on refusal (%s)", async (refused) => {
    const { client, agents, created, handlers, binding, bindRun } = durableSetup();
    if (refused) binding.cancelPendingRun.mockRejectedValue(new Error("refused"));
    const stop = new AbortController();
    const detach = new AbortController();
    const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: detach.signal, cancelSignal: stop.signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    stop.abort();
    stop.signal.dispatchEvent(new Event("abort"));
    detach.abort();
    expect(binding.cancelAcceptedRun).not.toHaveBeenCalled();
    expect(binding.cancelPendingRun).toHaveBeenCalledExactlyOnceWith({ messageId: "a-1", conversationId: "conv-1" }, {});
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await expect(started).resolves.toEqual({ runId: "run-canon" });
    // The orphaned-generation stopRun that follows does not cancel a second time.
    await client.stopAgUiRun({ runId: "run-canon" });
    expect(binding.cancelAcceptedRun).toHaveBeenCalledTimes(refused ? 1 : 0);
    expect(client.isAcceptedAgUiRun?.({ runId: "run-canon" })).toBe(false);
    expect(created).toHaveLength(1);
    expect(agents[0]!.inputs).toHaveLength(1);
    expect(binding.prepareRunInput).toHaveBeenCalledTimes(1);
  });

  it("a detach before acceptance forgets the accepted run without cancelling it, since detach is not Stop", async () => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    const detach = new AbortController();
    const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: detach.signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    detach.abort();
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await expect(started).resolves.toEqual({ runId: "run-canon" });
    expect(binding.followAcceptedRun.mock.calls[0]![0]).toMatchObject({ runId: "run-canon", signal: detach.signal });
    // The detached segment holds no accepted run, and nothing asked the canonical run to stop.
    expect(client.isAcceptedAgUiRun?.({ runId: "run-canon" })).toBe(false);
    expect(binding.cancelPendingRun).not.toHaveBeenCalled();
    expect(binding.cancelAcceptedRun).not.toHaveBeenCalled();
  });

  it("a durable AG-UI start retains Local CLI launch and attachment context", async () => {
    const { client: agUi, agents, binding, order } = durableSetup();
    const bound: unknown[] = [];
    const transport = createAssistantTransportClient({ ports: {
      runsUrl: "/runs", byokTurnUrl: "/byok", byokRunIdPrefix: "byok:", notices,
      mintId: () => "minted",
      fetch: async () => { throw new Error("fetch is not used on the durable AG-UI start"); },
      projectPrompt: ({ prompt }) => prompt,
      // The display projection must never become launch context.
      projectInput: ({ input }) => ({ ...input, history: input.history.map(message => ({ ...message, content: "DISPLAY-ONLY" })) }),
      bindRun: (required) => { order.push(`bind:${required.runId}`); bound.push(required); },
      runBinding: () => undefined,
      followRun: () => { throw new Error("the AG-UI binding follows the accepted run"); },
      acceptRun: async () => { throw new Error("a durable AG-UI start must not launch a second Local CLI run"); },
      agUi,
    } }, {}).createAssistantTransport({ options: {
      getAgUiEnabled: () => true,
      persistUserTurn: async ({ message }) => { order.push(`persist:${message.id}`); },
    } }, {});
    const attachment = { path: "uploads/a.png", name: "a.png" } as unknown as NonNullable<StartRunInput["attachments"]>[number];
    const started = transport.startRun({
      assistantMessageId: "a-1", agentId: "agent-7", attachments: [attachment],
      history: [{ id: "u1", role: "user", content: "describe the image" }],
      context: { conversationId: "conv-1", sessionId: "browser-chosen" }, signal: new AbortController().signal,
    }, { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() });
    await flushAll();
    expect(order).toEqual(["persist:u1", "prepare"]);
    const launch = binding.prepareRunInput.mock.calls[0]![0].launch;
    expect(launch).toMatchObject({ agentId: "agent-7", messageId: "a-1", conversationId: "conv-1" });
    expect(launch.contextRef).toMatchObject({
      prompt: expect.stringContaining("describe the image"), assistantMessageId: "a-1",
      attachmentIds: ["uploads/a.png"], conversationId: "conv-1",
      userMessage: { id: "u1", role: "user", content: "describe the image" },
    });
    expect(JSON.stringify(launch)).not.toContain("DISPLAY-ONLY");
    expect(launch.contextRef).not.toHaveProperty("sessionId");
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await expect(started).resolves.toEqual({ runId: "run-canon" });
    expect(order).toEqual(["persist:u1", "prepare", "bind:run-canon", "follow"]);
    expect(bound).toEqual([{ runId: "run-canon", binding: { messageId: "a-1", conversationId: "conv-1" } }]);
  });
});

describe("AG-UI run edges: caller-driven failures, pre-start drops and Stop listener release", () => {
  it.each([["model refused", "model refused"], ["", "AG-UI run failed"]])("the exposed dispatcher reports a non-abort RUN_ERROR (%j) and then finishes", (message, expected) => {
    const { client, handlers } = setup();
    const order: string[] = [];
    handlers.onError.mockImplementation((error: Error) => order.push(`error:${error.message}`));
    const finish = vi.fn(() => { order.push("finish"); });
    const ctx = { collected: [], handlers, state: createAgUiToAgentTranslationState({ customEventNames: NAMES }), finish };
    client.handleAgUiEvent({ event: { type: EventType.RUN_ERROR, message }, ctx });
    expect(order).toEqual([`error:${expected}`, "finish"]);
    expect(ctx.collected).toEqual([]);
  });

  it("rejects a start the host aborted before any event with an AbortError, not a stream failure", async () => {
    const { client, agents, handlers } = setup();
    const signal = new AbortController();
    const started = client.startAgUiRun({ input: { history, signal: signal.signal }, handlers });
    signal.abort();
    agents[0]!.observer!.error(new TypeError("fetch failed"));
    const error = await started.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
    expect((error as DOMException).message).toBe("Run cancelled");
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it("drops segment frames that arrive before the durable start is acknowledged", async () => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    const started = client.startAgUiRun({ input: { history, signal: new AbortController().signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    let resolved = false;
    void started.then(() => { resolved = true; });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "early" });
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "someone-else" });
    await flushAll();
    expect(resolved).toBe(false);
    expect(handlers.onEvent).not.toHaveBeenCalled();
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "agui-id1" });
    await expect(started).resolves.toEqual({ runId: "agui-id1" });
    agents[0]!.observer!.next({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta: "late" });
    agents[0]!.observer!.next({ type: EventType.RUN_FINISHED });
    expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "late" }]);
    expect(binding.followAcceptedRun).not.toHaveBeenCalled();
  });

  it("a Stop signal that is already aborted at start cancels the prepared message immediately", async () => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    const stop = new AbortController();
    stop.abort();
    const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: new AbortController().signal, cancelSignal: stop.signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    expect(binding.cancelPendingRun).toHaveBeenCalledExactlyOnceWith({ messageId: "a-1", conversationId: "conv-1" }, {});
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await expect(started).resolves.toEqual({ runId: "run-canon" });
    await flushAll();
    expect(binding.cancelAcceptedRun).not.toHaveBeenCalled();
  });

  it("a durable start that fails before acceptance stops listening to the Stop signal", async () => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    const stop = new AbortController();
    const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: new AbortController().signal, cancelSignal: stop.signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    agents[0]!.observer!.complete();
    await expect(started).rejects.toThrow("The assistant stopped before replying. Send your message again.");
    stop.abort();
    expect(binding.cancelPendingRun).not.toHaveBeenCalled();
    expect(binding.cancelAcceptedRun).not.toHaveBeenCalled();
  });

  it("an accepted run whose follower has finished stops listening to the Stop signal", async () => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    const stop = new AbortController();
    const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: new AbortController().signal, cancelSignal: stop.signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await expect(started).resolves.toEqual({ runId: "run-canon" });
    binding.followAcceptedRun.mock.calls[0]![0].handlers.onDone([{ kind: "text", text: "final" }]);
    expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "final" }]);
    stop.abort();
    await flushAll();
    expect(binding.cancelAcceptedRun).not.toHaveBeenCalled();
    expect(client.isAcceptedAgUiRun?.({ runId: "run-canon" })).toBe(false);
  });

  it("a segment detached before acceptance stops listening to the Stop signal, so a later Stop cancels nothing", async () => {
    const { client, agents, handlers, binding, bindRun } = durableSetup();
    const detach = new AbortController();
    const stop = new AbortController();
    const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: detach.signal, cancelSignal: stop.signal }, handlers, durable: { launch: LAUNCH, bindRun } });
    detach.abort();
    agents[0]!.observer!.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
    await expect(started).resolves.toEqual({ runId: "run-canon" });
    stop.abort();
    await flushAll();
    expect(binding.cancelAcceptedRun).not.toHaveBeenCalled();
    expect(binding.cancelPendingRun).not.toHaveBeenCalled();
    expect(client.isAcceptedAgUiRun?.({ runId: "run-canon" })).toBe(false);
  });
});

describe("terminal outcomes at the AG-UI adapter", () => {
  it("forwards a live reply and accepts an empty final projection without reporting a missing reply", () => {
    const { handlers: recorder } = setup();
    const guarded = guardTerminalOutcome({ handlers: recorder, copy: { noReply: "No reply" }, intentionalStop: () => false });
    guarded.onEvent({ kind: "text", text: "Already delivered live." });
    guarded.onDone([]);
    expect(recorder.onEvent).toHaveBeenCalledExactlyOnceWith({ kind: "text", text: "Already delivered live." });
    expect(recorder.onDone).toHaveBeenCalledExactlyOnceWith([]);
    expect(recorder.onError).not.toHaveBeenCalled();
  });

  it("ignores events, errors and a second completion after the terminal transcript was delivered", () => {
    const { handlers: recorder } = setup();
    const guarded = guardTerminalOutcome({ handlers: recorder, copy: { noReply: "No reply" }, intentionalStop: () => false });
    guarded.onDone([{ kind: "text", text: "Saved answer." }]);
    guarded.onEvent({ kind: "text", text: "Late duplicate." });
    guarded.onError(new Error("Late failure."));
    guarded.onDone([]);
    expect(recorder.onDone).toHaveBeenCalledExactlyOnceWith([{ kind: "text", text: "Saved answer." }]);
    expect(recorder.onEvent).not.toHaveBeenCalled();
    expect(recorder.onError).not.toHaveBeenCalled();
  });

  it("reports actionable copy when a run finishes without any reply", () => {
    const { handlers: recorder } = setup();
    const guarded = guardTerminalOutcome({ copy: { noReply: "The assistant did not reply. Send your message again." }, handlers: recorder, intentionalStop: () => false });
    guarded.onDone([]);
    expect(recorder.onError.mock.calls.map(([error]) => error.message)).toEqual(["The assistant did not reply. Send your message again."]);
    expect(recorder.onDone.mock.calls.map(([events]) => events)).toEqual([[]]);
  });

  it("does not turn an intentional Stop into a missing-reply error", () => {
    const { handlers: recorder } = setup();
    const canceled = new AbortController();
    const guarded = guardTerminalOutcome({ copy: { noReply: "The assistant did not reply. Send your message again." }, handlers: recorder, intentionalStop: () => canceled.signal.aborted });
    canceled.abort();
    guarded.onDone([]);
    expect(recorder.onError).not.toHaveBeenCalled();
    expect(recorder.onDone.mock.calls.map(([events]) => events)).toEqual([[]]);
  });

  it("accepts a canonical final reply even without a live event", () => {
    const { handlers: recorder } = setup();
    const final: Parameters<RunHandlers["onDone"]>[0] = [{ kind: "text", text: "Recovered from checkpoint." }];
    guardTerminalOutcome({ copy: { noReply: "The assistant did not reply. Send your message again." }, handlers: recorder, intentionalStop: () => false }).onDone(final);
    expect(recorder.onError).not.toHaveBeenCalled();
    expect(recorder.onDone.mock.calls.map(([events]) => events)).toEqual([final]);
  });

  it("does not duplicate the first error or replace it with generic missing-reply copy", () => {
    const { handlers: recorder } = setup();
    const guarded = guardTerminalOutcome({ copy: { noReply: "The assistant did not reply. Send your message again." }, handlers: recorder, intentionalStop: () => false });
    const first = new Error("Assistant connection expired.");
    guarded.onError(first);
    guarded.onError(new Error("Second copy from the same attempt."));
    guarded.onDone([]);
    expect(recorder.onError).toHaveBeenCalledExactlyOnceWith(first);
    expect(recorder.onDone.mock.calls.map(([events]) => events)).toEqual([[]]);
  });
});

it("Stop for one segment does not suppress another segment’s error", async () => {
  const agents: ReturnType<typeof fakeAgent>[] = [];
  let id = 0;
  const client = createAgUiApprovalRunClient({ ports: {
    endpoint: "/wire", runIdPrefix: "ag-", customEventNames: NAMES, mintId: () => String(++id),
    createAgent: () => { const agent = fakeAgent(); agents.push(agent); return agent; },
  }, copy: { noReply: "No reply", expired: "Expired", unsent: "Unsent" } });
  const a = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  const b = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  const start = (conversationId: string, handlers: RunHandlers) =>
    client.startAgUiRun({ input: { history, conversationId, signal: new AbortController().signal }, handlers });
  const first = start("one", a);
  const second = start("two", b);
  agents[0]!.observer!.next({ type: "RUN_STARTED", threadId: "one", runId: "ag-1" });
  // Stop can arrive before start's promise callbacks run.
  const stopping = client.stopAgUiRun({ runId: "ag-1" });
  agents[1]!.observer!.next({ type: "RUN_STARTED", threadId: "two", runId: "ag-2" });
  agents[1]!.observer!.next({ type: "RUN_ERROR", message: "Only the second failed." });
  agents[1]!.observer!.next({ type: "RUN_ERROR", message: "duplicate" });
  agents[0]!.observer!.complete();
  await Promise.all([first, second, stopping]);
  expect(a.onError).not.toHaveBeenCalled();
  expect(a.onDone).toHaveBeenCalledExactlyOnceWith([]);
  expect(b.onError).toHaveBeenCalledExactlyOnceWith(new Error("Only the second failed."));
  expect(b.onDone).toHaveBeenCalledExactlyOnceWith([]);
});

it("pre-start failure cleans up the relay without turning P26 into success", async () => {
  const handlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  const cancelPendingRun = vi.fn(async () => {});
  const controller = new AbortController();
  const client = createAgUiApprovalRunClient({ ports: {
    endpoint: "/wire", runIdPrefix: "ag-", customEventNames: NAMES, mintId: () => "id",
    createAgent: () => ({ abortController: controller, abortRun: () => controller.abort(),
      run: () => ({ subscribe: observer => {
        observer.next({ type: "RUN_FINISHED", threadId: "thread", runId: "ag-id", outcome: { type: "interrupt",
          interrupts: [{ id: "pause", reason: "confirmation", metadata: { exchangeId: "exchange" } }] } });
        observer.complete();
      } }),
    }),
    durableLocalCli: { prepareRunInput: ({ wire }) => wire, readAcceptedRun: () => undefined, followAcceptedRun: vi.fn(),
      cancelAcceptedRun: async () => {}, cancelPendingRun },
  }, copy: { noReply: "No reply", expired: "Expired", unsent: "Unsent" } });
  const cancel = new AbortController();
  const detached = new AbortController();
  const start = client.startAgUiRun({ handlers, input: { history, conversationId: "thread", signal: detached.signal, cancelSignal: cancel.signal },
    durable: { launch: { contextRef: {}, messageId: "msg", conversationId: "thread" }, bindRun: vi.fn() } });
  expect(client.approvals.answersExchange({ exchangeId: "exchange" })).toBe(false);
  await expect(start).rejects.toThrow(/^The assistant stopped before replying\. Send your message again\.$/);
  cancel.abort();
  detached.abort();
  expect(cancelPendingRun).not.toHaveBeenCalled();
  expect(handlers.onDone).not.toHaveBeenCalled();
  expect(handlers.onError).not.toHaveBeenCalled();
});


it('defaults to the fetch agent and validates streamed AG-UI frames', async () => {
  const fetchPort = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response([
    { type: EventType.RUN_STARTED, threadId: 'c', runId: 'ag:1' },
    { type: EventType.TEXT_MESSAGE_START, messageId: 'm', role: 'assistant' },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta: 'hello' },
    { type: EventType.TEXT_MESSAGE_END, messageId: 'm' },
    { type: EventType.RUN_FINISHED, threadId: 'c', runId: 'ag:1' },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')));
  const client = createAgUiRunClient({ ports: {
    endpoint: '/host/ag-ui', runIdPrefix: 'ag:', customEventNames: NAMES,
    mintId: () => '1', fetch: fetchPort,
  } });
  const onDone = vi.fn();
  const onError = vi.fn();
  const done = new Promise<void>((resolve, reject) => {
    onDone.mockImplementation(() => resolve());
    onError.mockImplementation(reject);
  });
  await client.startAgUiRun({ input: { history, conversationId: 'c', signal: new AbortController().signal },
    handlers: { onEvent: vi.fn(), onDone, onError } });
  await done;
  expect(fetchPort).toHaveBeenCalledWith('/host/ag-ui', expect.objectContaining({
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
  }));
  expect(JSON.parse(String(fetchPort.mock.calls[0]?.[1]?.body))).toMatchObject({ threadId: 'c', runId: 'ag:1' });
  expect(onDone).toHaveBeenCalledExactlyOnceWith([{ kind: 'text', text: 'hello' }]);
  expect(onError).not.toHaveBeenCalled();
});

it("the approval client forwards exact raw observations and reports an empty reply when neither signal stopped", async () => {
  const agent = fakeAgent();
  const observe = vi.fn();
  const client = createAgUiApprovalRunClient({ ports: {
    endpoint: "/wire", runIdPrefix: "ag-", customEventNames: NAMES, mintId: () => "observed",
    createAgent: () => agent, observe,
  }, copy: { noReply: "No answer was received", expired: "Expired", unsent: "Unsent" } });
  const handlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  const cancel = new AbortController();
  const started = client.startAgUiRun({ input: { history, conversationId: "thread", signal: new AbortController().signal,
    cancelSignal: cancel.signal }, handlers });
  const first = { type: EventType.RUN_STARTED, threadId: "thread", runId: "ag-observed" };
  const last = { type: EventType.RUN_FINISHED, threadId: "thread", runId: "ag-observed" };
  agent.observer!.next(first);
  await expect(started).resolves.toEqual({ runId: "ag-observed" });
  agent.observer!.next(last);
  expect(observe.mock.calls).toEqual([
    [{ threadId: "thread", event: first, input: agent.inputs[0] }, {}],
    [{ threadId: "thread", event: last, input: agent.inputs[0] }, {}],
  ]);
  expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(new Error("No answer was received"));
  expect(handlers.onDone).toHaveBeenCalledExactlyOnceWith([]);
  expect(handlers.onEvent).not.toHaveBeenCalled();
});

it.each([
  [{ status: "error", reason: "canceled" }, "failed"],
  [{ reason: "failed" }, "failed"],
  [{ reason: "cancelled" }, "canceled"],
  [{ status: "canceled" }, "canceled"],
  [{ reason: "stop" }, "succeeded"],
])("reports the correlated delivery result %j", async (result, expected) => {
  const { client, agents, handlers } = setup();
  const onTurnState = vi.fn();
  const started = client.startAgUiRun({ input: { history, signal: new AbortController().signal },
    handlers: { ...handlers, onTurnState } });
  const agent = agents[0]!;
  const { threadId, runId } = agent.inputs[0]!;
  agent.observer!.next({ type: EventType.RUN_STARTED, threadId, runId });
  await started;
  agent.observer!.next({ type: EventType.RUN_FINISHED, threadId, runId, result });
  expect(onTurnState).toHaveBeenCalledExactlyOnceWith(expected);
});

it.each(["run-canon", "other"])("correlates durable interruption with the accepted run (%s)", async runId => {
  const { client, agents, handlers, bindRun } = durableSetup();
  const onTurnState = vi.fn();
  const started = client.startAgUiRun({ input: { history, conversationId: "conv-1", signal: new AbortController().signal },
    handlers: { ...handlers, onTurnState }, durable: { launch: LAUNCH, bindRun } });
  const observer = agents[0]!.observer!;
  observer.next({ type: EventType.RUN_STARTED, threadId: "conv-1", runId: "run-canon" });
  await started;
  observer.next({ type: EventType.RUN_FINISHED, threadId: "conv-1", runId, outcome: { type: "interrupt" } });
  expect(onTurnState.mock.calls).toEqual(runId === "run-canon" ? [["interrupted"]] : []);
});

it.each(["runId", "threadId"])("ignores a delivery outcome for a different %s", async key => {
  const { client, agents, handlers } = setup();
  const onTurnState = vi.fn();
  const started = client.startAgUiRun({ input: { history, signal: new AbortController().signal },
    handlers: { ...handlers, onTurnState } });
  const agent = agents[0]!;
  const { threadId, runId } = agent.inputs[0]!;
  agent.observer!.next({ type: EventType.RUN_STARTED, threadId, runId });
  await started;
  agent.observer!.next({ type: EventType.RUN_FINISHED, threadId, runId, [key]: "other" });
  expect(onTurnState).not.toHaveBeenCalled();
});
