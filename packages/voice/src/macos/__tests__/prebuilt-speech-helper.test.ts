import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildUniversalSpeechHelper, createNativeMacTranscriptionPort, speechHelperSourcePath } from "../index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "voice-prebuilt-"));
  roots.push(root);
  return root;
}

const messages = {
  compilerMissing: "compiler missing", compilerFailed: () => "compiler failed", invalidOutput: () => "invalid",
  cannotTranscribe: ({ reason }: { reason: string }) => `cannot: ${reason}`,
  recognitionFailed: ({ reason }: { reason: string }) => reason,
};

function port(prebuiltBinaryPath: string) {
  const execFileAsync = vi.fn(async (_args: { file: string; args: string[] }) => ({ stdout: '{"available":true}' }));
  const cache = path.join(folder(), "cache");
  const native = createNativeMacTranscriptionPort(
    { binaryPath: path.join(cache, "helper"), prebuiltBinaryPath, messages, tempFilePrefix: "voice-" },
    { execFileAsync },
  );
  return { native, execFileAsync };
}

describe("prebuiltBinaryPath", () => {
  it("runs the given binary as it is, without compiling", async () => {
    const binary = path.join(folder(), "speech-helper");
    writeFileSync(binary, "");
    chmodSync(binary, 0o755);
    const { native, execFileAsync } = port(binary);
    await expect(native.isAvailable()).resolves.toEqual({ available: true, reason: undefined });
    expect(execFileAsync.mock.calls).toEqual([[{ file: binary, args: ["check", "en-US"] }]]);
  });

  it.each([
    ["prebuilt-helper-missing", undefined],
    ["prebuilt-helper-not-executable", 0o644],
  ])("reports %s and never compiles instead", async (reason, mode) => {
    const binary = path.join(folder(), "speech-helper");
    if (mode !== undefined) writeFileSync(binary, "", { mode });
    const { native, execFileAsync } = port(binary);
    await expect(native.isAvailable()).resolves.toEqual({ available: false, reason });
    await expect(native.transcribe({ wavBuffer: new Uint8Array() })).rejects.toThrow(`cannot: ${reason}`);
    expect(execFileAsync).not.toHaveBeenCalled();
  });
});

describe("buildUniversalSpeechHelper", () => {
  it("compiles the published source for both architectures and joins them at the chosen path", async () => {
    const calls: { file: string; args: string[] }[] = [];
    const outputPath = path.join(folder(), "nested", "speech-helper");
    await buildUniversalSpeechHelper({ outputPath }, { execFileAsync: async (call) => { calls.push(call); return { stdout: "" }; } });
    const slices = calls.slice(0, 2).map((call) => call.args.at(-1)!);
    expect(calls).toEqual([
      { file: "swiftc", args: ["-O", "-target", "arm64-apple-macosx11.0", speechHelperSourcePath(), "-o", slices[0]] },
      { file: "swiftc", args: ["-O", "-target", "x86_64-apple-macosx11.0", speechHelperSourcePath(), "-o", slices[1]] },
      { file: "lipo", args: ["-create", ...slices, "-output", outputPath] },
    ]);
    expect(slices[0]).not.toBe(slices[1]);
  });
});
