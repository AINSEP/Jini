import type { ApprovalSource, DoorChat, DoorRead, ReadInput } from './contracts.js';

async function hasPending(sources: readonly ApprovalSource[], runId: string) {
  return (await Promise.all(sources.map(source => source.list())))
    .some(cards => cards.some(card => card.runId === runId &&
      (card.expiresAt === undefined || card.expiresAt > Date.now())));
}

async function settle({ result, waiting, input, sources, deadline }: {
  result: DoorRead; waiting: boolean; input: ReadInput; sources: readonly ApprovalSource[]; deadline: number;
}): Promise<DoorRead | undefined> {
  if (result.done || result.pending) return result;
  if (waiting || await hasPending(sources, input.runId)) return { ...result, pending: true };
  if (result.events.length || Date.now() >= deadline || result.status === 'disconnected') return result;
  return undefined;
}

/** One read attempt. Undefined means the caller should loop again. */
async function readOnce(
  read: DoorChat['read'], input: ReadInput, sources: readonly ApprovalSource[], deadline: number,
): Promise<DoorRead | undefined> {
  let wake!: () => void;
  const changed = new Promise<undefined>(resolve => { wake = () => resolve(undefined); });
  const subscriptions = sources.map(source => source.subscribe?.(wake));
  try {
    const waiting = await hasPending(sources, input.runId);
    // Bound an outstanding observer read after a notification, and periodically
    // sample sources that have no subscription (including a remote renderer).
    const waitMs = waiting ? 0 : Math.max(0, Math.min(250, deadline - Date.now()));
    const reading = read({ ...input, waitMs });
    const result = waitMs ? await Promise.race([reading, changed]) : await reading;
    if (!result) {
      // A notification won. This read may still fail during renderer teardown.
      void reading.catch(() => {});
      return undefined;
    }
    return await settle({ result, waiting, input, sources, deadline });
  } finally {
    for (const unsubscribe of subscriptions) unsubscribe?.();
  }
}

/** Keep the observer's cursor and terminal evidence authoritative. Independently
 * presented cards can wake a wait even when the transport has emitted no event. */
export async function readWithApprovals(
  read: DoorChat['read'], input: ReadInput, sources: readonly ApprovalSource[],
): Promise<DoorRead> {
  if (!sources.length) return read(input);
  const deadline = Date.now() + (input.waitMs ?? 0);
  for (;;) {
    const result = await readOnce(read, input, sources, deadline);
    if (result) return result;
  }
}
