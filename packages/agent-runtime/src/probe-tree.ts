/** @module probe-tree
 * Stops a metadata probe together with the helpers it started (MCP servers, a browser).
 */
import { ChildProcess } from 'node:child_process';
import { signalChildProcessTree } from '@jini-ai/platform/process';

export const probeStops = new WeakMap<object, 'host' | 'timeout'>();

/** @returns Whether the child has exited or was ended by a signal. */
function hasEnded(child: Pick<ChildProcess, 'exitCode' | 'signalCode'>): boolean {
  return child.exitCode != null || child.signalCode != null;
}

/** @returns Whether the child has a pid that names one process: never 0, 1 or an unspawned child. */
function hasSignalablePid<Child extends Pick<ChildProcess, 'pid'>>(child: Child): child is Child & { pid: number } {
  return child.pid !== undefined && child.pid > 1;
}

/** @returns Whether the process group led by `pid` took the signal. */
function signalGroup(
  { pid, signal, signalProcess }: { pid: number; signal: NodeJS.Signals; signalProcess: typeof process.kill },
): boolean {
  try {
    signalProcess(-pid, signal);
    return true;
  } catch { return false; /* No such group; the direct child is still ours to stop. */ }
}

/** Signals the child itself, sweeping its descendants first when it is a real spawned process. */
function signalChildAndDescendants(
  { child, signal }: { child: Pick<ChildProcess, 'pid' | 'kill'>; signal: NodeJS.Signals },
): void {
  if (child instanceof ChildProcess && hasSignalablePid(child)) {
    signalChildProcessTree({ pid: child.pid, signal, signalChild: () => { child.kill(signal); } });
    return;
  }
  child.kill(signal);
}

/**
 * Signals the probe's process group or sweeps its descendants when it shares the host's group.
 * Does nothing once the child has been reaped: its pid may already belong to another process.
 *
 * @param required - The probe child (absent when the spawn failed) and the signal to send.
 * @param optional - `ownGroup` must be true only for a POSIX child spawned `detached`;
 * `signalProcess` is the group-signal port.
 */
export function killProbeTree(
  { child, signal }: { child: Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'> | undefined; signal: NodeJS.Signals },
  { ownGroup = false, signalProcess = process.kill, timedOut }: { timedOut?: boolean; ownGroup?: boolean; signalProcess?: typeof process.kill } = {},
): void {
  if (!child || hasEnded(child)) return;
  rememberStop(child, timedOut ? 'timeout' : 'host');
  if (ownGroup && hasSignalablePid(child) && signalGroup({ pid: child.pid, signal, signalProcess })) return;
  signalChildAndDescendants({ child, signal });
}

function rememberStop(child: object, reason: 'timeout' | 'host') {
  if (!probeStops.has(child)) probeStops.set(child, reason);
}
