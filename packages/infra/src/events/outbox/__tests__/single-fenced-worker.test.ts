import { expect, it } from 'vitest';
import { processSingleFencedOutbox } from '../index.js';
import { fencedFixture } from './fenced-fixtures.js';
import { NOW } from './fixtures.js';

it('records host settlement once and does not begin dispatch', async () => {
  const f = await fencedFixture();
  const args = { ...f.args, settleBeforeDispatch: async () => ({ status: 'denied' as const }) };
  expect(await processSingleFencedOutbox(args)).toEqual({ status: 'completed', id: f.id, completion: { status: 'denied' } });
  expect(f.stored().status).toBe('denied');
  expect(f.outbox.complete).toHaveBeenCalledTimes(1);
  expect(f.outbox.beginDispatch).not.toHaveBeenCalled();
  expect(f.args.dispatch).not.toHaveBeenCalled();
  expect(await processSingleFencedOutbox(args)).toEqual({ status: 'idle' });
});

it('uses the fenced dispatcher and host backoff after null settlement', async () => {
  const f = await fencedFixture();
  f.args.dispatch.mockResolvedValue({ kind: 'confirmed-no-effect' });
  const nextAttemptAt = new Date(Date.parse(NOW) + 71).toISOString();
  const args = { ...f.args, settleBeforeDispatch: async () => null };
  expect(await processSingleFencedOutbox(args, {
    retryPolicyForEvent: () => ({ maxAttempts: 2, backoffMs: () => 71 }),
  })).toEqual({ status: 'completed', id: f.id, completion: { status: 'pending', nextAttemptAt } });
  expect(f.stored().status).toBe('pending');
  expect(f.outbox.beginDispatch).toHaveBeenCalledTimes(1);
  expect(f.outbox.complete).toHaveBeenCalledTimes(1);
});

it('returns aborted when the host cancels before dispatch', async () => {
  const f = await fencedFixture();
  const controller = new AbortController();
  expect(await processSingleFencedOutbox({
    ...f.args, signal: controller.signal,
    settleBeforeDispatch: async () => { controller.abort(); return null; },
  })).toEqual({ status: 'aborted' });
  expect(f.stored().status).toBe('leased');
  expect(f.args.dispatch).not.toHaveBeenCalled();
  expect(f.outbox.complete).not.toHaveBeenCalled();
});

it('reports a stale lease without dispatch when the host decision outlasts it', async () => {
  const f = await fencedFixture();
  expect(await processSingleFencedOutbox({
    ...f.args, settleBeforeDispatch: async () => { f.advance(1_000); return null; },
  }, { claimLeaseMs: 1_000, deliveryTimeoutMs: 100 })).toEqual({ status: 'stale', id: f.id });
  expect(f.outbox.beginDispatch).not.toHaveBeenCalled();
  expect(f.args.dispatch).not.toHaveBeenCalled();
});

it('surfaces a lost storage acknowledgement and never completes twice', async () => {
  const f = await fencedFixture();
  const failure = new Error('lost storage acknowledgement');
  f.outbox.complete.mockImplementationOnce(async input => {
    await f.store.complete(input);
    throw failure;
  });
  await expect(processSingleFencedOutbox({ ...f.args, settleBeforeDispatch: async () => null })).rejects.toBe(failure);
  expect(f.outbox.complete).toHaveBeenCalledTimes(1);
  expect(f.stored().status).toBe('delivered');
});
