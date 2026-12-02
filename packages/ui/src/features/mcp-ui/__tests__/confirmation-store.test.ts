import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIRMATION_TTL_MS, createConfirmationStore, type ConfirmationBinding } from '../confirmation-store.js';

const BINDING = { toolId: 'content_post_delete', workspaceId: 'w1', entityId: 'p1', entityVersion: 3 };

function createTestStore(overrides: Parameters<typeof createConfirmationStore>[0] = {}) {
  let clock = 1_000;
  let counter = 0;
  const store = createConfirmationStore({
    now: () => clock,
    randomToken: () => `token-${++counter}`,
    ...overrides,
  });
  return {
    store,
    advance(ms: number) {
      clock += ms;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createConfirmationStore', () => {
  it('mints a token that redeems exactly once against its own binding', () => {
    const { store } = createTestStore();
    const { token } = store.mint({ binding: BINDING, summary: 'Delete post p1' });

    const first = store.redeem({ token, binding: BINDING });
    expect(first).toEqual({
      ok: true,
      confirmation: { binding: BINDING, summary: 'Delete post p1', expiresAtMs: 1_000 + DEFAULT_CONFIRMATION_TTL_MS },
    });

    // A replay is indistinguishable from a guess, by design — see the module's rejection-reason doc.
    expect(store.redeem({ token, binding: BINDING })).toEqual({ ok: false, reason: 'unknown-or-expired' });
  });

  it('copies the binding at mint time, so mutating the caller’s object cannot change what was agreed', () => {
    const { store } = createTestStore();
    const mutable = { ...BINDING };
    const { token } = store.mint({ binding: mutable, summary: 's' });
    mutable.entityVersion = 99;
    expect(store.redeem({ token, binding: { ...BINDING, entityVersion: 99 } })).toEqual({
      ok: false,
      reason: 'binding-mismatch',
    });
  });

  it('rejects an unknown token', () => {
    const { store } = createTestStore();
    expect(store.redeem({ token: 'never-minted', binding: BINDING })).toEqual({ ok: false, reason: 'unknown-or-expired' });
  });

  it('rejects an expired token with the same reason as an unknown one', () => {
    const { store, advance } = createTestStore({ ttlMs: 100 });
    const { token } = store.mint({ binding: BINDING, summary: 's' });
    advance(101);
    expect(store.redeem({ token, binding: BINDING })).toEqual({ ok: false, reason: 'unknown-or-expired' });
  });

  it.each([
    ['a changed string value', { ...BINDING, entityId: 'p2' }],
    ['a changed numeric value', { ...BINDING, entityVersion: 4 }],
    ['a value whose length differs', { ...BINDING, entityId: 'p1-longer' }],
    ['an extra key', { ...BINDING, principalId: 'u1' }],
    ['a missing key', { toolId: BINDING.toolId, workspaceId: 'w1', entityId: 'p1' }],
    // Same key count, different key names — the case a length check alone would let through.
    ['a renamed key at the same count', { toolId: BINDING.toolId, workspaceId: 'w1', entityId: 'p1', version: 3 }],
    ['a string where a number was minted', { ...BINDING, entityVersion: '3' }],
  ])('rejects %s as a binding mismatch', (_label, binding) => {
    const { store } = createTestStore();
    const { token } = store.mint({ binding: BINDING, summary: 's' });
    expect(store.redeem({ token, binding: binding as Record<string, string | number> })).toEqual({
      ok: false,
      reason: 'binding-mismatch',
    });
  });

  it('burns a token even when the binding does not match, so it cannot be probed against other bindings', () => {
    const { store } = createTestStore();
    const { token } = store.mint({ binding: BINDING, summary: 's' });
    store.redeem({ token, binding: { ...BINDING, entityId: 'wrong' } });
    expect(store.redeem({ token, binding: BINDING })).toEqual({ ok: false, reason: 'unknown-or-expired' });
    expect(store.size()).toBe(0);
  });

  it('sweeps expired entries on mint and on size', () => {
    const { store, advance } = createTestStore({ ttlMs: 100 });
    store.mint({ binding: BINDING, summary: 'first' });
    expect(store.size()).toBe(1);
    advance(101);
    expect(store.size()).toBe(0);

    store.mint({ binding: BINDING, summary: 'second' });
    advance(101);
    store.mint({ binding: BINDING, summary: 'third' });
    expect(store.size()).toBe(1);
  });

  it('keys entries through the injected digest, so a Node consumer can restore hashing at rest', () => {
    const digestToken = vi.fn((token: string) => `sha:${token}`);
    const { store } = createTestStore({ digestToken });
    const { token } = store.mint({ binding: BINDING, summary: 's' });
    expect(digestToken).toHaveBeenCalledWith(token);
    expect(store.redeem({ token, binding: BINDING }).ok).toBe(true);
  });

  it('defaults its clock and TTL when neither is injected', () => {
    const store = createConfirmationStore({ randomToken: () => 'fixed' });
    const before = Date.now();
    const { expiresAtMs } = store.mint({ binding: BINDING, summary: 's' });
    expect(expiresAtMs).toBeGreaterThanOrEqual(before + DEFAULT_CONFIRMATION_TTL_MS);
    expect(store.redeem({ token: 'fixed', binding: BINDING }).ok).toBe(true);
  });

  it('defaults to 256 bits of crypto.getRandomValues, base64url-encoded', () => {
    const store = createConfirmationStore();
    const tokens = new Set([0, 1, 2].map(() => store.mint({ binding: BINDING, summary: 's' }).token));
    expect(tokens.size).toBe(3);
    for (const token of tokens) {
      // 32 bytes base64url, padding stripped.
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });

  it('refuses to mint rather than fall back to Math.random when getRandomValues is unavailable', () => {
    vi.stubGlobal('crypto', {});
    const store = createConfirmationStore();
    expect(() => store.mint({ binding: BINDING, summary: 's' })).toThrow(/crypto\.getRandomValues/);
  });
});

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
