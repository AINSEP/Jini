import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { TranscriptionPort, VoiceInputSource } from "../../../index.js";
import { VOICE_CAPTURE_FAILURES } from "../../../core/voice-capture-failures.js";
import { createPushToTalkSession, type PushToTalkSnapshot } from "../../../react/push-to-talk-session.js";
import { createMacOnDeviceTranscriptionPort, createNativeMacTranscriptionPort } from "../../index.js";
import { registerSpeechIpc, type SpeechIpcPort } from "../index.js";

const REFERENCE = "ERR-0001-0002-0003-0004";
const reporter = { record: () => ({ errorId: REFERENCE }) };
const messages = {
  compilerMissing: "missing", compilerFailed: () => "failed", invalidOutput: () => "invalid",
  cannotTranscribe: ({ reason }: { reason: string }) => `/private/path cannot ${reason}`,
  recognitionFailed: ({ reason }: { reason: string }) => `/private/path failed ${reason}`,
};

/** A port whose helper answers every transcription with `error`. */
function helperSaying(error: string): TranscriptionPort {
  return createMacOnDeviceTranscriptionPort({
    fs: { existsSync: () => true, mkdirSync: () => undefined, writeFileSync: () => undefined, rmSync: () => undefined },
    execFileAsync: async () => { throw Object.assign(new Error("exit 1"), { stdout: JSON.stringify({ ok: false, error }) }); },
    sourcePath: "helper.swift", binaryPath: "helper", compilerPath: "swiftc", locale: "en-US",
    tempFilePath: () => "clip.wav", messages,
  });
}

function rejection(port: TranscriptionPort): Promise<string> {
  let transcribe!: Parameters<SpeechIpcPort["handle"]>[0]["handler"];
  registerSpeechIpc({
    ipcMain: { handle: ({ channel, handler }) => { if (channel === "test:transcribe") transcribe = handler; } },
    port, channelNamespace: "test", isTrustedSender: () => true,
    messages: { senderRefused: "refused", invalidRate: "rate", invalidSamples: "samples", missingSenderGuard: "guard", tooManySamples: () => "many" },
  }, { reporter });
  return Promise.resolve(transcribe({ event: { senderFrame: { url: "app://a" } }, samples: [0], sampleRate: 16000 }))
    .then(() => "resolved", (error: Error) => error.message);
}

const KNOWN = [
  ["speech-recognition-not-authorized:denied", "speech-permission-denied"],
  ["speech-recognition-not-authorized:restricted", "speech-permission-restricted"],
  ["speech-recognition-not-authorized:not-determined", "speech-permission-not-answered"],
  ["on-device-recognition-unavailable", "speech-on-device-unavailable"],
  ["no-recognizer-for-locale", "speech-language-unsupported"],
  ["timed-out-after-30004ms", "speech-timed-out"],
] as const;

describe("why a transcription failed", () => {
  it.each(KNOWN)("tells the page what to do about %s", async (reason, code) => {
    await expect(rejection(helperSaying(reason))).resolves.toBe(`${VOICE_CAPTURE_FAILURES[code]} (error ${REFERENCE})`);
  });

  it("keeps the general sentence for text the helper did not choose from its own list", async () => {
    await expect(rejection(helperSaying("Couldn't read /Users/someone/clip.wav"))).resolves
      .toBe(`The recording could not be transcribed. Try recording again. (error ${REFERENCE})`);
  });

  it("says the helper is unavailable when the shipped one is missing or cannot run", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "voice-reason-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const binary = path.join(root, "helper");
    writeFileSync(binary, "");
    chmodSync(binary, 0o644);
    for (const prebuiltBinaryPath of [binary, path.join(root, "absent")]) {
      const port = createNativeMacTranscriptionPort({ binaryPath: binary, prebuiltBinaryPath, messages, tempFilePrefix: "voice-" });
      await expect(rejection(port)).resolves.toBe(`${VOICE_CAPTURE_FAILURES["speech-helper-unavailable"]} (error ${REFERENCE})`);
    }
  });

  it("shows that sentence on the control, not the general one, and none of the transport text", async () => {
    const copy = VOICE_CAPTURE_FAILURES["speech-permission-denied"];
    const source: VoiceInputSource = {
      isAvailable: async () => ({ available: true }),
      createCapture: () => ({
        start: async () => {}, cancel: async () => {},
        stopAndTranscribe: async () => {
          throw new Error(`Error invoking remote method '/secret:transcribe': Error: ${copy} (error ${REFERENCE})`);
        },
      }),
    };
    let snapshot!: PushToTalkSnapshot;
    const session = createPushToTalkSession({ source, publish: (next) => { snapshot = next; }, deliver: () => {} });
    await session.probe();
    session.startHold();
    await new Promise((resolve) => setTimeout(resolve, 0));
    session.endHold();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(snapshot.state.errorReason).toBe(`${copy} (error ${REFERENCE})`);
  });
});

it("exposes the helper code before and after IPC keeps only the message", async () => {
  const { voiceCaptureFailureCode } = await import("../../../index.js");
  const { runSpeechIpc } = await import("../speech-ipc-errors.js");
  const work = () => helperSaying("no-recognizer-for-locale").transcribe({ wavBuffer: new Uint8Array() });
  const failure = await runSpeechIpc({ work, step: "Transcribe", message: "failed" }, { reporter })
    .catch((error: Error) => error);
  expect(failure).toMatchObject({ code: "speech-language-unsupported" });
  expect(voiceCaptureFailureCode(new Error(String(failure)))).toBe("speech-language-unsupported");
});
