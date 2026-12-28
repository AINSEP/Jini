/** Node script entry point. Resolve its path without importing it. Only the supervisor owns the parent IPC channel.
 * A wrapped command shares our POSIX group and inherits ordinary stdin/stdout/stderr.
 * Direct-spawn clients instead supply their group id so they receive native spawn errors.
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { readProcessEnvironment } from "../windows-system-tools.js";
import { killWindowsTree, listDescendantPids, signalPids } from "./tree.js";

const [mode, target, ...args] = process.argv.slice(2);
const windows = process.platform === "win32";
const group = mode === "guard" ? Number(target) : process.pid;

function parentGone(): void {
  if (group > 1) {
    try {
      if (windows) killWindowsTree(group);
      else {
        // List descendants while the leader still parents them, then kill the group, which may include us.
        signalPids({ pids: listDescendantPids({ pid: group }), signal: "SIGKILL" });
        process.kill(-group, "SIGKILL");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  process.exit(1);
}

function supervise(env = readProcessEnvironment()): void {
  if (!target) process.exit(1);
  if (!process.connected) parentGone();
  process.once("disconnect", parentGone);
  if (mode === "guard") {
    // Explicit disarm on target exit prevents a later disconnect signalling a recycled pid.
    process.once("message", () => process.exit(0));
    process.send?.("ready", error => {
      // A dying parent can close IPC between the connected check and this write.
      if (error) parentGone();
    });
  } else {
    delete env.JINI_WATCH_PARENT;
    const command = spawn(target, args, { stdio: "inherit", windowsHide: true, windowsVerbatimArguments: mode === "verbatim" });
    command.once("error", error => {
      createConsoleLogger({ prefix: "" }).error({ message: "Could not spawn supervised command" }, { error });
      process.exit(127);
    });
    command.once("exit", (code, signal) => {
      if (signal && !windows) process.kill(process.pid, signal);
      else process.exit(code ?? 1);
    });
  }
}

/** True when Node runs this file as its script. launch.ts always passes the path as argv[1]. */
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  const self = fileURLToPath(import.meta.url);
  if (resolve(entry) === self) return true;
  try {
    return realpathSync(entry) === realpathSync(self);
  } catch {
    return false;
  }
}

// The package exports this path so hosts can resolve it. Importing the module, as the packed-install
// probe does for every subpath, must not supervise the importer or exit it.
if (isEntryPoint()) supervise();
