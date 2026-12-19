import type { ChildProcess } from 'node:child_process';

// A completed child can be collected even when a caller never requests cancellation.
const stops = new WeakMap<ChildProcess, () => Promise<void>>();

export function rememberChildStop(child: ChildProcess, stop: () => Promise<void>): void {
  stops.set(child, stop);
}

export function stopManagedChild(child: ChildProcess): Promise<void> | undefined {
  return stops.get(child)?.();
}
