import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createLocalAccessMiddleware, createLocalAccessModeStore, createLocalAccessSecretStore, decideLocalAccess,
  hasLocalAccessShellCookie, type LocalAccessPolicy, type LocalAccessRequest,
} from '../local-access.js';

const origin = 'http://localhost:19385';
const host = 'localhost:19385';
const secret = createLocalAccessSecretStore({ bearerToken: 'launch' });
const base: LocalAccessPolicy = { origin, secret };

function decide(
  policy: Partial<LocalAccessPolicy>, request: Partial<LocalAccessRequest> = {}, headers: string[] = [],
) {
  return decideLocalAccess(
    { method: 'GET', path: '/api/things', peerAddress: '127.0.0.1', rawHeaders: ['Host', host, ...headers], ...request },
    { ...base, ...policy },
  );
}
const bearer = ['Authorization', 'Bearer launch'];
const code = (value: string) => ({ ok: false, code: value });

describe('requireLoopbackPeer', () => {
  it('refuses a remote peer even with a valid credential, and only when set', () => {
    const remote = { peerAddress: '192.168.1.9' };
    expect(decide({}, remote, bearer)).toEqual({ ok: true });
    expect(decide({ requireLoopbackPeer: true }, remote, bearer)).toMatchObject(code('PEER_NOT_LOOPBACK'));
    expect(decide({ requireLoopbackPeer: true }, {}, bearer)).toEqual({ ok: true });
  });
});

describe('refuseOriginPaths', () => {
  const policy = { refuseOriginPaths: ['/internal', /^\/api\/boot\/?$/i] };
  it.each(['/internal/tools', '/internal', '/api/BOOT'])('refuses the own origin on %s', (path) => {
    expect(decide({}, { path }, [...bearer, 'Origin', origin])).toEqual({ ok: true });
    expect(decide(policy, { path }, [...bearer, 'Origin', origin])).toMatchObject(code('ORIGIN_FORBIDDEN'));
    expect(decide(policy, { path }, bearer)).toEqual({ ok: true });
  });
  it('leaves other paths alone', () => {
    expect(decide(policy, { path: '/internals' }, [...bearer, 'Origin', origin])).toEqual({ ok: true });
  });
});

describe('caseInsensitiveAuthority', () => {
  it('accepts another letter case of Host and Origin only when set', () => {
    const request = { rawHeaders: ['Host', 'LocalHost:19385', 'Origin', 'HTTP://LOCALHOST:19385', ...bearer] };
    expect(decide({}, request)).toMatchObject(code('HOST_MISMATCH'));
    expect(decide({ caseInsensitiveAuthority: true }, request)).toEqual({ ok: true });
    expect(decide({ caseInsensitiveAuthority: true }, { rawHeaders: ['Host', '127.0.0.1:19385', ...bearer] }))
      .toMatchObject(code('HOST_MISMATCH'));
  });
});

describe('credentialExemptRoutes', () => {
  const policy = { credentialExemptRoutes: [{ methods: ['post'], path: '/api/boot' }, { methods: ['GET', 'HEAD'], path: /^\/admin(?:\/|$)/i }] };
  const boot = { method: 'POST', path: '/api/boot' };
  const json = ['Content-Type', 'application/json'];

  it('admits a named route without a credential in locked mode', () => {
    expect(decide({}, boot, json)).toMatchObject(code('SECRET_MISSING'));
    expect(decide(policy, boot, json)).toEqual({ ok: true });
    expect(decide(policy, { path: '/admin/assets/a.js' })).toEqual({ ok: true });
  });

  it('keeps every other check and route protected', () => {
    expect(decide(policy, { method: 'DELETE', path: '/api/boot' }, json)).toMatchObject(code('SECRET_MISSING'));
    expect(decide(policy, { path: '/api/things' })).toMatchObject(code('SECRET_MISSING'));
    expect(decide(policy, { path: '/admin/%2e%2e/api/things' })).toMatchObject(code('SECRET_MISSING'));
    expect(decide(policy, { path: '/admin', upgrade: true })).toMatchObject(code('SECRET_MISSING'));
    expect(decide({ ...policy, credential: 'mcp-bearer' }, boot, json)).toMatchObject(code('SECRET_MISSING'));
    expect(decide(policy, boot)).toMatchObject(code('JSON_REQUIRED'));
    expect(decide(policy, boot, [...json, 'Origin', 'http://evil.test'])).toMatchObject(code('ORIGIN_MISMATCH'));
    expect(decide(policy, { ...boot, peerAddress: '192.168.1.9' }, json)).toMatchObject(code('DIRECT_LOCAL_REQUIRED'));
  });
});

describe('jsonBodyPolicy routes', () => {
  const jsonBodyPolicy = {
    exemptRoutes: [{ path: '/api/plugin' }, { methods: ['POST'], path: /^\/api\/things\/[^/]+\/zip$/ }],
    requiredRoutes: [{ path: '/internal' }],
  };
  const body = ['Content-Length', '3', 'Content-Type', 'text/plain', ...bearer];

  it('exempts prefixes and patterns', () => {
    expect(decide({ jsonBodyPolicy }, { method: 'POST', path: '/api/plugin/x' }, body)).toEqual({ ok: true });
    expect(decide({ jsonBodyPolicy }, { method: 'POST', path: '/api/things/7/zip' }, body)).toEqual({ ok: true });
    expect(decide({ jsonBodyPolicy }, { method: 'PUT', path: '/api/things/7/zip' }, body)).toMatchObject(code('JSON_REQUIRED'));
    expect(decide({ jsonBodyPolicy }, { method: 'POST', path: '/api/plugin/../things' }, body)).toMatchObject(code('JSON_REQUIRED'));
  });

  it('requires JSON without a body on required routes only', () => {
    expect(decide({ jsonBodyPolicy }, { method: 'POST', path: '/internal/run' }, bearer)).toMatchObject(code('JSON_REQUIRED'));
    expect(decide({ jsonBodyPolicy }, { method: 'GET', path: '/internal/run' }, bearer)).toEqual({ ok: true });
    expect(decide({ jsonBodyPolicy }, { method: 'POST', path: '/api/other' }, bearer)).toEqual({ ok: true });
  });
});

describe('hasLocalAccessShellCookie', () => {
  const cookie = 'local_access_19385=launch';
  const has = (cookieHeader: string | undefined, shellCookieName?: string) =>
    hasLocalAccessShellCookie({ cookieHeader, origin, secret }, shellCookieName ? { shellCookieName } : {});

  it('accepts exactly one matching cookie', () => {
    expect(has(`other=1; ${cookie}`)).toBe(true);
    expect(has('mine=launch', 'mine')).toBe(true);
    expect(has(`${cookie}; ${cookie}`)).toBe(false);
    expect(has('local_access_19385=wrong')).toBe(false);
    expect(has(undefined)).toBe(false);
    expect(hasLocalAccessShellCookie({ cookieHeader: cookie, origin: 'http://example.com:19385', secret })).toBe(false);
  });
});

describe('refusal responses', () => {
  const servers: ReturnType<typeof createServer>[] = [];
  afterEach(() => { for (const server of servers.splice(0)) server.close(); });

  async function refusal(options: Partial<Parameters<typeof createLocalAccessMiddleware>[0]>) {
    const middleware = createLocalAccessMiddleware({ origin, secret, modes: createLocalAccessModeStore(), ...options });
    const server = createServer((request, response) => middleware(request, response, () => response.end('{}')));
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${address.port}/api/things`);
    return { status: response.status, body: await response.json() };
  }

  it('renames codes and replaces bodies, keeping the status', async () => {
    expect((await refusal({})).body).toMatchObject({ ok: false, code: 'HOST_MISMATCH' });
    expect(await refusal({ refusalCodes: { HOST_MISMATCH: 'REFUSED' } }))
      .toMatchObject({ status: 403, body: { code: 'REFUSED' } });
    expect(await refusal({ refusalBody: ({ code }) => ({ reason: code }) }))
      .toEqual({ status: 403, body: { reason: 'HOST_MISMATCH' } });
    expect(await refusal({ refusalBody: () => { throw new Error('no'); } }))
      .toMatchObject({ status: 403, body: { code: 'HOST_MISMATCH' } });
  });
});
