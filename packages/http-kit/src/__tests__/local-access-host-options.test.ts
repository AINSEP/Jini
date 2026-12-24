import { describe, expect, it, vi } from 'vitest';
import { createLocalAccessPairing, createLocalAccessSecretStore, decideLocalAccess, type LocalAccessPolicy } from '../local-access.js';

const origin = 'http://127.0.0.1:19385';

describe('local access host options', () => {
  it('separates shell cookies from MCP bearer credentials and applies host refusal statuses', () => {
    const secret = createLocalAccessSecretStore({ separateShellToken: true, bearerToken: 'host-credential' });
    const cookie = secret.cookie({ origin }).split(';')[0]!;
    const policy = { origin, secret, mode: 'locked', refusalStatuses: { SECRET_INVALID: 403 } } as const;
    const check = (credential: LocalAccessPolicy['credential'], labels: string[]) =>
      decideLocalAccess({ method: 'GET', rawHeaders: ['Host', new URL(origin).host, ...labels] }, { ...policy, credential: credential! });
    const bearer = ['Authorization', 'Bearer host-credential'];
    expect(cookie).not.toContain('host-credential');
    expect(check('shell-cookie', ['Cookie', cookie])).toEqual({ ok: true });
    expect(check('shell-cookie', [...bearer, 'Cookie', cookie])).toMatchObject({ code: 'SECRET_INVALID', status: 403 });
    expect(check('mcp-bearer', ['Cookie', cookie])).toMatchObject({ code: 'SECRET_INVALID', status: 403 });
    expect(check('mcp-bearer', ['Authorization', 'Bearer ' + secret.shellToken!()])).toMatchObject({ code: 'SECRET_INVALID' });
    expect(check('mcp-bearer', bearer)).toEqual({ ok: true });
  });

  it('issues and checks the configured shell cookie instead of the default name', () => {
    const shellCookieName = 'host_session';
    const secret = createLocalAccessSecretStore({ bearerToken: 'session', shellCookieName });
    expect(secret.cookie({ origin })).toBe('host_session=session; Path=/; HttpOnly; SameSite=Strict');
    const check = (cookie: string, name = shellCookieName) => decideLocalAccess({
      method: 'GET', rawHeaders: ['Host', new URL(origin).host, 'Cookie', cookie],
    }, { origin, secret, shellCookieName: name, credential: 'shell-cookie' });
    expect(check('host_session=session')).toEqual({ ok: true });
    expect(check('local_access_19385=session')).toMatchObject({ code: 'SECRET_INVALID' });
    expect(check('host_session=session; host_session=session')).toMatchObject({ code: 'HEADER_DUPLICATE' });
    expect(check('host_session=session', 'bad;name')).toMatchObject({ code: 'INVALID_POLICY' });
  });

  it('refuses duplicate security headers in open mode and keeps the host-selected status', () => {
    const policy = { origin, secret: createLocalAccessSecretStore(), rejectDuplicateHeaders: true,
      refusalStatuses: { HEADER_DUPLICATE: 403, HOST_DUPLICATE: 403 } };
    const host = new URL(origin).host;
    for (const name of ['authorization', 'cookie', 'origin', 'sec-fetch-site', 'content-type']) {
      expect(decideLocalAccess({ method: 'GET', rawHeaders: ['Host', host, name, 'x', name.toUpperCase(), 'x'] }, policy))
        .toMatchObject({ code: 'HEADER_DUPLICATE', status: 403 });
    }
    expect(decideLocalAccess({ method: 'GET', rawHeaders: ['Host', host, 'Host', host] }, policy))
      .toMatchObject({ code: 'HOST_DUPLICATE', status: 403 });
  });

  it('expires codes at the deadline, replaces old links and redeems a fresh code once', () => {
    let time = 100;
    const secret = createLocalAccessSecretStore();
    const pairing = createLocalAccessPairing({ origin, path: '/pair', secret }, { now: () => time, lifetimeMs: 10 });
    const issue = () => new URL(pairing.link()).searchParams.get('code')!;
    const expired = issue();
    time += 10;
    expect(pairing.redeem({ code: expired })).toBeUndefined();
    const replaced = issue();
    const code = issue();
    expect(pairing.redeem({ code: replaced })).toBeUndefined();
    expect(pairing.redeem({ code })).toBe(secret.cookie({ origin }));
    expect(pairing.redeem({ code })).toBeUndefined();
  });
});

it.each([undefined, 'null'])('requires an exact bearer header for Origin %s when configured', requestOrigin => {
  const secret = createLocalAccessSecretStore({ bearerToken: 'local-token' });
  const check = (authorization: string, strictBearer?: boolean) => decideLocalAccess({
    method: 'GET',
    rawHeaders: ['Host', new URL(origin).host, 'Authorization', authorization, ...(requestOrigin ? ['Origin', requestOrigin] : [])],
  }, { origin, secret, credential: 'mcp-bearer', opaqueOrigin: 'bearer-only', ...(strictBearer === undefined ? {} : { strictBearer }) });

  expect(check('Bearer local-token', true)).toEqual({ ok: true });
  expect(check('bearer local-token')).toEqual({ ok: true });
  for (const value of ['bearer local-token', 'Bearer  local-token', 'Bearer\tlocal-token', 'Bearer local-token\n']) {
    expect(check(value, true)).toMatchObject({
      ok: false, code: requestOrigin ? 'ORIGIN_NULL_TOKEN_REQUIRED' : 'BEARER_FORMAT',
    });
  }
});

it('consults the opaque asset callback only for eligible GET requests', () => {
  const rawHeaders = ['Host', new URL(origin).host, 'Origin', 'null', 'Sec-Fetch-Site', 'cross-site',
    'Sec-Fetch-Dest', 'script', 'Sec-Fetch-Mode', 'cors'];
  const admitOpaqueAsset = vi.fn(() => '/assets/module.js');
  const policy = { origin, secret: createLocalAccessSecretStore(), admitOpaqueAsset };
  const candidate = { peerAddress: '127.0.0.1', method: 'GET', path: '/frame/key/module.js', rawHeaders };
  expect(decideLocalAccess(candidate, policy)).toEqual({ ok: true, rewritePath: '/assets/module.js' });
  expect(admitOpaqueAsset).toHaveBeenCalledExactlyOnceWith({
    path: candidate.path, fetchSite: 'cross-site', fetchDest: 'script', fetchMode: 'cors',
  });
  for (const request of [
    { ...candidate, method: 'HEAD' },
    { ...candidate, upgrade: true },
    { ...candidate, rawHeaders: [...rawHeaders, 'Authorization', 'Bearer invalid'] },
    { ...candidate, rawHeaders: [...rawHeaders, 'Sec-Fetch-Dest', 'iframe'] },
    { ...candidate, rawHeaders: [...rawHeaders, 'Sec-Fetch-Site', 'cross-site'] },
  ]) {
    expect(decideLocalAccess(request, policy)).toMatchObject({ code: 'ORIGIN_NULL' });
  }
  expect(admitOpaqueAsset).toHaveBeenCalledOnce();
});

it.each([
  ['same-origin page', '/page', ['Sec-Fetch-Site', 'same-origin'], false, 401, 200],
  ['external link', '/page', ['Sec-Fetch-Site', 'cross-site', 'Sec-Fetch-Mode', 'navigate', 'Sec-Fetch-Dest', 'document'], false, 403, 200],
  ['same-site external link', '/page', ['Sec-Fetch-Site', 'same-site', 'Sec-Fetch-Mode', 'navigate', 'Sec-Fetch-Dest', 'document'], false, 403, 200],
  ['foreign origin', '/page', ['Origin', 'https://foreign.example'], false, 403, 403],
  ['opaque origin', '/page', ['Origin', 'null'], false, 403, 403],
  ['external frame', '/page', ['Sec-Fetch-Site', 'cross-site', 'Sec-Fetch-Mode', 'navigate', 'Sec-Fetch-Dest', 'iframe'], false, 403, 403],
  ['external subresource', '/page', ['Sec-Fetch-Site', 'cross-site', 'Sec-Fetch-Mode', 'no-cors', 'Sec-Fetch-Dest', 'script'], false, 403, 403],
  ['external API link', '/api', ['Sec-Fetch-Site', 'cross-site', 'Sec-Fetch-Mode', 'navigate', 'Sec-Fetch-Dest', 'document'], false, 403, 403],
  ['API route', '/API/status', [], false, 401, 401],
  ['encoded route', '/%61pi/status', [], false, 401, 401],
  ['mounted API route', '/status', [], false, 401, 401],
  ['upgrade', '/page', [], true, 401, 401],
] as const)('scopes public page admission to ordinary non-API reads (%s)', (name, path, headers, upgrade, off, on) => {
  const request = {
    peerAddress: '127.0.0.1', method: 'GET', path, upgrade,
    ...(name === 'mounted API route' && { basePath: '/api' }),
    rawHeaders: ['Host', new URL(origin).host, ...headers],
  };
  for (const [options, expected] of [[{}, off], [{ allowUnauthenticatedPages: true }, on]] as const) {
    const result = decideLocalAccess(request, { origin, secret: createLocalAccessSecretStore(), ...options });
    expect(result.ok ? 200 : result.status).toBe(expected);
  }
});

it('identifies only a verified launcher credential after browser admission', () => {
  const launcherCredential = { header: 'X-Launch-Key', token: 'launch-key' };
  const policy = { origin, secret: createLocalAccessSecretStore() };
  const check = (headers: string[], enabled = true) => decideLocalAccess({
    method: 'GET', rawHeaders: ['Host', new URL(origin).host, ...headers],
  }, { ...policy, ...(enabled && { launcherCredential }) });
  const credential = ['x-launch-key', 'launch-key'];
  expect(check(credential, false)).toMatchObject({ code: 'SECRET_MISSING' });
  expect(check(credential)).toEqual({ ok: true, launcher: true });
  expect(check(['X-Launch-Key', 'wrong'])).toMatchObject({ code: 'SECRET_INVALID' });
  expect(check([...credential, 'X-Launch-Key', 'launch-key'])).toMatchObject({ code: 'HEADER_DUPLICATE' });
  expect(check([...credential, 'Origin', 'https://foreign.example'])).toMatchObject({ code: 'ORIGIN_MISMATCH' });
  expect(check([...credential, 'Origin', 'null'])).toMatchObject({ code: 'ORIGIN_NULL' });
});

it.each([
  ['empty', 'POST', '/api/items', [], 415, 200],
  ['zero length', 'POST', '/api/items', ['Content-Length', '0'], 415, 200],
  ['positive length', 'POST', '/api/items', ['Content-Length', '1'], 415, 415],
  ['chunked', 'POST', '/api/items', ['Transfer-Encoding', 'chunked'], 415, 415],
  ['JSON', 'POST', '/api/items', ['Content-Length', '2', 'Content-Type', 'application/json'], 200, 200],
  ['GET with a body', 'GET', '/api/items', ['Content-Length', '1'], 200, 415],
  ['exact exemption', 'POST', '/api/text', ['Transfer-Encoding', 'chunked'], 415, 200],
  ['nearby route', 'POST', '/api/text/other', ['Transfer-Encoding', 'chunked'], 415, 415],
] as const)('selects the JSON policy using request framing (%s)', (_name, method, path, headers, off, on) => {
  const request = { peerAddress: '127.0.0.1', method, path, rawHeaders: ['Host', new URL(origin).host, ...headers] };
  const policy = { origin, secret: createLocalAccessSecretStore(), mode: 'open' } as const;
  for (const [options, expected] of [[{}, off], [{ jsonBodyPolicy: { exemptPaths: ['/api/text'] } }, on]] as const) {
    const result = decideLocalAccess(request, { ...policy, ...options });
    expect(result.ok ? 200 : result.status).toBe(expected);
  }
});

it.each([
  [{}, '/'],
  [{ shellCookiePath: '/shell' }, '/shell'],
] as const)('sets and clears the shell session at the same path (%j)', (options, path) => {
  const store = createLocalAccessSecretStore({ ...options, bearerToken: 'session', shellCookieName: 'shell' });
  const origin = 'https://localhost';
  const attributes = '; Path=' + path + '; HttpOnly; SameSite=Strict; Secure';
  expect(store.cookie({ origin })).toBe('shell=session' + attributes);
  expect(store.clearCookie({ origin })).toBe('shell=' + attributes + '; Max-Age=0');
  const pairing = createLocalAccessPairing({ origin, path: '/pair', secret: store });
  const code = new URL(pairing.link()).searchParams.get('code')!;
  expect(pairing.redeem({ code })).toBe(store.cookie({ origin }));
});

it('rejects cookie paths that could alter the Set-Cookie attributes', () => {
  expect(() => createLocalAccessSecretStore({ shellCookiePath: '/shell; Secure' })).toThrow();
});

it.each(['cross-site', 'same-origin', undefined])('tells the opaque asset callback the fetch site (%s)', site => {
  const admitOpaqueAsset = vi.fn(() => true);
  const rawHeaders = ['Host', new URL(origin).host, 'Origin', 'null', ...(site ? ['Sec-Fetch-Site', site] : [])];
  decideLocalAccess({ peerAddress: '127.0.0.1', method: 'GET', path: '/frame/module.js', rawHeaders },
    { origin, secret: createLocalAccessSecretStore(), admitOpaqueAsset });
  expect(admitOpaqueAsset).toHaveBeenCalledExactlyOnceWith({ path: '/frame/module.js', ...(site && { fetchSite: site }) });
});

it.each([
  '/..', '/assets/../secret', '/assets/./module.js', '/assets/%2e%2e/secret', '/assets/.%2E/secret',
  '/assets/%2E./secret', '/assets/..%2Fsecret', '/assets%2f..', '/assets/%2e%2e%5csecret', '/assets\\..\\secret',
])('does not rewrite to a path with dot segments (%s)', rewrite => {
  const rawHeaders = ['Host', new URL(origin).host, 'Origin', 'null'];
  expect(decideLocalAccess({ peerAddress: '127.0.0.1', method: 'GET', path: '/frame/module.js', rawHeaders },
    { origin, secret: createLocalAccessSecretStore(), admitOpaqueAsset: () => rewrite }))
    .toMatchObject({ ok: false, code: 'ORIGIN_NULL' });
});

it.each(['/assets/module.js', '/assets/..module.js', '/assets/.../module.js', '/assets/a%2fb.js', '/assets/%2ehidden'])(
  'still rewrites to a path without dot segments (%s)', rewrite => {
    const rawHeaders = ['Host', new URL(origin).host, 'Origin', 'null'];
    expect(decideLocalAccess({ peerAddress: '127.0.0.1', method: 'GET', path: '/frame/module.js', rawHeaders },
      { origin, secret: createLocalAccessSecretStore(), admitOpaqueAsset: () => rewrite }))
      .toEqual({ ok: true, rewritePath: rewrite });
  });

it.each(['Forwarded', 'X-Forwarded-For', 'X-Forwarded-Host', 'X-Forwarded-Proto', 'X-Real-IP', 'Via'])(
  'requires a credential in the presence of %s', header => {
    const admitOpaqueAsset = vi.fn(() => true);
    const secret = createLocalAccessSecretStore();
    const policy = { origin, secret, allowUnauthenticatedPages: true, admitOpaqueAsset, opaqueOrigin: 'bearer-only' } as const;
    const rawHeaders = ['Host', new URL(origin).host, header, ''];
    const page = { peerAddress: '127.0.0.1', method: 'GET', path: '/page', rawHeaders };
    const asset = { ...page, rawHeaders: [...rawHeaders, 'Origin', 'null'] };
    expect(decideLocalAccess(page, policy)).toMatchObject({ code: 'DIRECT_LOCAL_REQUIRED' });
    expect(decideLocalAccess(asset, policy)).toMatchObject({ code: 'DIRECT_LOCAL_REQUIRED' });
    expect(admitOpaqueAsset).not.toHaveBeenCalled();
    expect(decideLocalAccess({ ...asset, rawHeaders: [...asset.rawHeaders, 'Authorization', 'Bearer ' + secret.token()] }, policy))
      .toEqual({ ok: true });
  },
);

it.each(['locked', 'open'] as const)('requires the classified bearer in %s mode', mode => {
  const secret = createLocalAccessSecretStore();
  const admitOpaqueAsset = vi.fn(() => true);
  const policy = { origin, secret, mode, credential: 'mcp-bearer', allowUnauthenticatedPages: true,
    opaqueOrigin: 'bearer-only', admitOpaqueAsset } as const;
  const rawHeaders = ['Host', new URL(origin).host];
  const page = { peerAddress: '127.0.0.1', method: 'GET', path: '/endpoint', rawHeaders };
  const asset = { ...page, rawHeaders: [...rawHeaders, 'Origin', 'null'] };
  expect(decideLocalAccess(page, policy)).toMatchObject({ code: 'SECRET_MISSING' });
  expect(decideLocalAccess(asset, policy)).toMatchObject({ code: 'ORIGIN_NULL_TOKEN_REQUIRED' });
  expect(admitOpaqueAsset).not.toHaveBeenCalled();
  for (const request of [page, asset]) {
    expect(decideLocalAccess({ ...request, rawHeaders: [...request.rawHeaders, 'Authorization', 'Bearer ' + secret.token()] }, policy))
      .toEqual({ ok: true });
  }
});

it.each(['/frame/../module.js', '/frame/%2e%2e%5cmodule.js'])(
  'checks the original asset path before consulting the host (%s)', path => {
    const admitOpaqueAsset = vi.fn(() => true);
    const rawHeaders = ['Host', new URL(origin).host, 'Origin', 'null'];
    expect(decideLocalAccess({ peerAddress: '127.0.0.1', method: 'GET', path, rawHeaders },
      { origin, secret: createLocalAccessSecretStore(), admitOpaqueAsset }))
      .toMatchObject({ ok: false, code: 'ORIGIN_NULL' });
    expect(admitOpaqueAsset).not.toHaveBeenCalled();
  },
);

it.each(['allowUnauthenticatedPages', 'localAgentsEnabled', 'strictBearer', 'rejectDuplicateHeaders'])(
  'rejects a non-boolean %s policy flag', flag => {
    const request = { peerAddress: '127.0.0.1', method: 'GET', path: '/page', rawHeaders: ['Host', new URL(origin).host] };
    const malformed = { origin, secret: createLocalAccessSecretStore(), mode: 'open', [flag]: 'false' } as const;
    expect(decideLocalAccess(request, malformed)).toMatchObject({ ok: false, code: 'INVALID_POLICY' });
  },
);
