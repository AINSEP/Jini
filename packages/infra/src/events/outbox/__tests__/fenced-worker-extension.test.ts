import { expect, it, vi } from 'vitest';
import { processFencedOutbox } from '../index.js';
import { fencedFixture } from './fenced-fixtures.js';
import { NOW } from './fixtures.js';

const bounds = { batchSize: 1, deliveryTimeoutMs: 100, claimLeaseMs: 1_000 };

it('retries an unknown result only for an idempotent destination and stops uncertain at its cap', async () => {
  const f = await fencedFixture();
  f.args.dispatch.mockResolvedValue({ kind: 'uncertain' });
  const args = { ...f.args, idempotent: true };
  const backoffMs = vi.fn(() => 25);
  const options = { ...bounds, retryPolicyForEvent: () => ({ maxAttempts: 2, backoffMs }) };
  await processFencedOutbox(args, options);
  expect(f.stored().status).toBe('pending');
  expect(backoffMs).toHaveBeenCalledWith(expect.objectContaining({ error: { kind: 'uncertain' } }));
  f.advance(24);
  expect(await processFencedOutbox(args, options)).toBe(0);
  f.advance(1);
  expect(await processFencedOutbox(args, options)).toBe(1);
  expect(f.stored().status).toBe('uncertain');
  expect(f.args.dispatch).toHaveBeenCalledTimes(2);
  expect(f.args.authorize).toHaveBeenCalledTimes(2);
});

it('does not retry an idempotent unknown when retry policy refuses it', async () => {
  const f = await fencedFixture();
  f.args.dispatch.mockRejectedValue(new Error('lost receipt'));
  await processFencedOutbox({ ...f.args, idempotent: true }, {
    ...bounds, retryPolicyForEvent: () => ({ maxAttempts: 2, backoffMs: () => 25, retryable: () => false }),
  });
  expect(f.stored().status).toBe('uncertain');
});

it('observes accepted attempt transitions without making a ledger failure a retry', async () => {
  const f = await fencedFixture();
  f.args.dispatch.mockImplementation(async () => ({ kind: 'delivered', evidenceId: 'remote-receipt' }));
  const onTransition = vi.fn(async () => { throw new Error('ledger down'); });
  await processFencedOutbox({ ...f.args, onTransition }, bounds);
  const base = { id: f.id, scope: f.args.scope, attempt: 1, atIso: NOW };
  expect(onTransition.mock.calls).toEqual([
    [{ ...base, from: 'pending', to: 'leased', evidenceId: undefined }],
    [{ ...base, from: 'leased', to: 'dispatching', evidenceId: undefined }],
    [{ ...base, from: 'dispatching', to: 'delivered', evidenceId: 'remote-receipt' }],
  ]);
  expect(f.stored().status).toBe('delivered');
  expect(f.args.dispatch).toHaveBeenCalledTimes(1);
});

it('keeps the first send uncertain when the final retry confirms only its own no-effect', async () => {
  const f = await fencedFixture();
  f.args.dispatch.mockResolvedValueOnce({ kind: 'uncertain' }).mockResolvedValueOnce({ kind: 'confirmed-no-effect' });
  const args = { ...f.args, idempotent: true };
  const options = { ...bounds, retryPolicyForEvent: () => ({ maxAttempts: 2, backoffMs: () => 10 }) };
  await processFencedOutbox(args, options);
  f.advance(10);
  await processFencedOutbox(args, options);
  expect(f.args.dispatch).toHaveBeenCalledTimes(2);
  expect(f.stored().status).toBe('uncertain');
  expect(await f.store.listUncertain({ scope: args.scope, limit: 1 })).toMatchObject([{ unresolvedAttempt: 1, attempts: 2 }]);
});

it('defers repeated halts with the same send budget and rechecks authority before sending', async () => {
  const f = await fencedFixture();
  const decision = vi.fn(async () => ({ kind: 'defer' as const, nextAttemptAt: new Date(f.args.clock.nowMs() + 20).toISOString() }));
  const options = { ...bounds, retryPolicyForEvent: () => ({ maxAttempts: 1, backoffMs: () => 0 }) };
  const args = { ...f.args, authorize: decision };
  await processFencedOutbox(args, options);
  expect(f.stored()).toMatchObject({ status: 'pending', attempts: 0 });
  expect(await processFencedOutbox(args, options)).toBe(0);
  f.advance(20);
  expect(await processFencedOutbox(args, options)).toBe(1);
  expect(f.stored()).toMatchObject({ status: 'pending', attempts: 0 });
  expect(f.outbox.beginDispatch).not.toHaveBeenCalled();
  expect(f.args.dispatch).not.toHaveBeenCalled();
  f.advance(20);
  await processFencedOutbox({ ...args, authorize: f.args.authorize }, options);
  expect(decision).toHaveBeenCalledTimes(2);
  expect(f.args.authorize).toHaveBeenCalledTimes(1);
  expect(f.args.dispatch).toHaveBeenCalledTimes(1);
  expect(f.stored()).toMatchObject({ status: 'delivered', attempts: 1 });
});
