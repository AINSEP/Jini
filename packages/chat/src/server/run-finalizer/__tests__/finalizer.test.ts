import { describe, expect, it, vi } from "vitest";

import type { DurableRun, DurableRunStore } from "../../../core/durable-runs/ports.js";
import { unusedStoreMethods } from "../../durable-runs/__tests__/store-fake.js";
import type { ChatMessage } from "../../../core/index.js";
import type { RunSettlement } from "../../../core/durable-runs/run-contracts.js";
import { translateRunFrame, type RunNotices } from "../../../core/run-events/entry.js";
import {
  assistantRunFinalizerFor, createAssistantRunFinalizer,
  type AssistantRunFinalizerOptions, type RunDaemonClient, type RunFinalizerLedger,
} from "../entry.js";

const notices: RunNotices = {
  toolStepLimit: { kind: "status", label: "Tool limit" },
  interrupted: { kind: "status", label: "Interrupted" },
  neverStarted: { kind: "status", label: "Run unavailable" },
  canceledLabel: "Canceled",
  failedLabel: "Failed",
  terminalDetail: () => "Run ended",
};

function message(runId = "run-1"): ChatMessage {
  return { id: "reply", content: "", role: "assistant", runId, runStatus: "running" };
}

function frame(kind: string, payload: Record<string, unknown>): string {
  return `event: ${kind}\ndata: ${JSON.stringify({ runId: "run-1", kind, payload })}\n\n`;
}

function text(value: string): string {
  return frame("agent", { type: "text_delta", delta: value });
}

function end(status: string): string {
  return frame("end", { status, code: 0 });
}

function responseGate() {
  let complete!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { complete = resolve; });
  return { response, complete };
}

function harness(daemon: RunDaemonClient) {
  const settle = vi.fn<RunFinalizerLedger["settle"]>(async (_write: RunSettlement) => true);
  const ledger = {
    checkpoint: vi.fn<RunFinalizerLedger["checkpoint"]>(async () => true),
    reconcileInterrupted: vi.fn<RunFinalizerLedger["reconcileInterrupted"]>(async () => 2),
    settle,
  };
  const options: AssistantRunFinalizerOptions = {
    ledger, daemon,
    isDaemonRunId: ({ runId }) => runId.startsWith("run-"),
    translateRunFrame: (input, optional) => translateRunFrame({ ...input, notices }, optional),
    savedWorkNotice: "Saved output is available",
    now: () => 321,
    maxReconnects: 0,
    reconnectDelayMs: 0,
  };
  return { ledger, options };
}

describe("assistant run finalizer", () => {
  it("does not watch terminal or unowned messages, and follows each eligible run once", async () => {
    const gate = responseGate();
    const openEvents = vi.fn(() => gate.response);
    const { options, ledger } = harness({ openEvents, runStatus: async () => 200 });
    const finalizer = createAssistantRunFinalizer(options);
    const run = { principalId: "owner", conversationId: "conversation" };
    finalizer.watch({ ...run, message: { ...message(), runStatus: "succeeded" } });
    finalizer.watch({ ...run, message: message("external") });
    finalizer.watch({ ...run, message: message() });
    finalizer.watch({ ...run, message: message() });
    expect(finalizer.activeCount()).toBe(1);
    expect(openEvents.mock.calls).toHaveLength(1);
    gate.complete(new Response(text("Answer") + end("succeeded")));
    await finalizer.idle();
    expect(ledger.settle).toHaveBeenCalledWith({
      conversationId: "conversation", messageId: "reply", runId: "run-1", status: "succeeded",
      content: "Answer", events: [{ kind: "text", text: "Answer" }], endedAt: 321,
    });
    expect(finalizer.activeCount()).toBe(0);
  });

  it("settles the assistant message with the timing summary from the daemon's end frame", async () => {
    const timing = { startedAt: 100, firstTokenAt: 125, approvalWaitMs: 35, tools: [{ name: "lookup", durationMs: 55 }] };
    const { options, ledger } = harness({
      openEvents: async () => new Response(text("Saved reply") + frame("end", { status: "succeeded", timing })),
      runStatus: async () => 200,
    });
    const finalizer = createAssistantRunFinalizer(options);
    finalizer.watch({ principalId: "owner", conversationId: "conversation", message: message() });
    await finalizer.idle();
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
      content: "Saved reply", events: [{ kind: "text", text: "Saved reply" }, { kind: "ext", name: "run_timing", data: timing }],
    }));
  });

  it("keeps the fuller saved projection during a shorter replay and preserves cancellation", async () => {
    const { options, ledger } = harness({
      openEvents: async () => new Response(text("Hi") + frame("error", { message: "Interrupted" }) + end("canceled")),
      runStatus: async () => 200,
    });
    const finalizer = createAssistantRunFinalizer(options);
    finalizer.watch({ principalId: "owner", conversationId: "conversation", message: {
      ...message(), content: "Hi, this is saved", events: [{ kind: "text", text: "Hi, this is saved" }],
    } });
    await finalizer.idle();
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
      status: "canceled", content: "Hi, this is saved", events: [{ kind: "text", text: "Hi, this is saved" }],
    }));
  });

  it("reconnects after an events 404 when the owner confirms the run is live", async () => {
    const openEvents = vi.fn<RunDaemonClient["openEvents"]>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(text("Replayed") + end("succeeded")));
    const runStatus = vi.fn(async () => 200);
    const { options, ledger } = harness({ openEvents, runStatus });
    const finalizer = createAssistantRunFinalizer(options);
    finalizer.watch({ principalId: "owner", conversationId: "conversation", message: message() });
    await finalizer.idle();
    expect(openEvents.mock.calls).toHaveLength(2);
    expect(runStatus.mock.calls).toHaveLength(1);
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({ status: "succeeded", content: "Replayed" }));
  });

  it("settles confirmed missing legacy runs and leaves uncertain ones checkpointed", async () => {
    const openEvents = async () => new Response(null, { status: 404 });
    for (const status of [404, null]) {
      const { options, ledger } = harness({ openEvents, runStatus: async () => status });
      const finalizer = createAssistantRunFinalizer(options);
      finalizer.watch({ principalId: "owner", conversationId: "conversation", message: message() });
      await finalizer.idle();
      expect(ledger.checkpoint).toHaveBeenCalledTimes(1);
      if (status === 404) {
        expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
          status: "canceled", events: [{ kind: "status", label: "Saved output is available" }],
        }));
      } else {
        expect(ledger.settle).not.toHaveBeenCalled();
      }
      await expect(finalizer.recover({ messageId: "reply", trigger: "browser" }, {})).resolves.toBe("gone");
    }
  });

  it("shares the ledger coordinator and installs callbacks while runs are active", async () => {
    const gate = responseGate();
    const calls: string[] = [];
    const { options, ledger } = harness({
      openEvents: () => gate.response,
      runStatus: async () => 200,
      release: ({ runId }) => calls.push(`release:${runId}`),
    });
    const finalizer = assistantRunFinalizerFor(options);
    finalizer.watch({ principalId: "owner", conversationId: "conversation", message: message() });
    const admit = vi.fn(async () => "leave-owned" as const);
    expect(assistantRunFinalizerFor({
      ...options, admit,
      onBecameIdle: () => calls.push("idle"),
      onAttemptEnded: async ({ runId }) => { calls.push(`end:${runId}`); },
    })).toBe(finalizer);
    await expect(finalizer.reconcileInterrupted()).resolves.toBe(2);
    expect(ledger.reconcileInterrupted).toHaveBeenCalledWith({ now: 321 }, expect.objectContaining({ admit }));
    gate.complete(new Response(end("succeeded")));
    await finalizer.idle();
    expect(calls).toEqual(["release:run-1", "end:run-1", "idle"]);
  });
});


it("keeps a quiet stream when the daemon confirms liveness, then cancels an unread late response", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const first = responseGate();
    const openEvents = vi.fn<RunDaemonClient["openEvents"]>(() => first.response);
    const runStatus = vi.fn<RunDaemonClient["runStatus"]>().mockResolvedValueOnce(200).mockResolvedValueOnce(null);
    const { options, ledger } = harness({ openEvents, runStatus });
    const finalizer = createAssistantRunFinalizer({ ...options, now: Date.now, resolutionTimeoutMs: 10 });
    finalizer.watch({ principalId: "owner", conversationId: "conversation", message: message() });
    await vi.advanceTimersByTimeAsync(10);
    expect(runStatus).toHaveBeenCalledTimes(1);
    expect(finalizer.activeCount()).toBe(1);
    expect(openEvents).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10);
    await finalizer.idle();
    expect(runStatus).toHaveBeenCalledTimes(2);
    expect(openEvents.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(ledger.settle).not.toHaveBeenCalled();
    const cancel = vi.fn();
    first.complete(new Response(new ReadableStream({ cancel })));
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("lets a terminal frame arriving during the deadline probe settle before uncertainty", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const stream = responseGate();
    let answerProbe!: (status: number) => void;
    const runStatus = vi.fn<RunDaemonClient["runStatus"]>(
      () => new Promise<number>((resolve) => { answerProbe = resolve; }),
    );
    const { options, ledger } = harness({ openEvents: () => stream.response, runStatus });
    const finalizer = createAssistantRunFinalizer({ ...options, now: Date.now, resolutionTimeoutMs: 10 });
    finalizer.watch({ principalId: "owner", conversationId: "conversation", message: message() });
    await vi.advanceTimersByTimeAsync(10);
    expect(runStatus).toHaveBeenCalledOnce();
    stream.complete(new Response(text("Completed") + end("succeeded")));
    await vi.advanceTimersByTimeAsync(0);
    answerProbe(404);
    await finalizer.idle();
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({ status: "succeeded", content: "Completed" }));
  } finally {
    vi.useRealTimers();
  }
});

it("settles before a pending checkpoint returns and preserves the protocol error before success", async () => {
  let finishCheckpoint!: (written: boolean) => void;
  const pending = new Promise<boolean>((resolve) => { finishCheckpoint = resolve; });
  const { options, ledger } = harness({
    openEvents: async () => new Response(text("Partial") + frame("error", { message: "Execution failed" }) + end("succeeded")),
    runStatus: async () => 200,
  });
  ledger.checkpoint.mockImplementation(() => pending);
  const schedule = vi.fn(() => () => {});
  const finalizer = createAssistantRunFinalizer({ ...options, checkpointIntervalMs: 0, checkpointTimers: { schedule } });
  finalizer.watch({ principalId: "owner", conversationId: "conversation", message: message() });
  await finalizer.idle();
  expect(ledger.checkpoint).toHaveBeenCalledTimes(1);
  expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", content: "Partial" }));
  finishCheckpoint(true);
  await pending;
  expect(schedule).not.toHaveBeenCalled();
  expect(finalizer.activeCount()).toBe(0);
});

function recordedDurableRun() {
  let current: DurableRun = {
    messageId: "reply", conversationId: "conversation", runId: "run-1", workspaceId: "workspace",
    principalId: "owner", engine: "daemon", message: message(), transcript: [],
    request: { contextRef: JSON.stringify({ prompt: "Continue" }) },
    recoveryCount: 0, recoveryDeadline: null, attemptStartedAt: 0, lastProgressAt: 0,
    cancelReason: null, sessionId: null, sessionConfirmed: false, child: null, attemptBase: [],
  };
  const advance = vi.fn<DurableRunStore["advance"]>(async ({ run, nextRunId, events }) => {
    expect(run.runId).toBe(current.runId);
    current = {
      ...current, runId: nextRunId, recoveryCount: 1, attemptBase: events,
      message: { ...current.message, runId: nextRunId, events: [...events] },
    };
    return true;
  });
  return {
    advance,
    store: { ...unusedStoreMethods, load: async () => current, advance, recoveryClock: async () => {} } satisfies DurableRunStore,
  };
}

it("checks adopted runs on their prior daemon and launches failed attempts on the current one", async () => {
  const { store, advance } = recordedDurableRun();
  const release = vi.fn<NonNullable<RunDaemonClient["release"]>>();
  const oldDaemon = {
    openEvents: vi.fn<RunDaemonClient["openEvents"]>(async () => new Response(end("failed"))),
    runStatus: vi.fn(async () => 200),
    release,
  };
  const openEvents = vi.fn<RunDaemonClient["openEvents"]>(async () => new Response(text(" continued") + end("succeeded")));
  const launch = vi.fn<NonNullable<RunDaemonClient["launch"]>>(async () => {});
  const currentDaemon = { openEvents, launch, runStatus: async () => 200 };
  const { options, ledger } = harness(currentDaemon);
  const finalizer = createAssistantRunFinalizer({
    ...options, ledger: { ...ledger, durable: store },
    recoveryDaemon: oldDaemon, mintRunId: () => "run-2", now: () => 20_000,
  });
  await expect(finalizer.recover({ messageId: "reply", trigger: "boot" }, {})).resolves.toBe("reattached");
  await finalizer.idle();
  expect(oldDaemon.runStatus).toHaveBeenCalledTimes(1);
  expect(oldDaemon.openEvents.mock.calls[0]?.[0]).toEqual({ runId: "run-1", principalId: "owner" });
  expect(release).toHaveBeenCalledWith({ runId: "run-1", principalId: "owner" }, {});
  expect(advance).toHaveBeenCalledOnce();
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({
    run: expect.objectContaining({ runId: "run-2", principalId: "owner" }),
  }), {});
  expect(openEvents.mock.calls[0]?.[0]).toEqual({ runId: "run-2", principalId: "owner" });
  expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({ runId: "run-2", status: "succeeded" }));
});

it("reports a failed pin release, skips the cleanup callback, and still becomes idle", async () => {
  const error = new Error("Release failed");
  const { options, ledger } = harness({
    openEvents: async () => new Response(end("succeeded")), runStatus: async () => 200,
    release: () => { throw error; },
  });
  const log = { warn: vi.fn(), error: vi.fn() };
  const onAttemptEnded = vi.fn(async () => {});
  const onBecameIdle = vi.fn();
  const finalizer = createAssistantRunFinalizer({ ...options, log, onAttemptEnded, onBecameIdle });
  finalizer.watch({ principalId: "owner", conversationId: "conversation", message: message() });
  await finalizer.idle();
  expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({ status: "succeeded" }));
  expect(log.warn).toHaveBeenCalledWith({ operation: "attempt-cleanup", runId: "run-1", error });
  expect(log.error).not.toHaveBeenCalled();
  expect(onAttemptEnded).not.toHaveBeenCalled();
  expect(onBecameIdle).toHaveBeenCalledOnce();
  expect(finalizer.activeCount()).toBe(0);
});

it("resets frame carry and protocol errors when replay reconnects and keeps the attempt base once", async () => {
  const openEvents = vi.fn<RunDaemonClient["openEvents"]>()
    .mockResolvedValueOnce(new Response(text("Earlier") + frame("error", { message: "Dropped frame" })))
    // Replay must catch up in event count as well as text length before replacing the saved projection.
    .mockResolvedValueOnce(new Response(text("Earlier") + text(" and replayed") + end("succeeded")));
  const { options, ledger } = harness({ openEvents, runStatus: async () => 200 });
  const carries = new Map<object | undefined, string[]>();
  const finalizer = createAssistantRunFinalizer({
    ...options,
    translateRunFrame(input, settings) {
      const connection = carries.get(settings?.carry) ?? [];
      connection.push(input.kind);
      carries.set(settings?.carry, connection);
      return options.translateRunFrame(input, settings);
    },
  });
  finalizer.watch({ principalId: "owner", conversationId: "conversation", message: message() }, {
    attemptBase: [{ kind: "text", text: "Saved " }],
  });
  await finalizer.idle();
  expect(Array.from(carries.values())).toEqual([["agent", "error"], ["agent", "agent", "end"]]);
  expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
    status: "succeeded", content: "Saved Earlier and replayed",
    events: [{ kind: "text", text: "Saved Earlier and replayed" }],
  }));
});

it("retains a shared daemon pin while a replacement watch is active", async () => {
  const replacement = responseGate();
  const openEvents = vi.fn<RunDaemonClient["openEvents"]>()
    .mockResolvedValueOnce(new Response(end("succeeded")))
    .mockImplementationOnce(() => replacement.response);
  const release = vi.fn<NonNullable<RunDaemonClient["release"]>>();
  const { options, ledger } = harness({ openEvents, runStatus: async () => 200, release });
  let enterSettle!: () => void;
  let finishSettle!: (written: boolean) => void;
  let endPredecessor!: () => void;
  const settling = new Promise<void>((resolve) => { enterSettle = resolve; });
  const settled = new Promise<boolean>((resolve) => { finishSettle = resolve; });
  const predecessorEnded = new Promise<void>((resolve) => { endPredecessor = resolve; });
  ledger.settle.mockImplementationOnce(() => { enterSettle(); return settled; });
  const onAttemptEnded = vi.fn(async () => {}).mockImplementationOnce(async () => { endPredecessor(); });
  const onBecameIdle = vi.fn();
  const finalizer = createAssistantRunFinalizer({ ...options, onAttemptEnded, onBecameIdle });
  const run = { principalId: "owner", conversationId: "conversation", message: message() };
  finalizer.watch(run);
  await settling;
  finalizer.watch(run);
  finishSettle(true);
  await predecessorEnded;
  expect(openEvents).toHaveBeenCalledTimes(2);
  expect(finalizer.activeCount()).toBe(1);
  expect(release).not.toHaveBeenCalled();
  expect(onBecameIdle).not.toHaveBeenCalled();

  replacement.complete(new Response(end("succeeded")));
  await finalizer.idle();
  expect(release).toHaveBeenCalledExactlyOnceWith({ runId: "run-1", principalId: "owner" }, {});
  expect(onAttemptEnded.mock.calls).toHaveLength(2);
  expect(onBecameIdle).toHaveBeenCalledOnce();
});

it("ends a stalled restart launch once and ignores late success", async () => {
  const { store } = recordedDurableRun();
  let finish!: () => void;
  const late = new Promise<void>(resolve => { finish = resolve; });
  const launch = vi.fn(() => late);
  const openEvents = vi.fn(async () => new Response(text("late") + end("succeeded")));
  const { options, ledger } = harness({ launch, openEvents, runStatus: async () => 404 });
  const pending = new Map<() => void, number>();
  const finalizer = createAssistantRunFinalizer({
    ...options, ledger: { ...ledger, durable: store }, mintRunId: () => "run-2", now: () => 20_000,
    resolutionTimeoutMs: 75,
    scheduler: { schedule({ delayMs, run }) { pending.set(run, delayMs); return () => pending.delete(run); } },
  });
  const recovery = finalizer.recover({ messageId: "reply", trigger: "boot" }, {});
  await new Promise(resolve => setImmediate(resolve));
  expect(launch).toHaveBeenCalledOnce();
  expect([...pending.values()]).toEqual([75]);
  for (const run of pending.keys()) run();
  await expect(recovery).resolves.toBe("finalized");
  expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({
    runId: "run-2", status: "failed", events: expect.arrayContaining([expect.objectContaining({ code: "run_terminal_launch_interrupted" })]),
  }));
  finish();
  await finalizer.idle();
  expect(ledger.settle).toHaveBeenCalledOnce();
  expect(openEvents).not.toHaveBeenCalled();
  expect(pending.size).toBe(0);
});
