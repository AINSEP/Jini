import { nowIso, type Clock } from '@jini-ai/core/primitives';
import type { FencedOutboxControlPort, ResolveUncertainInput, UncertainRow } from './ports.js';

export type FencedReadBackResult =
  | { kind: 'unknown' }
  | { kind: 'delivered' | 'confirmed-no-effect'; evidenceId: string };

type ReconcileArgs<E> = {
  scope: string;
  outbox: Pick<FencedOutboxControlPort<E>, 'listUncertain' | 'resolveUncertain'>;
  clock: Clock;
  readBack(input: { claim: UncertainRow<E> }): Promise<FencedReadBackResult>;
};

type Confirmation = Pick<ResolveUncertainInput, 'resolution' | 'evidenceId'>;

function confirmationFor(result: FencedReadBackResult): Confirmation | undefined {
  if (typeof result !== 'object' || result === null) return undefined;
  if (!('evidenceId' in result) || typeof result.evidenceId !== 'string' || result.evidenceId.length === 0) return undefined;
  const { evidenceId } = result;
  if (result.kind === 'delivered') return { resolution: 'delivered', evidenceId };
  if (result.kind === 'confirmed-no-effect') return { resolution: 'pending', evidenceId };
  return undefined;
}

/**
 * Inspect a bounded batch with a read-only host operation. Never dispatches. Unrecognized or unknown
 * observations leave rows untouched, and the attempt comparison fences a late observation.
 */
export async function reconcileFencedOutbox<E>(input: ReconcileArgs<E>, { limit = 20 }: { limit?: number } = {}): Promise<number> {
  return (await reconcileFencedOutboxPage(input, { limit })).resolved;
}

/** Keep the returned cursor per scope, even if no rows resolved. An exhausted page restarts the next scan. */
export async function reconcileFencedOutboxPage<E>(input: ReconcileArgs<E>, { limit = 20, afterId }: {
  limit?: number; afterId?: string | undefined;
} = {}): Promise<{ resolved: number; nextAfterId?: string }> {
  const { scope, outbox, readBack, clock } = input;
  const rows = await outbox.listUncertain({ scope, limit, ...(afterId === undefined ? {} : { afterId }) });
  let resolved = 0;
  for (const claim of rows) {
    if (claim.scope !== scope) continue;
    const confirmation = confirmationFor(await readBack({ claim }));
    if (!confirmation) continue;
    const accepted = await outbox.resolveUncertain({ id: claim.id, scope, ...confirmation,
      expectedAttempt: claim.attempts, nowIso: nowIso({ clock }) });
    if (accepted) resolved += 1;
  }
  const last = rows.at(-1);
  return last && rows.length === limit ? { resolved, nextAfterId: last.id } : { resolved };
}
