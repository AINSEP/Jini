import type { ApprovalSource, DoorChat, DoorRead, ReadInput } from './contracts.js';

/** Keep the observer's cursor and terminal evidence authoritative. Independently
 * presented cards can wake a wait even when the transport has emitted no event. */
export async function readWithApprovals(
  read: DoorChat['read'], input: ReadInput, sources: readonly ApprovalSource[],
): Promise<DoorRead> {
  if (!sources.length) return read(input);
  const deadline = Date.now() + (input.waitMs ?? 0);
  const pending = async () => (await Promise.all(sources.map(source => source.list())))
    .some(cards => cards.some(card => card.runId === input.runId &&
      (card.expiresAt === undefined || card.expiresAt > Date.now())));
  for (;;) {
    let wake!: () => void;
    const changed = new Promise<undefined>(resolve => { wake = () => resolve(undefined); });
    const subscriptions = sources.map(source => source.subscribe?.(wake));
    try {
      const waiting = await pending();
      // Bound an outstanding observer read after a notification, and periodically
      // sample sources that have no subscription (including a remote renderer).
      const waitMs = waiting ? 0 : Math.max(0, Math.min(250, deadline - Date.now()));
      const reading = read({ ...input, waitMs });
      const result = waitMs ? await Promise.race([reading, changed]) : await reading;
      if (!result) {
        // A notification won. This read may still fail during renderer teardown.
        void reading.catch(() => {});
        continue;
      }
      if (result.done || result.pending) return result;
      if (waiting || await pending()) return { ...result, pending: true };
      if (result.events.length || Date.now() >= deadline || result.status === 'disconnected') return result;
    } finally {
      for (const unsubscribe of subscriptions) unsubscribe?.();
    }
  }
}
