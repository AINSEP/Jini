import { execFileSync } from "node:child_process";
import { collectProcessTreePids, type ProcessControlPort, type StopProcessesResult } from "@jini-ai/core/contracts/runtime";
import { windowsSystemTool } from "../windows-system-tools.js";

export interface TreeStopOptions {
  platform?: NodeJS.Platform;
  signalProcess?: typeof process.kill;
  execFileSync?: (file: string, args: readonly string[], options: { stdio: "ignore" }) => unknown;
}

export function killWindowsTree(pid: number, run: TreeStopOptions["execFileSync"] = execFileSync): void {
  run(windowsSystemTool({ relativePath: ["taskkill.exe"] }), ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
}

interface TreePorts {
  listProcessSnapshots: ProcessControlPort["listProcessSnapshots"];
  collectProcessTreePids?: typeof collectProcessTreePids;
  stopProcesses(input: { pids: number[] }): Promise<StopProcessesResult>;
}

/** Start enumeration before signalling, then sweep descendants, including any in other groups. */
export async function stopProcessTree({ pid, processes, requestStop }: {
  pid: number;
  processes: TreePorts;
  requestStop: () => void | Promise<void>;
}): Promise<readonly number[]> {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) throw new RangeError("Invalid child pid");
  const snapshots = processes.listProcessSnapshots({}, {});
  const [, table] = await Promise.all([requestStop(), snapshots]);
  const collect = processes.collectProcessTreePids ?? collectProcessTreePids;
  const pids = collect({ processes: table, rootPids: [pid] });
  return (await processes.stopProcesses({ pids })).remainingPids;
}

/** Detached daemon shutdown. Ask synchronously, then let the host's process port confirm exit. */
export function stopDetachedProcessTree({ pid, processes, closeStdin, kill }: {
  pid: number;
  processes: ProcessControlPort;
  closeStdin?: (() => void) | undefined;
  kill: () => void;
}, options: TreeStopOptions = {}): Promise<readonly number[]> {
  return stopProcessTree({ pid, processes, async requestStop() {
    if ((options.platform ?? process.platform) !== "win32") {
      try { (options.signalProcess ?? process.kill)(-pid, "SIGTERM"); }
      catch { kill(); }
      return;
    }
    if (closeStdin) {
      try {
        closeStdin();
        if (await processes.waitForProcessExit({ pid })) return;
      } catch { /* A broken pipe cannot request shutdown. Escalate to the tree. */ }
    }
    try { killWindowsTree(pid, options.execFileSync); }
    catch { kill(); }
  } });
}
