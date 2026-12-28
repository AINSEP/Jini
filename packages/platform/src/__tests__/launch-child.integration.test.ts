import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { isProcessAlive, launchChild, SupervisorStartupError } from "../process.js";

const fixture = fileURLToPath(new URL("../../fixtures/launch-parent.mjs", import.meta.url));

// Windows lacks POSIX group signals and SIGHUP. Its taskkill path is tested through the native port.
it.skipIf(process.platform === "win32").each([
  ["node", "SIGKILL"], ["wrap", "SIGKILL"], ["sibling", "SIGKILL"], ["opaque", "SIGHUP"], ["exit", "exit"],
  // The grandchild leads its own process group, so a group signal alone never reaches it.
  ["escaped-wrap", "SIGKILL"], ["escaped-sibling", "SIGKILL"], ["escaped-opaque", "SIGTERM"], ["escaped-exit", "exit"],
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
    expect(await exited).toEqual(cause === "exit" ? [0, null] : cause === "SIGHUP" ? [129, null]
      : cause === "SIGTERM" ? [143, null] : [null, "SIGKILL"]);
  } finally {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill("SIGKILL");
    if (pid && pid > 1 && isProcessAlive(pid)) process.kill(pid, "SIGKILL");
  }
}, 12000);

async function withSupervisorPath(run: (path: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "process-supervisor-"));
  try {
    await run(join(directory, "custom.mjs"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function launchWithSupervisor(supervisorPath: string) {
  return launchChild({ command: process.execPath, args: ["-e", "process.stdin.resume()"] }, {
    wrapper: "sibling", supervisorPath,
  });
}

it("reports a missing supervisor path and leaves the native child running", async () => {
  await withSupervisorPath(async path => {
    const warnings: SupervisorStartupError[] = [];
    const recordWarning = (warning: Error) => {
      if (warning instanceof SupervisorStartupError) warnings.push(warning);
    };
    process.on("warning", recordWarning);
    const launched = launchWithSupervisor(path);
    try {
      await vi.waitFor(() => expect(warnings).toHaveLength(1));
      expect(warnings[0]).toMatchObject({ code: "SUPERVISOR_STARTUP_FAILED", supervisorPath: path });
      expect(warnings[0]!.message).toContain(`at "${path}" failed to start: exited before reporting ready`);
      expect(isProcessAlive(launched.pid!)).toBe(true);
      launched.child.stdin!.end();
      await expect(launched.exited).resolves.toEqual({ code: 0, signal: null });
    } finally {
      process.off("warning", recordWarning);
      await launched.stop({ graceMs: 100 });
    }
  });
});

it("uses a custom supervisor script and disarms it after normal child exit", async () => {
  await withSupervisorPath(async path => {
    const events = `${path}.events`;
    await writeFile(path, `
      import { appendFileSync } from "node:fs";
      const [mode, pid] = process.argv.slice(2);
      appendFileSync(${JSON.stringify(events)}, mode + " " + pid);
      process.once("message", message => {
        appendFileSync(${JSON.stringify(events)}, " " + message);
        process.exit(0);
      });
      process.send("ready");
    `);
    const launched = launchWithSupervisor(path);
    try {
      await vi.waitFor(async () => expect(await readFile(events, "utf8")).toBe(`guard ${launched.pid}`));
      launched.child.stdin!.end();
      await expect(launched.exited).resolves.toEqual({ code: 0, signal: null });
      await vi.waitFor(async () => expect(await readFile(events, "utf8")).toBe(`guard ${launched.pid} done`));
    } finally {
      await launched.stop({ graceMs: 100 });
    }
  });
});

it.skipIf(process.platform === "win32")("still kills the native child group when a ready supervisor exits", async () => {
  await withSupervisorPath(async path => {
    await writeFile(path, 'process.send("ready", () => process.exit(17));');
    const launched = launchWithSupervisor(path);
    try {
      await vi.waitFor(() => expect(launched.child.signalCode).toBe("SIGKILL"));
      await expect(launched.exited).resolves.toEqual({ code: null, signal: "SIGKILL" });
    } finally {
      await launched.stop({ graceMs: 100 });
    }
  });
});
