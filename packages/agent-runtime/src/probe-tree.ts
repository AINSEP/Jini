/** @module probe-tree
 * Stops a metadata probe together with the helpers it started (MCP servers, a browser).
 */
import { ChildProcess } from 'node:child_process';
import { signalChildProcessTree } from '@jini-ai/platform/process';

/** @returns Whether the child has exited or was ended by a signal. */
function hasEnded(child: Pick<ChildProcess, 'exitCode' | 'signalCode'>): boolean {
  return child.exitCode != null || child.signalCode != null;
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
  { ownGroup = false, signalProcess = process.kill }: { ownGroup?: boolean; signalProcess?: typeof process.kill } = {},
): void {
  if (!child || hasEnded(child)) return;
  if (ownGroup && child.pid !== undefined && child.pid > 1) {
    try {
      signalProcess(-child.pid, signal);
      return;
    } catch { /* No such group; the direct child is still ours to stop. */ }
  }
  if (child instanceof ChildProcess && child.pid !== undefined && child.pid > 1) {
    signalChildProcessTree({ pid: child.pid, signal, signalChild: () => { child.kill(signal); } });
    return;
  }
  child.kill(signal);
}
