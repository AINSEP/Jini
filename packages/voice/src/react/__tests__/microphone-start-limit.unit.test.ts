// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePushToTalk, type UsePushToTalkOptions } from "../use-push-to-talk.hooks.js";
import { deferred, fakeCapture, fakeSource } from "./fixtures.js";

const COPY = "The microphone did not open. Check which microphone your browser is using, and that the browser is allowed to use it in your computer's privacy settings.";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function holding(start: () => Promise<void>, options: Partial<UsePushToTalkOptions> = {}) {
  const capture = fakeCapture({ start: vi.fn(start) });
  const source = fakeSource({ createCapture: vi.fn(() => capture) });
  const hook = renderHook(() => usePushToTalk({ source, onTranscript: vi.fn(), ...options }));
  await act(async () => {});
  await act(async () => { hook.result.current.startHold(); });
  return { ...hook, capture, source };
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function stubPermission(state: PermissionState) {
  const status = Object.assign(new EventTarget(), { state });
  const query = vi.fn(async () => status);
  vi.stubGlobal("navigator", { permissions: { query } });
  return { status, query };
}

describe("microphone start limit", () => {
  it("gives up after 15 s, logs only the code, and lets the next hold start", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result, capture, source } = await holding(() => new Promise(() => {}));
    await wait(14_999);
    expect(result.current.indicator.label).toBe("Requesting microphone…");
    await wait(1);
    expect(result.current.indicator.label).toBe(COPY);
    expect(result.current.micFailure).toBe("open-failed");
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls[0])).toContain("microphone-start-timeout");
    await act(async () => { result.current.startHold(); });
    expect(source.createCapture).toHaveBeenCalledTimes(2);
  });

  it("stops a microphone that opens after the limit", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const opened = deferred<void>();
    const { capture, result } = await holding(() => opened.promise, { startTimeoutMs: 50 });
    await wait(50);
    await act(async () => { opened.resolve(); });
    expect(capture.cancel).toHaveBeenCalledTimes(2);
    expect(result.current.indicator.label).toBe(COPY);
  });

  it("cancels a pending microphone as soon as the person lets go, with no later error", async () => {
    const opened = deferred<void>();
    const { capture, result } = await holding(() => opened.promise);
    await act(async () => { result.current.endHold(); });
    expect(capture.cancel).toHaveBeenCalledTimes(1);
    await wait(20_000);
    await act(async () => { opened.resolve(); });
    expect(result.current.indicator.label).toBe("Hold to talk");
  });

  it("does not count time while the browser's permission question is unanswered", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { status, query } = stubPermission("prompt");
    const { result } = await holding(() => new Promise(() => {}), { startTimeoutMs: 100 });
    expect(query).toHaveBeenCalledWith({ name: "microphone" });
    await wait(10_000);
    expect(result.current.indicator.label).toBe("Requesting microphone…");
    status.state = "granted";
    await act(async () => { status.dispatchEvent(new Event("change")); });
    await wait(99);
    expect(result.current.indicator.label).toBe("Requesting microphone…");
    await wait(1);
    expect(result.current.indicator.label).toBe(COPY);
  });

  it.each(["already granted", "cannot be queried"])("counts from the start when permission is %s", async (kind) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    if (kind === "already granted") stubPermission("granted");
    else vi.stubGlobal("navigator", { permissions: { query: async () => { throw new TypeError("microphone"); } } });
    const { result } = await holding(() => new Promise(() => {}), { startTimeoutMs: 100 });
    await wait(100);
    expect(result.current.indicator.label).toBe(COPY);
  });

  it.each([0, -5, Number.NaN])("rejects startTimeoutMs %s", (startTimeoutMs) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => usePushToTalk({ source: null, onTranscript: vi.fn(), startTimeoutMs })))
      .toThrow("startTimeoutMs must be a positive number of milliseconds");
  });
});
