/**
 * Node-native binding of the local on-device recognizer (`./mac-on-device-transcriber.js`):
 * the real `fs`, `execFile`, temp-file naming and the published Swift helper source
 * (`./speech-helper.swift`), with the host's helper binary path, error wording and temp-file prefix
 * injected.
 *
 * **Zero downloaded model data.** The helper links `Speech`/`SFSpeechRecognizer` against the
 * speech models macOS ships with the OS; nothing is fetched at install or first run. whisper.cpp
 * was rejected for its ~75MB model download — this path adds none.
 *
 * **No silent network fallback.** Every request the helper builds sets
 * `requiresOnDeviceRecognition = true` (`./speech-helper.swift`). If on-device assets are
 * not installed for the recognizer's locale, `SFSpeechRecognizer` does not silently use the network
 * instead — it fails the request, and this module surfaces that failure as `available: false` / a
 * rejected `transcribe()` rather than papering over it. Silently transcribing over the network would
 * defeat the entire point (a local-first host; browser speech recognition uploads audio to a
 * vendor's servers) and the caller would have no way to know it happened, so "on-device
 * unavailable" is a reportable stop condition, never a fallback trigger.
 *
 * Helper spike history: synthesized speech first proved this subprocess approach. Its initial
 * semaphore-based CLI starved the main queue's XPC callbacks and timed out on every run at the
 * 30s ceiling; the Swift helper pumps the run loop instead. Keep its 15s authorization budget and
 * its recognition budget, which grows with the recording (30s to 300s), and never replace the loop with a blocking main-thread semaphore.
 *
 * The compiled helper binary is never committed — the recognizer lazily runs `swiftc` against the
 * source the first time it is needed and caches the binary by source hash under the host's cache.
 * A machine with no `swiftc` simply reports `unavailable` instead of failing to install.
 *
 * Wiring: the host injects `binaryPath` (computed in the host exactly where its cache has always
 * lived; moving this module must not move that cache), `messages` and `tempFilePrefix`.
 */
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import {
  createMacOnDeviceTranscriptionPort as createMacPort, ensureHelperCompiled,
  type MacTranscriberDeps, type MacTranscriberMessages,
} from "./mac-on-device-transcriber.js";
import type { TranscriptionPort, TranscriptionPreparation, TranscriptionReadiness } from "../index.js";
import type { SpawnHelperStream } from "./speech-stream.js";
import { unavailablePort } from "./transcription-port.js";
// ESM has no synchronous import; createRequire preserves lazy loading of the native Node adapters.
const require = createRequire(import.meta.url);

export interface NativeMacTranscriberConfig {
  /** Nominal path for the compiled helper. Jini inserts a cache directory keyed by the
   * Swift source hash so source changes select a new binary. */
  binaryPath: string;
  /**
   * A helper the app built and signed while packaging. Used as it is: never compiled and never
   * written to. If it is missing or not executable the port is unavailable, with the reason
   * `prebuilt-helper-missing` or `prebuilt-helper-not-executable`.
   */
  prebuiltBinaryPath?: string | undefined;
  messages: MacTranscriberMessages;
  /** Basename prefix of each temporary WAV under `os.tmpdir()`, before a random UUID. */
  tempFilePrefix: string;
}

/**
 * Resolve the published Swift asset only when macOS speech is constructed: the same file the
 * `./macos/speech-helper.swift` export names (the build copies it beside this module).
 * @complexity O(1).
 * The current package exports `./macos/speech-helper.swift` and copies it beside this module.
 */
export function speechHelperSourcePath(): string {
  return fileURLToPath(new URL("./speech-helper.swift", import.meta.url));
}

type StageSwiftSource = (required: { sourcePath: string; destination: string }) => Promise<void>;

function bindHelperProcess({ sourcePath, exec, stage }: {
  sourcePath: string;
  exec: MacTranscriberDeps["execFileAsync"];
  stage: StageSwiftSource;
}): MacTranscriberDeps["execFileAsync"] {
  const archived = sourcePath.split(path.sep).some(segment => segment.endsWith(".asar"));
  if (!archived) return exec;
  return async ({ file, args }) => {
    const [opt, source, outputFlag, output] = args;
    if (opt !== "-O" || source !== sourcePath || outputFlag !== "-o" || output === undefined) {
      return exec({ file, args });
    }
    // Electron can read the virtual path, but swiftc is a separate process. Stage the source
    // within the same versioned, writable cache that holds the binary, before compiling it.
    // Use the compiler's actual output so the staging path also follows host overrides.
    const destination = `${output}.swift`;
    await stage({ sourcePath, destination });
    return exec({ file, args: [opt, destination, ...args.slice(2)] });
  };
}

/** Bind Node's native signatures without running recognition. @complexity O(1). */
function realDependencies({ binaryPath, sourcePath, messages, tempFilePrefix }: NativeMacTranscriberConfig & { sourcePath: string },
  fs: typeof import("node:fs"),
): MacTranscriberDeps {
  // Requiring inside the factory keeps non-macOS hosts from loading the process/promisify
  // adapters at module import; resolveTranscriptionPort selects platform eligibility first.
  const { execFile, spawn }: typeof import("node:child_process") = require("node:child_process");
  const { promisify }: typeof import("node:util") = require("node:util");
  const execFileAsync = promisify(execFile);
  return {
    fs: {
      existsSync: ({ path }) => fs.existsSync(path),
      mkdirSync: ({ path }, { recursive = false } = {}) => fs.mkdirSync(path, { recursive }),
      writeFileSync: ({ path, data }) => fs.writeFileSync(path, data),
      rmSync: ({ path }, { force = false } = {}) => fs.rmSync(path, { force }),
    },
    // No `spawnSync` adapter: the helper is compiled through `execFileAsync`, and the deps'
    // `spawnSync` is deprecated and never called.
    execFileAsync: bindHelperProcess({
      sourcePath,
      exec: ({ file, args }) => execFileAsync(file, args),
      stage: async ({ sourcePath, destination }) => {
        try {
          await fs.promises.writeFile(destination, await fs.promises.readFile(sourcePath));
        } catch (cause) {
          // An absent source is a packaging error, not a missing compiler (both can be ENOENT).
          throw Object.assign(new Error("Could not stage the bundled Swift speech helper.", { cause }), {
            stderr: "Could not copy the bundled Swift speech helper into the host cache.",
          });
        }
      },
    }),
    // The helper's stderr is framework noise; only its protocol on stdout is read.
    spawnStream: ({ file, args }) => spawn(file, args, { stdio: ["pipe", "pipe", "ignore"] }) as unknown as ReturnType<SpawnHelperStream>,
    sourcePath, binaryPath, compilerPath: "swiftc", locale: "en-US", messages,
    tempFilePath: () => path.join(os.tmpdir(), `${tempFilePrefix}${crypto.randomUUID()}.wav`),
  };
}

/** A source change selects a new binary. */
function hashedBinary(binaryPath: string, hash: string): string {
  return path.join(path.dirname(binaryPath), hash, path.basename(binaryPath));
}

const logger = createConsoleLogger({ prefix: "[voice]" });

/** The reason code reaches the person; the class of failure is kept for whoever packaged the app. */
function logHelperProblem({ error, step }: { error: unknown; step: string }): void {
  logger.warn({ message: `Could not ${step}` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

async function prebuiltHelperProblem({ fs, file }: { fs: typeof import("node:fs"); file: string }) {
  const found = await orFallback({ work: () => fs.promises.stat(file), fallback: undefined, step: "find the prebuilt speech helper" }, { observe: logHelperProblem });
  if (!found?.isFile()) return "prebuilt-helper-missing";
  const runnable = await orFallback({
    work: () => fs.promises.access(file, fs.constants.X_OK).then(() => true), fallback: false, step: "run the prebuilt speech helper",
  }, { observe: logHelperProblem });
  return runnable ? undefined : "prebuilt-helper-not-executable";
}

/** Run the app's own binary. Reporting it as already present keeps the compiler from ever running. */
function prebuiltPort({ deps, file }: { deps: MacTranscriberDeps; file: string }): TranscriptionPort {
  return createMacPort({
    ...deps,
    binaryPath: file,
    fs: {
      existsSync: () => true,
      mkdirSync: (args, options) => deps.fs.mkdirSync(args, options),
      writeFileSync: (args) => deps.fs.writeFileSync(args),
      rmSync: (args, options) => deps.fs.rmSync(args, options),
    },
  });
}

/**
 * Construct on-device recognition with host policy and optional injected ports.
 * Keep realDependencies separate so a caller can override only the few ports it needs
 * while every omitted dependency still follows the production path. Call only on darwin;
 * resolveTranscriptionPort decides platform eligibility before reaching this factory.
 * @complexity O(1) to construct; native compilation/recognition happens only when used.
 */
export function createNativeMacTranscriptionPort(config: NativeMacTranscriberConfig, overrides: Partial<MacTranscriberDeps> = {}): TranscriptionPort {
  // A prebuilt helper has nothing to compile.
  let readiness: TranscriptionReadiness = config.prebuiltBinaryPath === undefined ? "not-prepared" : "ready";
  const onReadiness = (next: TranscriptionReadiness) => { readiness = next; };
  const sourcePath = overrides.sourcePath ?? speechHelperSourcePath();
  const binaryPath = overrides.binaryPath ?? config.binaryPath;
  const fs: typeof import("node:fs") = require("node:fs");
  const deps = { ...realDependencies({ ...config, sourcePath, binaryPath }, fs), onReadiness, ...overrides };

  async function cachedPort(): Promise<TranscriptionPort> {
    const prebuilt = config.prebuiltBinaryPath;
    if (prebuilt !== undefined) {
      const reason = await prebuiltHelperProblem({ fs, file: prebuilt });
      if (reason === undefined) return prebuiltPort({ deps, file: prebuilt });
      onReadiness("failed");
      return unavailablePort({ reason, message: (input) => deps.messages.cannotTranscribe(input) });
    }
    let source: Buffer;
    try {
      source = await fs.promises.readFile(sourcePath);
    } catch {
      const reason = deps.messages.compilerFailed({ stderr: "Could not read the bundled Swift speech helper." });
      onReadiness("failed");
      return unavailablePort({ reason, message: (input) => deps.messages.cannotTranscribe(input) });
    }
    // A host upgrade can change the bundled Swift bytes without changing either configured path.
    const hash = crypto.createHash("sha256").update(source).digest("hex");
    return createMacPort({ ...deps, sourcePath, binaryPath: hashedBinary(binaryPath, hash) });
  }

  async function prepare(): Promise<TranscriptionPreparation> {
    const prebuilt = config.prebuiltBinaryPath;
    if (prebuilt !== undefined) {
      const reason = await prebuiltHelperProblem({ fs, file: prebuilt });
      onReadiness(reason === undefined ? "ready" : "failed");
      return reason === undefined ? { ready: true } : { ready: false, reason };
    }
    // Set before the first await, so a host reading right after this call sees it.
    onReadiness("getting-ready");
    return compileNow();
  }

  async function compileNow(): Promise<TranscriptionPreparation> {
    const source = await orFallback({ work: () => fs.promises.readFile(sourcePath), fallback: undefined, step: "read the speech helper source" }, { observe: logHelperProblem });
    if (!source) {
      onReadiness("failed");
      return { ready: false, reason: deps.messages.compilerFailed({ stderr: "Could not read the bundled Swift speech helper." }) };
    }
    const hash = crypto.createHash("sha256").update(source).digest("hex");
    const compiled = await ensureHelperCompiled({ ...deps, sourcePath, binaryPath: hashedBinary(binaryPath, hash) });
    return compiled.ok ? { ready: true } : { ready: false, reason: compiled.error };
  }

  return {
    prepare,
    readiness: () => readiness,
    isAvailable: async () => (await cachedPort()).isAvailable(),
    transcribe: async (input) => (await cachedPort()).transcribe(input),
    openStream: async (input) => (await cachedPort()).openStream?.(input),
  };
}
