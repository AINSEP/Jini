import { describe, expect, it, vi } from 'vitest';
import type { LookupFunction } from 'node:net';
import type { OAuthFetch } from '../src/index.js';
import { createOAuthDispatcherStub } from './dispatcher-stub.js';
import {
  createDnsPinnedOAuthTransport, createIssuerBoundDiscoveryPolicy,
  createOAuthUrlGuard, fetchAuthorizationServerMetadata, OAuthError,
} from '../src/index.js';

const issuer = 'https://auth.example.com/tenant';
const metadata = {
  issuer, authorization_endpoint: 'https://auth.example.com/authorize',
  token_endpoint: 'https://auth.example.com/token',
  registration_endpoint: 'https://auth.example.com/register',
};
const composioMetadata = {
  issuer: 'https://connect.composio.dev',
  token_endpoint: 'https://connect.composio.dev/oauth2/token',
  registration_endpoint: 'https://login.composio.dev/oauth2/register',
};
const googleMetadata = {
  issuer: 'https://accounts.google.com',
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
};
const guard = createOAuthUrlGuard({ assertAllowed: () => {} });
const policy = createIssuerBoundDiscoveryPolicy({});

describe('issuer and endpoint policy retained from retired discovery', () => {
  it('accepts exact issuer and same-origin HTTPS endpoints', () => {
    expect(() => policy.assertMetadata({ issuer, document: metadata })).not.toThrow();
  });
  it.each([
    [{ issuer: `${issuer}/` }, 'OAuth metadata issuer does not equal the requested issuer'],
    [{ issuer: 'https://other.example.com' }, 'OAuth metadata issuer does not equal the requested issuer'],
    [{ token_endpoint: 'http://auth.example.com/token' }, 'OAuth metadata token_endpoint must use HTTPS (endpoint origin http://auth.example.com, issuer origin https://auth.example.com)'],
    [{ registration_endpoint: '/register' }, 'OAuth metadata registration_endpoint is not an absolute HTTPS URL (endpoint origin unavailable, issuer origin https://auth.example.com)'],
  ] as const)('rejects metadata %j', (override, message) => {
    expect(() => policy.assertMetadata({ issuer, document: { ...metadata, ...override } })).toThrow(message);
  });
  it('applies the injected policy during discovery before returning metadata', async () => {
    const fetchFn = vi.fn(async () => Response.json({ ...metadata, issuer: 'https://other.example.com' }));
    await expect(fetchAuthorizationServerMetadata({ issuer, fetchFn, guard }, { metadataPolicy: policy }))
      .rejects.toMatchObject({ code: 'OAUTH_UNSAFE_ENDPOINT' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it.each([
    { issuer: 'https://other.example.com' },
    { token_endpoint: 'http://other.example.com/token' },
  ])('rejects unsafe metadata by default and stops after the first invalid document: %j', async override => {
    const fetchFn = vi.fn(async () => Response.json({ ...metadata, ...override }));
    await expect(fetchAuthorizationServerMetadata({ issuer, fetchFn, guard }))
      .rejects.toMatchObject({ code: 'OAUTH_UNSAFE_ENDPOINT' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it('accepts bound metadata without an explicit policy', async () => {
    const fetchFn = vi.fn(async () => Response.json(metadata));
    expect(await fetchAuthorizationServerMetadata({ issuer, fetchFn, guard })).toMatchObject({ issuer, tokenEndpoint: metadata.token_endpoint });
  });
  it('propagates default binding through the resource flow', async () => {
    const { discoverAuthorizationServer } = await import('../src/index.js');
    const fetchFn = vi.fn(async ({ url }: { url: string | URL | Request }) =>
      String(url).includes('oauth-protected-resource')
        ? Response.json({ resource: 'https://resource.example.com/api', authorization_servers: [issuer, 'https://fallback.example.com'] })
        : Response.json({ ...metadata, issuer: 'https://other.example.com' }));
    const result = discoverAuthorizationServer({ resourceUrl: 'https://resource.example.com/api', fetchFn, guard });
    await expect(result).rejects.toMatchObject({ code: 'OAUTH_UNSAFE_ENDPOINT' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
  it('discovers Composio registration on a different origin through protected-resource discovery', async () => {
    const { discoverAuthorizationServer } = await import('../src/index.js');
    const resourceUrl = 'https://connect.composio.dev/mcp';
    const fetchFn = vi.fn(async ({ url }: { url: string | URL | Request }) =>
      String(url).includes('oauth-protected-resource')
        ? Response.json({ resource: resourceUrl, authorization_servers: [composioMetadata.issuer] })
        : Response.json(composioMetadata));
    await expect(discoverAuthorizationServer({ resourceUrl, fetchFn, guard }))
      .resolves.toMatchObject({ server: { issuer: composioMetadata.issuer, registrationEndpoint: composioMetadata.registration_endpoint } });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('discovers the Google token endpoint on a different origin', async () => {
    const fetchFn = vi.fn(async () => Response.json(googleMetadata));
    await expect(fetchAuthorizationServerMetadata({ issuer: googleMetadata.issuer, fetchFn, guard }))
      .resolves.toMatchObject({ issuer: googleMetadata.issuer, tokenEndpoint: googleMetadata.token_endpoint });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('discovers Composio metadata with separate token and registration hosts and guards each endpoint', async () => {
    const document = {
      issuer: 'https://connect.composio.dev',
      authorization_endpoint: 'https://connect.composio.dev/oauth/authorize',
      token_endpoint: 'https://login.composio.dev/oauth2/token',
      registration_endpoint: 'https://login.composio.dev/oauth2/register',
    };
    const fetchFn = vi.fn<OAuthFetch>(async () => Response.json(document));
    const assertAllowed = vi.fn();
    const discoveryGuard = createOAuthUrlGuard({ assertAllowed });

    await expect(fetchAuthorizationServerMetadata({ issuer: document.issuer, fetchFn, guard: discoveryGuard }))
      .resolves.toMatchObject({
        issuer: document.issuer,
        authorizationEndpoint: document.authorization_endpoint,
        tokenEndpoint: document.token_endpoint,
        registrationEndpoint: document.registration_endpoint,
      });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0]?.[0].url)).toBe(`${document.issuer}/.well-known/oauth-authorization-server`);
    for (const endpoint of [document.authorization_endpoint, document.token_endpoint, document.registration_endpoint]) {
      expect(assertAllowed).toHaveBeenCalledWith(expect.objectContaining({ url: new URL(endpoint) }));
    }
  });

  it('rejects a cross-origin registration endpoint in same-origin mode through resource discovery', async () => {
    const { discoverAuthorizationServer } = await import('../src/index.js');
    const resourceUrl = 'https://connect.composio.dev/mcp';
    const fetchFn = vi.fn(async ({ url }: { url: string | URL | Request }) =>
      String(url).includes('oauth-protected-resource')
        ? Response.json({ resource: resourceUrl, authorization_servers: [composioMetadata.issuer] })
        : Response.json(composioMetadata));
    const metadataPolicy = createIssuerBoundDiscoveryPolicy({}, { guard, endpointOrigin: 'same-origin' });
    expect(metadataPolicy.assertMetadata({ issuer, document: metadata })).toBeUndefined();
    await expect(discoverAuthorizationServer({ resourceUrl, fetchFn, guard }, { metadataPolicy }))
      .rejects.toMatchObject({
        code: 'OAUTH_UNSAFE_ENDPOINT',
        message: 'OAuth metadata registration_endpoint failed endpointOrigin "same-origin" (endpoint origin https://login.composio.dev, issuer origin https://connect.composio.dev)',
      });
  });

  it('allows Composio subdomains and rejects Google’s different domain in same-site mode', () => {
    const metadataPolicy = createIssuerBoundDiscoveryPolicy({}, { guard, endpointOrigin: 'same-site' });
    expect(metadataPolicy.assertMetadata({ issuer: composioMetadata.issuer, document: composioMetadata })).toBeUndefined();
    expect(() => metadataPolicy.assertMetadata({ issuer: googleMetadata.issuer, document: googleMetadata }))
      .toThrow(expect.objectContaining({
        code: 'OAUTH_UNSAFE_ENDPOINT',
        message: 'OAuth metadata token_endpoint failed endpointOrigin "same-site" (endpoint origin https://oauth2.googleapis.com, issuer origin https://accounts.google.com)',
      }));
  });
});

describe('issuer-bound discovery with a URL guard', () => {
  const local = 'http://127.0.0.1:8080';
  const document = { issuer: local, authorization_endpoint: `${local}/authorize`, token_endpoint: `${local}/token` };
  const localGuard = createOAuthUrlGuard({ assertAllowed: () => {} }, { allowLoopbackHttp: true });
  const localPolicy = createIssuerBoundDiscoveryPolicy({}, { guard: localGuard });
  // Exercise the policy independently of createOAuthUrlGuard's own scheme checks.
  const permissivePolicy = createIssuerBoundDiscoveryPolicy({}, {
    guard: { assertSafeUrl: ({ raw }) => new URL(raw) },
  });

  it.each([
    ['http://auth.example.com', 'token_endpoint'],
    ['http://127.0.0.1.example.com', 'registration_endpoint'],
    ['http://localhost.example.com', 'token_endpoint'],
    ['http://128.0.0.1', 'registration_endpoint'],
    ['ftp://localhost', 'token_endpoint'],
  ])('rejects %s for %s even with a permissive guard', (origin, key) => {
    expect(() => permissivePolicy.assertMetadata({
      issuer: origin, document: { issuer: origin, [key]: `${origin}/endpoint` },
    })).toThrow(expect.objectContaining({
      code: 'OAUTH_UNSAFE_ENDPOINT', message: `OAuth metadata ${key} must use HTTPS or loopback HTTP (endpoint origin ${origin}, issuer origin ${origin})`,
    }));
  });

  it.each(['http://127.255.255.255:8080', 'http://[::1]:8080', 'http://localhost:8080'])
    ('allows same-origin HTTP on %s with a permissive guard', origin => {
      expect(() => permissivePolicy.assertMetadata({
        issuer: origin, document: { issuer: origin, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register` },
      })).not.toThrow();
    });

  it('allows same-origin HTTPS with a permissive guard', () => {
    expect(() => permissivePolicy.assertMetadata({ issuer, document: metadata })).not.toThrow();
  });

  it('checks the advertised URL even when a guard returns a different HTTPS URL', () => {
    const rewritingPolicy = createIssuerBoundDiscoveryPolicy({}, {
      guard: { assertSafeUrl: () => new URL(metadata.token_endpoint) },
    });
    expect(() => rewritingPolicy.assertMetadata({
      issuer, document: { issuer, token_endpoint: 'http://auth.example.com/token' },
    })).toThrow(expect.objectContaining({
      code: 'OAUTH_UNSAFE_ENDPOINT', message: 'OAuth metadata token_endpoint must use HTTPS or loopback HTTP (endpoint origin http://auth.example.com, issuer origin https://auth.example.com)',
    }));
  });

  it('keeps same-origin loopback HTTP disabled by default', () => {
    expect(() => policy.assertMetadata({ issuer: local, document })).toThrow(expect.objectContaining({
      code: 'OAUTH_UNSAFE_ENDPOINT', message: 'OAuth metadata authorization_endpoint must use HTTPS (endpoint origin http://127.0.0.1:8080, issuer origin http://127.0.0.1:8080)',
    }));
  });

  it('refuses loopback HTTP with a default URL guard', () => {
    expect(() => createIssuerBoundDiscoveryPolicy({}, { guard }).assertMetadata({ issuer: local, document }))
      .toThrow(expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT', message: 'authorization server issuer: provider endpoint must use https (http is permitted only for loopback)', operatorAction: 'Use an https:// URL for this provider.' }));
  });

  it('accepts same-origin loopback HTTP through discovery with an explicit development guard', async () => {
    const fetchFn = async () => Response.json(document);
    await expect(fetchAuthorizationServerMetadata({ issuer: local, fetchFn, guard: localGuard }, { metadataPolicy: localPolicy }))
      .resolves.toMatchObject({ issuer: local, authorizationEndpoint: document.authorization_endpoint, tokenEndpoint: document.token_endpoint });
  });

  it('rejects same-origin HTTP outside loopback even with the development guard', () => {
    const remote = 'http://auth.example.com';
    expect(() => localPolicy.assertMetadata({ issuer: remote, document: { issuer: remote, token_endpoint: `${remote}/token` } }))
      .toThrow(expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT', message: 'authorization server issuer: provider endpoint must use https (http is permitted only for loopback)', operatorAction: 'Use an https:// URL for this provider.' }));
  });

  it('honors a host veto even when loopback HTTP is enabled', () => {
    const restricted = createOAuthUrlGuard({
      assertAllowed({ url }) {
        if (url.pathname === '/device') throw new Error('blocked');
      },
    }, { allowLoopbackHttp: true });
    const restrictedPolicy = createIssuerBoundDiscoveryPolicy({}, { guard: restricted });
    expect(() => restrictedPolicy.assertMetadata({
      issuer: local, document: { ...document, device_authorization_endpoint: `${local}/device` },
    })).toThrow(expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT', message: expect.stringContaining('device_authorization_endpoint') }));
  });

  it('still compares the advertised issuer exactly', () => {
    expect(() => localPolicy.assertMetadata({ issuer: local, document: { ...document, issuer: `${local}/` } }))
      .toThrow(expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT', message: 'OAuth metadata issuer does not equal the requested issuer' }));
  });

  it('allows a different loopback port when the guard permits it', () => {
    const token_endpoint = 'http://127.0.0.1:8081/token';
    expect(localPolicy.assertMetadata({ issuer: local, document: { ...document, token_endpoint } })).toBeUndefined();
  });

  it.each(['http://user@127.0.0.1:8080/token', 'http://:secret@127.0.0.1:8080/token'])
    ('rejects userinfo even when the guard accepts %s', endpoint => {
      expect(localGuard.assertSafeUrl({ raw: endpoint, label: 'token_endpoint' }).href).toBe(endpoint);
      expect(() => localPolicy.assertMetadata({ issuer: local, document: { ...document, token_endpoint: endpoint } }))
        .toThrow(expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT', message: expect.stringContaining('token_endpoint') }));
    });

  it('retains the host veto for a cross-origin HTTPS endpoint', () => {
    const denial = new OAuthError({ code: 'OAUTH_UNSAFE_ENDPOINT', message: 'blocked', operatorAction: 'Check host policy.' });
    const restricted = createOAuthUrlGuard({ assertAllowed({ url }) {
      if (url.origin === 'https://login.composio.dev') throw denial;
    } });
    expect(() => createIssuerBoundDiscoveryPolicy({}, { guard: restricted }).assertMetadata({ issuer: composioMetadata.issuer, document: composioMetadata }))
      .toThrow(expect.objectContaining({
        code: 'OAUTH_UNSAFE_ENDPOINT', message: 'OAuth metadata registration_endpoint failed the URL guard: blocked (endpoint origin https://login.composio.dev, issuer origin https://connect.composio.dev)',
        operatorAction: 'Check host policy.', cause: denial,
      }));
  });
});

describe('connection-time DNS validation through a dispatcher port', () => {
  function fixture(addresses = [{ address: '203.0.113.1', family: 4 }]) {
    let lookup!: LookupFunction;
    const dispatcher = createOAuthDispatcherStub({});
    const close = vi.fn(async () => {});
    const resolve = vi.fn(async () => addresses);
    const fetchFn = vi.fn<OAuthFetch>(async () => new Response('{}'));
    const assertAllowed = vi.fn(({ address }: { hostname: string; address: string; family: number }) => {
      if (address === '127.0.0.1' || address === '::1' || address === '169.254.169.254' || address === 'fe80::1') throw new Error('private address');
    });
    const transport = createDnsPinnedOAuthTransport({
      guard, fetchFn, dns: { resolve },
      addressPolicy: { assertAllowed },
      dispatcherFactory: { create: args => { lookup = args.lookup; return { dispatcher, close }; } },
    });
    const connect = (all = false) => new Promise<unknown>((resolve, reject) => {
      // Node/Undici owns this positional callback ABI.
      (lookup as unknown as Function)('auth.example.com', { all }, (error: Error | null, address: unknown, family: number) =>
        error ? reject(error) : resolve(all ? address : { address, family }));
    });
    const lookupWith = (options: unknown) => new Promise<unknown>((resolve, reject) => {
      (lookup as unknown as Function)('auth.example.com', options, (error: Error | null, address: unknown, family: number) =>
        error ? reject(error) : resolve({ address, family }));
    });
    return { transport, connect, lookupWith, fetchFn, resolve, dispatcher, close, assertAllowed };
  }
  it('passes a requested address family to the DNS port, in both the numeric and object lookup forms', async () => {
    const f = fixture([{ address: '2001:db8::1', family: 6 }]);
    expect(await f.lookupWith(6)).toEqual({ address: '2001:db8::1', family: 6 });
    expect(await f.lookupWith({ family: 6 })).toEqual({ address: '2001:db8::1', family: 6 });
    await f.connect();
    expect(f.resolve.mock.calls).toEqual([
      [{ hostname: 'auth.example.com' }, { family: 6 }],
      [{ hostname: 'auth.example.com' }, { family: 6 }],
      [{ hostname: 'auth.example.com' }, {}],
    ]);
  });
  it('hands the socket an Error even when the DNS port rejects with a non-Error value', async () => {
    const f = fixture();
    f.resolve.mockImplementationOnce(() => Promise.reject('ENOTFOUND auth.example.com'));
    const failure = await f.connect().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('ENOTFOUND auth.example.com');
  });
  it.each(['https://169.254.169.254/token', 'https://127.0.0.1/token', 'https://[::1]/token', 'https://[fe80::1]/token'])
    ('rejects a denied IP literal before dispatch, without relying on DNS: %s', async url => {
      const f = fixture();
      await expect(f.transport.fetchFn({ url })).rejects.toThrow('private address');
      expect(f.fetchFn).not.toHaveBeenCalled();
      expect(f.resolve).not.toHaveBeenCalled();
      const address = new URL(url).hostname.replace(/^\[|\]$/g, '');
      expect(f.assertAllowed).toHaveBeenCalledWith({ hostname: address, address, family: address.includes(':') ? 6 : 4 });
    });
  it.each(['https://203.0.113.1/token', 'https://[2001:db8::1]/token'])
    ('allows a permitted IP literal after policy validation: %s', async url => {
      const f = fixture();
      await expect(f.transport.fetchFn({ url })).resolves.toBeInstanceOf(Response);
      expect(f.fetchFn).toHaveBeenCalledTimes(1);
      expect(f.resolve).not.toHaveBeenCalled();
      expect(f.assertAllowed).toHaveBeenCalledTimes(1);
    });
  it('checks IP-literal Request objects before forwarding their body or credentials', async () => {
    const f = fixture();
    const request = new Request('https://[::1]/token', { method: 'POST', body: 'secret', headers: { authorization: 'Bearer secret' } });
    await expect(f.transport.fetchFn({ url: request })).rejects.toThrow('private address');
    expect(f.fetchFn).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
  });
  it('returns only the address just validated at connection time and revalidates subsequent resolutions', async () => {
    const f = fixture();
    expect(await f.connect()).toEqual({ address: '203.0.113.1', family: 4 });
    f.resolve.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
    await expect(f.connect()).rejects.toThrow('private address');
    expect(f.resolve).toHaveBeenCalledTimes(2);
  });
  it('rejects a mixed public/private all-address response without returning any addresses', async () => {
    const f = fixture([{ address: '203.0.113.1', family: 4 }, { address: '::1', family: 6 }]);
    await expect(f.connect(true)).rejects.toThrow('private address');
  });
  it('supports all-address lookups without discarding a validated IPv6 address', async () => {
    const addresses = [{ address: '203.0.113.1', family: 4 }, { address: '2001:db8::1', family: 6 }];
    expect(await fixture(addresses).connect(true)).toEqual(addresses);
  });
  it('rejects an empty DNS answer', async () => {
    await expect(fixture([]).connect()).rejects.toThrow('OAuth DNS lookup returned no addresses');
  });
  it('attaches the same dispatcher, refuses redirects and closes through its lifecycle port', async () => {
    const f = fixture();
    await f.transport.fetchFn({ url: 'https://auth.example.com/token' }, { method: 'POST', body: 'secret' });
    expect(f.fetchFn.mock.calls[0]).toEqual([
      { url: 'https://auth.example.com/token' },
      expect.objectContaining({ dispatcher: f.dispatcher, redirect: 'error', method: 'POST', body: 'secret' }),
    ]);
    await f.transport.close({});
    expect(f.close).toHaveBeenCalledTimes(1);
  });
  it('also rejects redirect responses from a nonconforming fetch port', async () => {
    const f = fixture();
    f.fetchFn.mockResolvedValueOnce(new Response('', { status: 302 }));
    await expect(f.transport.fetchFn({ url: 'https://auth.example.com/token' })).rejects.toMatchObject({ code: 'OAUTH_UNSAFE_ENDPOINT' });
  });
});
