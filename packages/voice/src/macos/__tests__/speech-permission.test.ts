import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { checkAvailability, type AvailabilityDeps } from "../mac-on-device-transcriber.js";

function deps(payload: object): AvailabilityDeps {
  return {
    fs: { existsSync: () => true, mkdirSync: () => undefined },
    execFileAsync: async () => ({ stdout: JSON.stringify(payload) }),
    sourcePath: "helper.swift", binaryPath: "helper", compilerPath: "swiftc", locale: "en-US",
    messages: {
      compilerMissing: "missing", compilerFailed: () => "failed", invalidOutput: () => "invalid",
      cannotTranscribe: ({ reason }) => reason, recognitionFailed: ({ reason }) => reason,
    },
  };
}

describe("speech permission that has not been asked for", () => {
  it.each([
    ["the current helper", { available: true, reason: null, permission: "not-determined" }],
    // A prebuilt helper compiled from an earlier release still answers this way.
    ["an older helper", { available: false, reason: "speech-recognition-not-authorized:not-determined" }],
  ])("is available through %s, so that a recording can ask for it", async (_name, payload) => {
    await expect(checkAvailability(deps(payload))).resolves.toEqual({ available: true, reason: undefined, permission: "not-determined" });
  });

  it.each(["denied", "restricted", "unknown"])("stays unavailable when permission is %s", async (status) => {
    const reason = `speech-recognition-not-authorized:${status}`;
    await expect(checkAvailability(deps({ available: false, reason }))).resolves.toEqual({ available: false, reason });
  });

  it("the helper's check refuses only an answered permission and still never asks", () => {
    const helper = fs.readFileSync(new URL("../speech-helper.swift", import.meta.url), "utf8");
    const probe = helper.slice(helper.indexOf("func runCheck"), helper.indexOf("func runTranscribe"));
    assert.match(probe, /guard status == \.authorized \|\| status == \.notDetermined else/);
    assert.match(probe, /\\"permission\\":\\"not-determined\\"/);
    assert.doesNotMatch(probe, /resolveSpeechAuthorization|requestAuthorization/);
  });
});
