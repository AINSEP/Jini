import { expect, it } from 'vitest';
import { createWindowExchangeDelivery } from '../surface-exchanges.js';

it('routes one claim to two app windows, resends on rejoin, and clears both after the first valid answer', () => {
  const left = { ownerId: 'owner', windowId: 'left', appId: 'app-a' };
  const right = { ...left, windowId: 'right' };
  const other = { ...left, windowId: 'other', appId: 'app-b' };
  const answers: unknown[] = [];
  const active = new Set([left, right, other].map(surface => JSON.stringify(surface)));
  const service = createWindowExchangeDelivery<string, string>({
    isActive: surface => active.has(JSON.stringify(surface)),
    answer(input) {
      if (input.answer === 'invalid') throw new Error('invalid decision');
      answers.push(input);
    },
  });
  const watch = (surface: typeof left) => {
    const snapshots: (readonly string[])[] = [];
    const lifetime = new AbortController();
    service.watch({ surface, signal: lifetime.signal, send: cards => snapshots.push(cards) });
    return { snapshots, disconnect: () => lifetime.abort() };
  };
  const a = watch(left);
  const b = watch(right);
  const c = watch(other);
  const run = new AbortController();
  service.offer({
    exchangeId: 'canonical', initiator: left, direct: false, signal: run.signal,
    render: id => `addressed:${id}`,
  });
  b.disconnect();
  const rejoined = watch(right);
  const respond = (from: typeof left, answer: string) => service.respond({ exchangeId: 'canonical', from, answer });
  expect(rejoined.snapshots).toEqual([['addressed:right']]);
  expect(() => respond(other, 'yes')).toThrow('Window exchange unavailable');
  expect(() => respond(left, 'invalid')).toThrow('invalid decision');
  respond(right, 'yes');
  expect(() => respond(left, 'no')).toThrow('Window exchange unavailable');
  expect(answers).toEqual([{ exchangeId: 'canonical', ownerId: 'owner', answer: 'yes' }]);
  expect(a.snapshots).toEqual([[], ['addressed:left'], []]);
  expect(b.snapshots).toEqual([[], ['addressed:right']]);
  expect(rejoined.snapshots).toEqual([['addressed:right'], []]);
  expect(c.snapshots).toEqual([[], [], []]);
});
