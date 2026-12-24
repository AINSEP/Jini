import { expect, it } from 'vitest';
import { createLocalAccessSecretStore, decideLocalAccess } from '../local-access.js';

const origin = 'http://localhost:4389';
const secret = createLocalAccessSecretStore();
const policy = { origin, secret };
const host = ['Host', 'localhost:4389'] as const;
const json = ['Content-Type', 'application/json; charset=utf-8'];
const post = { peerAddress: '127.0.0.1', method: 'POST', rawHeaders: [...host, ...json] };
const bearer = ['Authorization', 'Bearer ' + secret.token()];
const previews = { ...policy, opaqueOrigin: 'bearer-only' as const };
const opaque = ['Origin', 'null', 'Sec-Fetch-Site', 'cross-site'];

it('requires a credential by default and permits an explicit agent-free open host', () => {
  expect(decideLocalAccess(post, policy)).toMatchObject({ status: 401, code: 'SECRET_MISSING' });
  expect(decideLocalAccess(post, { ...policy, mode: 'open' })).toEqual({ ok: true });
});

it('requires a credential whenever local agents are enabled, even in open mode', () => {
  const agentHost = { ...policy, mode: 'open' as const, localAgentsEnabled: true };
  expect(decideLocalAccess(post, agentHost)).toMatchObject({ code: 'SECRET_MISSING' });
  expect(decideLocalAccess({ ...post, rawHeaders: [...post.rawHeaders, ...bearer] }, agentHost)).toEqual({ ok: true });
});

it.each([
  [[], 'HOST_MISSING'], [[...host, ...host], 'HOST_DUPLICATE'],
  [['Host', 'localhost:4390', 'X-Forwarded-Host', host[1]], 'HOST_MISMATCH'],
  [['Host', 'evil.example:4389'], 'HOST_MISMATCH'],
] as const)('requires exactly one bound authority %j', (headers, code) => {
  expect(decideLocalAccess({ ...post, rawHeaders: [...headers, ...json] }, policy)).toMatchObject({ ok: false, code });
});

it.each(['open', 'locked'] as const)('keeps browser checks on uploads and JSON in %s', mode => {
  for (const [name, value, code] of [
    ['Origin', 'null', 'ORIGIN_NULL'], ['Origin', 'https://foreign.example', 'ORIGIN_MISMATCH'],
    ['Origin', 'http://127.0.0.1:4389', 'ORIGIN_MISMATCH'], ['Origin', '', 'ORIGIN_MISMATCH'],
    ['Sec-Fetch-Site', 'cross-site', 'FETCH_SITE'], ['Sec-Fetch-Site', 'same-site', 'FETCH_SITE'],
  ] as const) {
    for (const route of ['upload', 'json'] as const) {
      const rawHeaders = [...post.rawHeaders, ...bearer, name, value];
      expect(decideLocalAccess({ ...post, rawHeaders, route }, { ...policy, mode })).toMatchObject({ ok: false, code });
    }
  }
});

it('refuses opaque origins by default and on explicit refusal even with a valid bearer', () => {
  const rawHeaders = [...post.rawHeaders, ...opaque, ...bearer];
  for (const config of [policy, { ...policy, opaqueOrigin: 'refuse' as const }]) {
    expect(decideLocalAccess({ ...post, rawHeaders }, config)).toEqual({
      ok: false, status: 403, code: 'ORIGIN_NULL', message: 'Opaque Origin null is forbidden on local routes.',
    });
  }
});

it.each(['open', 'locked'] as const)('accepts a bearer from an opaque preview in %s', mode => {
  for (const headers of [opaque, ['Origin', 'null']]) {
    const rawHeaders = [...post.rawHeaders, ...headers, ...bearer];
    expect(decideLocalAccess({ ...post, rawHeaders }, { ...previews, mode })).toEqual({ ok: true });
  }
});

it.each(['open', 'locked'] as const)('requires the launch bearer even with a valid shell cookie in %s', mode => {
  const cookie = ['Cookie', secret.cookie({ origin }).split(';')[0]!];
  const wrong = ['Authorization', 'Bearer ' + createLocalAccessSecretStore().token()];
  for (const extra of [[], wrong, cookie, [...wrong, ...cookie], [...bearer, ...bearer], ['Authorization', secret.token()]]) {
    const rawHeaders = [...post.rawHeaders, ...opaque, ...extra];
    expect(decideLocalAccess({ ...post, rawHeaders }, { ...previews, mode })).toEqual({
      ok: false, status: 401, code: 'ORIGIN_NULL_TOKEN_REQUIRED',
      message: 'For Origin: null, send Authorization: Bearer <token> using the current launch token.',
    });
  }
});

it('rejects an invalid opaque origin policy even on a request without Origin', () => {
  // @ts-expect-error Exercise runtime validation of untyped host configuration.
  expect(decideLocalAccess(post, { ...policy, opaqueOrigin: 'allow' })).toMatchObject({ ok: false, code: 'INVALID_POLICY' });
});

it.each([
  [['Host', 'localhost:4390', ...json, ...opaque], 'HOST_MISMATCH'],
  [[...host, 'Content-Type', 'text/plain', ...opaque], 'JSON_REQUIRED'],
  [[...post.rawHeaders, 'Origin', 'null', 'Sec-Fetch-Site', 'same-site'], 'FETCH_SITE'],
  [[...post.rawHeaders, 'Sec-Fetch-Site', 'cross-site'], 'FETCH_SITE'],
  [[...post.rawHeaders, 'Origin', origin, 'Sec-Fetch-Site', 'cross-site'], 'FETCH_SITE'],
  [[...post.rawHeaders, ...opaque, 'Origin', 'null'], 'ORIGIN_MISMATCH'],
  [[...post.rawHeaders, 'Origin', 'https://foreign.example'], 'ORIGIN_MISMATCH'],
] as const)('rejects %j with %s despite a valid preview bearer', (headers, code) => {
  const rawHeaders = [...headers, ...bearer];
  expect(decideLocalAccess({ ...post, rawHeaders }, previews)).toMatchObject({ ok: false, code });
});

it.each(['text/plain', 'application/x-www-form-urlencoded', 'application/jsonp', ''])('rejects %s except on uploads', value => {
  const rawHeaders = [...host, 'Content-Type', value, 'Origin', origin, 'Sec-Fetch-Site', 'same-origin'];
  expect(decideLocalAccess({ ...post, rawHeaders }, policy)).toMatchObject({ code: 'JSON_REQUIRED' });
  expect(decideLocalAccess({ ...post, rawHeaders, route: 'upload' }, { ...policy, mode: 'open' })).toEqual({ ok: true });
});

it('locks to the current launch via either credential', () => {
  const locked = { ...policy, mode: 'locked' as const };
  const cookie = secret.cookie({ origin });
  expect(cookie).toContain('4389=' + secret.token() + '; Path=/; HttpOnly; SameSite=Strict');
  for (const extra of [[], ['Authorization', 'Bearer wrong'], ['Cookie', cookie.replace('4389', '4390')]]) {
    const rawHeaders = [...post.rawHeaders, ...extra];
    expect(decideLocalAccess({ ...post, rawHeaders }, locked)).toMatchObject({ status: 401, code: extra.length ? 'SECRET_INVALID' : 'SECRET_MISSING' });
  }
  for (const extra of [bearer, ['Cookie', 'other=x; ' + cookie.split(';')[0]]]) {
    const rawHeaders = [...post.rawHeaders, ...extra, 'Sec-Fetch-Site', 'none'];
    expect(decideLocalAccess({ ...post, rawHeaders }, locked)).toEqual({ ok: true });
    expect(decideLocalAccess({ ...post, rawHeaders }, { ...locked, secret: createLocalAccessSecretStore() })).toMatchObject({ code: 'SECRET_INVALID' });
  }
});

it('fails closed on invalid bindings, incomplete pairs and duplicate browser headers', () => {
  expect(decideLocalAccess(post, { ...policy, origin: 'https://example.org' })).toMatchObject({ code: 'INVALID_POLICY' });
  expect(() => secret.cookie({ origin: origin + '/path' })).toThrow(expect.objectContaining({ code: 'INVALID_POLICY' }));
  expect(secret.cookie({ origin: 'https://localhost' })).toMatch(/^local_access_443=.*; Secure$/);
  expect(secret.cookie({ origin: 'http://localhost' })).toMatch(/^local_access_80=/);
  expect(decideLocalAccess({ ...post, rawHeaders: ['Host'] }, policy)).toMatchObject({ code: 'INVALID_REQUEST' });
  const rawHeaders = [...host, 'Origin', origin, 'origin', origin];
  expect(decideLocalAccess({ method: 'GET', rawHeaders }, policy)).toMatchObject({ code: 'ORIGIN_MISMATCH' });
  expect(decideLocalAccess({ method: 'PATCH', rawHeaders: [...host] }, policy)).toMatchObject({ code: 'JSON_REQUIRED' });
});

it.each([undefined, 'unknown', '192.0.2.1', '127.23.4.5', '::1', '::ffff:127.23.4.5'])(
  'uses the transport peer for access without credentials (%s)', (peerAddress) => {
    const request = { ...post, peerAddress };
    const open = { ...policy, mode: 'open' as const };
    if (peerAddress === undefined || peerAddress === 'unknown' || peerAddress === '192.0.2.1') {
      expect(decideLocalAccess(request, open)).toMatchObject({ code: 'DIRECT_LOCAL_REQUIRED' });
      expect(decideLocalAccess({ ...request, rawHeaders: [...post.rawHeaders, ...bearer] }, open)).toEqual({ ok: true });
    } else {
      expect(decideLocalAccess(request, open)).toEqual({ ok: true });
    }
  },
);
