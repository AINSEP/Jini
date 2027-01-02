/**
 * Direct tests for `openSettingsChangeStream`. `settings-feed.test.ts` drives it through the HTTP
 * route with default options; this file reaches the remaining decisions: option validation before
 * any effect, the default console reporter, HTTP/2 headers, close races at every await, keepalive
 * write failure, schedules created after close, and opening failures before/after headers.
 */
import { EventEmitter } from "node:events";
import type { Request } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openSettingsChangeStream } from "../stream.js";
import type { SettingsHttpOptions } from "../contracts.js";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import type { SettingsChangeFeed } from "@jini-ai/core/settings";
import { createCapturingResponse, failPolls, OPENED, settle } from "./settings-fixture.js";

const POLL = 10, KEEPALIVE = 20, REAUTH = 30;
const timings: SettingsHttpOptions = { pollIntervalMs: POLL, keepaliveIntervalMs: KEEPALIVE, reauthorizeIntervalMs: REAUTH };

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function harness({ headers = {}, httpVersionMajor = 1 }: { headers?: Record<string, string>; httpVersionMajor?: number } = {}) {
  const request = Object.assign(new EventEmitter(), { headers, httpVersionMajor }) as unknown as Request;
  const { res: response, capture } = createCapturingResponse();
  const scheduled = new Map<number, () => void>();
  const cancelled: number[] = [];
  const scheduler = { every: ({ intervalMs, callback }: { intervalMs: number; callback: () => void }) => {
    scheduled.set(intervalMs, callback);
    return () => { cancelled.push(intervalMs); scheduled.delete(intervalMs); };
  } };
  const feed = {
    head: vi.fn<SettingsChangeFeed["head"]>(async () => 0),
    collect: vi.fn<SettingsChangeFeed["collect"]>(async () => ({ cursor: 0, namespaces: [], examinedCount: 0 })),
  };
  const authorize = vi.fn(async () => ({ allowed: true, reason: "ok" }));
  const closes: Array<() => void> = [];
  let disposed = false;
  const errors: Array<{ operation: string; error: unknown }> = [];
  const open = (optional: SettingsHttpOptions = { ...timings, onError: (e) => { errors.push(e); } }) => openSettingsChangeStream({
    request, response, workspaceId: "w1", principalId: "p1", changeFeed: feed, authorize, permission: "prefs.read", scheduler,
    onClose: ({ close }) => { closes.push(close); }, isDisposed: () => disposed,
  }, optional);
  return { request, response, capture, scheduled, cancelled, feed, authorize, closes, errors, open, dispose: () => { disposed = true; } };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("option validation", () => {
  it.each([
    [{ revisionPageSize: 0 }], [{ revisionPageSize: 1.5 }], [{ revisionPageSize: -3 }],
    [{ pollIntervalMs: 0 }], [{ keepaliveIntervalMs: Number.NaN }], [{ reauthorizeIntervalMs: Number.POSITIVE_INFINITY }], [{ pollIntervalMs: -1 }],
  ])("throws RangeError for %j before reading the feed or attaching listeners", async (bad) => {
    const h = harness();
    await expect(h.open(bad)).rejects.toThrow(new RangeError("settings feed page size and intervals must be positive"));
    expect(h.feed.head).not.toHaveBeenCalled();
    expect((h.request as unknown as EventEmitter).listenerCount("close")).toBe(0);
    expect(h.scheduled.size).toBe(0);
  });
});

describe("opening", () => {
  it("uses the default intervals and page size when none are given", async () => {
    const h = harness();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await h.open({});
    expect([...h.scheduled.keys()]).toEqual([1_000, 25_000, 30_000]);
    h.scheduled.get(1_000)!(); await settle();
    expect(h.feed.collect).toHaveBeenCalledWith({ sinceSeq: 0, limit: 200, viewer: { workspaceId: "w1", principalId: "p1" } });
  });

  it("writes SSE headers with keep-alive on HTTP/1 and without Connection on HTTP/2", async () => {
    const one = harness();
    await one.open();
    expect(one.capture.statusCode).toBe(200);
    expect(one.capture.headers).toEqual({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    expect(one.capture.frames).toBe(OPENED);
    const two = harness({ httpVersionMajor: 2 });
    await two.open();
    expect(two.capture.headers).toEqual({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  });

  it.each([
    ["the request closed during the head read", (h: ReturnType<typeof harness>) => (h.request as unknown as EventEmitter).emit("close")],
    ["the route was disposed", (h: ReturnType<typeof harness>) => h.dispose()],
    ["the response was destroyed", (h: ReturnType<typeof harness>) => { (h.response as unknown as { destroyed: boolean }).destroyed = true; }],
    ["the response already ended", (h: ReturnType<typeof harness>) => { (h.response as unknown as { writableEnded: boolean }).writableEnded = true; }],
  ])("returns a closed stream without headers or schedules when %s", async (_label, interrupt) => {
    const h = harness();
    const head = deferred<number>();
    h.feed.head.mockReturnValueOnce(head.promise);
    const opening = h.open();
    interrupt(h);
    head.resolve(4);
    const close = await opening;
    expect(h.capture.headers).toEqual({});
    expect(h.capture.frames).toBe("");
    expect(h.scheduled.size).toBe(0);
    expect(h.closes).toEqual([close]);
  });

  it("propagates an initial head failure, detaching listeners without ending an unopened response", async () => {
    const h = harness();
    h.feed.head.mockRejectedValueOnce(new Error("ledger offline"));
    await expect(h.open()).rejects.toThrow("ledger offline");
    expect((h.request as unknown as EventEmitter).listenerCount("close")).toBe(0);
    expect((h.response as unknown as EventEmitter).listenerCount("close")).toBe(0);
    expect(h.response.end).not.toHaveBeenCalled();
    expect(h.closes).toEqual([]);
  });

  it("closes (ending the response and cancelling schedules) when opening fails after headers were sent", async () => {
    const h = harness();
    const writes: string[] = [];
    let n = 0;
    (h.response as unknown as { write: (frame: string) => boolean }).write = (frame: string) => { if (++n === 1) throw new Error("socket gone"); writes.push(frame); return true; };
    await h.open();
    expect(h.errors).toEqual([{ operation: "open", error: new Error("socket gone"), requestId: expect.stringMatching(/^ERR-/) }]);
    expect(writes.join("")).toContain("event: settings-error");
    expect(h.response.end).toHaveBeenCalledTimes(1);
    expect(h.cancelled.sort()).toEqual([POLL, KEEPALIVE, REAUTH]);
    expect(h.closes).toHaveLength(1);
  });
});

describe("polling", () => {
  it("emits the batch cursor as the event id and skips the tick while one is in flight", async () => {
    const h = harness();
    await h.open();
    const page = deferred<{ cursor: number; namespaces: string[]; examinedCount: number }>();
    h.feed.head.mockResolvedValue(40);
    h.feed.collect.mockReturnValueOnce(page.promise);
    h.scheduled.get(POLL)!(); await settle();
    h.scheduled.get(POLL)!(); await settle();
    expect(h.feed.collect).toHaveBeenCalledTimes(1);
    page.resolve({ cursor: 12, namespaces: ["prefs", "theme"], examinedCount: 3 });
    await settle();
    expect(h.capture.frames).toBe(OPENED + 'id: 12\nevent: settings-changed\ndata: {"namespaces":["prefs","theme"]}\n\n');
  });

  it("never writes a frame when the stream closes during the head or page read", async () => {
    for (const stage of ["head", "page"] as const) {
      const h = harness();
      await h.open();
      const head = deferred<number>();
      const page = deferred<{ cursor: number; namespaces: string[]; examinedCount: number }>();
      if (stage === "head") h.feed.head.mockReturnValueOnce(head.promise);
      else h.feed.collect.mockReturnValueOnce(page.promise);
      h.scheduled.get(POLL)!(); await settle();
      (h.response as unknown as EventEmitter).emit("close");
      head.resolve(5);
      page.resolve({ cursor: 9, namespaces: ["late"], examinedCount: 1 });
      await settle();
      expect(h.capture.frames).toBe(OPENED);
      expect(h.feed.collect).toHaveBeenCalledTimes(stage === "head" ? 0 : 1);
    }
  });

  it("emits one terminal frame with its incident reference and cancels every schedule", async () => {
    const h = harness();
    const ids = [1, 2, 3, 4, 5].map((n) => `ERR-AAAA-BBBB-CCCC-000${n}`);
    const id = ids.at(-1)!;
    const { reporter, reports } = createRecordingReporter({ ids, iso: "2026-01-01T00:00:00Z" });
    await h.open({ ...timings, reporter });
    const keepalive = h.scheduled.get(KEEPALIVE)!;
    await failPolls({ collect: h.feed.collect, error: new Error("private feed failure"), poll: h.scheduled.get(POLL)! });
    keepalive();
    expect(h.capture.frames).toBe(
      OPENED + `event: settings-error\ndata: {"code":"SETTINGS_FEED_UNAVAILABLE","message":"Settings updates stopped. Reconnect to resume updates.","requestId":"${id}"}\n\n`,
    );
    expect(reports.map(report => report.context.incidentId)).toEqual(ids);
    expect(h.cancelled.sort()).toEqual([POLL, KEEPALIVE, REAUTH]);
    expect(h.response.end).toHaveBeenCalledTimes(1);
  });

  it("stays silent about a poll rejection after the client disconnects", async () => {
    const h = harness();
    await h.open();
    const gate = deferred<never>();
    h.feed.collect.mockReturnValueOnce(gate.promise);
    h.scheduled.get(POLL)!(); await settle();
    (h.request as unknown as EventEmitter).emit("close");
    gate.reject(new Error("late failure"));
    await settle();
    expect(h.errors).toEqual([]);
    expect(h.capture.frames).toBe(OPENED);
  });

  it("still closes and sends the terminal frame when the legacy error hook throws", async () => {
    const h = harness();
    const onError = vi.fn(() => { throw new Error("reporter broke"); });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await h.open({ ...timings, onError });
    await failPolls({ collect: h.feed.collect, error: new Error("boom"), poll: h.scheduled.get(POLL)! });
    expect(onError).toHaveBeenCalledTimes(5);
    expect(onError).toHaveBeenLastCalledWith({ operation: "poll", error: new Error("boom"), requestId: expect.stringMatching(/^ERR-/) });
    expect(h.capture.frames).toContain("event: settings-error");
    expect(h.response.end).toHaveBeenCalledTimes(1);
  });

});

describe("keepalive and re-authorization", () => {
  it("writes a keepalive comment, and closes the stream when that write throws", async () => {
    const h = harness();
    await h.open();
    h.scheduled.get(KEEPALIVE)!();
    expect(h.capture.frames).toBe(OPENED + ": keepalive\n\n");
    const keepalive = h.scheduled.get(KEEPALIVE)!;
    (h.response as unknown as { write: () => never }).write = () => { throw new Error("EPIPE"); };
    keepalive();
    expect(h.errors).toEqual([{ operation: "keepalive", error: new Error("EPIPE"), requestId: expect.stringMatching(/^ERR-/) }]);
    expect(h.response.end).toHaveBeenCalledTimes(1);
    expect(h.closes).toHaveLength(1);
    keepalive();
    expect(h.errors).toHaveLength(1);
  });

  it("closes when re-authorization is denied, with the exact permission check", async () => {
    const h = harness();
    await h.open();
    h.authorize.mockResolvedValueOnce({ allowed: false, reason: "revoked" });
    h.scheduled.get(REAUTH)!(); await settle();
    expect(h.authorize).toHaveBeenCalledWith({ principalId: "p1", workspaceId: "w1", permission: "prefs.read", entityType: "setting-value" });
    expect(h.closes).toHaveLength(1);
    expect(h.cancelled.sort()).toEqual([POLL, KEEPALIVE, REAUTH]);
  });

  it("keeps the stream open when re-authorization allows, skips overlapping checks, and reports failures", async () => {
    const h = harness();
    await h.open();
    const pending = deferred<{ allowed: boolean; reason: string }>();
    h.authorize.mockReturnValueOnce(pending.promise);
    const reauth = h.scheduled.get(REAUTH)!;
    reauth(); reauth(); await settle();
    expect(h.authorize).toHaveBeenCalledTimes(1);
    pending.resolve({ allowed: true, reason: "ok" }); await settle();
    expect(h.closes).toEqual([]);
    h.authorize.mockRejectedValueOnce(new Error("authz offline"));
    reauth(); await settle();
    expect(h.errors).toEqual([{ operation: "re-authorization", error: new Error("authz offline"), requestId: expect.stringMatching(/^ERR-/) }]);
    expect(h.closes).toHaveLength(1);
  });

  it("ignores a denial or failure that settles after the stream already closed", async () => {
    const h = harness();
    await h.open();
    const pending = deferred<{ allowed: boolean; reason: string }>();
    h.authorize.mockReturnValueOnce(pending.promise);
    const reauth = h.scheduled.get(REAUTH)!;
    reauth(); await settle();
    (h.request as unknown as EventEmitter).emit("close");
    pending.reject(new Error("late"));
    await settle();
    expect(h.errors).toEqual([]);
    reauth(); await settle();
    expect(h.authorize).toHaveBeenCalledTimes(1);
  });
});

describe("closing", () => {
  it("is idempotent, ends the response once and recovers from failing cancellations and onClose", async () => {
    const h = harness();
    const scheduler = { every: () => () => { throw new Error("cancel failed"); } };
    const close = await openSettingsChangeStream({
      request: h.request, response: h.response, workspaceId: "w1", principalId: "p1", changeFeed: h.feed, authorize: h.authorize,
      permission: "prefs.read", scheduler, onClose: () => { throw new Error("onClose failed"); }, isDisposed: () => false,
    }, { ...timings, onError: (e) => { h.errors.push(e); } });
    close(); close();
    expect(h.response.end).toHaveBeenCalledTimes(1);
    expect(h.errors.map((e) => e.operation)).toEqual(["cancel", "cancel", "cancel", "close"]);
  });

  it("does not end a response that is already destroyed", async () => {
    const h = harness();
    const close = await h.open();
    (h.response as unknown as { destroyed: boolean }).destroyed = true;
    close();
    expect(h.response.end).not.toHaveBeenCalled();
  });

  it("cancels a schedule immediately when the stream closed while it was being created", async () => {
    const h = harness();
    const cancelled: number[] = [];
    const scheduler = { every: ({ intervalMs }: { intervalMs: number }) => {
      if (intervalMs === KEEPALIVE) (h.request as unknown as EventEmitter).emit("close");
      return () => { cancelled.push(intervalMs); };
    } };
    const opened = await openSettingsChangeStream({
      request: h.request, response: h.response, workspaceId: "w1", principalId: "p1", changeFeed: h.feed, authorize: h.authorize,
      permission: "prefs.read", scheduler, onClose: () => {}, isDisposed: () => false,
    }, timings);
    expect(typeof opened).toBe("function");
    expect(cancelled).toEqual([POLL, KEEPALIVE, REAUTH]);
    expect(h.capture.frames).toBe("");
  });
});

// Exception-log class: a backend failure must retain diagnostics without disclosing credentials.
it('prints only the error class for a failed settings poll on the default console reporter', async () => {
  const secret = 'ghp_' + 's'.repeat(36);
  const h = harness();
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const close = await h.open(timings);
  try {
    h.feed.collect.mockRejectedValueOnce(new Error(`backend failed ${secret}`));
    h.scheduled.get(POLL)!(); await settle();
    expect(spy).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Settings feed poll, correlationId=ERR-/), 'Error');
    for (const text of ['backend failed', 'settings-stream.test']) expect(JSON.stringify(spy.mock.calls)).not.toContain(text);
    expect(String(spy.mock.calls[0]?.[1])).not.toContain(secret);
  } finally { close(); }
});
