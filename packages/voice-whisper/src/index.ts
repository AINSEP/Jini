import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import type { TranscriptionPort } from "@jini-ai/voice";

const runWhisper = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 120_000;

export interface WhisperTranscriptionOptions {
  /** Path to a locally installed whisper.cpp CLI executable. */
  executablePath: string;
  /** Path to a locally installed whisper.cpp model. */
  modelPath: string;
  /** Whisper language code, or "auto" for language detection. Defaults to "en". */
  language?: string;
  timeoutMs?: number;
}

/** Recognize a complete WAV using a host-supplied whisper.cpp installation. */
export function createWhisperTranscriptionPort(options: WhisperTranscriptionOptions): TranscriptionPort {
  const executable = resolve(options.executablePath);
  const model = resolve(options.modelPath);
  const language = options.language ?? "en";
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async isAvailable() {
      try {
        await Promise.all([access(executable, constants.X_OK), access(model, constants.R_OK)]);
        return { available: true };
      } catch {
        // Probing only checks local installation and never starts the recognizer.
        return { available: false, reason: "whisper-installation-unavailable" };
      }
    },
    async transcribe({ wavBuffer }) {
      const started = performance.now();
      // Each request owns its input and output so concurrent turns cannot overwrite one another.
      const directory = await mkdtemp(join(tmpdir(), "jini-whisper-"));
      try {
        const input = join(directory, "input.wav");
        const output = join(directory, "transcript");
        await writeFile(input, wavBuffer);
        await runWhisper(executable, ["-m", model, "-f", input, "-l", language, "-otxt", "-of", output], {
          timeout,
          windowsHide: true,
        });
        const text = (await readFile(`${output}.txt`, "utf8")).trim();
        return { text, elapsedMs: performance.now() - started };
      } finally {
        // Both failed and successful recognitions can leave private audio on disk.
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
