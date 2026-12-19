import { canonicalJson } from '@jini-ai/core/records';
import type { EnqueueIntent, EnqueueReceipt } from '../ports.js';
import { outboxRequestDigest } from '../request-digest.js';

const EPOCH = new Date(0).toISOString();

export function newRow<E>(intent: Pick<EnqueueIntent<E>, 'scope' | 'idempotencyKey' | 'event'>, id: string, nextAttemptAt = EPOCH) {
  const encoded = JSON.stringify(intent.event);
  if (encoded === undefined) throw new TypeError('fenced outbox event must serialize to JSON');
  return { id, scope: intent.scope, idempotency_key: intent.idempotencyKey, request_digest: outboxRequestDigest({ request: JSON.parse(encoded) }),
    event_json: encoded, status: 'pending' as const, attempts: 0, claim_token: '', lease_expires_at: EPOCH,
    next_attempt_at: nextAttemptAt, suppressed: 0, evidence_id: null, resolved_at: null, unresolved_attempt: null };
}

export function replayReceipt(stored: string, incoming: string): EnqueueReceipt {
  // Older rows stored a caller digest. The stored event remains the source of truth for replay.
  const matches = stored === incoming
    || canonicalJson({ value: JSON.parse(stored) }) === canonicalJson({ value: JSON.parse(incoming) });
  return matches ? { status: 'existing' } : { status: 'conflict', reason: 'request-digest-mismatch' };
}
