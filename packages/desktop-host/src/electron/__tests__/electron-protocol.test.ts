import { describe, expect, it, vi } from 'vitest';
import { createElectronProtocolHandlerPort } from '../electron-protocol.js';
import { createFakeElectronProtocol } from '../testing.js';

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
