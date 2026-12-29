import { execFileSync } from "node:child_process";
// The child supervisor imports this module at startup, so load only the process contracts.
import { collectProcessTreePids, type ProcessControlPort, type StopProcessesResult } from "@jini-ai/core/contracts/runtime/process";
import { windowsSystemTool } from "../windows-system-tools.js";

export interface TreeStopOptions {
  platform?: NodeJS.Platform;
  signalProcess?: typeof process.kill;
  execFileSync?: (file: string, args: readonly string[], options: { stdio: "ignore" }) => unknown;
}

/**
 * Live POSIX descendants of `pid`, including children that started their own process group (tool
 * shells and test runners do). Synchronous for exit and parent-death paths. O(p) live processes.
 */
export function listDescendantPids({ pid }: { pid: number }, {
  readTable = () => String(execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })),
}: { readTable?: () => string } = {}): number[] {
  let table: string;
  try { table = readTable(); }
  catch (error) {
    // Without a process table the group signal still applies.
    process.emitWarning(`Could not list child processes: ${String(error)}`);
    return [];
  }
  const processes = table.split("\n").flatMap(line => {
    const [child, ppid] = line.trim().split(/\s+/).map(Number);
    return child && ppid !== undefined ? [{ pid: child, ppid, command: "" }] : [];
  });
  return collectProcessTreePids({ processes, rootPids: [pid] }).filter(found => found !== pid && found !== process.pid);
}

/** Signal each pid that is still alive. One that already exited or refuses never stops the rest. */
export function signalPids(
  { pids, signal }: { pids: Iterable<number>; signal: NodeJS.Signals },
  { signalProcess = process.kill }: { signalProcess?: typeof process.kill } = {},
): void {
  for (const pid of pids) {
    try { signalProcess(pid, signal); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") process.emitWarning(String(error));
    }
  }
}

export function killWindowsTree(pid: number, run: TreeStopOptions["execFileSync"] = execFileSync): void {
  // Resolve the OS copy directly so a same-named file in cwd cannot be executed.
  run(windowsSystemTool({ relativePath: ["taskkill.exe"] }), ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
}

/** Signal a live child that shares the host's process group. Snapshot its POSIX descendants
 * before stopping the child so they remain identifiable after the OS reparents them. */
export function signalChildProcessTree({ pid, signal, signalChild }: {
  pid: number; signal: NodeJS.Signals; signalChild: () => void;
}): void {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) throw new RangeError('Invalid child pid');
  if (process.platform === 'win32') {
    try { killWindowsTree(pid); }
    catch (error) {
      process.emitWarning(`Could not stop the process tree: ${String(error)}`);
      signalChild();
    }
    return;
  }
  const descendants = listDescendantPids({ pid });
  try { signalChild(); }
  finally { signalPids({ pids: descendants, signal }); }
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
  // Snapshot first, then stop the group before waiting for enumeration.
  const snapshots = processes.listProcessSnapshots({}, {});
  // Request stop before the first await: even a parent exiting immediately starts tree teardown.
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
    // Windows has no group signal, so taskkill supplies the tree-stop escalation.
    // Windows has no POSIX group signal. Killing only the immediate launcher would
    // orphan its daemon; taskkill /T walks the entire descendant tree instead.
    if (closeStdin) {
      try {
        closeStdin();
        // Reuse the process port's existing 5s grace before any forced Windows termination.
        if (await processes.waitForProcessExit({ pid })) return;
      } catch { /* A broken pipe cannot request shutdown; escalate to the whole tree. */ }
    }
    try { killWindowsTree(pid, options.execFileSync); }
    catch { kill(); }
  } });
}
