import type { ComputerSnapshot, ComputerTarget } from './contracts.js';
import type { ComputerUseDriver } from './driver.js';
import { requiresComputerHandoff } from './policy.js';

/** Rejects with the signal's reason, so a stopped session ends the wait at once. */
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

/**
 * Polls until an element label contains `label`. Always reads at least once, however short the timeout.
 * A protected snapshot ends a strict wait, or is held internally until the next poll when enabled.
 * The caller must still check the final snapshot with `requiresComputerHandoff`.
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
    if (lastProtected) {
      if (!waitThroughProtectedScreens) return lastProtected;
    } else if (snapshot.elements.some((item) => item.label.toLowerCase().includes(search))) {
      return snapshot;
    }
    const remaining = deadline - performance.now();
    if (remaining > 0) await pause(Math.min(200, remaining), signal);
  } while (performance.now() < deadline);
  // When the latest screen is still protected, let the caller hand control back.
  if (lastProtected) return lastProtected;
  throw new Error('Timed out waiting for the accessibility label.');
}
