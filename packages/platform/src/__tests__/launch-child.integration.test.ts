import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { isProcessAlive } from "../process.js";

const fixture = fileURLToPath(new URL("../../fixtures/launch-parent.mjs", import.meta.url));

// Windows lacks POSIX group signals and SIGHUP. Its taskkill path is tested through the native port.
it.skipIf(process.platform === "win32").each([
  ["node", "SIGKILL"], ["wrap", "SIGKILL"], ["sibling", "SIGKILL"], ["opaque", "SIGHUP"], ["exit", "exit"],
] as const)("reaps a live %s grandchild within five seconds of parent %s", async (mode, cause) => {
  const parent = spawn(process.execPath, ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, fixture, mode], {
    stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  const exited = once(parent, "exit");
  let pid: number | undefined;
  try {
    const [line] = await once(parent.stdout!, "data", { signal: AbortSignal.timeout(5000) });
    pid = Number(String(line).trim());
    expect(Number.isSafeInteger(pid) && pid > 1).toBe(true);
    expect(isProcessAlive(pid)).toBe(true);
    if (cause === "exit") parent.send("quit");
    else expect(parent.kill(cause)).toBe(true);
    await vi.waitFor(() => expect(isProcessAlive(pid)).toBe(false), { timeout: 5000, interval: 40 });
    expect(await exited).toEqual(cause === "exit" ? [0, null] : cause === "SIGHUP" ? [129, null] : [null, "SIGKILL"]);
  } finally {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill("SIGKILL");
    if (pid && pid > 1 && isProcessAlive(pid)) process.kill(pid, "SIGKILL");
  }
}, 12000);
