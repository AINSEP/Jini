import { describe, expect, it } from 'vitest';
import { createWindowExchangeBinding, type WindowOwnerSession } from '../surface-exchanges/window-binding.js';
import { createWindowExchangeDelivery } from '../surface-exchanges.js';

type TestRequest = { sameOrigin: boolean; session: WindowOwnerSession | null };
const owner: TestRequest = { sameOrigin: true, session: { ownerId: 'owner-a', sessionId: 'login-a' } };

async function fixture() {
  let time = 1000;
  const binding = createWindowExchangeBinding<TestRequest>(
    { resolveSameOriginOwnerSession: request => request.sameOrigin ? request.session : null },
    { now: () => time, lifetimeMs: 500 },
  );
  const first = (await binding.register({ request: owner, appId: 'workspace' }))!;
  const second = (await binding.register({ request: owner }))!;
  return { binding, first, second, expire: () => { time = 1500; } };
}

describe('window exchange binding', () => {
  it('recovers the registered surface for a live exchange without a window claim', async () => {
    const { binding, first } = await fixture();
    expect(first.expiresAt).toBe(1500);
    expect(first.surface.windowId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const answers: unknown[] = [];
    const delivery = createWindowExchangeDelivery<string, string>({
      isActive: surface => surface.windowId === first.surface.windowId,
      answer: answer => answers.push(answer),
    });
    delivery.offer({ initiator: first.surface, exchangeId: 'decision', signal: new AbortController().signal,
      direct: true, render: () => 'card' });
    const from = await binding.resolve({ request: owner, windowToken: first.windowToken });
    expect(from).toEqual({ ownerId: 'owner-a', windowId: first.surface.windowId, appId: 'workspace' });
    delivery.respond({ exchangeId: 'decision', from: from!, answer: 'approve' });
    expect(answers).toEqual([{ exchangeId: 'decision', ownerId: 'owner-a', answer: 'approve' }]);
  });

  it('refuses a bare window claim and a malformed or invalidly signed bearer', async () => {
    const { binding, first } = await fixture();
    const [payload, signature] = first.windowToken.split('.');
    const badSignature = (signature![0] === 'A' ? 'B' : 'A') + signature!.slice(1);
    for (const windowToken of [undefined, 'invalid', `${payload}.${badSignature}`]) {
      expect(await binding.resolve({ request: owner, windowToken, windowId: first.surface.windowId })).toBeNull();
    }
  });

  it('rejects a token at its expiry boundary', async () => {
    const { binding, first, expire } = await fixture();
    const request = { request: owner, windowToken: first.windowToken };
    expect(await binding.resolve(request)).toEqual(first.surface);
    expire();
    expect(await binding.resolve(request)).toBeNull();
  });

  it('rejects an authenticated window claiming a different registered window', async () => {
    const { binding, first, second } = await fixture();
    const request = { request: owner, windowToken: second.windowToken };
    expect(second.surface.windowId).not.toBe(first.surface.windowId);
    expect(await binding.resolve({ ...request, windowId: first.surface.windowId })).toBeNull();
    expect(await binding.resolve({ ...request, windowId: second.surface.windowId })).toEqual(second.surface);
  });

  it.each([
    { ownerId: 'owner-b', sessionId: 'login-a' },
    { ownerId: 'owner-a', sessionId: 'login-b' },
  ])('refuses a bearer under a different owner or login session (%j)', async session => {
    const { binding, first } = await fixture();
    expect(await binding.resolve({ request: { sameOrigin: true, session }, windowToken: first.windowToken })).toBeNull();
  });

  it.each([{ ...owner, sameOrigin: false }, { ...owner, session: null }])(
    'requires an authenticated same-origin request for registration and lookup (%j)', async request => {
      const { binding, first } = await fixture();
      expect(await binding.register({ request })).toBeNull();
      expect(await binding.resolve({ request, windowToken: first.windowToken })).toBeNull();
    },
  );
});

it('follows an authenticated rebind on the same watcher and preserves its private exchange', async () => {
  const { binding, first, second } = await fixture();
  const snapshots: (readonly string[])[] = [];
  const answers: unknown[] = [];
  const delivery = createWindowExchangeDelivery<string, string>({
    binding, isActive: () => true, answer: answer => answers.push(answer),
  });
  const signal = new AbortController().signal;
  delivery.watch({ surface: second.surface, signal, send: cards => snapshots.push(cards) });
  delivery.offer({ initiator: second.surface, exchangeId: 'private', signal, direct: false, render: () => 'private' });
  delivery.offer({ initiator: first.surface, exchangeId: 'app', signal, direct: false, render: () => 'app' });
  const rebind = { request: owner, windowToken: second.windowToken, appId: 'workspace' };
  expect(await binding.rebind({ ...rebind, windowId: first.surface.windowId })).toBeNull();
  const rebound = await binding.rebind(rebind);
  expect(rebound).toEqual({ ...second.surface, appId: 'workspace' });
  expect(await binding.resolve(rebind)).toEqual(rebound);
  expect(snapshots).toEqual([[], ['private'], ['private'], ['private', 'app']]);
  expect(() => delivery.respond({ exchangeId: 'private', from: second.surface, answer: 'stale' })).toThrow('Window exchange unavailable');
  expect(() => delivery.respond({ exchangeId: 'private', from: first.surface, answer: 'other window' })).toThrow('Window exchange unavailable');
  delivery.respond({ exchangeId: 'private', from: rebound!, answer: 'yes' });
  expect(answers).toEqual([{ exchangeId: 'private', ownerId: 'owner-a', answer: 'yes' }]);
});
