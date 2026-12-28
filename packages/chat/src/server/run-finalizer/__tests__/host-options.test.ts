import { describe, expect, it, vi } from "vitest";

import type { DurableRun, DurableRunStore } from "../../../core/durable-runs/ports.js";
import { unusedStoreMethods } from "../../durable-runs/__tests__/store-fake.js";
import type { ChatMessage } from "../../../core/index.js";
import { translateRunFrame, type RunNotices } from "../../../core/run-events/entry.js";
import {
  createAssistantRunFinalizer,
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

function frame(kind: string, payload: Record<string, unknown>, { id, ts, runId = "run-1" }: { id?: string; ts?: number; runId?: string } = {}): string {
  return `${id ? `id: ${id}\n` : ""}event: ${kind}\ndata: ${JSON.stringify({ runId, kind, ts, payload })}\n\n`;
}

const text = (value: string, at?: { id?: string; ts?: number }) => frame("agent", { type: "text_delta", delta: value }, at);
const end = (at?: { id?: string; ts?: number; runId?: string }) => frame("end", { status: "succeeded", code: 0 }, at);
const watched = { principalId: "owner", conversationId: "conversation" };

function harness(daemon: RunDaemonClient, overrides: Partial<AssistantRunFinalizerOptions> = {}) {
  const ledger = {
    checkpoint: vi.fn<RunFinalizerLedger["checkpoint"]>(async () => true),
    reconcileInterrupted: vi.fn<RunFinalizerLedger["reconcileInterrupted"]>(async () => 0),
    settle: vi.fn<RunFinalizerLedger["settle"]>(async () => true),
  };
  const log = { error: vi.fn(), warn: vi.fn() };
  const options: AssistantRunFinalizerOptions = {
    ledger, daemon, log,
    isDaemonRunId: () => true,
    translateRunFrame: (input, optional) => translateRunFrame({ ...input, notices }, optional),
    savedWorkNotice: "Saved output is available",
    now: () => 321,
    reconnectDelayMs: 0,
    ...overrides,
  };
  return { ledger, log, options };
}

async function run(options: AssistantRunFinalizerOptions) {
  const finalizer = createAssistantRunFinalizer(options);
  finalizer.watch({ ...watched, message: message() });
  await finalizer.idle();
}

function eventStreams(...responses: Response[]) {
  const openEvents = vi.fn<RunDaemonClient["openEvents"]>();
  for (const response of responses) openEvents.mockResolvedValueOnce(response);
  return openEvents;
}

describe("resumeFromCursor", () => {
  it("asks for the frames after the last applied one and keeps what it collected", async () => {
    const openEvents = eventStreams(new Response(text("One ", { id: "1" })), new Response(text("two", { id: "2" }) + end({ id: "3" })));
    const { options, ledger } = harness({ openEvents, runStatus: async () => 200 }, { resumeFromCursor: true });
    await run(options);
    expect(openEvents.mock.calls.map((call) => call[1]?.afterCursor)).toEqual([undefined, "1"]);
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({ content: "One two" }));
  });

  it.each([400, 409])("forgets a position refused with %i and replays the whole run", async (status) => {
    const openEvents = eventStreams(
      new Response(text("One ", { id: "1" })), new Response(null, { status }),
      new Response(text("One ", { id: "1" }) + text("two", { id: "2" }) + end({ id: "3" })),
    );
    const { options, ledger } = harness({ openEvents, runStatus: async () => 200 }, { resumeFromCursor: true });
    await run(options);
    expect(openEvents.mock.calls.map((call) => call[1]?.afterCursor)).toEqual([undefined, "1", undefined]);
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({ content: "One two" }));
  });

  it("replays from the start by default", async () => {
    const openEvents = eventStreams(new Response(text("One", { id: "1" })), new Response(text("One", { id: "1" }) + end({ id: "2" })));
    const { options, ledger } = harness({ openEvents, runStatus: async () => 200 });
    await run(options);
    expect(openEvents.mock.calls.map((call) => call[1]?.afterCursor)).toEqual([undefined, undefined]);
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({ content: "One" }));
  });
});

describe("writeAttempts", () => {
  const daemon: RunDaemonClient = { openEvents: async () => new Response(end()), runStatus: async () => 200 };

  it("retries a rejected terminal write", async () => {
    const { options, ledger, log } = harness(daemon, { writeAttempts: 3 });
    const error = new Error("busy");
    ledger.settle.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    await run(options);
    expect(ledger.settle).toHaveBeenCalledTimes(3);
    expect(log.warn.mock.calls).toEqual([1, 2].map(() => [{ operation: "write-retry", runId: "run-1", error }]));
    expect(log.error).not.toHaveBeenCalled();
  });

  it("writes once by default and reports the failure", async () => {
    const { options, ledger, log } = harness(daemon);
    const error = new Error("busy");
    ledger.settle.mockRejectedValueOnce(error);
    await run(options);
    expect(ledger.settle).toHaveBeenCalledOnce();
    expect(log.error).toHaveBeenCalledWith({ operation: "watch", runId: "run-1", error });
  });

  it("retries the checkpoint written before a hand-off", async () => {
    const { options, ledger } = harness(
      { openEvents: async () => new Response(null, { status: 404 }), runStatus: async () => 404 }, { writeAttempts: 3 },
    );
    ledger.checkpoint.mockRejectedValueOnce(new Error("busy"));
    await run(options);
    expect(ledger.checkpoint).toHaveBeenCalledTimes(2);
    expect(ledger.settle).toHaveBeenCalledWith(expect.objectContaining({ status: "canceled" }));
  });
});

it("hands a failed checkpoint to the host's reporter", async () => {
  const record = vi.fn();
  const { options, ledger } = harness(
    { openEvents: async () => new Response(text("Answer") + end()), runStatus: async () => 200 },
    { reporter: { record }, checkpointIntervalMs: 0 },
  );
  ledger.checkpoint.mockRejectedValue(new Error("disk full"));
  await run(options);
  expect(record).toHaveBeenCalled();
});

it.each([[undefined, true], [false, false]])("adds the timing summary when runTiming is %s: %s", async (runTiming, expected) => {
  const { options, ledger } = harness(
    { openEvents: async () => new Response(frame("start", {}, { ts: 100 }) + text("Answer", { ts: 110 }) + end({ ts: 120 })), runStatus: async () => 200 },
    runTiming === undefined ? {} : { runTiming },
  );
  await run(options);
  const events = ledger.settle.mock.calls[0]?.[0].events ?? [];
  expect(events.some((event) => event.kind === "ext")).toBe(expected);
});

it.each([[true, "current"], [false, "previous"]] as const)(
  "with keepLaunchedForLiveSuccessor %s, probes a relaunched run watched twice on the %s daemon", async (keep, holder) => {
    let current: DurableRun = {
      messageId: "reply", conversationId: "conversation", runId: "run-1", workspaceId: "workspace",
      principalId: "owner", engine: "daemon", message: message(), transcript: [],
      request: { contextRef: JSON.stringify({ prompt: "Continue" }) },
      recoveryCount: 0, recoveryDeadline: null, attemptStartedAt: 0, lastProgressAt: 0,
      cancelReason: null, sessionId: null, sessionConfirmed: false, child: null, attemptBase: [],
    };
    const store = { ...unusedStoreMethods, load: async () => current, recoveryClock: async () => {}, advance: async ({ nextRunId }) => {
      current = { ...current, runId: nextRunId, recoveryCount: 1, message: { ...current.message, runId: nextRunId } };
      return true;
    } } satisfies DurableRunStore;
    let releaseSecond!: (response: Response) => void;
    let secondOpened = false;
    let finishSettle!: (written: boolean) => void;
    let settling!: () => void;
    const settleStarted = new Promise<void>((resolve) => { settling = resolve; });
    let ended!: () => void;
    const firstEnded = new Promise<void>((resolve) => { ended = resolve; });
    const previous = { openEvents: async () => new Response(frame("end", { status: "failed", code: 1 })), runStatus: vi.fn(async () => 200) };
    const openEvents = vi.fn<RunDaemonClient["openEvents"]>()
      .mockResolvedValueOnce(new Response(end({ runId: "run-2" })))
      .mockImplementationOnce(() => { secondOpened = true; return new Promise<Response>((resolve) => { releaseSecond = resolve; }); });
    const daemon = { openEvents, launch: async () => {}, runStatus: vi.fn(async () => 200) };
    const { options, ledger } = harness(daemon, {
      recoveryDaemon: previous, mintRunId: () => "run-2", keepLaunchedForLiveSuccessor: keep,
      onAttemptEnded: async ({ runId }) => { if (runId === "run-2") ended(); },
    });
    ledger.settle.mockImplementationOnce(() => { settling(); return new Promise<boolean>((resolve) => { finishSettle = resolve; }); });
    const finalizer = createAssistantRunFinalizer({ ...options, ledger: { ...ledger, durable: store } });
    await finalizer.recover({ messageId: "reply", trigger: "boot" }, {});
    await settleStarted;
    finalizer.watch({ ...watched, message: message("run-2") });
    finishSettle(true);
    await firstEnded;
    expect(secondOpened).toBe(true);
    daemon.runStatus.mockClear();
    previous.runStatus.mockClear();
    await finalizer.recover({ messageId: "reply", expectedRunId: "run-2", trigger: "timeout" }, {});
    expect((holder === "current" ? daemon : previous).runStatus).toHaveBeenCalled();
    expect((holder === "current" ? previous : daemon).runStatus).not.toHaveBeenCalled();
    releaseSecond(new Response(end({ runId: "run-2" })));
    await finalizer.idle();
  },
);
