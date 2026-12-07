import assert from 'node:assert/strict';
import type { FencedOutboxControlPort, FencedClaim, Intent } from './ports.js';
import { reconcileFencedOutbox, reconcileFencedOutboxPage } from './reconcile-fenced.js';

type Subject = {
  outbox: FencedOutboxControlPort<unknown>;
  enqueue(intent?: Partial<Intent<unknown>>): Promise<unknown>;
  claim(ms?: number): Promise<readonly FencedClaim<unknown>[]>;
  scope: string;
  at(ms: number): string;
};

async function makeUncertain(subject: Subject): Promise<FencedClaim<unknown>> {
  await subject.enqueue();
  const [row] = await subject.claim();
  assert.ok(row);
  const fence = { id: row.id, scope: row.scope, claimToken: row.claimToken, nowIso: subject.at(0) };
  assert.equal(await subject.outbox.beginDispatch(fence), true);
  assert.equal(await subject.outbox.complete({ ...fence, completion: { status: 'uncertain' } }), true);
  return row;
}

export const fencedControlCases: Record<string, (subject: Subject) => Promise<void>> = {
  'a leased row can defer without crossing the dispatch fence': async ({ enqueue, outbox, claim, at }) => {
    await enqueue();
    const [row] = await claim();
    assert.ok(row);
    const fence = { id: row.id, scope: row.scope, claimToken: row.claimToken, nowIso: at(10) };
    assert.equal(await outbox.complete({ ...fence, completion: { status: 'pending', nextAttemptAt: at(1_500) } }), true);
    assert.equal(await outbox.beginDispatch(fence), false);
    assert.equal((await claim(1_499)).length, 0);
    const [again] = await claim(1_500);
    assert.equal(again?.id, row.id);
    assert.equal(again?.attempts, 1, 'an unsent deferral does not spend an attempt');
    assert.notEqual(again?.claimToken, row.claimToken);
  },
  'uncertain rows are bounded and scoped, and only resolve once with evidence': async (subject) => {
    const { outbox, claim, scope, at } = subject;
    const row = await makeUncertain(subject);
    const input = { id: row.id, scope, resolution: 'delivered' as const, evidenceId: 'proof-1', nowIso: at(20) };
    assert.deepEqual(await outbox.listUncertain({ scope: 'other', limit: 10 }), []);
    assert.deepEqual(await outbox.listUncertain({ scope, limit: 0 }), []);
    await assert.rejects(outbox.listUncertain({ scope, limit: Infinity }), RangeError);
    assert.deepEqual((await outbox.listUncertain({ scope, limit: 1 })).map(({ id }) => id), [row.id]);
    assert.equal(await outbox.resolveUncertain({ ...input, scope: 'other' }), false);
    await assert.rejects(outbox.resolveUncertain({ ...input, evidenceId: '' }), TypeError);
    const outcomes = await Promise.all([outbox.resolveUncertain(input), outbox.resolveUncertain(input)]);
    assert.deepEqual(outcomes.sort(), [false, true]);
    assert.deepEqual(await outbox.listUncertain({ scope, limit: 10 }), []);
    assert.equal((await claim(20)).length, 0);
  },
  'read-back leaves unknown alone and releases confirmed no-effect with evidence': async (subject) => {
    const { outbox, scope, at, claim } = subject;
    const row = await makeUncertain(subject);
    const clock = { nowMs: () => Date.parse(at(20)) };
    assert.equal(await reconcileFencedOutbox({ scope, outbox, clock, readBack: async () => ({ kind: 'unknown' }) }), 0);
    assert.equal((await claim(20)).length, 0);
    assert.equal(await reconcileFencedOutbox({ scope, outbox, clock, readBack: async ({ claim: observed }) => {
      assert.equal(observed.idempotencyKey, row.idempotencyKey);
      return { kind: 'confirmed-no-effect', evidenceId: 'proof-2' };
    } }), 1);
    assert.equal((await claim(19)).length, 0);
    const [again] = await claim(20);
    assert.ok(again);
    const fence = { id: again.id, scope, claimToken: again.claimToken, nowIso: at(21) };
    assert.equal(await outbox.beginDispatch(fence), true);
    assert.equal(await outbox.complete({ ...fence, completion: { status: 'uncertain' } }), true);
    const [uncertain] = await outbox.listUncertain({ scope, limit: 1 });
    assert.equal(uncertain?.evidenceId, 'proof-2');
    assert.equal(await outbox.resolveUncertain({ id: row.id, scope, resolution: 'failed', evidenceId: 'stale', nowIso: at(22), expectedAttempt: row.attempts }), false);
    assert.equal(await reconcileFencedOutbox({ scope, outbox, clock, readBack: async () => ({ kind: 'delivered', evidenceId: 'proof-3' }) }), 1);
    assert.equal((await claim(30)).length, 0);
  },
  'read-back advances past an unknown first page with limit one': async ({ enqueue, outbox, scope, at, claim }) => {
    await enqueue({ idempotencyKey: 'one' });
    await enqueue({ idempotencyKey: 'two' });
    const rows = await claim();
    assert.equal(rows.length, 2);
    for (const row of rows) {
      const fence = { id: row.id, scope, claimToken: row.claimToken, nowIso: at(0) };
      assert.equal(await outbox.beginDispatch(fence), true);
      assert.equal(await outbox.complete({ ...fence, completion: { status: 'uncertain' } }), true);
    }
    const ordered = [...rows].sort((a, b) => a.id < b.id ? -1 : 1);
    const [first, second] = ordered;
    assert.ok(first && second);
    const readBack = async ({ claim: { id } }: { claim: { id: string } }) => id === second.id
      ? { kind: 'delivered' as const, evidenceId: 'observed-second' } : { kind: 'unknown' as const };
    const input = { scope, outbox, clock: { nowMs: () => Date.parse(at(10)) }, readBack };
    const page = await reconcileFencedOutboxPage(input, { limit: 1 });
    assert.deepEqual(page, { resolved: 0, nextAfterId: first.id });
    assert.deepEqual(await reconcileFencedOutboxPage(input, { limit: 1, afterId: page.nextAfterId }),
      { resolved: 1, nextAfterId: second.id });
    assert.deepEqual(await reconcileFencedOutboxPage(input, { limit: 1, afterId: second.id }), { resolved: 0 });
    assert.deepEqual((await outbox.listUncertain({ scope, limit: 10 })).map(row => row.id), [first.id]);
  },
  'an unresolved send survives retry claims until evidence clears it': async ({ enqueue, outbox, scope, at, claim }) => {
    await enqueue();
    const [first] = await claim();
    assert.ok(first);
    const firstFence = { id: first.id, scope, claimToken: first.claimToken, nowIso: at(0) };
    assert.equal(await outbox.beginDispatch(firstFence), true);
    assert.equal(await outbox.complete({ ...firstFence,
      completion: { status: 'pending', nextAttemptAt: at(10), retainUncertainty: true } }), true);
    const [retry] = await claim(10);
    assert.ok(retry);
    assert.equal(retry.unresolvedAttempt, first.attempts);
    const retryFence = { ...firstFence, claimToken: retry.claimToken, nowIso: at(10) };
    assert.equal(await outbox.beginDispatch(retryFence), true);
    assert.equal(await outbox.complete({ ...retryFence, completion: { status: 'uncertain' } }), true);
    const [unresolved] = await outbox.listUncertain({ scope, limit: 1 });
    assert.equal(unresolved?.unresolvedAttempt, first.attempts);
    assert.equal(await outbox.resolveUncertain({ id: retry.id, scope, expectedAttempt: retry.attempts,
      resolution: 'pending', evidenceId: 'original-send-ruled-out', nowIso: at(20) }), true);
    const [cleared] = await claim(20);
    assert.ok(cleared);
    assert.equal(cleared.unresolvedAttempt, undefined);
  },
  'cancelWhere silences pending matches in scope without affecting other subjects': async ({ outbox, enqueue, claim, scope, at }) => {
    await enqueue({ idempotencyKey: 'cancel-me' });
    await enqueue({ idempotencyKey: 'keep-me' });
    await enqueue({ scope: 'other', idempotencyKey: 'cancel-me' });
    const match = ({ idempotencyKey }: Intent<unknown>) => idempotencyKey === 'cancel-me';
    assert.equal(await outbox.cancelWhere({ scope, match }), 1);
    assert.equal(await outbox.cancelWhere({ scope, match }), 0);
    assert.deepEqual((await claim()).map(({ idempotencyKey }) => idempotencyKey), ['keep-me']);
    const other = await outbox.claimReady({ scope: 'other', nowIso: at(0), batchSize: 10, claimLeaseMs: 1_000 });
    assert.deepEqual(other.map(({ idempotencyKey }) => idempotencyKey), ['cancel-me']);
  },
  'cancelling leased and dispatching rows invalidates fences and prevents a read-back requeue': async ({ outbox, enqueue, scope, claim, at }) => {
    await enqueue();
    await enqueue({ idempotencyKey: 'second' });
    const [leased, dispatching] = await claim();
    assert.ok(leased && dispatching);
    const fence = (row: FencedClaim<unknown>) => ({ id: row.id, scope, claimToken: row.claimToken, nowIso: at(20) });
    assert.equal(await outbox.beginDispatch(fence(dispatching)), true);
    assert.equal(await outbox.cancel({ id: leased.id, scope: 'other' }), false);
    assert.equal(await outbox.cancel({ id: leased.id, scope }), true);
    assert.equal(await outbox.cancelWhere({ scope, match: ({ id }) => id === dispatching.id }), 1);
    assert.equal(await outbox.cancel({ id: dispatching.id, scope }), false);
    assert.equal(await outbox.beginDispatch(fence(leased)), false);
    assert.equal(await outbox.complete({ ...fence(dispatching), completion: { status: 'delivered' } }), false);
    const uncertain = await outbox.listUncertain({ scope, limit: 10 });
    assert.deepEqual(uncertain.map(({ id }) => id).sort(), [leased.id, dispatching.id].sort());
    assert.equal(await outbox.resolveUncertain({ id: leased.id, scope, resolution: 'pending', evidenceId: 'no-send', nowIso: at(20) }), true);
    assert.equal(await outbox.resolveUncertain({ id: dispatching.id, scope, resolution: 'denied', evidenceId: 'blocked', nowIso: at(20) }), true);
    assert.deepEqual(await outbox.listUncertain({ scope, limit: 10 }), []);
    assert.equal((await claim(30)).length, 0);
  },
  'cancellation can suppress a row that is already uncertain': async (subject) => {
    const { outbox, scope, at, claim } = subject;
    const row = await makeUncertain(subject);
    assert.equal(await outbox.cancel({ id: row.id, scope }), true);
    assert.equal(await outbox.cancel({ id: row.id, scope }), false);
    assert.equal(await outbox.resolveUncertain({ id: row.id, scope, resolution: 'pending', evidenceId: 'no-effect', nowIso: at(20) }), true);
    assert.deepEqual(await claim(20), []);
  },
};
