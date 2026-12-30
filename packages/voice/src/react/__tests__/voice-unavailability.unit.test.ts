import { describe, expect, it } from "vitest";

import { NO_DESKTOP_SHELL_REASON, NO_VOICE_SOURCE_REASON, describeVoiceUnavailability } from "../voice-unavailability.js";

/**
 * @file Every reason code the transcription port can actually emit, mapped to the line an operator
 * sees. The codes here are not invented for the test — each one is produced by
 * the host desktop shell's transcription port or its speech helper; see
 * `voice-unavailability.ts`'s own header for the provenance of each.
 */

describe("describeVoiceUnavailability", () => {
  it("has browser-neutral default copy and permits host wording", () => {
    const describeUnavailable = ({ reason }: { reason: string | undefined }) =>
      reason === NO_VOICE_SOURCE_REASON ? "Configure a speech adapter in Settings." : undefined;
    expect(describeVoiceUnavailability({ reason: NO_VOICE_SOURCE_REASON })).toBe("No voice input source is configured.");
    expect(describeVoiceUnavailability({ reason: NO_VOICE_SOURCE_REASON }, { describeUnavailable })).toBe(
      "Configure a speech adapter in Settings.",
    );
    expect(describeVoiceUnavailability({ reason: "capture-unavailable" }, { describeUnavailable })).toBe(
      "Microphone recording is not available in this browser.",
    );
  });

  it("names the desktop app when there is no bridge at all", () => {
    expect(describeVoiceUnavailability({ reason: NO_DESKTOP_SHELL_REASON }, { appName: "Acme" })).toBe(
      "Voice input needs the Acme desktop app — transcription runs on your Mac, never in the cloud.",
    );
  });

  it("strips the platform detail off unsupported-platform, which an operator cannot act on", () => {
    const copy = "Voice input needs macOS — on-device transcription is not available here.";
    expect(describeVoiceUnavailability({ reason: "unsupported-platform:win32" }, { appName: "Acme" })).toBe(copy);
    expect(describeVoiceUnavailability({ reason: "unsupported-platform:linux" }, { appName: "Acme" })).toBe(copy);
  });

  it("strips the authorization status detail the same way", () => {
    expect(describeVoiceUnavailability({ reason: "speech-recognition-not-authorized:denied" }, { appName: "Acme" })).toBe(
      "Acme is not allowed to use speech recognition. Grant it in System Settings › Privacy & Security.",
    );
  });

  it("points at Dictation when the on-device assets are simply not installed", () => {
    expect(describeVoiceUnavailability({ reason: "on-device-recognition-unavailable" }, { appName: "Acme" })).toBe(
      "macOS on-device dictation is not installed. Turn it on in System Settings › Keyboard › Dictation.",
    );
  });

  it("covers the remaining helper-side codes", () => {
    expect(describeVoiceUnavailability({ reason: "no-recognizer-for-locale" }, { appName: "Acme" })).toBe(
      "macOS has no on-device recognizer for this language.",
    );
    expect(describeVoiceUnavailability({ reason: "swiftc-not-found: no Swift toolchain on this machine" }, { appName: "Acme" })).toBe(
      "Voice input needs Xcode command line tools (no Swift toolchain found).",
    );
    expect(describeVoiceUnavailability({ reason: "swiftc-failed: error: cannot find 'Speech'" }, { appName: "Acme" })).toBe(
      "The speech helper failed to build on this machine.",
    );
  });

  it("falls back rather than leaking an unmapped internal string into the tooltip", () => {
    const fallback = "Voice input is not available on this machine.";
    expect(describeVoiceUnavailability({ reason: undefined }, { appName: "Acme" })).toBe(fallback);
    expect(describeVoiceUnavailability({ reason: "EPIPE: broken pipe at ipcRenderer.invoke" }, { appName: "Acme" })).toBe(fallback);
  });

  it("matches by prefix, not by substring — a code that merely mentions a known one falls back", () => {
    // Guards against a `.includes` regression that would map an unrelated failure onto reassuring
    // copy about a different cause.
    expect(describeVoiceUnavailability({ reason: "ipc-failed:on-device-recognition-unavailable" }, { appName: "Acme" })).toBe(
      "Voice input is not available on this machine.",
    );
  });
});

it.each([
  ["prebuilt-helper-missing", "The speech helper that ships with this app is missing. Reinstall the app."],
  ["prebuilt-helper-not-executable", "The speech helper that ships with this app cannot be run. Reinstall the app."],
])("names the cause for %s", (reason, copy) => {
  expect(describeVoiceUnavailability({ reason })).toBe(copy);
});
