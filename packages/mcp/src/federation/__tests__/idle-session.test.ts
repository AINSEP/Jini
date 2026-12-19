import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdleMcpSession, type IdleMcpSession } from "../idle-session.js";
import type { McpSessionPort } from "../ports.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture() {
  const session = {
    close: vi.fn<McpSessionPort["close"]>().mockResolvedValue(undefined),
    listTools: async () => [],
    callTool: async () => ({}),
  } satisfies McpSessionPort;
  return { session, onExpire: vi.fn(), onFailure: vi.fn() };
}

describe("idle MCP session", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([0, -1, 0.5, NaN, Infinity, 2_147_483_648])("rejects idle duration %s", (idleMs) => {
    const { session, ...callbacks } = fixture();
    expect(() => createIdleMcpSession({ open: Promise.resolve(session), idleMs, ...callbacks })).toThrow(RangeError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([1, 2_147_483_647])("accepts timer boundary %s and expires a pending open", async (idleMs) => {
    const open = deferred<McpSessionPort>();
    const { session, onExpire, onFailure } = fixture();
    const lease = createIdleMcpSession({ open: open.promise, idleMs, onExpire, onFailure });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(idleMs - 1);
    lease.touch();
    expect(onExpire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(session.close).not.toHaveBeenCalled();
    await expect(lease.use({ call: vi.fn() })).rejects.toThrow("closed");
    open.resolve(session);
    await lease.close();
    expect(session.close).toHaveBeenCalledExactlyOnceWith({});
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("keeps concurrent calls leased while opening and resets only after the last release", async () => {
    const open = deferred<McpSessionPort>();
    const slow = deferred<string>();
    const { session, ...callbacks } = fixture();
    const lease = createIdleMcpSession({ open: open.promise, idleMs: 10, ...callbacks });
    const call = vi.fn(async () => "first");
    const first = lease.use({ call });
    const last = lease.use({ call: () => slow.promise });
    expect(lease.idle()).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(call).not.toHaveBeenCalled();
    expect(callbacks.onExpire).not.toHaveBeenCalled();
    open.resolve(session);
    await expect(first).resolves.toBe("first");
    expect(call).toHaveBeenCalledExactlyOnceWith(session);
    lease.touch();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20);
    slow.resolve("last");
    await expect(last).resolves.toBe("last");
    expect(lease.idle()).toBe(true);
    await vi.advanceTimersByTimeAsync(9);
    expect(callbacks.onExpire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(callbacks.onExpire).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it("evicts immediately on a failed open without requiring any use", async () => {
    const open = deferred<McpSessionPort>();
    const { onExpire, onFailure } = fixture();
    const lease = createIdleMcpSession({ open: open.promise, idleMs: 10, onExpire, onFailure });
    const error = new Error("open failed");
    open.reject(error);
    await Promise.resolve();
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error);
    expect(vi.getTimerCount()).toBe(0);
    await lease.close();
    await expect(lease.use({ call: vi.fn() })).rejects.toThrow("closed");
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it("delivers an open failure to a pending user and drains the lease", async () => {
    const open = deferred<McpSessionPort>();
    const { onExpire, onFailure } = fixture();
    const lease = createIdleMcpSession({ open: open.promise, idleMs: 10, onExpire, onFailure });
    const call = vi.fn();
    const pending = lease.use({ call });
    const error = new Error("open failed");
    open.reject(error);
    await expect(pending).rejects.toBe(error);
    await lease.close();
    expect(call).not.toHaveBeenCalled();
    expect(lease.idle()).toBe(true);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error);
  });

  it("propagates a call failure and resumes the idle countdown", async () => {
    const { session, onExpire, onFailure } = fixture();
    const lease = createIdleMcpSession({ open: Promise.resolve(session), idleMs: 10, onExpire, onFailure });
    const error = new Error("call failed");
    await expect(lease.use({ call: async () => { throw error; } })).rejects.toBe(error);
    expect(lease.idle()).toBe(true);
    expect(onExpire).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it("honors touch and ignores the stale callback after a scoped replacement", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const cache = new Map<string, IdleMcpSession>();
    const { session, onFailure } = fixture();
    const first = createIdleMcpSession({
      open: Promise.resolve(session), idleMs: 10, onFailure,
      onExpire: () => { if (cache.get("key") === first) cache.delete("key"); },
    });
    cache.set("key", first);
    const [stale] = timers.mock.calls[0]!;
    await vi.advanceTimersByTimeAsync(5);
    first.touch();
    stale();
    await vi.advanceTimersByTimeAsync(5);
    expect(cache.get("key")).toBe(first);
    expect(session.close).not.toHaveBeenCalled();

    const replacement = fixture();
    const second = createIdleMcpSession({ open: Promise.resolve(replacement.session), idleMs: 10, onExpire: replacement.onExpire, onFailure });
    cache.set("key", second);
    await vi.advanceTimersByTimeAsync(5);
    expect(session.close).toHaveBeenCalledTimes(1);
    expect(cache.get("key")).toBe(second);
    expect(replacement.session.close).not.toHaveBeenCalled();
    await second.close();
  });

  it("evicts synchronously and shares one shutdown while accepted calls and transport drain", async () => {
    const open = deferred<McpSessionPort>();
    const active = deferred<string>();
    const transport = deferred<void>();
    const { session, onFailure } = fixture();
    session.close.mockReturnValue(transport.promise);
    const onExpire = vi.fn(() => lease.close());
    const lease: IdleMcpSession = createIdleMcpSession({ open: open.promise, idleMs: 10, onExpire, onFailure });
    const call = vi.fn(() => active.promise);
    const pending = lease.use({ call });
    const close = lease.close();
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onExpire.mock.results[0]?.value).toBe(close);
    expect(lease.close()).toBe(close);
    const rejected = vi.fn();
    await expect(lease.use({ call: rejected })).rejects.toThrow("closed");
    expect(rejected).not.toHaveBeenCalled();
    open.resolve(session);
    await Promise.resolve();
    expect(call).toHaveBeenCalledExactlyOnceWith(session);
    expect(session.close).not.toHaveBeenCalled();
    active.resolve("finished");
    await expect(pending).resolves.toBe("finished");
    await vi.advanceTimersByTimeAsync(0);
    expect(session.close).toHaveBeenCalledExactlyOnceWith({});
    const closed = vi.fn();
    void close.then(closed);
    await Promise.resolve();
    expect(closed).not.toHaveBeenCalled();
    transport.resolve();
    await close;
    expect(closed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports cleanup failures without allowing the reporter to interrupt shutdown", async () => {
    const { session, onExpire, onFailure } = fixture();
    const cancellation = new Error("timer cancellation failed");
    const shutdown = new Error("close failed");
    session.close.mockRejectedValue(shutdown);
    onFailure.mockImplementation(() => { throw new Error("reporter failed"); });
    const lease = createIdleMcpSession({ open: Promise.resolve(session), idleMs: 10, onExpire, onFailure });
    vi.spyOn(globalThis, "clearTimeout").mockImplementationOnce(() => { throw cancellation; });
    await lease.close();
    await vi.advanceTimersByTimeAsync(10);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls).toEqual([[cancellation], [shutdown]]);
  });

  it("accepts timer handles without unref and still closes if the eviction callback throws", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const timer = 23 as unknown as ReturnType<typeof setTimeout>;
    timers.mockReturnValueOnce(timer);
    const clear = vi.spyOn(globalThis, "clearTimeout");
    const { session, onExpire, onFailure } = fixture();
    const eviction = new Error("eviction failed");
    onExpire.mockImplementation(() => { throw eviction; });
    const lease = createIdleMcpSession({ open: Promise.resolve(session), idleMs: 10, onExpire, onFailure });
    expect(onFailure).not.toHaveBeenCalled();
    await lease.close();
    lease.touch();
    expect(timers).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenLastCalledWith(timer);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(eviction);
    expect(session.close).toHaveBeenCalledExactlyOnceWith({});
  });

  it("reports a timer setup fault and allows a later touch to restore the timer", async () => {
    const setup = new Error("timer setup failed");
    vi.spyOn(globalThis, "setTimeout").mockImplementationOnce(() => { throw setup; });
    const { session, onExpire, onFailure } = fixture();
    const open = Promise.resolve(session);
    const lease = createIdleMcpSession({ open, idleMs: 10, onExpire, onFailure });
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(setup);
    expect(vi.getTimerCount()).toBe(0);
    await open;
    lease.touch();
    await vi.advanceTimersByTimeAsync(10);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledExactlyOnceWith({});
  });

  it("does not rearm a timer if reporting a cancellation fault closes the lease", async () => {
    const { session, onExpire, onFailure } = fixture();
    const open = Promise.resolve(session);
    const lease = createIdleMcpSession({ open, idleMs: 10, onExpire, onFailure });
    onFailure.mockImplementation(() => { void lease.close(); });
    const cancellation = new Error("timer cancellation failed");
    vi.spyOn(globalThis, "clearTimeout").mockImplementationOnce(() => { throw cancellation; });
    await open;
    lease.touch();
    expect(onExpire).toHaveBeenCalledTimes(1);
    // Only the uncancelled stale timer remains queued.
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(cancellation);
    expect(session.close).toHaveBeenCalledExactlyOnceWith({});
  });
});
