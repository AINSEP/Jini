import { spawn, type ChildProcessByStdio } from "node:child_process";
import { addAbortListener } from "node:events";
import { statSync } from "node:fs";
import type { Readable } from "node:stream";

export type BinaryCommandResult =
  | { ok: true; stdout: Uint8Array<ArrayBuffer> }
  | { ok: false; reason: "missing-binary" | "spawn-failed" | "io-failed" | "aborted" | "timeout" }
  | { ok: false; reason: "output-limit"; stream: "stdout" | "stderr" }
  | { ok: false; reason: "exit"; code: number | null; signal: NodeJS.Signals | null };

interface BinaryCommand {
  command: string;
  args: readonly string[];
  env: Readonly<NodeJS.ProcessEnv>;
  cwd?: string;
}

interface BinaryCommandOptions {
  maxStdoutBytes: number;
  maxStderrBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

type BinaryFailure = Extract<BinaryCommandResult, { ok: false }>;
type PipedChild = ChildProcessByStdio<null, Readable, Readable>;

function assertByteLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("Output caps must be non-negative safe integers.");
}

function assertDeadline(timeoutMs: number): void {
  // Node clamps out-of-range delays to 1 ms.
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("Command timeout must be within the supported timer range.");
  }
}

function spawnDirect({ command, args, env, cwd }: BinaryCommand): PipedChild {
  // Node accepts inherited properties and otherwise forwards NODE_V8_COVERAGE implicitly.
  // An own undefined value blocks that default without injecting an env entry.
  const childEnv: NodeJS.ProcessEnv = Object.assign(Object.create(null), { NODE_V8_COVERAGE: undefined }, env);
  return spawn(command, [...args], { cwd, env: childEnv, shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
}

function hasWorkingDirectory(cwd: string | undefined): boolean {
  if (cwd === undefined) return true;
  try {
    return statSync(cwd).isDirectory();
  } catch {
    return false;
  }
}

function launchFailure(error: NodeJS.ErrnoException, cwd: string | undefined): BinaryFailure {
  // ENOENT also describes a missing working directory. Only command lookup enables a fallback.
  return error.code === "ENOENT" && hasWorkingDirectory(cwd)
    ? { ok: false, reason: "missing-binary" }
    : { ok: false, reason: "spawn-failed" };
}

function stopChild(child: PipedChild): void {
  try {
    // A child that already exited can still have descendants keeping the pipes open.
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  } finally {
    child.stdout.destroy();
    child.stderr.destroy();
  }
}

function commandOutput(child: PipedChild, chunks: readonly Buffer[], length: number): BinaryCommandResult {
  // A closed pipe can be destroyed before EOF. Both must have drained for success.
  if (!child.stdout.readableEnded || !child.stderr.readableEnded) return { ok: false, reason: "io-failed" };
  try {
    // Avoid returning Buffer's shared backing slab.
    const stdout = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      stdout.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, stdout };
  } catch {
    return { ok: false, reason: "io-failed" };
  }
}

function monitorChild(child: PipedChild, cwd: string | undefined, options: BinaryCommandOptions): Promise<BinaryCommandResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let length = 0;
    let diagnosticBytes = 0;
    let failure: BinaryFailure | undefined;
    const abort = options.signal && addAbortListener(options.signal, () => fail({ ok: false, reason: "aborted" }));
    const timer = setTimeout(() => fail({ ok: false, reason: "timeout" }), options.timeoutMs);

    function fail(result: BinaryFailure): void {
      // Latch before closing pipes, since killing can trigger other terminal events.
      if (failure) return;
      failure = result;
      chunks.length = 0;
      clearTimeout(timer);
      abort?.[Symbol.dispose]();
      try {
        stopChild(child);
      } catch {
        // Preserve the first cause if the OS rejects the signal. Still wait for exit.
      }
    }
    function onStdout(chunk: Buffer): void {
      // Data queued before pipe destruction must never be retained after failure.
      if (failure) return;
      if (chunk.byteLength > options.maxStdoutBytes - length) {
        return fail({ ok: false, reason: "output-limit", stream: "stdout" });
      }
      length += chunk.byteLength;
      chunks.push(chunk);
    }
    function onStderr(chunk: Buffer): void {
      if (failure) return;
      if (chunk.byteLength > options.maxStderrBytes - diagnosticBytes) {
        return fail({ ok: false, reason: "output-limit", stream: "stderr" });
      }
      diagnosticBytes += chunk.byteLength;
    }
    function onIoFailure(): void {
      fail({ ok: false, reason: "io-failed" });
    }
    const stdoutClosed = () => {
      // A disconnected pipe that never signaled EOF is an incomplete read.
      if (!child.stdout.readableEnded) onIoFailure();
    };
    const stderrClosed = () => {
      if (!child.stderr.readableEnded) onIoFailure();
    };
    function onChildError(error: NodeJS.ErrnoException): void {
      // An assigned PID separates launch failure from errors acting on a live child.
      if (child.pid === undefined) fail(launchFailure(error, cwd));
      else onIoFailure();
    }
    function onExit(code: number | null, signal: NodeJS.Signals | null): void {
      // An unsuccessful exit is terminal even when inherited descriptors delay EOF.
      if (code !== 0) fail({ ok: false, reason: "exit", code, signal });
    }
    function onClose(): void {
      clearTimeout(timer);
      abort?.[Symbol.dispose]();
      child.off("exit", onExit);
      child.off("error", onChildError);
      child.stdout.off("data", onStdout).off("error", onIoFailure).off("close", stdoutClosed);
      child.stderr.off("data", onStderr).off("error", onIoFailure).off("close", stderrClosed);
      const result = failure ?? commandOutput(child, chunks, length);
      chunks.length = 0;
      resolve(result);
    }

    child.on("error", onChildError);
    child.once("exit", onExit);
    // Child close follows both its exit (or spawn failure) and closure of owned pipes.
    child.once("close", onClose);
    child.stdout.on("error", onIoFailure).once("close", stdoutClosed).on("data", onStdout);
    child.stderr.on("error", onIoFailure).once("close", stderrClosed).on("data", onStderr);
  });
}

/** Capture bounded raw stdout from a direct executable with literal arguments and a host-owned environment.
 * The host selects a trusted native executable or an executable with an explicit interpreter.
 * Invalid limits reject with RangeError. Process failures return only typed reasons. */
export async function execFileBytes(input: BinaryCommand, options: BinaryCommandOptions): Promise<BinaryCommandResult> {
  assertByteLimit(options.maxStdoutBytes);
  assertByteLimit(options.maxStderrBytes);
  assertDeadline(options.timeoutMs);
  if (options.signal?.aborted) return { ok: false, reason: "aborted" };
  let child: PipedChild;
  try {
    child = spawnDirect(input);
  } catch {
    // Synchronous validation errors can include caller-supplied values.
    return { ok: false, reason: "spawn-failed" };
  }
  return monitorChild(child, input.cwd, options);
}
