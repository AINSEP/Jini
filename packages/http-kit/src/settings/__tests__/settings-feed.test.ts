import { expect, test, vi } from "vitest";
import { registerSettingsRoutes, type SettingsHttpOptions } from "../index.js";
import { failPolls, fixture, OPENED, settle } from "./settings-fixture.js";

// Generalized from settings-events-id-disclosure: neighbour writes after this workspace,
// making the global head different from the workspace revision. No HTTP listener is needed.
test("emits namespace names and workspace revision id, never the global head", async () => {
  const f = fixture(); registerSettingsRoutes(f.deps);
  const { capture } = await f.invoke("GET", "/prefs/events");
  vi.mocked(f.deps.changeFeed.head).mockResolvedValue(99);
  vi.mocked(f.deps.changeFeed.collect).mockResolvedValue({ cursor: 7, namespaces: ["preferences"], examinedCount: 1 });
  f.scheduled.get(1_000)!(); await settle();
  expect(capture.frames).toBe(OPENED + 'id: 7\nevent: settings-changed\ndata: {"namespaces":["preferences"]}\n\n');
  expect(capture.frames).not.toContain("99");
  f.scheduled.get(1_000)!(); await settle();
  expect(f.deps.changeFeed.collect).toHaveBeenLastCalledWith({ sinceSeq: 99, limit: 200, viewer: { workspaceId: "workspace-a", principalId: "me" } });
});
test.each(["300", "-1", "not-a-number", "Infinity"])("bounds Last-Event-ID %s to the ledger", async (resume) => {
  const f = fixture(); vi.mocked(f.deps.changeFeed.head).mockResolvedValue(9); registerSettingsRoutes(f.deps);
  await f.invoke("GET", "/prefs/events", { headers: { "last-event-id": resume } });
  f.scheduled.get(1_000)!(); await settle();
  expect(f.deps.changeFeed.collect).toHaveBeenCalledWith({ sinceSeq: 9, limit: 200, viewer: { workspaceId: "workspace-a", principalId: "me" } });
});
test("reconnect resumes an earlier cursor and a full page never skips the remaining backlog", async () => {
  const f = fixture(); vi.mocked(f.deps.changeFeed.head).mockResolvedValue(50); registerSettingsRoutes(f.deps, { revisionPageSize: 2 });
  await f.invoke("GET", "/prefs/events", { headers: { "last-event-id": "3" } });
  vi.mocked(f.deps.changeFeed.collect).mockResolvedValue({ cursor: 5, namespaces: [], examinedCount: 2 });
  f.scheduled.get(1_000)!(); await settle(); f.scheduled.get(1_000)!(); await settle();
  expect(vi.mocked(f.deps.changeFeed.collect).mock.calls.map(([r]) => r.sinceSeq)).toEqual([3, 5]);
});
test("snapshots head before querying the page and advances invisible short pages without a frame", async () => {
  const f = fixture(); const order: string[] = []; registerSettingsRoutes(f.deps);
  const { capture } = await f.invoke("GET", "/prefs/events");
  vi.mocked(f.deps.changeFeed.head).mockImplementation(async () => { order.push("head"); return 20; });
  vi.mocked(f.deps.changeFeed.collect).mockImplementation(async () => { order.push("page"); return { cursor: 7, namespaces: [], examinedCount: 1 }; });
  f.scheduled.get(1_000)!(); await settle(); f.scheduled.get(1_000)!(); await settle();
  expect(order).toEqual(["head", "page", "head", "page"]);
  expect(vi.mocked(f.deps.changeFeed.collect).mock.calls.map(([r]) => r.sinceSeq)).toEqual([0, 20]);
  expect(capture.frames).toBe(OPENED);
});
test("a run of rejected reads closes the subscription and reconnect can resume the last visible cursor", async () => {
  const f = fixture(); const onError = vi.fn(); registerSettingsRoutes(f.deps, { onError });
  vi.mocked(f.deps.changeFeed.head).mockResolvedValue(9);
  const { res, capture } = await f.invoke("GET", "/prefs/events", { headers: { "last-event-id": "3" } });
  await failPolls({ collect: vi.mocked(f.deps.changeFeed.collect), error: new Error("storage unavailable"), poll: f.scheduled.get(1_000)! });
  expect(onError).toHaveBeenCalledTimes(5);
  expect(onError).toHaveBeenLastCalledWith({
    operation: "poll", error: new Error("storage unavailable"), requestId: expect.stringMatching(/^ERR-/),
  });
  expect(capture.frames).toContain(onError.mock.lastCall?.[0].requestId);
  expect(res.writableEnded).toBe(true);
  expect(f.scheduled.size).toBe(0);
  await f.invoke("GET", "/prefs/events", { headers: { "last-event-id": "3" } });
  f.scheduled.get(1_000)!(); await settle();
  expect(vi.mocked(f.deps.changeFeed.collect).mock.calls.map(([r]) => r.sinceSeq)).toEqual([3, 3, 3, 3, 3, 3]);
});
test("overlapping polls are skipped and closing during an awaited page emits nothing", async () => {
  const f = fixture(); registerSettingsRoutes(f.deps);
  const { res, capture } = await f.invoke("GET", "/prefs/events");
  let finish!: (batch: { cursor: number; namespaces: string[]; examinedCount: number }) => void;
  vi.mocked(f.deps.changeFeed.collect).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const tick = f.scheduled.get(1_000)!; tick(); await settle(); tick(); await settle();
  expect(f.deps.changeFeed.collect).toHaveBeenCalledTimes(1);
  res.emit("close"); finish({ cursor: 7, namespaces: ["preferences"], examinedCount: 1 }); await settle();
  expect(capture.frames).toBe(OPENED); expect(f.cancelled.sort((a, b) => a - b)).toEqual([1_000, 25_000, 30_000]);
});
test.each([false, true])("closes and cancels all timers on a re-authorization refusal or outage (outage=%s)", async outage => {
  const f = fixture(); const onError = vi.fn(); registerSettingsRoutes(f.deps, { onError });
  const { res, capture } = await f.invoke("GET", "/prefs/events");
  const recheck = f.scheduled.get(30_000)!;
  if (outage) vi.mocked(f.deps.authorize).mockRejectedValueOnce(new Error("authorization service offline"));
  else vi.mocked(f.deps.authorize).mockResolvedValue({ allowed: false, reason: "revoked" });
  recheck(); await settle();
  expect(onError.mock.calls).toEqual(outage ? [[{ operation: "re-authorization", error: new Error("authorization service offline"), requestId: expect.stringMatching(/^ERR-/) }]] : []);
  expect(capture.frames.includes("event: settings-error")).toBe(outage);
  expect(res.writableEnded).toBe(true); expect(f.scheduled.size).toBe(0);
  res.emit("close"); expect(f.cancelled.length).toBe(3);
});
test("HTTP/2 omits Connection, keepalive stays a comment and disposal closes active feeds", async () => {
  const f = fixture(); const mounted = registerSettingsRoutes(f.deps);
  const { res, capture } = await f.invoke("GET", "/prefs/events", { httpVersionMajor: 2 });
  expect(capture.headers).toEqual({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  f.scheduled.get(25_000)!(); expect(capture.frames).toBe(OPENED + ": keepalive\n\n");
  mounted.dispose(); mounted.dispose(); expect(f.cancelled.length).toBe(3); expect(res.writableEnded).toBe(true);
});
test("an initial ledger read failure maps to 500 before headers and leaves no listeners or schedules", async () => {
  const f = fixture(); vi.mocked(f.deps.changeFeed.head).mockRejectedValue(new Error("private storage URI")); registerSettingsRoutes(f.deps);
  const { req, res, capture } = await f.invoke("GET", "/prefs/events");
  expect(capture.statusCode).toBe(500); expect(capture.jsonBody).toEqual({ error: "The server could not finish this settings request. Try again.", code: "INTERNAL_ERROR", requestId: expect.stringMatching(/^ERR-/) });
  expect(req.listenerCount("close")).toBe(0); expect(res.listenerCount("close")).toBe(0); expect(f.scheduled.size).toBe(0);
});
test("disposal during the initial head read prevents opening or scheduling a stream", async () => {
  const f = fixture(); registerSettingsRoutes(f.deps);
  let release!: (head: number) => void;
  vi.mocked(f.deps.changeFeed.head).mockImplementation(() => new Promise((resolve) => { release = resolve; }));
  // Dispose during open; the completion observes the disposal before writing headers.
  const mounted = registerSettingsRoutes({ ...f.deps, routes: { ...f.deps.routes, events: "/other/events" } });
  const pending = f.invoke("GET", "/other/events"); await settle(); mounted.dispose(); release(4);
  const { capture } = await pending;
  expect(capture.frames).toBe(""); expect(f.scheduled.size).toBe(0);
});

// REGRESSION: fails if reportError calls optional.onError without its recovery boundary.
test("a throwing error reporter cannot interrupt keepalive failure cleanup", async () => {
  const f = fixture();
  const onError = vi.fn<NonNullable<SettingsHttpOptions["onError"]>>(() => { throw new Error("reporting failed"); });
  registerSettingsRoutes(f.deps, { onError });
  const { req, res } = await f.invoke("GET", "/prefs/events");
  vi.spyOn(res, "write").mockImplementation(() => { throw new Error("socket write failed"); });
  expect(() => f.scheduled.get(25_000)!()).not.toThrow();
  expect(onError).toHaveBeenCalledWith({ operation: "keepalive", error: expect.objectContaining({ message: "socket write failed" }), requestId: expect.stringMatching(/^ERR-/) });
  expect(f.cancelled.sort((a, b) => a - b)).toEqual([1_000, 25_000, 30_000]);
  expect(f.scheduled.size).toBe(0);
  expect(req.listenerCount("close")).toBe(0);
  expect(res.listenerCount("close")).toBe(0);
  expect(res.end).toHaveBeenCalledOnce();
});

// REGRESSION: fails if reportError calls optional.onError without its recovery boundary.
test.each(["poll", "re-authorization"])("%s closes even when the host reporter throws", async operation => {
  const f = fixture();
  const onError = vi.fn<NonNullable<SettingsHttpOptions["onError"]>>(() => { throw new Error("reporting failed"); });
  registerSettingsRoutes(f.deps, { onError });
  const { res, capture } = await f.invoke("GET", "/prefs/events");
  if (operation === "poll") await failPolls({ collect: vi.mocked(f.deps.changeFeed.collect), error: new Error("read failed"), poll: f.scheduled.get(1_000)! });
  else {
    vi.mocked(f.deps.authorize).mockRejectedValueOnce(new Error("authorization unavailable"));
    f.scheduled.get(30_000)!(); await settle();
  }
  expect(onError.mock.calls.map(([input]) => input.operation)).toEqual(Array.from({ length: operation === "poll" ? 5 : 1 }, () => operation));
  expect(capture.frames).toContain("event: settings-error");
  expect(f.scheduled.size).toBe(0);
  expect(res.end).toHaveBeenCalledOnce();
});

// REGRESSION: fails if close directly calls cancellations without per-resource recovery.
test("a failing cancellation cannot prevent the remaining schedules and response from closing", async () => {
  const f = fixture();
  const every = f.deps.scheduler.every;
  f.deps.scheduler.every = (input) => {
    const cancel = every(input);
    return () => { cancel(); if (input.intervalMs === 1_000) throw new Error("cancel failed"); };
  };
  const onError = vi.fn<NonNullable<SettingsHttpOptions["onError"]>>(() => { throw new Error("reporting failed"); });
  const mounted = registerSettingsRoutes(f.deps, { onError });
  const { res } = await f.invoke("GET", "/prefs/events");
  expect(() => mounted.dispose()).not.toThrow();
  expect(f.cancelled.sort((a, b) => a - b)).toEqual([1_000, 25_000, 30_000]);
  expect(res.end).toHaveBeenCalledOnce();
});

// REGRESSION: one failed ledger read used to end every open tab's stream.
test("a brief poll failure keeps the stream open and the next tick examines the same window", async () => {
  const f = fixture(); const onError = vi.fn(); vi.mocked(f.deps.changeFeed.head).mockResolvedValue(9); registerSettingsRoutes(f.deps, { onError });
  const { res, capture } = await f.invoke("GET", "/prefs/events", { headers: { "last-event-id": "3" } });
  const poll = f.scheduled.get(1_000)!;
  for (const round of [1, 2]) {
    await failPolls({ collect: vi.mocked(f.deps.changeFeed.collect), error: new Error("busy"), poll, times: 4 });
    expect(onError).toHaveBeenCalledTimes(4 * round);
    expect(res.writableEnded).toBe(false);
    vi.mocked(f.deps.changeFeed.collect).mockResolvedValueOnce({ cursor: 7, namespaces: ["preferences"], examinedCount: 1 });
    poll(); await settle();
  }
  expect(vi.mocked(f.deps.changeFeed.collect).mock.calls.slice(0, 5).map(([r]) => r.sinceSeq)).toEqual([3, 3, 3, 3, 3]);
  expect(capture.frames).not.toContain("settings-error");
  expect(capture.frames).toContain('id: 7\nevent: settings-changed\ndata: {"namespaces":["preferences"]}');
});

test("a failed socket write still ends the stream at once", async () => {
  const f = fixture(); const onError = vi.fn(); registerSettingsRoutes(f.deps, { onError });
  const { res } = await f.invoke("GET", "/prefs/events");
  vi.mocked(f.deps.changeFeed.collect).mockResolvedValue({ cursor: 7, namespaces: ["preferences"], examinedCount: 1 });
  vi.spyOn(res, "write").mockImplementation(() => { throw new Error("socket gone"); });
  f.scheduled.get(1_000)!(); await settle();
  expect(onError.mock.calls.map(([input]) => input.operation)).toEqual(["poll"]);
  expect(res.writableEnded).toBe(true); expect(f.scheduled.size).toBe(0);
});

// REGRESSION: an empty header parsed as position 0 and replayed the whole ledger.
test.each([
  ["an empty header starts at the head", { headers: { "last-event-id": "" } }, 9, false],
  ["afterRevision resumes a new EventSource", { query: { afterRevision: "4" } }, 4, true],
  ["an empty afterRevision starts at the head", { query: { afterRevision: "" } }, 9, false],
  ["a repeated afterRevision is no position", { query: { afterRevision: ["4", "5"] } }, 9, false],
  ["the header wins over afterRevision", { headers: { "last-event-id": "6" }, query: { afterRevision: "4" } }, 6, true],
  ["a position past the ledger is not replayed", { headers: { "last-event-id": "300" } }, 9, false],
])("%s", async (_label, fields, cursor, replayed) => {
  const f = fixture(); vi.mocked(f.deps.changeFeed.head).mockResolvedValue(9); registerSettingsRoutes(f.deps);
  // This viewer can read positions 2 and 7; 9 belongs to another workspace.
  vi.mocked(f.deps.changeFeed.collect).mockImplementation(async ({ sinceSeq }) => {
    const seq = [2, 7].find((candidate) => candidate > sinceSeq);
    return { cursor: seq ?? 0, namespaces: [], examinedCount: seq === undefined ? 0 : 1 };
  });
  const { capture } = await f.invoke("GET", "/prefs/events", fields);
  expect(capture.frames).toBe(`: connected\n\n${replayed ? "" : "id: 7\n"}event: settings-resume\ndata: {"replayed":${replayed}}\n\n`);
  vi.mocked(f.deps.changeFeed.collect).mockClear();
  f.scheduled.get(1_000)!(); await settle();
  expect(vi.mocked(f.deps.changeFeed.collect).mock.calls.map(([r]) => r.sinceSeq)).toEqual([cursor]);
});

test("a failed position read is recorded, sends no resume frame and keeps the stream", async () => {
  const f = fixture(); const onError = vi.fn(); vi.mocked(f.deps.changeFeed.head).mockResolvedValue(9); registerSettingsRoutes(f.deps, { onError });
  vi.mocked(f.deps.changeFeed.collect).mockRejectedValueOnce(new Error("busy"));
  const { res, capture } = await f.invoke("GET", "/prefs/events");
  expect(capture.frames).toBe(": connected\n\n");
  expect(onError.mock.calls.map(([input]) => input.operation)).toEqual(["resume"]);
  expect(res.writableEnded).toBe(false);
});
