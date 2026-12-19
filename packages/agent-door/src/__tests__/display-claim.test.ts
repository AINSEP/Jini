import { expect, it } from 'vitest';
import { prepareDisplayClaim } from '../display-claim.js';

function prepare(plan = { revision: 1 }) {
  let now = 0;
  let nextId = 0;
  const handle = prepareDisplayClaim({
    plan, ttlMs: 90_000,
    equals: (current, stored) => current.revision === stored.revision,
  }, { newId: () => String(++nextId), now: () => now });
  return { handle, setTime(value: number) { now = value; } };
}

const confirm = { current: { revision: 1 }, decision: 'confirm' } as const;

it('dispatches only once at 89,999 ms even when the approved operation fails', async () => {
  const plan = { revision: 1 };
  const { handle, setTime } = prepare(plan);
  plan.revision = 2;
  setTime(89_999);
  const failure = new Error('downstream failure');
  const dispatched: unknown[] = [];

  async function execute() {
    const result = handle.claim(confirm);
    if (!result.ok) return result;
    dispatched.push(result);
    throw failure;
  }

  expect(await Promise.allSettled([Promise.resolve().then(execute), Promise.resolve().then(execute)])).toEqual([
    { status: 'rejected', reason: failure },
    { status: 'fulfilled', value: { ok: false, reason: 'consumed' } },
  ]);
  expect(dispatched).toEqual([{ ok: true, requestId: '1', plan: { revision: 1 } }]);
  expect(handle.claim(confirm)).toEqual({ ok: false, reason: 'consumed' });
});

it('spends the card at the exact expiration boundary', () => {
  const { handle, setTime } = prepare();
  setTime(90_000);
  expect(handle.expiresAt).toBe(90_000);
  expect(handle.claim(confirm)).toEqual({ ok: false, reason: 'expired' });
  expect(handle.claim(confirm)).toEqual({ ok: false, reason: 'consumed' });
});

it('spends denied, changed and closed cards', () => {
  const denied = prepare().handle;
  const changed = prepare().handle;
  const closed = prepare().handle;
  expect(denied.claim({ ...confirm, decision: 'deny' })).toEqual({ ok: false, reason: 'denied' });
  expect(changed.claim({ ...confirm, current: { revision: 2 } })).toEqual({ ok: false, reason: 'changed' });
  closed.close();
  for (const handle of [denied, changed, closed]) {
    expect(handle.claim(confirm)).toEqual({ ok: false, reason: 'consumed' });
  }
});
