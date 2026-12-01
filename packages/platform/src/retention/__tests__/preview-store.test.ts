import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { createCleanupPreviewStore } from '../preview-store.js';

it('a token cannot be replayed or used by another admin', () => {
  let now = 0;
  const randomToken = ({ bytes }: { bytes: number }) => { expect(bytes).toBe(16); return randomBytes(bytes).toString('hex'); };
  const store = createCleanupPreviewStore({ randomToken, mono: () => now }, { ttlMs: 100 });
  const required = { principal: 'alice', kind: 'chats', scope: 'ws' };
  const first = store.put({ ...required, payload: { ids: ['a', 'b'] } }, {});
  expect(store.take({ ...required, principal: 'bob', token: first.token }, {})).toBeNull();
  expect(store.take({ ...required, scope: 'other', token: first.token }, {})).toBeNull();
  const taken = store.take({ ...required, token: first.token }, {});
  expect(taken?.payload).toEqual({ ids: ['a', 'b'] });
  expect(store.take({ ...required, token: first.token }, {})).toBeNull();
  now = 90;
  const rotated = store.put({ ...required, payload: { ids: ['b'], deadline: taken!.deadline } }, {});
  expect(rotated.deadline).toBe(100);
  now = 100;
  expect(store.take({ ...required, token: rotated.token }, {})).toBeNull();
  const next = store.put({ ...required, payload: { ids: ['c'] } }, {});
  const replacement = store.put({ ...required, payload: { ids: ['d'] } }, {});
  expect(store.take({ ...required, token: next.token }, {})).toBeNull();
  expect(store.take({ ...required, token: replacement.token }, {})?.payload).toEqual({ ids: ['d'] });
});

it('gives each cleanup kind an independent default fifteen-minute preview lifetime', () => {
  let now = 1000;
  const tokens = ['feed'.repeat(8), 'face'.repeat(8)];
  const store = createCleanupPreviewStore({ mono: () => now, randomToken: ({ bytes }) => {
    expect(bytes).toBe(16);
    const token = tokens.shift();
    if (!token) throw new Error('Unexpected request for token');
    return token;
  } });
  const scope = { principal: 'owner', scope: 'site-west' };
  const chats = store.put({ ...scope, kind: 'chats', payload: { ids: ['chat-3'] } });
  expect(chats).toEqual({ token: 'feed'.repeat(8), deadline: 901000 });
  now = 2000;
  const storage = store.put({ ...scope, kind: 'storage', payload: { ids: ['asset-1'] } });
  expect(storage).toEqual({ token: 'face'.repeat(8), deadline: 902000 });
  expect(store.take({ ...scope, kind: 'storage', token: chats.token })).toBeNull();
  now = 901000;
  expect(store.take({ ...scope, kind: 'chats', token: chats.token })).toBeNull();
  expect(store.take({ ...scope, kind: 'storage', token: storage.token }))
    .toEqual({ payload: { ids: ['asset-1'] }, deadline: 902000 });
});

it('releases expired previews during the next put while retaining live previews', () => {
  let now = 0;
  let serial = 0;
  const store = createCleanupPreviewStore({ mono: () => now, randomToken: () => `token-${++serial}` }, { ttlMs: 100 });
  const scope = { principal: 'owner', scope: 'workspace' };
  const expired = store.put({ ...scope, kind: 'chats', payload: { ids: ['old'] } });
  now = 50;
  const live = store.put({ ...scope, kind: 'storage', payload: { ids: ['live'] } });
  now = 100;
  const next = store.put({ ...scope, kind: 'sessions', payload: { ids: ['new'] } });
  expect(store.take({ ...scope, kind: 'chats', token: expired.token })).toBeNull();
  expect(store.take({ ...scope, kind: 'storage', token: live.token }))
    .toEqual({ payload: { ids: ['live'] }, deadline: 150 });
  expect(store.take({ ...scope, kind: 'sessions', token: next.token }))
    .toEqual({ payload: { ids: ['new'] }, deadline: 200 });
});
