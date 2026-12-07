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
