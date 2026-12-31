import { traceIdsFromTraceparent } from "@jini-ai/core/contracts/observability";
import { fork } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

export class SqliteProcessInterruptedError extends Error {}

interface Timing { traceparent: string; startedAt: number; durationMs: number; failed: boolean }
type Reply<T> = ({ ok: true; value: T } | { ok: false; error: string }) & { timing?: Timing };
type ChildMessage<T> = Reply<T> | { ready: true };
const startupMs = 10_000;

/** Run synchronous SQLite in a process we can stop even inside a native SQLite call. */
export function runSqliteProcess<T>(name: string, request: unknown, timeoutMs: number, signal?: AbortSignal, measured?: (timing: Timing) => void): Promise<T> {
  signal?.throwIfAborted();
  const source = import.meta.url.endsWith(".ts");
  const entry = new URL(`./${name}.${source ? "ts" : "js"}`, import.meta.url);
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(entry), [], {
      execArgv: source ? ["--import", "tsx"] : [],
      // This child runs caller-written SQL, so it gets none of the host's environment (and none of its secrets).
      env: { TMPDIR: tmpdir(), NODE_OPTIONS: "", ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let response: Reply<T> | undefined;
    let failure: Error | undefined;
    const interrupt = (error: Error) => {
      failure ??= error;
      child.kill("SIGKILL");
    };
    const abort = () => interrupt(new SqliteProcessInterruptedError("SQLite operation interrupted because the call was cancelled."));
    let timer = setTimeout(() => interrupt(new SqliteProcessInterruptedError("The isolated SQLite process did not start within 10 seconds.")), startupMs);
    signal?.addEventListener("abort", abort, { once: true });
    child.on("message", (message: ChildMessage<T>) => {
      if (!("ready" in message)) {
        response = message;
        return;
      }
      clearTimeout(timer);
      if (failure) return;
      // Begin the caller's SQL budget once the runtime has loaded the child entry.
      timer = setTimeout(() => interrupt(new SqliteProcessInterruptedError(`SQLite operation interrupted after exceeding the ${timeoutMs} ms time limit.`)), timeoutMs);
      child.send(request as Parameters<typeof child.send>[0], (error) => {
        if (error) interrupt(new SqliteProcessInterruptedError("Could not send the operation to the isolated SQLite process."));
      });
    });
    child.on("error", () => interrupt(new SqliteProcessInterruptedError("Could not start or communicate with the isolated SQLite process.")));
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (failure) return reject(failure);
      if (code !== 0 || !response) {
        const hint = process.versions.electron ? " Check Electron's RunAsNode fuse and the unpacked child entry." : "";
        return reject(new SqliteProcessInterruptedError("The isolated SQLite process exited without a result." + hint));
      }
      if (response.timing) measured?.(response.timing);
      if (response.ok) return resolve(response.value);
      return reject(new Error(response.error));
    });
  });
}

export function handleSqliteProcess<Request, Result>(run: (request: Request) => Result | Promise<Result>): void {
  process.once("disconnect", () => process.exit(1));
  process.once("message", async (request: Request) => {
    const startedAt = Date.now();
    let reply: Reply<Result>;
    try {
      reply = { ok: true, value: await run(request) };
    } catch (error) {
      // log-safety-reviewed stored-error-text: Private reply to the parent process, which rethrows it to the SQL caller; nothing here logs it.
      reply = { ok: false, error: error instanceof Error ? error.message : "The SQLite operation failed." };
    }
    const parent = (request as { traceparent?: unknown })?.traceparent;
    if (typeof parent === "string" && traceIdsFromTraceparent({ traceparent: parent })) {
      reply.timing = { traceparent: parent, startedAt, durationMs: Math.max(0, Date.now() - startedAt), failed: !reply.ok };
    }
    process.send?.(reply, (error) => process.exit(error ? 1 : 0));
  });
  process.send?.({ ready: true });
}
