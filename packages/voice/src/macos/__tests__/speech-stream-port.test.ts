import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { createNativeMacTranscriptionPort, speechHelperSourcePath } from "../index.js";

const messages = {
  compilerMissing: "missing", compilerFailed: () => "failed", invalidOutput: () => "invalid",
  cannotTranscribe: ({ reason }: { reason: string }) => reason, recognitionFailed: ({ reason }: { reason: string }) => reason,
};

/** An executable that speaks the streaming protocol, at the path the port would compile to. */
function cachedHelper(script: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-stream-"));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binaryPath = path.join(dir, "helper");
  const cached = path.join(dir, createHash("sha256").update(fs.readFileSync(speechHelperSourcePath())).digest("hex"), "helper");
  fs.mkdirSync(path.dirname(cached));
  fs.writeFileSync(cached, `#!/usr/bin/env node\n${script}`, { mode: 0o700 });
  return createNativeMacTranscriptionPort({ binaryPath, messages, tempFilePrefix: "voice-" });
}

const SPEAKS = `
const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const [command, locale, rate] = process.argv.slice(2);
if (command !== "stream") process.exit(2);
let bytes = Buffer.alloc(0);
say({ type: "ready" });
process.stdin.on("data", (chunk) => {
  bytes = Buffer.concat([bytes, chunk]);
  while (bytes.length >= 5 && bytes.length >= 5 + bytes.readUInt32LE(1)) {
    const length = bytes.readUInt32LE(1);
    if (bytes[0] === 0x41) say({ type: "partial", text: "heard " + length / 4 });
    else say({ type: "final", text: locale + " " + rate, elapsedMs: 1 });
    bytes = bytes.subarray(5 + length);
  }
});
process.stdin.on("end", () => process.exit(0));
`;

describe.skipIf(process.platform === "win32")("live recognition on the native port", () => {
  it("runs the compiled helper's stream command and carries audio and words", async () => {
    const port = cachedHelper(SPEAKS);
    const partials: string[] = [];
    const stream = await port.openStream!({ sampleRate: 48000, onPartial: (text) => partials.push(text) });
    stream!.write(new Float32Array(3));
    await expect(stream!.finish()).resolves.toEqual({ text: "en-US 48000", elapsedMs: 1 });
    expect(partials).toEqual(["heard 3"]);
  });

  it("is not available from a helper built before streaming existed", async () => {
    const port = cachedHelper(`process.stdout.write('{"ok":false,"error":"unknown subcommand: stream"}\\n'); process.exit(2);`);
    await expect(port.openStream!({ sampleRate: 48000, onPartial: () => {} })).resolves.toBeUndefined();
  });
});

describe("the Swift helper's streaming command", () => {
  it("stays on-device, reports partial results and flushes every message", () => {
    const helper = fs.readFileSync(speechHelperSourcePath(), "utf8");
    const stream = helper.slice(helper.indexOf("func runStream"), helper.indexOf("let arguments ="));
    expect(stream).toContain("SFSpeechAudioBufferRecognitionRequest()");
    expect(stream).toContain("request.requiresOnDeviceRecognition = true");
    expect(stream).toContain("request.shouldReportPartialResults = true");
    expect(helper).toContain("fflush(stdout)");
    expect(helper).toContain('case "stream":');
  });
});
