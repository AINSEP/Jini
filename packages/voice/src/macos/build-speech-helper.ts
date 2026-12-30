/**
 * @file Compiles the published Swift speech helper into one universal (arm64 and x86_64) binary,
 * for an app to run while it packages. The app signs the result and passes its path as
 * `prebuiltBinaryPath`, so a Mac without Apple's developer tools still has on-device speech.
 * Jini ships only the source.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { speechHelperSourcePath } from "./native-mac-transcriber.js";

// The oldest macOS that runs Apple silicon, used for both slices so they behave alike.
const TARGETS = ["arm64-apple-macosx11.0", "x86_64-apple-macosx11.0"];

export interface BuildSpeechHelperDeps {
  execFileAsync?: (args: { file: string; args: string[] }) => Promise<unknown>;
}

const runFile = promisify(execFile);

/** Writes the universal helper to `outputPath`. Needs `swiftc` and `lipo` on the build machine. */
export async function buildUniversalSpeechHelper(
  { outputPath }: { outputPath: string },
  { execFileAsync = ({ file, args }) => runFile(file, args) }: BuildSpeechHelperDeps = {},
): Promise<void> {
  const work = await mkdtemp(path.join(os.tmpdir(), "speech-helper-"));
  try {
    const slices: string[] = [];
    for (const target of TARGETS) {
      const slice = path.join(work, target);
      await execFileAsync({ file: "swiftc", args: ["-O", "-target", target, speechHelperSourcePath(), "-o", slice] });
      slices.push(slice);
    }
    await mkdir(path.dirname(outputPath), { recursive: true });
    await execFileAsync({ file: "lipo", args: ["-create", ...slices, "-output", outputPath] });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
