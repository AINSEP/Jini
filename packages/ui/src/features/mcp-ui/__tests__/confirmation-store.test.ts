import { afterEach, expect, it, vi } from 'vitest';
import { createConfirmationStore, DEFAULT_CONFIRMATION_TTL_MS, type ConfirmationBinding } from '../confirmation-store.js';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('copies bindings at mint and returns the original summary exactly once', () => {
  const binding = { tool: 'delete', version: 3 };
  const digestToken = vi.fn((token: string) => `digest:${token}`);
  const store = createConfirmationStore({ now: () => 100, randomToken: () => 'secret', ttlMs: 50, digestToken });
  expect(store.mint({ binding, summary: 'Delete draft 3' })).toEqual({ token: 'secret', expiresAtMs: 150 });
  binding.version = 4;
  expect(store.size()).toBe(1);
  expect(store.redeem({ token: 'unknown', binding })).toEqual({ ok: false, reason: 'unknown-or-expired' });
  expect(store.size()).toBe(1);
  expect(store.redeem({ token: 'secret', binding: { version: 3, tool: 'delete' } })).toEqual({ ok: true, confirmation: { binding: { tool: 'delete', version: 3 }, summary: 'Delete draft 3', expiresAtMs: 150 } });
  expect(store.size()).toBe(0);
  expect(store.redeem({ token: 'secret', binding: { tool: 'delete', version: 3 } })).toEqual({ ok: false, reason: 'unknown-or-expired' });
  expect(digestToken.mock.calls).toEqual([['secret'], ['unknown'], ['secret'], ['secret']]);
});

const mismatchedBindings: ConfirmationBinding[] = [
  { tool: 'erase', version: 3 }, { tool: 'delete-longer', version: 3 }, { tool: 'delete', version: '3' },
  { tool: 'delete' }, { tool: 'delete', version: 3, extra: 'x' }, { tool: 'delete', revision: 3 },
];

it.each(mismatchedBindings)('rejects and burns a token with a mismatched binding %j', binding => {
  const store = createConfirmationStore({ now: () => 0, randomToken: () => 'secret' });
  store.mint({ binding: { tool: 'delete', version: 3 }, summary: 'Delete' });
  expect(store.redeem({ token: 'secret', binding })).toEqual({ ok: false, reason: 'binding-mismatch' });
  expect(store.redeem({ token: 'secret', binding: { tool: 'delete', version: 3 } })).toEqual({ ok: false, reason: 'unknown-or-expired' });
  expect(store.size()).toBe(0);
});

it('expires at the TTL boundary while allowing the millisecond before it', () => {
  let now = 10;
  let sequence = 0;
  const store = createConfirmationStore({ now: () => now, randomToken: () => `token-${++sequence}`, ttlMs: 20 });
  store.mint({ binding: {}, summary: 'first' });
  store.mint({ binding: {}, summary: 'second' });
  now = 29;
  expect(store.redeem({ token: 'token-1', binding: {} })).toEqual({ ok: true, confirmation: { binding: {}, summary: 'first', expiresAtMs: 30 } });
  now = 30;
  expect(store.redeem({ token: 'token-2', binding: {} })).toEqual({ ok: false, reason: 'unknown-or-expired' });
  expect(store.size()).toBe(0);
});

it('reports only unexpired entries after another action is minted', () => {
  let now = 0;
  let sequence = 0;
  const store = createConfirmationStore({ now: () => now, randomToken: () => `${++sequence}`, ttlMs: 10 });
  store.mint({ binding: {}, summary: 'expired' });
  now = 10;
  store.mint({ binding: {}, summary: 'live' });
  expect(store.size()).toBe(1);
  expect(store.redeem({ token: '1', binding: {} })).toEqual({ ok: false, reason: 'unknown-or-expired' });
  now = 19;
  expect(store.size()).toBe(1);
  now = 20;
  expect(store.size()).toBe(0);
});

it('uses a five-minute default TTL and a 32-byte URL-safe unpadded crypto token', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1234);
  const getRandomValues = vi.fn((bytes: Uint8Array) => {
    for (let index = 0; index < bytes.length; index++) bytes[index] = index % 3 === 0 ? 251 : 255;
    return bytes;
  });
  vi.stubGlobal('crypto', { getRandomValues });
  const store = createConfirmationStore();
  expect(DEFAULT_CONFIRMATION_TTL_MS).toBe(300000);
  const minted = store.mint({ binding: { action: 'delete' }, summary: 'Confirm' });
  expect(minted).toEqual({ token: '-___'.repeat(10) + '-_8', expiresAtMs: 301234 });
  expect(getRandomValues).toHaveBeenCalledTimes(1);
  expect(getRandomValues.mock.calls[0]![0].length).toBe(32);
  expect(store.redeem({ token: minted.token, binding: { action: 'delete' } })).toEqual({ ok: true, confirmation: { binding: { action: 'delete' }, summary: 'Confirm', expiresAtMs: 301234 } });
});

it.each([undefined, {}])('fails closed when secure randomness is unavailable: %j', crypto => {
  vi.stubGlobal('crypto', crypto);
  const store = createConfirmationStore({ now: () => 0 });
  expect(store.size()).toBe(0);
  expect(() => store.mint({ binding: {}, summary: 'Delete' })).toThrow(new Error('createConfirmationStore requires crypto.getRandomValues; pass deps.randomToken to override.'));
  expect(store.size()).toBe(0);
});
