import { expect, it } from 'vitest';
import { createSurfaceExchangeStore, createWindowExchangeDelivery } from '../surface-exchanges.js';

import { scheduler } from './surface-fixture.js';

it('routes one claim to two app windows, resends on rejoin, and clears both after the first valid answer', async () => {
  const left = { ownerId: 'owner', windowId: 'left', appId: 'app-a' };
  const right = { ...left, windowId: 'right' };
  const other = { ...left, windowId: 'other', appId: 'app-b' };
  const run = new AbortController();
  const store = createSurfaceExchangeStore({
    clock: { nowMs: () => Date.now() }, scheduler, idGenerator: { newId: () => 'canonical' }, defaultChannel: 'mcp-ui',
  });
  const decision = store.openWindowDecision<string>({
    binding: { principalId: left.ownerId, toolId: 'confirm' }, signal: run.signal,
    validate(answer) { if (answer === 'invalid') throw new Error('invalid decision'); },
  });
  const active = new Set([left, right, other].map(surface => JSON.stringify(surface)));
  const service = createWindowExchangeDelivery<string, string>({
    isActive: surface => active.has(JSON.stringify(surface)),
    answer: decision.answer,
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
  service.offer({
    exchangeId: decision.id, initiator: left, direct: false, signal: decision.signal,
    render: id => `addressed:${id}`,
  });
  b.disconnect();
  const rejoined = watch(right);
  const respond = (from: typeof left, answer: string) => service.respond({ exchangeId: 'canonical', from, answer });
  expect(rejoined.snapshots).toEqual([['addressed:right']]);
  expect(() => respond(other, 'yes')).toThrow('Window exchange unavailable');
  expect(() => respond(left, 'invalid')).toThrow('invalid decision');
  expect(store.deliver({ exchangeId: decision.id, principalId: left.ownerId, params: { answer: 'bypass' } }))
    .toEqual({ ok: false, reason: 'unknown-or-closed' });
  respond(right, 'yes');
  expect(() => respond(left, 'no')).toThrow('Window exchange unavailable');
  expect(await decision.result).toEqual({ status: 'received', params: { answer: 'yes' } });
  expect(store.size()).toBe(0);
  expect(a.snapshots).toEqual([[], ['addressed:left'], []]);
  expect(b.snapshots).toEqual([[], ['addressed:right']]);
  expect(rejoined.snapshots).toEqual([['addressed:right'], []]);
  expect(c.snapshots).toEqual([[], [], []]);
});

it('clears observers on deadline and detaches failed subscriptions separately', async () => {
  let time = 0;
  const timers: (() => void)[] = [];
  const store = createSurfaceExchangeStore({
    clock: { nowMs: () => time },
    scheduler: { schedule({ callback }) { timers.push(callback); return () => {}; } },
    idGenerator: { newId: () => 'deadline' }, defaultChannel: 'mcp-ui',
  }, { idleTtlMs: 10, maxLifetimeMs: 20 });
  const owner = { ownerId: 'owner', windowId: 'modal', appId: 'app' };
  const observer = { ...owner, windowId: 'observer' };
  const run = new AbortController();
  const decision = store.openWindowDecision<string>({
    binding: { principalId: owner.ownerId, toolId: 'confirm' }, signal: run.signal, validate: () => {},
  });
  const delivery = createWindowExchangeDelivery<string, string>({ isActive: () => true, answer: decision.answer });
  const snapshots: (readonly string[])[] = [];
  const modalSnapshots: (readonly string[])[] = [];
  const observing = new AbortController();
  let failedSends = 0;
  let rejectedSends = 0;
  delivery.watch({ surface: observer, signal: observing.signal, send() { failedSends++; throw new Error('disconnected'); } });
  delivery.watch({ surface: observer, signal: observing.signal, async send() { rejectedSends++; throw new Error('transport rejected'); } });
  await Promise.resolve();
  delivery.watch({ surface: observer, signal: observing.signal, send: cards => snapshots.push(cards) });
  delivery.watch({ surface: owner, signal: observing.signal, send: cards => modalSnapshots.push(cards) });
  delivery.offer({ exchangeId: decision.id, initiator: owner, direct: true, signal: decision.signal, render: window => window });
  expect(failedSends).toBe(1);
  expect(rejectedSends).toBe(1);
  expect(snapshots).toEqual([[], ['observer']]);
  expect(modalSnapshots).toEqual([[], []]);
  expect(store.size()).toBe(1);
  time = 10;
  timers[1]!();
  expect(await decision.result).toEqual({ status: 'expired' });
  expect(snapshots).toEqual([[], ['observer'], []]);
  expect(modalSnapshots).toEqual([[], [], []]);
  expect(failedSends).toBe(1);
  expect(rejectedSends).toBe(1);
});
