import { expect, it, vi } from 'vitest';
import { bindGoalSettlement, createFeatureChangeSignal, createGoalEngine, type GoalPorts, type GoalRecord } from '../goals.js';
import type { DomainEvent, EventBusPort } from '../contracts/events.js';

const key = { workspaceId: 'w', subjectId: 'chat', goalId: 'objective' };
const attempt = { ...key, attempt: 1, attemptId: 'a' };
const first = { attempt, outcome: 'succeeded' } as const;
const claim = { key, version: 1, attemptId: 'b' };

function fixture(options: Partial<GoalRecord> = {}) {
  let row: GoalRecord = { ...key, version: 0, attempt: 1, maxAttempts: 2, state: { kind: 'running', attemptId: 'a' }, ...options };
  const read = vi.fn(() => structuredClone(row));
  const compareAndSet = vi.fn<GoalPorts['store']['compareAndSet']>(({ expected, next }) => {
    if (expected.version !== row.version) return false;
    row = structuredClone(next);
    return true;
  });
  const check = vi.fn<GoalPorts['check']>(() => ({ kind: 'retry', prompt: 'Check the remaining record.' }));
  const notify = vi.fn<GoalPorts['notify']>();
  const mayRetry = vi.fn(() => true);
  const report = vi.fn<GoalPorts['report']>();
  const nowMs = vi.fn(() => 10);
  const ports = { store: { read, compareAndSet }, check, notify, mayRetry, report, clock: { nowMs } };
  return { ...ports, nowMs, row: () => row, engine: createGoalEngine(ports), peer: createGoalEngine(ports) };
}

it('commits once under concurrent settlement and releases the queued prompt to exactly one claimant', async () => {
  const f = fixture();
  const results = await Promise.all([f.engine.settled(first), f.peer.settled(first)]);
  expect(results.sort()).toEqual([false, true]);
  expect(f.row()).toMatchObject({ version: 1, attempt: 1, state: { kind: 'queued', prompt: 'Check the remaining record.' } });
  const claims = await Promise.all([f.engine.claimOnce(claim), f.peer.claimOnce({ ...claim, attemptId: 'c' })]);
  expect(claims.filter(result => !result.won)).toEqual([{ won: false }]);
  const winner = claims.find(result => result.won);
  if (!winner?.won) throw new Error('Expected a winning claim');
  expect(winner.prompt).toBe('Check the remaining record.');
  expect(winner.attempt).toEqual({ ...key, attempt: 2, attemptId: claims[0]?.won ? 'b' : 'c' });
  expect(f.row()).toEqual({ ...key, version: 2, attempt: 2, maxAttempts: 2, state: { kind: 'running', attemptId: winner.attempt.attemptId } });
  expect(await f.engine.claimOnce(claim)).toEqual({ won: false });
  expect(await f.engine.settled(first)).toBe(false);
  expect(f.notify.mock.calls).toEqual([[{ ...key, version: 1, state: 'queued' }], [{ ...key, version: 2, state: 'running' }]]);
  f.check.mockReturnValue({ kind: 'met' });
  expect(await f.engine.settled({ attempt: winner.attempt, outcome: 'succeeded' })).toBe(true);
  expect(f.row().state).toEqual({ kind: 'met' });
});

it('keeps stale, cross-scope and malformed claims from reading a queued prompt', async () => {
  const f = fixture();
  for (const mismatch of [{ goalId: 'other' }, { workspaceId: 'other' }, { subjectId: 'other' }, { attemptId: 'old' }, { attempt: 3 }]) {
    expect(await f.engine.settled({ ...first, attempt: { ...attempt, ...mismatch } })).toBe(false);
  }
  expect(f.check).not.toHaveBeenCalled();
  await f.engine.settled(first);
  for (const mismatch of [{ version: 0 }, { attemptId: ' ' }, { key: { ...key, workspaceId: 'other' } }, { key: { ...key, subjectId: 'new' } }]) {
    expect(await f.engine.claimOnce({ ...claim, ...mismatch })).toEqual({ won: false });
  }
  expect(f.mayRetry).toHaveBeenCalledOnce();
  expect(f.row().version).toBe(1);
});

it('drops a late outcome after a concurrent cancellation without changing the saved result', async () => {
  const f = fixture();
  let finish!: () => void;
  f.check.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ kind: 'met' }); }));
  const pending = f.engine.settled(first);
  await Promise.resolve();
  expect(await f.peer.settled({ attempt, outcome: 'cancelled' })).toBe(true);
  finish();
  expect(await pending).toBe(false);
  expect(f.row().state).toEqual({ kind: 'cancelled' });
  expect(f.check).toHaveBeenCalledOnce();
  expect(f.notify).toHaveBeenCalledOnce();
});

it('rechecks current authority and deadline at claim after a retry has been queued', async () => {
  for (const reason of ['blocked', 'exhausted']) {
    const f = fixture({ deadlineMs: 12 });
    await f.engine.settled(first);
    if (reason === 'blocked') f.mayRetry.mockReturnValue(false);
    else f.nowMs.mockReturnValue(12);
    expect(await f.engine.claimOnce(claim)).toEqual({ won: false });
    expect(f.row()).toEqual({ ...key, version: 2, attempt: 1, maxAttempts: 2, deadlineMs: 12, state: { kind: reason } });
  }
});

it('never auto-retries blocked checks, cap exhaustion, invalid counters or expired goals', async () => {
  const exhausted = fixture({ maxAttempts: 1 });
  await exhausted.engine.settled({ attempt, outcome: 'failed' });
  expect(exhausted.row().state).toEqual({ kind: 'exhausted' });
  const expired = fixture({ deadlineMs: 9 });
  await expired.engine.settled(first);
  expect(expired.row().state).toEqual({ kind: 'exhausted' });
  const invalid = fixture({ maxAttempts: Number.NaN });
  expect(await invalid.engine.settled(first)).toBe(false);
  expect(invalid.check).not.toHaveBeenCalled();
  const blocked = fixture();
  blocked.check.mockReturnValue({ kind: 'blocked' });
  await blocked.engine.settled(first);
  expect(blocked.row().state).toEqual({ kind: 'blocked' });
  expect(blocked.mayRetry).not.toHaveBeenCalled();
});

it('reports a host retry blocker after the final attempt', async () => {
  const f = fixture({ maxAttempts: 1 });
  f.mayRetry.mockReturnValue(false);
  expect(await f.engine.settled({ attempt, outcome: 'failed' })).toBe(true);
  expect(f.mayRetry).toHaveBeenCalledExactlyOnceWith({ goal: expect.objectContaining({ attempt: 1, maxAttempts: 1 }) });
  expect(f.row().state).toEqual({ kind: 'blocked' });
  expect(f.notify).toHaveBeenCalledExactlyOnceWith({ ...key, version: 1, state: 'blocked' });
});

it('propagates write failures and preserves a winning claim when the post-commit signal fails', async () => {
  const f = fixture();
  f.store.compareAndSet.mockRejectedValueOnce(new Error('write failed'));
  await expect(f.engine.settled(first)).rejects.toThrow('write failed');
  expect(f.notify).not.toHaveBeenCalled();
  await f.engine.settled(first);
  const error = new Error('subscriber gone');
  f.notify.mockRejectedValueOnce(error);
  expect(await f.engine.claimOnce(claim)).toEqual({ won: true, attempt: { ...key, attempt: 2, attemptId: 'b' }, prompt: 'Check the remaining record.' });
  expect(f.report).toHaveBeenCalledExactlyOnceWith({ step: 'Notify a committed goal change', error });
  expect(await f.peer.claimOnce(claim)).toEqual({ won: false });
});

it('accepts only a matching saved run or bound chat terminal and reports unawaited chat errors', async () => {
  const f = fixture();
  const hooks = bindGoalSettlement({ ...f, attempt, runId: 'one' });
  expect(await hooks.afterRun({ id: 'one', state: 'running' })).toBe(false);
  expect(await hooks.afterRun({ id: 'two', state: 'succeeded' })).toBe(false);
  hooks.onTerminal({ runId: 'two', status: 'canceled' });
  expect(f.store.read).not.toHaveBeenCalled();
  const error = new Error('check unavailable');
  f.check.mockRejectedValueOnce(error);
  hooks.onTerminal({ status: 'succeeded' });
  await vi.waitFor(() => expect(f.report).toHaveBeenCalledExactlyOnceWith({ step: 'Settle saved chat goal', error }));
  hooks.onTerminal({ status: 'canceled', runId: 'one' });
  await vi.waitFor(() => expect(f.row().state).toEqual({ kind: 'cancelled' }));
  expect(await hooks.afterRun({ id: 'one', state: 'succeeded' })).toBe(false);
  const agent = fixture();
  expect(await bindGoalSettlement({ ...agent, attempt, runId: 'one' }).afterRun({ id: 'one', state: 'failed' })).toBe(true);
  expect(agent.check).toHaveBeenCalledWith({ goal: expect.objectContaining(key), outcome: 'failed' });
});

it('publishes an empty feature invalidation and filters unrelated event names and workspaces', async () => {
  const publish = vi.fn<EventBusPort['publish']>();
  const unsubscribe = vi.fn(async () => {});
  const subscribe = vi.fn<EventBusPort['subscribe']>(async () => unsubscribe);
  const signal = createFeatureChangeSignal({ workspaceId: 'w', feature: 'goals', bus: { publish, subscribe },
    ids: { newId: () => 'event' }, clock: { nowMs: () => 0 } });
  const changed = vi.fn();
  expect(await signal.subscribe({ changed })).toBe(unsubscribe);
  await signal.publish();
  const event: DomainEvent = { workspaceId: 'w', name: 'feature.goals.changed', payload: {}, id: 'event', occurredAt: '1970-01-01T00:00:00.000Z' };
  expect(publish).toHaveBeenCalledExactlyOnceWith(event);
  const { eventName, handler } = subscribe.mock.calls[0]![0];
  expect(eventName).toBe(event.name);
  await handler({ ...event, workspaceId: 'another' });
  await handler({ ...event, name: 'feature.tasks.changed' });
  expect(changed).not.toHaveBeenCalled();
  await handler(event);
  expect(changed).toHaveBeenCalledExactlyOnceWith();
});
