import { describe, expect, it, vi } from 'vitest';
import { handleUsageUpdate } from '../session-usage.js';

function fixture({ durableSessionId = 'durable-1', sessionId = 'transport-1' }: {
  durableSessionId?: string | null; sessionId?: string | null;
}) {
  const effects = { send: vi.fn() };
  return { effects, state: { durableSessionId, sessionId } };
}

describe('ACP session usage snapshots', () => {
  it.each([null, undefined, '12', -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'ignores invalid context counts (%s)', value => {
      const f = fixture({});
      handleUsageUpdate({ ...f, update: { used: value, size: 200000 } });
      handleUsageUpdate({ ...f, update: { used: 0, size: value } });
      expect(f.effects.send).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, [], {}, { amount: '1', currency: 'USD' },
    { amount: -1, currency: 'USD' }, { amount: Number.NaN, currency: 'USD' },
    { amount: Number.POSITIVE_INFINITY, currency: 'USD' },
    { amount: 1 }, { amount: 1, currency: '' }, { amount: 1, currency: ' ' }])(
    'retains valid context when cost is missing or malformed (%j)', cost => {
      const f = fixture({});
      handleUsageUpdate({ ...f, update: { used: 0, size: 0, cost } });
      expect(f.effects.send.mock.calls).toEqual([[{ event: 'agent', payload: {
        type: 'usage', usage: null, contextWindow: { used: 0, size: 0 },
      } }]]);
    },
  );

  it('keys zero-dollar cumulative snapshots to the durable session without adding them', () => {
    const f = fixture({});
    const update = { used: 42, size: 200000, cost: { amount: 0, currency: 'USD' } };
    handleUsageUpdate({ ...f, update });
    handleUsageUpdate({ ...f, update });
    const expected = [{ event: 'agent', payload: { type: 'usage', usage: null,
      contextWindow: { used: 42, size: 200000 }, sessionCost: { amount: 0, currency: 'USD' },
      cumulativeCostUsd: 0, costSessionId: 'durable-1',
    } }];
    expect(f.effects.send.mock.calls).toEqual([expected, expected]);
  });

  it('uses the transport session when no separate durable handle was reported', () => {
    const f = fixture({ durableSessionId: null });
    handleUsageUpdate({ ...f, update: { used: 42, size: 200000, cost: { amount: 1, currency: 'USD' } } });
    expect(f.effects.send.mock.calls).toEqual([[{ event: 'agent', payload: {
      type: 'usage', usage: null, contextWindow: { used: 42, size: 200000 },
      sessionCost: { amount: 1, currency: 'USD' }, cumulativeCostUsd: 1, costSessionId: 'transport-1',
    } }]]);
  });

  it('keeps cost data without attributing a cumulative charge before session identity exists', () => {
    const f = fixture({ durableSessionId: null, sessionId: null });
    handleUsageUpdate({ ...f, update: { used: 42, size: 200000, cost: { amount: 1, currency: 'USD' } } });
    expect(f.effects.send.mock.calls).toEqual([[{ event: 'agent', payload: {
      type: 'usage', usage: null, contextWindow: { used: 42, size: 200000 }, sessionCost: { amount: 1, currency: 'USD' },
    } }]]);
  });
});
