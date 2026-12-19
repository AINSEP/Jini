/** Node script entry point. Resolve its path without importing it. Only the supervisor owns the parent IPC channel.
 * A wrapped command shares our POSIX group and inherits ordinary stdin/stdout/stderr.
 * Direct-spawn clients instead supply their group id so they receive native spawn errors.
 */
import { spawn } from "node:child_process";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { readProcessEnvironment } from "../windows-system-tools.js";
import { killWindowsTree } from "./tree.js";

const [mode, target, ...args] = process.argv.slice(2);
const windows = process.platform === "win32";
const group = mode === "guard" ? Number(target) : process.pid;

function parentGone(): void {
  if (group > 1) {
    try {
      if (windows) killWindowsTree(group);
      else process.kill(-group, "SIGKILL");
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

supervise();
