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
 * Every poll is checked for a protected screen, which ends the wait at once: the returned snapshot may then
 * lack the label, so the caller must check it with `requiresComputerHandoff` before using it.
 */
export async function waitForLabel({ driver, target, label, timeoutMs, signal }: {
  driver: ComputerUseDriver; target: ComputerTarget; label: string; timeoutMs: number; signal: AbortSignal;
}): Promise<ComputerSnapshot> {
  const deadline = performance.now() + timeoutMs;
  const search = label.toLowerCase();
  do {
    const snapshot = await driver.snapshot(target, signal);
    if (requiresComputerHandoff(snapshot) || snapshot.elements.some((item) => item.label.toLowerCase().includes(search))) return snapshot;
    await pause(200, signal);
  } while (performance.now() < deadline);
  throw new Error('Timed out waiting for the accessibility label.');
}
