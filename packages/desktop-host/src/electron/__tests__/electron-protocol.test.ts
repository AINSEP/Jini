import { describe, expect, it, vi } from 'vitest';
import { createElectronProtocolHandlerPort } from '../electron-protocol.js';
import { createFakeElectronProtocol } from '../testing.js';
import { isProtocolSchemeUrl } from '../../protocol.js';

describe('createElectronProtocolHandlerPort', () => {
  it('observes the proxied upstream refusal without consuming its response', async () => {
    const protocol = createFakeElectronProtocol({});
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('unchanged', { status: 403 }));
    const status = vi.fn();
    const trackFetch = vi.fn((transport: typeof globalThis.fetch): typeof globalThis.fetch => async (input, init) => {
      const response = await transport(input, init);
      status(response.status);
      return response;
    });
    const port = createElectronProtocolHandlerPort({ electronProtocol: protocol }, { fetch, trackFetch });
    port.registerSchemeProxy({ scheme: 'jini', targetBaseUrl: 'http://127.0.0.1:4000/' });
    const response = await protocol.handlers.get('jini')!({ request: new Request('jini://app/private?token=example') });
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('unchanged');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(trackFetch).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledExactlyOnceWith(403);
  });
  it('registers the scheme and proxies requests through it to the target base url', async () => {
    const protocol = createFakeElectronProtocol({});
    const port = createElectronProtocolHandlerPort({ electronProtocol: protocol });
    const registration = port.registerSchemeProxy({ scheme: 'jini', targetBaseUrl: 'http://127.0.0.1:4000/' });
    expect(registration).toEqual({ scheme: 'jini', entryUrl: 'jini://app/' });

    const handler = protocol.handlers.get('jini');
    expect(handler).toBeTypeOf('function');
    const response = await handler!({ request: new Request('jini://app/hello') });
    expect(response.status).toBe(502);
  });
});

it('installs a privileged authority and gates local proxy requests before forwarding', async () => {
  const protocol = createFakeElectronProtocol({});
  const register = vi.spyOn(protocol, 'registerSchemesAsPrivileged');
  const transport = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response('ok'))
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://example.invalid/' } }))
    .mockRejectedValueOnce(new Error('offline'));
  const port = createElectronProtocolHandlerPort({ electronProtocol: protocol }, { fetch: transport });
  const privileges = { standard: true, secure: true, supportFetchAPI: true, stream: true };
  port.registerPrivileges({ scheme: 'local', privileges });
  expect(register).toHaveBeenCalledExactlyOnceWith({ schemes: [{ scheme: 'local', privileges }] });
  expect(protocol.handlers.size).toBe(0);
  expect(port.installHandler({ scheme: 'local', authority: 'shell', targetBaseUrl: 'http://127.0.0.1:4000', policy: {
    refuse: ({ request, url }) => {
      if (url.pathname === '/private') return new Response(null, { status: 404 });
      if (request.headers.get('origin') === 'null') return new Response(null, { status: 403 });
      return undefined;
    },
    forwardHeaders: ['Content-Type', 'Range'],
    injectHeaders: ({ target }) => ({ origin: target.origin, cookie: 'session=trusted' }),
    rejectRedirects: true,
    badGateway: () => new Response('service unavailable', { status: 502 }),
  } })).toEqual({ scheme: 'local', entryUrl: 'local://shell/' });
  const handle = (url: string, init?: RequestInit) => protocol.handlers.get('local')!({ request: new Request(url, init) });
  expect((await handle('local://other/')).status).toBe(404);
  expect((await handle('local://shell:22/')).status).toBe(404);
  // Fetch rejects credential-bearing URLs before a Request exists. Check the navigation entry point directly.
  expect(isProtocolSchemeUrl('local://guest@shell/', { scheme: 'local', authority: 'shell' })).toBe(false);
  expect(isProtocolSchemeUrl('local://shell/history', { scheme: 'local', authority: 'shell' })).toBe(true);
  expect((await handle('local://shell/private')).status).toBe(404);
  expect((await handle('local://shell/', { headers: { origin: 'null' } })).status).toBe(403);
  expect(transport).not.toHaveBeenCalled();

  const response = await handle('local://shell/history?q=1', {
    method: 'POST', body: 'test', headers: { 'content-type': 'text/plain', cookie: 'untrusted', authorization: 'untrusted' },
  });
  expect(await response.text()).toBe('ok');
  const outbound = transport.mock.calls[0]![0] as Request;
  expect(outbound.url).toBe('http://127.0.0.1:4000/history?q=1');
  expect(outbound.method).toBe('POST');
  expect(outbound.redirect).toBe('error');
  expect([...outbound.headers]).toEqual([
    ['content-type', 'text/plain'], ['cookie', 'session=trusted'], ['origin', 'http://127.0.0.1:4000'],
  ]);
  expect(await outbound.text()).toBe('test');
  for (let count = 0; count < 2; count++) {
    const failed = await handle('local://shell/');
    expect(failed.status).toBe(502);
    expect(await failed.text()).toBe('service unavailable');
  }
});
