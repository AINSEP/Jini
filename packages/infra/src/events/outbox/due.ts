import type { Empty, FencedOutboxPort } from './ports.js';

/**
 * One queue a single timer can watch. An `OutboxPort` with `nextDueAt` is one as it stands; wrap a
 * fenced store with {@link fencedDueQueue}. A queue without the read is always treated as due.
 */
export interface OutboxDueQueue {
  nextDueAt?(required: Empty): Promise<string | null>;
}

export interface OutboxDue {
  /** Drain now. True also when a queue cannot answer. */
  due: boolean;
  /** Earliest time any answering queue has work, possibly already past; null when none is waiting. */
  nextDueAt: string | null;
}

/** The given scopes of one fenced store, read with a single query. */
export function fencedDueQueue<E>({ outbox, scopes }: { outbox: FencedOutboxPort<E>; scopes: readonly string[] }): OutboxDueQueue {
  if (!outbox.nextDueAt) return {};
  return { nextDueAt: () => outbox.nextDueAt!({ scopes }) };
}

/**
 * Lets a host run one timer for several queues instead of one poll loop each; `startOutboxDrainer`
 * is unchanged. The answer covers rows present now, so the host still needs its idle interval (or a
 * wake on enqueue) for later writes. Keep a minimum delay too: a drain may claim nothing from a due
 * queue, for example when another process holds it or the host is holding deliveries back.
 * `nowIso` and the returned times are canonical ISO strings, compared as text.
 */
export async function checkOutboxDue({ queues, nowIso }: { queues: readonly OutboxDueQueue[]; nowIso: string }): Promise<OutboxDue> {
  const times = await Promise.all(queues.map(async queue => queue.nextDueAt?.({})));
  const known = times.filter((time): time is string => typeof time === 'string').sort();
  const nextDueAt = known[0] ?? null;
  return { due: times.includes(undefined) || (nextDueAt !== null && nextDueAt <= nowIso), nextDueAt };
}
