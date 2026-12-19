import type { Completion, FencedOutboxStatus, ResolveUncertainInput } from './ports.js';

const LEASED_COMPLETIONS: readonly FencedOutboxStatus[] = ['denied', 'failed', 'uncertain', 'pending'];
const DISPATCHING_COMPLETIONS: readonly FencedOutboxStatus[] = ['delivered', 'failed', 'uncertain', 'pending'];

export function canComplete({ from, to }: { from: FencedOutboxStatus; to: Completion['status'] }): boolean {
  if (from === 'leased') return LEASED_COMPLETIONS.includes(to);
  return from === 'dispatching' && DISPATCHING_COMPLETIONS.includes(to);
}

/** An already uncertain row can also be suppressed, so cancellation racing recovery cannot requeue it. */
export function cancelStatus({ status, suppressed }: { status: FencedOutboxStatus; suppressed: boolean }): 'cancelled' | 'uncertain' | undefined {
  if (status === 'pending') return 'cancelled';
  if (status === 'leased' || status === 'dispatching') return 'uncertain';
  if (status === 'uncertain' && !suppressed) return 'uncertain';
  return undefined;
}

/** Confirmed no-effect can seal cancelled work but must not make it dispatchable again. */
export function resolvedStatus({ resolution, evidenceId, suppressed }: {
  resolution: ResolveUncertainInput['resolution']; evidenceId: string; suppressed: boolean;
}): Completion['status'] {
  if (typeof evidenceId !== 'string' || evidenceId.length === 0) throw new TypeError('uncertain outbox resolution requires evidence');
  switch (resolution) {
    case 'pending': return suppressed ? 'cancelled' : 'pending';
    case 'delivered': case 'failed': case 'denied': return resolution;
    default: throw new TypeError('invalid uncertain outbox resolution');
  }
}

export function uncertaintyLimit(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('uncertain outbox limit must be a nonnegative integer');
  return limit;
}

/** A later attempt's no-effect result says nothing about the earliest ambiguous send. */
export function completionUncertainty({ from, attempts, unresolvedAttempt, completion }: {
  from: FencedOutboxStatus; attempts: number; unresolvedAttempt: number | undefined; completion: Completion;
}): number | undefined {
  if (completion.status === 'delivered') return undefined;
  if (unresolvedAttempt !== undefined || from !== 'dispatching') return unresolvedAttempt;
  if (completion.status === 'uncertain') return attempts;
  return completion.status === 'pending' && completion.retainUncertainty === true ? attempts : undefined;
}
