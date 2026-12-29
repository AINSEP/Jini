// @vitest-environment jsdom
import { renderHook } from "../../../../__tests__/fetch-query-support.js";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatUserFacingError } from "@jini-ai/core";
import { isAbortError } from "@jini-ai/core/text";

import { renderWithAdminKit } from "../../../../react/__tests__/render-with-admin-kit.js";
import type { AgentEvent, ChatMessage, ChatTransport, RunHandlers } from "../../../../react/kit.js";
import { AgentFailureCard } from "../AgentFailureCard.js";
import { useAgentFailureCard } from "../AgentFailureCard.hooks.js";
import { AGENT_FAILURE_EVENT, projectAgentFailureMessage, withAgentFailureSurface } from "../agent-failure.js";

const HAPPENED = "2026-03-04T05:06:07.000Z";
const ENDED = "2026-02-01T00:00:00.000Z";
const useTHook = () => (key: string) => key;
afterEach(cleanup);

function connect({ clock = () => new Date(HAPPENED), checkpoint = true, reattachError }: { clock?: () => Date; checkpoint?: boolean; reattachError?: Error } = {}) {
  let handlers: RunHandlers | undefined;
  const transport: ChatTransport = {
    async startRun(_input, next) { handlers = next; return { runId: "run" }; },
    async reattachRun(_id, next) { if (reattachError) throw reattachError; handlers = next; },
    async stopRun() {}, async fetchRunStatus() { return "failed"; },
  };
  const seen: AgentEvent[] = [];
  const checkpoints: ChatMessage[] = [];
  const completed: AgentEvent[][] = [];
  const sink: RunHandlers = { onEvent: event => seen.push(event), onError() {}, onDone: events => completed.push(events),
    onTerminal() {}, ...(checkpoint ? { onCheckpoint: (message: ChatMessage) => checkpoints.push(message) } : {}) };
  return { transport: withAgentFailureSurface({ isAbortError, transport }, { now: clock }), sink, seen, checkpoints, completed,
    emit: () => { if (!handlers) throw new Error("not connected"); return handlers; } };
}

const start = { history: [], signal: new AbortController().signal };
const failed = (extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id: "m", role: "assistant", content: "", runStatus: "failed", events: [{ kind: "raw", line: "Error: refused" }], ...extra });
const failureData = (events: readonly AgentEvent[] | undefined) => {
  const event = events?.findLast(item => item.kind === "ext" && item.name === AGENT_FAILURE_EVENT);
  if (event?.kind !== "ext") throw new Error("no failure event");
  return event.data as { time?: string };
};

function copiedText(data: unknown): string {
  const format = vi.fn(formatUserFacingError);
  renderWithAdminKit(<AgentFailureCard name={AGENT_FAILURE_EVENT} runId="run" events={[data]} runStreaming={false} runSucceeded={false} useTHook={useTHook}
    useAgentFailureCardHook={useAgentFailureCard} formatUserFacingError={format}
    redactionOptions={{ appVersion: "Host 1.2.3", time: "1999-01-01T00:00:00.000Z" }} />);
  return format.mock.results.at(-1)!.value.copyText;
}

describe("assistant failure time", () => {
  it("is read once when the failure happens and reaches the copied details", async () => {
    let calls = 0;
    const h = connect({ clock: () => new Date(Date.parse(HAPPENED) + calls++ * 60_000) });
    await h.transport.startRun(start, h.sink);
    h.emit().onError(new Error("Error: refused"));
    h.emit().onDone([]);
    expect(failureData(h.seen).time).toBe(HAPPENED);
    expect(failureData(h.completed[0]).time).toBe(HAPPENED);
    expect(copiedText(failureData(h.completed[0]))).toContain(`Time: ${HAPPENED}`);
  });

  it("keeps the original time when the event is saved, reloaded and projected again", async () => {
    const h = connect();
    await h.transport.startRun(start, h.sink);
    h.emit().onError(new Error("Error: refused"));
    h.emit().onDone([]);
    const saved = JSON.parse(JSON.stringify(failed({ events: h.completed[0]!, endedAt: Date.parse(ENDED) }))) as ChatMessage;
    const reloaded = projectAgentFailureMessage({ message: projectAgentFailureMessage({ message: saved }) });
    expect(failureData(reloaded.events).time).toBe(HAPPENED);
    expect(copiedText(failureData(reloaded.events))).toContain(`Time: ${HAPPENED}`);
  });

  it.each([undefined, "yesterday", "2026-13-45T99:00:00Z", 1_700_000_000_000, null])(
    "shows no time for an earlier saved failure whose time is %j", time => {
      const old = { kind: "ext", name: AGENT_FAILURE_EVENT, data: { reason: "Error: refused", details: "Error: refused", ...(time === undefined ? {} : { time }) } } as AgentEvent;
      const reloaded = projectAgentFailureMessage({ message: failed({ events: [{ kind: "raw", line: "Error: refused" }, old], endedAt: Date.parse(ENDED) }) });
      expect(failureData(reloaded.events)).not.toHaveProperty("time");
      // Both the re-projected event and the raw saved one render, without any time line.
      for (const data of [failureData(reloaded.events), (old as { data: unknown }).data]) expect(copiedText(data)).not.toContain("Time:");
    });

  it("takes the run's saved end time when the failure is first recorded from a saved row", () => {
    expect(failureData(projectAgentFailureMessage({ message: failed({ endedAt: Date.parse(ENDED) }) }).events).time).toBe(ENDED);
    for (const endedAt of [undefined, Number.NaN, 1e20]) {
      const message = failed(endedAt === undefined ? {} : { endedAt });
      expect(failureData(projectAgentFailureMessage({ message }).events)).not.toHaveProperty("time");
    }
  });

  it("stamps a failed checkpoint of a live run, preferring the run's saved end", async () => {
    const h = connect();
    await h.transport.startRun(start, h.sink);
    h.emit().onCheckpoint?.(failed());
    expect(failureData(h.checkpoints[0]?.events).time).toBe(HAPPENED);
    const ended = connect();
    await ended.transport.startRun(start, ended.sink);
    ended.emit().onCheckpoint?.(failed({ endedAt: Date.parse(ENDED) }));
    expect(failureData(ended.checkpoints[0]?.events).time).toBe(ENDED);
  });

  it("does not stamp a reattach that only replays an already failed run", async () => {
    const h = connect({ checkpoint: false });
    await h.transport.reattachRun("run", h.sink);
    h.emit().onError(new Error("Error: refused"));
    h.emit().onDone([]);
    expect(failureData(h.completed[0])).not.toHaveProperty("time");
  });

  it("uses the terminal event's end time on a replayed run", async () => {
    const h = connect({ checkpoint: false });
    await h.transport.reattachRun("run", h.sink);
    h.emit().onTerminal?.({ status: "failed", events: [], endedAt: Date.parse(ENDED) });
    h.emit().onError(new Error("Error: refused"));
    expect(failureData(h.seen).time).toBe(ENDED);
  });

  it("stamps a failure on a reattached run it saw still running, and a failed reattach itself", async () => {
    const h = connect();
    await h.transport.reattachRun("run", h.sink);
    h.emit().onCheckpoint?.(failed({ runStatus: "running", events: [] }));
    h.emit().onCheckpoint?.(failed());
    expect(failureData(h.checkpoints.at(-1)?.events).time).toBe(HAPPENED);
    const refused = connect({ reattachError: new Error("Error: refused") });
    await expect(refused.transport.reattachRun("run", refused.sink)).rejects.toThrow("Error: refused");
    expect(failureData(refused.seen).time).toBe(HAPPENED);
  });

  it("gives the generic no-cause notice a time too", async () => {
    const h = connect();
    await h.transport.startRun(start, h.sink);
    h.emit().onCheckpoint?.(failed({ events: [] }));
    expect(failureData(h.checkpoints[0]?.events).time).toBe(HAPPENED);
    expect(renderHook(() => useAgentFailureCard({ events: [failureData(h.checkpoints[0]?.events)], runStreaming: false, runSucceeded: false, useTHook })).result.current)
      .toMatchObject({ time: HAPPENED });
  });
});
