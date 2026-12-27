import type { ComputerSnapshot, ComputerTarget } from './contracts.js';
import type { ComputerUseDriver } from './driver.js';
import { requiresComputerHandoff } from './policy.js';

/** Rejects with the signal's reason, so a stopped session ends the wait at once. */
function pause(deadline: number, signal: AbortSignal) {
  const delay = Math.min(200, deadline - performance.now());
  // A slow read can use up the entire budget without leaving time for another poll.
  if (delay <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delay);
    signal.addEventListener('abort', abort, { once: true });
  });
}

/**
 * Polls until an element label contains `label`. Always reads at least once, however short the timeout.
 * With the default strict policy:
 * Every poll is checked for a protected screen, which ends the wait at once: the returned snapshot may then
 * lack the label, so the caller must check it with `requiresComputerHandoff` before using it.
 * With opt-in polling, intermediate protected snapshots stay internal and a final protected screen still hands off.
 */
export async function waitForLabel({ driver, target, label, timeoutMs, signal, waitThroughProtectedScreens = false }: {
  driver: ComputerUseDriver; target: ComputerTarget; label: string; timeoutMs: number; signal: AbortSignal;
  waitThroughProtectedScreens?: boolean;
}): Promise<ComputerSnapshot> {
  const deadline = performance.now() + timeoutMs;
  const search = label.toLowerCase();
  let lastProtected: ComputerSnapshot | undefined;
  do {
    const snapshot = await driver.snapshot(target, signal);
    signal.throwIfAborted();
    lastProtected = requiresComputerHandoff(snapshot) ? snapshot : undefined;
    // A protected poll cannot satisfy the label even if the requested text is visible.
    if (lastProtected && !waitThroughProtectedScreens) return lastProtected;
    if (!lastProtected && snapshot.elements.some((item) => item.label.toLowerCase().includes(search))) return snapshot;
    await pause(deadline, signal);
  } while (performance.now() < deadline);
  // When the latest screen is still protected, let the caller hand control back.
  if (lastProtected) return lastProtected;
  throw new Error('Timed out waiting for the accessibility label.');
}
