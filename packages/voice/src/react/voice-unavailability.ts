/**
 * @file Turns the machine-readable `reason` codes the transcription port emits into one short line
 * an operator can act on. Pure — no React, no DOM — so every code's copy is directly assertable.
 *
 * The desktop reason codes are produced by two places and are NOT invented here:
 * - the host desktop shell's transcription port — `unsupported-platform:<platform>`.
 * - `packages/voice/src/macos/speech-helper.swift` (surfaced through
 *   the host desktop shell's on-device transcriber) — `speech-recognition-not-authorized:<status>`,
 *   `no-recognizer-for-locale`, `on-device-recognition-unavailable`, `swiftc-not-found: …`,
 *   `swiftc-failed: …`.
 *
 * {@link NO_DESKTOP_SHELL_REASON} was the renderer code for the case no port existed at all — a
 * plain browser tab, where the host's voice bridge was never injected. Shared voice controls keep
 * its mapping for desktop sources and use a separate code for an explicitly unconfigured source.
 */

/**
 * Reason code used when the admin app is running outside the Electron desktop shell.
 *
 * Kept in the same code vocabulary as the desktop-side reasons so the renderer has exactly one
 * unavailability channel rather than a `reason` string plus a separate "is there a port" boolean.
 */
export const NO_DESKTOP_SHELL_REASON = "no-desktop-shell";

/** No host source was configured. A browser host may provide one without a desktop shell. */
export const NO_VOICE_SOURCE_REASON = "no-voice-source";

interface VoiceUnavailabilityInput { reason: string | undefined }

export interface VoiceUnavailabilityOptions {
  appName?: string | undefined;
  /** Optionally map a host-specific, machine-readable reason to operator-facing wording. */
  describeUnavailable?: ((input: VoiceUnavailabilityInput) => string | undefined) | undefined;
}

function desktopRequirement(appName: string | undefined): string {
  if (appName === undefined) return "Voice input needs a desktop app with on-device speech recognition.";
  return `Voice input needs the ${appName} desktop app — transcription runs on your Mac, never in the cloud.`;
}

/**
 * Longest-prefix-wins copy table. Prefixes (not exact keys) because two of the real codes carry a
 * trailing colon-delimited detail — the platform name, the authorization status — that an operator
 * has no use for.
 */
function reasonCopy(appName: string | undefined): ReadonlyArray<readonly [prefix: string, copy: string]> {
  return [
    [NO_DESKTOP_SHELL_REASON, desktopRequirement(appName)],
    [NO_VOICE_SOURCE_REASON, "No voice input source is configured."],
    ["capture-unavailable", "Microphone recording is not available in this browser."],
    ["browser-on-device-unsupported", "This browser cannot guarantee on-device speech recognition."],
    ["browser-language-pack-required", "Download the browser's on-device language pack to use voice input."],
    ["browser-language-pack-downloading", "The browser's on-device language pack is downloading."],
    ["browser-language-unavailable", "This browser has no on-device recognition for this language."],
    ["availability-check-failed", "Could not check voice input availability. Reopen the voice controls to try again."],
    ["unsupported-platform", "Voice input needs macOS — on-device transcription is not available here."],
    ["speech-recognition-not-authorized", `${appName ?? "This app"} is not allowed to use speech recognition. Grant it in System Settings › Privacy & Security.`],
    ["on-device-recognition-unavailable", "macOS on-device dictation is not installed. Turn it on in System Settings › Keyboard › Dictation."],
    ["no-recognizer-for-locale", "macOS has no on-device recognizer for this language."],
    ["swiftc-not-found", "Voice input needs Xcode command line tools (no Swift toolchain found)."],
    ["swiftc-failed", "The speech helper failed to build on this machine."],
    ["prebuilt-helper-missing", `The speech helper that ships with ${appName ?? "this app"} is missing. Reinstall the app.`],
    ["prebuilt-helper-not-executable", `The speech helper that ships with ${appName ?? "this app"} cannot be run. Reinstall the app.`],
  ];
}

/** Shown for an unrecognized or absent code — honest about the state without inventing a cause. */
const FALLBACK_COPY = "Voice input is not available on this machine.";

/**
 * Maps a transcription-port reason code to one short operator-facing line.
 *
 * @param required.reason - The code, or `undefined` when the port reported unavailability without one.
 * @param options.appName - The host product's display name, spliced into the two lines that name the app
 *   (the desktop-shell requirement and the speech-recognition permission); Jini holds no product string.
 * @returns Copy suitable for a tooltip or an `aria-label`. English, doubling as its own i18n key
 *   per this app's convention — the caller passes it through `t()`.
 * @complexity Time: O(k) in the (fixed, small) table size. Space: O(1).
 */
export function describeVoiceUnavailability(
  { reason }: VoiceUnavailabilityInput,
  { appName, describeUnavailable }: VoiceUnavailabilityOptions = {},
): string {
  const customCopy = describeUnavailable?.({ reason });
  if (customCopy !== undefined) return customCopy;
  if (reason === undefined) return FALLBACK_COPY;
  const match = reasonCopy(appName).find(([prefix]) => reason.startsWith(prefix));
  return match ? match[1] : FALLBACK_COPY;
}
