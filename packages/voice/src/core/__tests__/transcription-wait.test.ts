import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { transcriptionWaitMs } from "../transcription-wait.js";

it.each([
  [0, 50_000], [-1, 50_000], [60_000, 140_000], [270_000, 320_000], [3_600_000, 320_000],
])("waits %i ms of recording for %i ms", (recordingMs, wait) => {
  expect(transcriptionWaitMs({ recordingMs })).toBe(wait);
});

it("outlasts the macOS helper's own limit, which follows the same bounds", () => {
  const swift = readFileSync(new URL("../../macos/speech-helper.swift", import.meta.url), "utf8");
  const bound = (name: string) => Number(new RegExp(`let ${name}: TimeInterval = (\\d+)`).exec(swift)![1]) * 1000;
  expect(transcriptionWaitMs({ recordingMs: 0 })).toBeGreaterThan(bound("minimum"));
  expect(transcriptionWaitMs({ recordingMs: Number.MAX_SAFE_INTEGER })).toBeGreaterThan(bound("maximum"));
  expect([bound("minimum"), bound("maximum")]).toEqual([30_000, 300_000]);
});

it("allows a last recognition interval for progress near the duration deadline", () => {
  const swift = readFileSync(new URL("../../macos/speech-helper.swift", import.meta.url), "utf8");
  const transcribe = swift.slice(swift.indexOf("func runTranscribe"), swift.indexOf("// Live recognition"));
  expect(transcribe).toMatch(/if transcript.text != .*lastProgress = Date\(\)/s);
  expect(transcribe).toContain("lastProgress.addingTimeInterval");
  expect(transcriptionWaitMs({ recordingMs: 120_000 })).toBeGreaterThanOrEqual(200_000);
});
