import { reportShellFailure } from "./shell-failure-log.js";

/** Keep each bus's Set and lifetime; disposal affects subsequent publishes. */
export function subscribeToShellListeners<Listener>(
  { listeners, listener }: { listeners: Set<Listener>; listener: Listener },
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Snapshot before delivery so reentrant subscriptions and removals affect the next publish.
 * @complexity O(n) time and snapshot space for n listeners; each failure is isolated. */
export function notifyShellListeners<Args extends unknown[]>(
  { listeners, args, message }: { listeners: ReadonlySet<(...args: Args) => void>; args: [...Args]; message: string },
): void {
  for (const listener of [...listeners]) {
    try {
      listener(...args);
    } catch (error) {
      reportShellFailure({ message, error });
    }
  }
}
