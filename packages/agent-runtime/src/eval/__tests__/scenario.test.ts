import { runBrowserEval } from "../browser-driver.js";
import { describe, expect, it, vi } from "vitest";
import { ask, askUntilCard, awaitRun, countTurn, freshChat, marker, runEvalFlow, scenario, TURN_CAP, type EvalChatDriver, type ToolAttempt } from "../scenario.js";

function fixture() {
  let time = 0;
  const approve = vi.fn(async () => { throw new Error("closed"); });
  const consent = vi.fn(async () => {});
  const driver = {
    send: vi.fn(async () => {}),
    open: vi.fn(async () => {}),
    newConversation: vi.fn(async () => {}),
    assistantIds: vi.fn(async (): Promise<string[]> => ["old"]),
    status: vi.fn(async (): Promise<string | null> => "succeeded"),
    runId: vi.fn(async (): Promise<string | null> => "run-1"),
    conversationId: vi.fn(async (): Promise<string | null> => "chat-1"),
    actionCards: vi.fn(async () => [{ label: "approval", approve }]),
    consent: vi.fn(async () => ({ label: "consent", approve: consent })),
  } satisfies EvalChatDriver;
  const toolAttempts = vi.fn(async (): Promise<ToolAttempt[]> => []);
  const recordErrors = vi.fn(async () => {});
  const s = scenario({ id: "1", chat: driver, toolAttempts }, {
    now: () => time,
    wait: async (ms) => { time += ms; },
    recordErrors,
  });
  return { s, driver, consent, approve, toolAttempts, recordErrors, time: () => time };
}

describe("eval scenario", () => {
  it("handles consent, records pending approval once and selects the newest new terminal reply", async () => {
    const { s, driver, approve, consent, toolAttempts, recordErrors, time } = fixture();
    driver.assistantIds.mockResolvedValueOnce(["old"]).mockResolvedValueOnce(["old", "new"]).mockResolvedValue(["old", "new", "newest"]);
    driver.status.mockRejectedValueOnce(new Error("message replaced")).mockResolvedValueOnce("cancelled");
    const result = await ask({ scenario: s, text: "message" }, {
      policy: (label) => label === "approval" ? "leave" : "approve",
    });
    expect(result).toEqual({ status: "cancelled", messageId: "newest", runId: "run-1", cardsSeen: ["approval", "consent"] });
    expect(time()).toBe(1_000);
    expect(driver.send).toHaveBeenCalledWith("message");
    expect(approve).toHaveBeenCalledTimes(0);
    expect(consent).toHaveBeenCalledTimes(1);
    expect(s).toMatchObject({ turns: 1, runIds: new Set(["run-1"]), conversationIds: new Set(["chat-1"]), cardsSeen: ["approval", "consent"] });
    expect(toolAttempts).toHaveBeenCalledExactlyOnceWith(new Set(["run-1"]));
    expect(recordErrors).toHaveBeenCalledExactlyOnceWith(s);
  });

  it("leaves action cards pending while allowing the consent needed by a card wait", async () => {
    const { s, driver, consent, approve, time } = fixture();
    driver.actionCards.mockResolvedValueOnce([]).mockResolvedValue([{ label: "approval", approve }]);
    expect(await askUntilCard({ scenario: s, text: "change it" })).toBe("approval");
    expect(time()).toBe(1_000);
    expect(s.cardsSeen).toEqual(["consent", "approval"]);
    expect(consent).toHaveBeenCalledTimes(1);
    expect(approve).toHaveBeenCalledTimes(0);
  });

  it("continues after an approval click fails and enforces the separate audit cap", async () => {
    const { s, driver, approve, toolAttempts } = fixture();
    driver.assistantIds.mockResolvedValue(["new"]);
    const requests = Array.from({ length: TURN_CAP }, () => ({ phase: "requested", toolId: "tool" }));
    const gap = { phase: "requested", toolId: "native_tool_gap" };
    toolAttempts.mockResolvedValueOnce([...requests, gap, { phase: "finished", toolId: "tool" }]);
    expect((await awaitRun({ scenario: s, before: new Set() })).status).toBe("succeeded");
    expect(approve).toHaveBeenCalledTimes(1);
    toolAttempts.mockResolvedValueOnce([...requests, { phase: "requested", toolId: "tool" }]);
    await expect(awaitRun({ scenario: s, before: new Set() })).rejects.toThrow("run run-1 made 26 tool calls");
  });

  it("times out with the appropriate diagnostic and skips audits without a run ID", async () => {
    const { s, driver, toolAttempts } = fixture();
    driver.actionCards.mockResolvedValue([]);
    driver.consent.mockRejectedValueOnce(new Error("host disconnected"));
    await expect(askUntilCard({ scenario: s, text: "change it" }, { timeoutMs: 1 })).rejects.toThrow("host disconnected");
    await expect(askUntilCard({ scenario: s, text: "change it" }, { timeoutMs: 1_000 })).rejects.toThrow("no confirm card appeared within 1 s");
    await expect(awaitRun({ scenario: s, before: new Set(["old"]) }, { timeoutMs: 2_000 })).rejects.toThrow("last status 'none'");
    driver.runId.mockResolvedValue(null);
    driver.conversationId.mockResolvedValue(null);
    expect(await awaitRun({ scenario: s, before: new Set() }, { policy: () => "leave" })).toEqual({
      status: "succeeded", runId: null, messageId: "old", cardsSeen: [],
    });
    expect(toolAttempts).toHaveBeenCalledTimes(0);
    expect(s.cardsSeen).toEqual(["consent", "consent"]);
  });

  it("counts exactly 25 turns, sets flow timeout, and collects evidence after body failure", async () => {
    const { s, driver } = fixture();
    for (let i = 0; i < TURN_CAP; i += 1) countTurn({ scenario: s });
    await expect(ask({ scenario: s, text: "overflow" })).rejects.toThrow("more than 25 agent turns");
    expect(driver.send).toHaveBeenCalledTimes(0);
    const calls: Array<string | number> = [];
    await expect(runEvalFlow({
      setup: async () => { calls.push("setup"); return s; },
      setTimeoutMs: (ms) => { calls.push(ms); },
      body: async () => { calls.push("body"); throw new Error("saved state mismatch"); },
      evidence: async (value) => { calls.push(value.id); },
    })).rejects.toThrow("saved state mismatch");
    expect(calls).toEqual([900_000, "setup", "body", "1"]);
    await freshChat({ scenario: s }, { path: "/chat" });
    expect(driver.open).toHaveBeenCalledExactlyOnceWith("/chat");
    expect(driver.newConversation).toHaveBeenCalledTimes(1);
    expect(marker({ id: "1" }, { now: () => 36 })).toBe("eval-1-10");
  });
});

it("uses default clock, poll sleep and error hook when the host does not supply them", async () => {
  const { driver, toolAttempts } = fixture();
  driver.assistantIds.mockResolvedValueOnce([]).mockResolvedValue(["reply"]);
  const s = scenario({ id: "defaults", chat: driver, toolAttempts });
  vi.useFakeTimers();
  try {
    const waiting = awaitRun({ scenario: s, before: new Set() });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await waiting).toEqual({
      status: "succeeded", messageId: "reply", runId: "run-1", cardsSeen: ["approval", "consent"],
    });
  } finally {
    vi.useRealTimers();
  }
});

it.each(["success", "version", "driver", "body", "evidence"])("owns a muted browser through %s", async stage => {
  const { driver, toolAttempts } = fixture();
  const page = {};
  const close = vi.fn(async () => {});
  const chromium = { launch: vi.fn(async () => ({
    version: () => stage === "version" ? "old" : "159.0.8154.6", newPage: async () => page, close,
  })) };
  const evidence = vi.fn(async () => {
    expect(close).not.toHaveBeenCalled();
    if (stage === "evidence") throw new Error(stage);
  });
  const run = runBrowserEval({
    chromium, id: "browser", toolAttempts, setTimeoutMs: vi.fn(), evidence,
    host: { driver: async current => {
      expect(current).toBe(page);
      if (stage === "driver") throw new Error(stage);
      return driver;
    } },
    body: async current => {
      expect(current.chat).toBe(driver);
      if (stage === "body") throw new Error(stage);
    },
  });
  if (stage === "success") await run;
  else await expect(run).rejects.toThrow(stage === "version" ? "Chromium" : stage);
  expect(chromium.launch).toHaveBeenCalledWith({ args: ["--mute-audio"] });
  expect(evidence).toHaveBeenCalledTimes(["driver", "version"].includes(stage) ? 0 : 1);
  expect(close).toHaveBeenCalledOnce();
});
