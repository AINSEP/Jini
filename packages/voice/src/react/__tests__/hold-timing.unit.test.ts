// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePushToTalk } from "../use-push-to-talk.hooks.js";
import { deferred, fakeCapture, fakeSource } from "./fixtures.js";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function mount(start: () => Promise<void>, onHoldTiming = vi.fn()) {
  const source = fakeSource({ createCapture: vi.fn(() => fakeCapture({ start: vi.fn(start) })) });
  const hook = renderHook(() => usePushToTalk({ source, onTranscript: vi.fn(), onHoldTiming }));
  await act(async () => {});
  return { ...hook, onHoldTiming };
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("onHoldTiming", () => {
  it("reports press to engage and engage to recording, once, with only durations and a code", async () => {
    const opened = deferred<void>();
    const { result, onHoldTiming } = await mount(() => opened.promise);
    const pressedAt = performance.now();
    await wait(300);
    await act(async () => { result.current.startHold({ trigger: "space", pressedAt }); });
    await wait(120);
    await act(async () => { opened.resolve(); });
    await act(async () => { result.current.endHold(); });
    expect(onHoldTiming.mock.calls).toEqual([[{ pressToEngageMs: 300, engageToRecordingMs: 120, outcome: "recording" }]]);
  });

  it.each([
    ["released-before-recording", () => new Promise<void>(() => {})],
    ["microphone-access-denied", () => Promise.reject(Object.assign(new Error("secret device"), { name: "NotAllowedError" }))],
    ["microphone-open-failed", () => Promise.reject(new Error("secret device"))],
    ["recording-failed", () => Promise.reject({ code: "recording-failed" })],
  ])("reports %s", async (outcome, start) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result, onHoldTiming } = await mount(start);
    await act(async () => { result.current.startHold(); });
    await act(async () => { result.current.endHold(); });
    expect(onHoldTiming.mock.calls).toEqual([[{ pressToEngageMs: 0, outcome }]]);
  });

  it("keeps recording when the callback throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await mount(async () => {}, vi.fn(() => { throw new Error("host bug"); }));
    await act(async () => { result.current.startHold(); });
    expect(result.current.indicator.isRecording).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
