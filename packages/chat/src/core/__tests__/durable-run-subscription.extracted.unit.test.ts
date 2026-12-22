import { expect, test, vi } from "vitest";
import { browserDurableSubscriptionPorts as createBrowserPorts } from "../assistant-client/browser-durable-subscription.js";
import { followDurableRun, type DurableSubscriptionPorts } from "../assistant-client/durable-run-subscription.js";
import type { ChatMessage } from "../messages.js";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import { notices } from "../run-events/__tests__/fixture.js";

// Moved from the host's durable subscription suite: injected ports keep recovery and
// conditional-read behavior owned by the chat package rather than its consumers.
function harness() {
  let saved: ChatMessage | null = null;
  let scheduled: (() => void) | undefined;
  const streams: Parameters<DurableSubscriptionPorts["stream"]>[0][] = [];
  const events: AgentEvent[] = [];
  const done: AgentEvent[][] = [];
  const errors: string[] = [];
  const checkpoints: ChatMessage[] = [];
  const reads: unknown[] = [];
  const ports: DurableSubscriptionPorts = {
    read: async (required) => { reads.push(required); return saved; },
    stream: (required) => { streams.push(required); return () => {}; },
    schedule: ({ work }) => { scheduled = work; return () => { scheduled = undefined; }; },
  };
  const abort = new AbortController();
  const stop = followDurableRun({ notices, bindings: new Map(), runId: "old", binding: { messageId: "answer", conversationId: "chat" }, signal: abort.signal, ports,
    handlers: { onEvent: (event) => events.push(event), onCheckpoint: (message) => checkpoints.push(message),
      onDone: (value) => done.push(value), onError: (error) => errors.push(error.message) },
  }, {});
  return { streams, events, done, errors, checkpoints, reads, stop, abort,
    save: (message: ChatMessage | null) => { saved = message; },
    async tick() { scheduled?.(); await Promise.resolve(); await Promise.resolve(); },
  };
}

function fakeSource() {
  const listeners = new Map<string, (event: Event) => void>();
  let closed = 0;
  const source = {
    readyState: 1,
    addEventListener: (kind: string, listener: (event: Event) => void) => { listeners.set(kind, listener); },
    close: () => { closed++; },
  } as unknown as Pick<EventSource, "addEventListener" | "close" | "readyState">;
  return { source, listeners, closed: () => closed };
}

const call: AgentEvent = { kind: "tool_use", id: "call-1", name: "scroll", input: {} };
const resultFrame = JSON.stringify({ payload: { type: "tool_result", toolUseId: "call-1", content: "done", isError: false } });

test("the result of a checkpointed call is delivered before the next read, so detaching cannot lose it", async () => {
  const h = harness();
  h.save({ id: "answer", role: "assistant", content: "", runStatus: "running", events: [call] });
  await h.tick();
  h.streams[0]!.frame("agent", JSON.stringify({ payload: { type: "text_delta", delta: "Scrolled." } }), "1");
  h.streams[0]!.frame("agent", resultFrame, "2");
  h.abort.abort();
  expect(h.events).toEqual([{ kind: "tool_result", toolUseId: "call-1", content: "done", isError: false }]);
});

test("a result whose call no checkpoint has delivered waits for the checkpoint that has both", () => {
  const h = harness();
  h.streams[0]!.frame("agent", resultFrame, "1");
  h.abort.abort();
  expect(h.events).toEqual([]);
});

test("404 or a lost connection never terminalizes the run or asks the user to resend", async () => {
  const h = harness();
  h.streams[0]!.dropped(); await Promise.resolve(); await Promise.resolve();
  expect(h.done).toEqual([]); expect(h.errors).toEqual([]); expect(h.events).toEqual([]);
  // Jini bf73324c6 backs off before recovery instead of reading on the disconnect stack.
  expect(h.reads).toEqual([]);
  await h.tick();
  expect(h.reads).toEqual([{ runId: "old", messageId: "answer" }]);
  h.stop();
});

test("a daemon failed end waits for the durable row, follows a continuation, then finishes with saved partial text", async () => {
  const h = harness();
  const partial = "Repo created (private, `main`). Now the backup plan.";
  h.save({ id: "answer", role: "assistant", content: partial, runId: "next", runStatus: "queued", events: [{ kind: "text", text: partial }] });
  h.streams[0]!.frame("end", JSON.stringify({ kind: "end", payload: { status: "failed", code: 1 } }), "9");
  await Promise.resolve(); await Promise.resolve();
  expect(h.done).toEqual([]); expect(h.errors).toEqual([]);
  expect(h.streams.at(-1)!.runId).toBe("next"); expect(h.streams.at(-1)!.cursor).toBe("");
  const complete: AgentEvent[] = [{ kind: "text", text: partial + "\n\nContinued\n\nBackup complete." }];
  h.save({ id: "answer", role: "assistant", content: complete[0]!.kind === "text" ? complete[0]!.text : "", runId: "next", runStatus: "succeeded", events: complete });
  await h.tick();
  expect(h.done).toEqual([complete]); expect(h.errors).toEqual([]);
});

test("browser unmount aborts its subscription and does not cancel or finish the durable run", async () => {
  const h = harness(); h.abort.abort(); await h.tick();
  expect(h.reads).toEqual([]); expect(h.done).toEqual([]); expect(h.errors).toEqual([]);
});

test("a failed persisted row is completed with its saved events exactly once", async () => {
  const h = harness();
  const events: AgentEvent[] = [{ kind: "text", text: "Saved partial" }, { kind: "status", label: "Stopped. Saved work is above." }];
  h.save({ id: "answer", role: "assistant", content: "Saved partial", runStatus: "failed", runId: "old", events });
  await h.tick(); await h.tick();
  expect(h.done).toEqual([events]); expect(h.errors).toEqual([]);
});

test("browser durable ports recover by message identity, read a checkpoint without recovery, and map 404 and reject other failures", async () => {
  const requests: [string, RequestInit][] = [];
  const replies = [
    new Response(JSON.stringify({ message: { id: "answer", role: "assistant", content: "saved" } }), { status: 200 }),
    new Response("{}", { status: 404 }),
    new Response("{}", { status: 503 }),
    new Response(JSON.stringify({ message: { id: "plain", role: "assistant", content: "" } }), { status: 200 }),
  ];
  const ports = createBrowserPorts({ runPath: ({ runId }) => `/api/runs/${encodeURIComponent(runId)}`, open: url => new EventSource(url), schedule: () => () => {}, request: async (url, init) => { requests.push([String(url), init!]); return replies.shift()!; } });
  expect(await ports.read({ runId: "run/1", messageId: "answer" }, {})).toEqual({ id: "answer", role: "assistant", content: "saved" });
  expect(await ports.read({ runId: "run/1", messageId: "answer" }, { recover: false })).toBe("gone");
  await expect(ports.read({ runId: "run/1", messageId: "a b" }, { recover: false })).rejects.toThrow(/^Durable run read failed with HTTP 503\.$/);
  expect(await ports.read({ runId: "run/1" }, { recover: false })).toEqual({ id: "plain", role: "assistant", content: "" });
  expect(requests).toEqual([
    ["/api/runs/run%2F1/recover", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: '{"messageId":"answer"}' }],
    ["/api/runs/run%2F1/checkpoint?messageId=answer", { method: "GET", credentials: "same-origin" }],
    ["/api/runs/run%2F1/checkpoint?messageId=a%20b", { method: "GET", credentials: "same-origin" }],
    ["/api/runs/run%2F1/checkpoint", { method: "GET", credentials: "same-origin" }],
  ]);
});

test("browser durable ports stream frames after the cursor, and an empty native error closes and reports a drop", () => {
  const opened: string[] = [];
  const sources: ReturnType<typeof fakeSource>[] = [];
  const ports = createBrowserPorts({ runPath: ({ runId }) => `/api/runs/${encodeURIComponent(runId)}`, request: fetch, schedule: () => () => {}, open: (url) => { opened.push(url); const fake = fakeSource(); sources.push(fake); return fake.source; } });
  const frames: [string, string, string][] = [];
  let drops = 0;
  const stop = ports.stream({ runId: "run 1", cursor: "c/9", frame: (kind, data, id) => frames.push([kind, data, id]), dropped: () => { drops++; } }, {});
  const [first] = sources;
  expect([...first!.listeners.keys()]).toEqual(["agent", "stdout", "stderr", "end", "error"]);
  first!.listeners.get("agent")!(new MessageEvent("agent", { data: '{"kind":"text"}', lastEventId: "10" }));
  first!.listeners.get("error")!(new MessageEvent("error", { data: '{"message":"boom"}', lastEventId: "11" }));
  expect(frames).toEqual([["agent", '{"kind":"text"}', "10"], ["error", '{"message":"boom"}', "11"]]);
  expect(drops).toBe(0);
  first!.listeners.get("error")!(new Event("error"));
  expect(drops).toBe(1); expect(first!.closed()).toBe(1); expect(frames).toHaveLength(2);
  stop(); expect(first!.closed()).toBe(2);
  ports.stream({ runId: "run 1", cursor: "", frame: () => {}, dropped: () => {} }, {});
  expect(opened).toEqual(["/api/runs/run%201/events?afterCursor=c%2F9", "/api/runs/run%201/events"]);
});

test('routine polls send the prior ETag and skip JSON parsing on unchanged replies', async () => {
  const reads: RequestInit[] = [];
  const unchanged = new Response(null, { status: 304 });
  const parse = vi.spyOn(unchanged, 'json');
  const message = { id: 'answer', role: 'assistant', content: 'saved' };
  const replies = [Response.json({ message }, { headers: { ETag: '"boot:12:1"' } }), unchanged];
  const ports = createBrowserPorts({ runPath: ({ runId }) => `/api/runs/${encodeURIComponent(runId)}`, open: url => new EventSource(url), schedule: () => () => {}, request: async (_url, init) => { reads.push(init!); return replies.shift()!; } });
  expect(await ports.read({ runId: 'run', messageId: 'answer' }, { recover: false })).toEqual(message);
  expect(await ports.read({ runId: 'run', messageId: 'answer' }, { recover: false })).toBeNull();
  expect(reads[1]?.headers).toEqual({ 'If-None-Match': '"boot:12:1"' });
  expect(parse).not.toHaveBeenCalled();
});
