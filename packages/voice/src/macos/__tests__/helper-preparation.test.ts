import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createNativeMacTranscriptionPort } from "../index.js";

const messages = {
  compilerMissing: "compiler missing", compilerFailed: () => "compiler failed", invalidOutput: () => "invalid",
  cannotTranscribe: ({ reason }: { reason: string }) => reason, recognitionFailed: ({ reason }: { reason: string }) => reason,
};

function folder(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "voice-prepare-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** A port whose compiler finishes when the test says so. */
function coldPort(prebuiltBinaryPath?: string) {
  const compiles: Array<{ succeed(): void; fail(): void }> = [];
  const execFileAsync = vi.fn(({ file, args }: { file: string; args: string[] }) => new Promise<{ stdout: string }>((resolve, reject) => {
    if (file !== "swiftc") return resolve({ stdout: '{"available":true}' });
    compiles.push({
      succeed: () => { writeFileSync(args.at(-1)!, ""); resolve({ stdout: "" }); },
      fail: () => reject(Object.assign(new Error("swiftc"), { code: "ENOENT" })),
    });
  }));
  const port = createNativeMacTranscriptionPort(
    { binaryPath: path.join(folder(), "helper"), prebuiltBinaryPath, messages, tempFilePrefix: "voice-" },
    { execFileAsync },
  );
  return { port, compiles, execFileAsync };
}

describe("preparing the speech helper at start", () => {
  it("compiles once for every caller and says it is getting ready meanwhile", async () => {
    const { port, compiles, execFileAsync } = coldPort();
    expect(port.readiness!()).toBe("not-prepared");
    const prepared = port.prepare!();
    expect(port.readiness!()).toBe("getting-ready");
    const [again, available] = [port.prepare!(), port.isAvailable()];
    await vi.waitFor(() => expect(compiles).toHaveLength(1));
    expect(port.readiness!()).toBe("getting-ready");
    compiles[0]!.succeed();
    await expect(Promise.all([prepared, again])).resolves.toEqual([{ ready: true }, { ready: true }]);
    await expect(available).resolves.toMatchObject({ available: true });
    expect(port.readiness!()).toBe("ready");
    expect(execFileAsync.mock.calls.filter(([call]) => call.file === "swiftc")).toHaveLength(1);
  });

  it("can be tried again after a failed compile", async () => {
    const { port, compiles } = coldPort();
    const first = port.prepare!();
    await vi.waitFor(() => expect(compiles).toHaveLength(1));
    compiles[0]!.fail();
    await expect(first).resolves.toEqual({ ready: false, reason: "compiler missing" });
    expect(port.readiness!()).toBe("failed");
    const second = port.prepare!();
    expect(port.readiness!()).toBe("getting-ready");
    await vi.waitFor(() => expect(compiles).toHaveLength(2));
    compiles[1]!.succeed();
    await expect(second).resolves.toEqual({ ready: true });
    expect(port.readiness!()).toBe("ready");
  });

  it("has nothing to prepare with a prebuilt helper, and says when it cannot be run", async () => {
    const binary = path.join(folder(), "speech-helper");
    writeFileSync(binary, "");
    chmodSync(binary, 0o755);
    const { port, execFileAsync } = coldPort(binary);
    expect(port.readiness!()).toBe("ready");
    await expect(port.prepare!()).resolves.toEqual({ ready: true });
    expect(execFileAsync).not.toHaveBeenCalled();

    const missing = coldPort(path.join(folder(), "absent")).port;
    await expect(missing.prepare!()).resolves.toEqual({ ready: false, reason: "prebuilt-helper-missing" });
    expect(missing.readiness!()).toBe("failed");
  });
});
