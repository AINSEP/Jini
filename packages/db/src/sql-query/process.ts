import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

/** Run synchronous SQLite in a process we can stop even inside a native SQLite call. */
export function runSqliteProcess<T>(name: string, request: unknown, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const source = import.meta.url.endsWith(".ts");
  const entry = new URL(`./${name}.${source ? "ts" : "js"}`, import.meta.url);
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(entry), [], {
      execArgv: source ? ["--import", "tsx"] : [],
      env: { ...process.env, NODE_OPTIONS: "", ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let response: Reply<T> | undefined;
    let failure: Error | undefined;
    const interrupt = (error: Error) => {
      failure ??= error;
      child.kill("SIGKILL");
    };
    const abort = () => interrupt(new Error("SQLite operation interrupted because the call was cancelled."));
    const timer = setTimeout(() => interrupt(new Error(`SQLite operation interrupted after exceeding the ${timeoutMs} ms time limit.`)), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    child.once("message", (message) => { response = message as Reply<T>; });
    child.on("error", () => interrupt(new Error("Could not start or communicate with the isolated SQLite process.")));
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (failure) return reject(failure);
      if (code !== 0 || !response) return reject(new Error("The isolated SQLite process exited without a result. Electron must enable its RunAsNode fuse."));
      if (response.ok) return resolve(response.value);
      reject(new Error(response.error));
    });
    child.send(request as Parameters<typeof child.send>[0], (error) => {
      if (error) interrupt(new Error("Could not send the operation to the isolated SQLite process."));
    });
  });
}

export function handleSqliteProcess<Request, Result>(run: (request: Request) => Result | Promise<Result>): void {
  process.once("disconnect", () => process.exit(1));
  process.once("message", async (request: Request) => {
    let reply: Reply<Result>;
    try {
      reply = { ok: true, value: await run(request) };
    } catch (error) {
      reply = { ok: false, error: error instanceof Error ? error.message : "The SQLite operation failed." };
    }
    process.send?.(reply, (error) => process.exit(error ? 1 : 0));
  });
}
