/** @module probe-tree
 * Stops a metadata probe together with the helpers it started (MCP servers, a browser).
 */
import type { ChildProcess } from 'node:child_process';

/** @returns Whether the child has exited or was ended by a signal. */
function hasEnded(child: Pick<ChildProcess, 'exitCode' | 'signalCode'>): boolean {
  return child.exitCode != null || child.signalCode != null;
}

/**
 * Signals the probe's process group, or only the child when it does not lead one (Windows).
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
  child.kill(signal);
}
