/** Stays under the daemon's 30 second default for a frontend capability call. */
export const MAX_STATE_WAIT_MS = 25_000;
const POLL_MS = 100;

/** A short FNV-1a fingerprint, so the cursor carries no conversation or directory text. */
export function stateRevision(value: unknown): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(value)) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * Resolves once `readRevision` differs from `sinceRevision`, or after `waitMs`.
 * It polls because the relayed caller has no subscription to the pane's React state.
 */
export async function waitForStateChange(
  { readRevision, sinceRevision, waitMs }: { readRevision: () => string; sinceRevision: string; waitMs: number },
): Promise<void> {
  const deadline = Date.now() + Math.min(waitMs, MAX_STATE_WAIT_MS);
  while (readRevision() === sinceRevision && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_MS, deadline - Date.now())));
  }
}
