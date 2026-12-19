import { expect, it, vi } from "vitest";

import type { CheckpointState } from "../../../core/durable-runs/ledger-contracts.js";
import { probeRun } from "../bounded-follow.js";
import { createCheckpointer } from "../checkpointer.js";
import type { RunDaemonClient, RunFinalizerLedger } from "../ports.js";
import { makeWatch } from "../watch-state.js";

const reference = { principalId: "owner", conversationId: "conversation", runId: "run-1" };
const unexpected = async (): Promise<never> => { throw new Error("Unexpected transport operation"); };

it("limits an unresponsive status probe and aborts the original request", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const runStatus = vi.fn<RunDaemonClient["runStatus"]>(() => new Promise(() => {}));
    const probe = probeRun({
      timers: {
        schedule({ delayMs, run }) {
          const timer = setTimeout(run, delayMs);
          return () => clearTimeout(timer);
        },
      },
      statusTimeoutMs: 5,
      client: { openEvents: unexpected, runStatus },
      run: { runId: reference.runId, principalId: reference.principalId },
    });
    const [request, options] = runStatus.mock.calls[0]!;
    expect(request).toEqual({ runId: "run-1", principalId: "owner" });
    expect(options?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(5);
    await expect(probe).resolves.toBeNull();
    expect(options?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("passes the most recent persisted receipt into the next checkpoint write", async () => {
  const receipt: CheckpointState = {
    version: "1", length: 1, contentLength: 3, tailLength: 3, tail: "One", content: "One",
    events: [{ kind: "text", text: "One" }],
  };
  const checkpoint = vi.fn<RunFinalizerLedger["checkpoint"]>()
    .mockImplementationOnce(async (_progress, optional) => {
      optional?.onPersisted?.(receipt);
      return true;
    })
    .mockResolvedValue(true);
  const timers = { schedule: vi.fn(() => () => {}) };
  const watch = makeWatch({
    ...reference,
    daemon: { openEvents: unexpected, runStatus: unexpected },
    attemptBase: [],
    now: 100,
    resolutionTimeoutMs: 100,
    message: { id: "reply", role: "assistant", runId: reference.runId, runStatus: "running", content: "" },
  });
  const checkpointer = createCheckpointer({
    ledger: { checkpoint }, now: () => 100, checkpointTimers: timers,
    log: { error: vi.fn() }, checkpointIntervalMs: 0,
  });
  watch.events.push({ kind: "text", text: "One" });
  checkpointer.onFrame({ watch });
  watch.events.push({ kind: "text", text: " two" });
  checkpointer.onFrame({ watch });

  await vi.waitFor(() => expect(checkpoint).toHaveBeenCalledTimes(2));
  expect(checkpoint.mock.calls[0]?.[1]).toMatchObject({ previous: undefined, expected: undefined });
  expect(checkpoint.mock.calls[1]?.[0]).toEqual({
    conversationId: "conversation", messageId: "reply", runId: "run-1",
    content: "One two", events: [{ kind: "text", text: "One two" }],
  });
  expect(checkpoint.mock.calls[1]?.[1]).toMatchObject({ expected: receipt.length, previous: receipt });
  expect(timers.schedule).not.toHaveBeenCalled();
});
