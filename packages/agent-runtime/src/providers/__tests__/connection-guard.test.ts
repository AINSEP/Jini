import { isLoopbackApiHost, isBlockedExternalApiHostname } from '@jini-ai/core/net';
import { redactSecrets } from '@jini-ai/core';
import * as http from 'node:http';
import * as net from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { defaultDnsLookup, pinnedFetch, validateBaseUrl, validateBaseUrlResolved } from '../connection-guard.js';
import { type DnsLookupAddress } from '@jini-ai/core/contracts/agents';

describe('isLoopbackApiHost', () => {
  it('recognizes localhost and ::1', () => {
    expect(isLoopbackApiHost({ hostname: 'localhost' })).toBe(true);
    expect(isLoopbackApiHost({ hostname: '::1' })).toBe(true);
    expect(isLoopbackApiHost({ hostname: '[::1]' })).toBe(true);
  });

  it('recognizes 127.0.0.0/8', () => {
    expect(isLoopbackApiHost({ hostname: '127.0.0.1' })).toBe(true);
    expect(isLoopbackApiHost({ hostname: '127.255.255.255' })).toBe(true);
  });

  it('is case-insensitive and strips a trailing dot (FQDN form)', () => {
    expect(isLoopbackApiHost({ hostname: 'LOCALHOST.' })).toBe(true);
    expect(isLoopbackApiHost({ hostname: '127.0.0.1.' })).toBe(true);
  });

  it('recognizes IPv4-mapped IPv6 loopback (dotted and hex forms)', () => {
    expect(isLoopbackApiHost({ hostname: '::ffff:127.0.0.1' })).toBe(true);
    expect(isLoopbackApiHost({ hostname: '::ffff:7f00:1' })).toBe(true);
  });

  it('rejects non-loopback hosts', () => {
    expect(isLoopbackApiHost({ hostname: 'example.com' })).toBe(false);
    expect(isLoopbackApiHost({ hostname: '10.0.0.1' })).toBe(false);
    expect(isLoopbackApiHost({ hostname: '::ffff:10.0.0.1' })).toBe(false);
  });

  it('rejects a malformed IPv4-mapped hex form', () => {
    expect(isLoopbackApiHost({ hostname: '::ffff:zzzz:1' })).toBe(false);
    expect(isLoopbackApiHost({ hostname: '::ffff:1:2:3' })).toBe(false);
  });

  it('treats an out-of-range IPv4 octet as not a valid IPv4 address at all', () => {
    expect(isLoopbackApiHost({ hostname: '999.0.0.1' })).toBe(false);
  });
});

describe('isBlockedExternalApiHostname', () => {
  it('blocks the unspecified IPv6 address', () => {
    expect(isBlockedExternalApiHostname({ hostname: '::' })).toBe(true);
  });

  it('blocks RFC1918 / link-local / CGNAT / multicast IPv4 ranges', () => {
    expect(isBlockedExternalApiHostname({ hostname: '0.0.0.0' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: '100.64.0.1' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: '100.127.255.255' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: '169.254.1.1' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: '10.1.2.3' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: '192.168.1.1' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: '172.16.0.1' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: '172.31.255.255' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: '224.0.0.1' })).toBe(true);
  });

  it('does not block a normal public IPv4 address', () => {
    expect(isBlockedExternalApiHostname({ hostname: '8.8.8.8' })).toBe(false);
    expect(isBlockedExternalApiHostname({ hostname: '172.32.0.1' })).toBe(false);
    expect(isBlockedExternalApiHostname({ hostname: '100.63.0.1' })).toBe(false);
    expect(isBlockedExternalApiHostname({ hostname: '100.128.0.1' })).toBe(false);
  });

  it('blocks unique-local and link-local IPv6', () => {
    expect(isBlockedExternalApiHostname({ hostname: 'fc00::1' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: 'fd12::1' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: 'fe80::1' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: 'fe90::1' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: 'fea0::1' })).toBe(true);
    expect(isBlockedExternalApiHostname({ hostname: 'feb0::1' })).toBe(true);
  });

  it('does not block a normal public IPv6 address', () => {
    expect(isBlockedExternalApiHostname({ hostname: '2001:4860:4860::8888' })).toBe(false);
  });

  it('blocks an IPv4-mapped blocked address', () => {
    expect(isBlockedExternalApiHostname({ hostname: '::ffff:10.0.0.1' })).toBe(true);
  });

  it('does not block a hostname that is not a recognizable IP literal', () => {
    expect(isBlockedExternalApiHostname({ hostname: 'example.com' })).toBe(false);
  });
});

describe('validateBaseUrl', () => {
  it('accepts a normal https url', () => {
    const result = validateBaseUrl({ baseUrl: 'https://api.openai.com/v1' });
    expect(result.error).toBeUndefined();
    expect(result.parsed?.hostname).toBe('api.openai.com');
  });

  it('rejects an unparseable url', () => {
    expect(validateBaseUrl({ baseUrl: 'not a url' }).error).toBe('Invalid baseUrl');
  });

  it('rejects a non-http(s) scheme', () => {
    expect(validateBaseUrl({ baseUrl: 'ftp://example.com' }).error).toBe('Only http/https allowed');
  });

  it('rejects a blocked internal hostname as forbidden', () => {
    const result = validateBaseUrl({ baseUrl: 'http://10.0.0.5/v1' });
    expect(result.error).toBe('Internal IPs blocked');
    expect(result.forbidden).toBe(true);
  });

  it('allows a loopback hostname through even though it would otherwise match no block rule', () => {
    const result = validateBaseUrl({ baseUrl: 'http://127.0.0.1:11434/v1' });
    expect(result.error).toBeUndefined();
  });

  it('strips trailing slashes before parsing', () => {
    const result = validateBaseUrl({ baseUrl: 'https://api.openai.com/v1///' });
    expect(result.parsed?.toString()).toBe('https://api.openai.com/v1');
  });
});

describe('validateBaseUrlResolved', () => {
  it('refuses a hostname whose DNS lookup resolves to no addresses at all', async () => {
    const lookup = vi.fn(async () => []);
    const result = await validateBaseUrlResolved({ baseUrl: 'https://api.provider.test', lookup });
    expect(result).toEqual({ error: 'DNS lookup returned no addresses', forbidden: true });
    expect(lookup).toHaveBeenCalledWith({ hostname: 'api.provider.test' });
  });

  it('short-circuits on a sync validation failure without calling lookup', async () => {
    const lookup = vi.fn();
    const result = await validateBaseUrlResolved({ baseUrl: 'not a url', lookup: lookup });
    expect(result.error).toBe('Invalid baseUrl');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('skips DNS resolution for a loopback hostname', async () => {
    const lookup = vi.fn();
    const result = await validateBaseUrlResolved({ baseUrl: 'http://localhost:11434', lookup: lookup });
    expect(result.error).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('skips DNS resolution for a literal IP hostname (IPv4)', async () => {
    const lookup = vi.fn();
    const result = await validateBaseUrlResolved({ baseUrl: 'https://8.8.8.8/v1', lookup: lookup });
    expect(result.error).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('skips DNS resolution for a literal IPv6 hostname', async () => {
    const lookup = vi.fn();
    const result = await validateBaseUrlResolved({ baseUrl: 'https://[2001:4860:4860::8888]/v1', lookup: lookup });
    expect(result.error).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('resolves a public hostname and passes when every address is public', async () => {
    const lookup = vi.fn(async (): Promise<DnsLookupAddress[]> => [{ address: '8.8.8.8', family: 4 }]);
    const result = await validateBaseUrlResolved({ baseUrl: 'https://api.example.com/v1', lookup: lookup });
    expect(result.error).toBeUndefined();
    expect(lookup).toHaveBeenCalledWith({ hostname: 'api.example.com' });
  });

  it('rejects a public hostname that resolves to a blocked address', async () => {
    const lookup = vi.fn(async (): Promise<DnsLookupAddress[]> => [{ address: '10.0.0.5', family: 4 }]);
    const result = await validateBaseUrlResolved({ baseUrl: 'https://internal.example.com/v1', lookup: lookup });
    expect(result.error).toBe('Internal IPs blocked');
    expect(result.forbidden).toBe(true);
  });

  it('treats a loopback-resolved address as allowed', async () => {
    const lookup = vi.fn(async (): Promise<DnsLookupAddress[]> => [{ address: '127.0.0.1', family: 4 }]);
    const result = await validateBaseUrlResolved({ baseUrl: 'https://foo.localhost/v1', lookup: lookup });
    expect(result.error).toBeUndefined();
  });

  it('fails closed on a DNS lookup failure instead of allowing an unpinned request', async () => {
    const lookup = vi.fn(async () => {
      throw new Error('ENOTFOUND');
    });
    const result = await validateBaseUrlResolved({ baseUrl: 'https://unresolvable.example.com/v1', lookup: lookup });
    expect(result).toEqual({ error: 'DNS lookup failed', forbidden: true });
  });

  // `pinnedAddress` is the address `pinnedFetch` dials directly, instead of the transport
  // re-resolving DNS independently when it connects — see `pinnedFetch`'s own tests below for the
  // rebinding scenario this exists to close.
  describe('pinnedAddress', () => {
    it('is set to the first resolved address when DNS resolution actually happens', async () => {
      const lookup = vi.fn(async (): Promise<DnsLookupAddress[]> => [
        { address: '203.0.113.10', family: 4 },
        { address: '203.0.113.11', family: 4 },
      ]);
      const result = await validateBaseUrlResolved({ baseUrl: 'https://api.example.com/v1', lookup: lookup });
      expect(result.error).toBeUndefined();
      expect(result.pinnedAddress).toEqual({ address: '203.0.113.10', family: 4 });
    });

    it('is unset for a loopback-literal hostname, which skips DNS resolution entirely', async () => {
      const lookup = vi.fn();
      const result = await validateBaseUrlResolved({ baseUrl: 'http://localhost:11434', lookup: lookup });
      expect(result.error).toBeUndefined();
      expect(result.pinnedAddress).toBeUndefined();
      expect(lookup).not.toHaveBeenCalled();
    });

    it('is unset for an IP-literal hostname, which skips DNS resolution entirely', async () => {
      const lookup = vi.fn();
      const result = await validateBaseUrlResolved({ baseUrl: 'https://8.8.8.8/v1', lookup: lookup });
      expect(result.error).toBeUndefined();
      expect(result.pinnedAddress).toBeUndefined();
      expect(lookup).not.toHaveBeenCalled();
    });

    it('is unset when the resolved address is blocked (the request never gets a pin because it never gets a pass)', async () => {
      const lookup = vi.fn(async (): Promise<DnsLookupAddress[]> => [{ address: '10.0.0.5', family: 4 }]);
      const result = await validateBaseUrlResolved({ baseUrl: 'https://internal.example.com/v1', lookup: lookup });
      expect(result.error).toBe('Internal IPs blocked');
      expect(result.pinnedAddress).toBeUndefined();
    });
  });
});

describe('pinnedFetch', () => {
  // THE rebinding proof, done against real infrastructure rather than a mocked transport (ESM
  // built-ins like `node:http` reject `vi.spyOn` — "Cannot redefine property" — and a mock would
  // invite the objection that the mock, not `pinnedFetch`, is what behaved). `example.com` is a
  // real, publicly resolvable domain that is certainly NOT this test's loopback server. `pinned`
  // points at that server instead. `validateBaseUrlResolved` validates one address and hands it to
  // `pinnedFetch` as `pinnedAddress`; the TOCTOU this closes is a transport that re-resolves the
  // hostname ITSELF when it dials — a second, independent DNS lookup a rebinding attacker can
  // answer differently from the first. If the request reaches THIS server, `pinnedFetch` never
  // consulted DNS for `example.com` at all — a real second resolution would have gone anywhere but
  // here. The Host header the server actually receives is asserted too: still `example.com`, not
  // the pinned IP — the "pin, not a redirect to a different origin" half of the same claim.
  it('dials the pinned address directly, never the real DNS answer for the URL\'s own hostname — closing the rebinding TOCTOU', async () => {
    const server = http.createServer((req, res) => {
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ host: req.headers.host, method: req.method, path: req.url }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    const { port } = address;

    try {
      const response = await pinnedFetch({ url: `http://example.com:${port}/v1/chat`, init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"hi":1}' }, pinnedAddress: { address: '127.0.0.1', family: 4 } }
      );
      expect(response.ok).toBe(true);
      expect(response.status).toBe(200);
      const parsed = JSON.parse(await response.text());
      expect(parsed).toEqual({ host: `example.com:${port}`, method: 'POST', path: '/v1/chat' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // The other side of the same contract: when `validateBaseUrlResolved` never ran a lookup (the
  // loopback-literal / IP-literal skip — see its doc), `pinnedAddress` is `undefined` and
  // `pinnedFetch` must still work as a normal, unpinned request rather than erroring or hanging.
  it('when pinnedAddress is undefined, connects normally with no lookup override', async () => {
    const server = http.createServer((req, res) => {
      res.statusCode = 200;
      res.end(JSON.stringify({ host: req.headers.host }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    const { port } = address;

    try {
      const response = await pinnedFetch({ url: `http://127.0.0.1:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: undefined });
      expect(response.ok).toBe(true);
      const parsed = JSON.parse(await response.text());
      expect(parsed).toEqual({ host: `127.0.0.1:${port}` });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // `fetch` transparently decompresses; `http(s).request` does not. Nothing downstream of
  // `pinnedFetch` decompresses either, so a compressed body would be parsed as UTF-8 SSE and
  // produce silent garbage — an "empty stream" or a JSON error nowhere near the cause. Asserted
  // as a hard rejection because failing loudly is the whole point.
  it('rejects a compressed response rather than handing back bytes nothing will decompress', async () => {
    const server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.setHeader('content-encoding', 'gzip');
      res.end(Buffer.from([0x1f, 0x8b, 0x08, 0x00])); // gzip magic; never decoded
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    const { port } = address;

    try {
      await expect(
        pinnedFetch({ url: `http://127.0.0.1:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: undefined }),
      ).rejects.toThrow(/content-encoding "gzip"/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('asks for identity encoding, so a well-behaved server never compresses in the first place', async () => {
    const server = http.createServer((req, res) => {
      res.statusCode = 200;
      res.end(JSON.stringify({ acceptEncoding: req.headers['accept-encoding'] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    const { port } = address;

    try {
      const response = await pinnedFetch({ url: `http://127.0.0.1:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: undefined });
      expect(JSON.parse(await response.text())).toEqual({ acceptEncoding: 'identity' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // `http(s).request` never auto-follows a redirect the way `fetch`'s default does, but "does not
  // follow" alone is weaker than the `redirect: 'error'` callers ask for: real `fetch` THROWS on a
  // 3xx. Resolving normally with `status: 302` would turn the guard's hard failure into a quiet
  // `ok: false` — undermining the reviewer's original finding (a guard-passing endpoint 302'ing
  // into blocked address space with auth headers attached). Asserted per redirect status code that
  // `fetch` itself treats as a redirect.
  it.each([301, 302, 303, 307, 308])('rejects a %i redirect rather than resolving it as an ordinary response', async (status) => {
    const server = http.createServer((_req, res) => {
      res.statusCode = status;
      res.setHeader('location', 'http://169.254.169.254/latest/meta-data/');
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    const { port } = address;

    try {
      await expect(
        pinnedFetch({ url: `http://127.0.0.1:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: undefined }),
      ).rejects.toThrow(new RegExp(`refused to follow a ${status} redirect`));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 304 carries no `Location` header and no provider in this package sends conditional-request
  // headers (`If-None-Match`/`If-Modified-Since`) that could ever produce one — confirms the
  // redirect check is scoped to the five codes `fetch` treats as redirects, not "any 3xx".
  it('does not reject a 304, which is not a redirect fetch would follow', async () => {
    const server = http.createServer((_req, res) => {
      res.statusCode = 304;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    const { port } = address;

    try {
      const response = await pinnedFetch({ url: `http://127.0.0.1:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: undefined });
      expect(response.status).toBe(304);
      expect(response.ok).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('drains the body and reports ok:false for a non-2xx response', async () => {
    const server = http.createServer((req, res) => {
      res.statusCode = 503;
      res.end('upstream unavailable');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    const { port } = address;

    try {
      const response = await pinnedFetch({ url: `http://svc.invalid:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: { address: '127.0.0.1', family: 4 } }
      );
      expect(response.ok).toBe(false);
      expect(response.status).toBe(503);
      expect(await response.text()).toBe('upstream unavailable');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('exposes the response body as an async-iterable of chunks, for SSE/NDJSON stream decoding', async () => {
    const server = http.createServer((req, res) => {
      res.statusCode = 200;
      res.write('data: chunk-one\n\n');
      res.end('data: chunk-two\n\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    const { port } = address;

    try {
      const response = await pinnedFetch({ url: `http://svc.invalid:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: { address: '127.0.0.1', family: 4 } }
      );
      expect(response.body).not.toBeNull();
      const decoder = new TextDecoder();
      let collected = '';
      for await (const piece of response.body!) {
        collected += decoder.decode(piece as Uint8Array, { stream: true });
      }
      expect(collected).toBe('data: chunk-one\n\ndata: chunk-two\n\n');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('destroys the request when the signal aborts', async () => {
    const server = http.createServer((_req, res) => {
      // Deliberately never responds — the abort has to be what ends the request.
      void res;
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    const { port } = address;
    const controller = new AbortController();

    try {
      const pending = pinnedFetch({ url: `http://svc.invalid:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}', signal: controller.signal }, pinnedAddress: { address: '127.0.0.1', family: 4 } }
      );
      controller.abort();
      await expect(pending).rejects.toThrow('The operation was aborted');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('pinnedFetch transport selection and late aborts', () => {
  async function listen(server: http.Server | net.Server): Promise<number> {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    return address.port;
  }
  function close(server: http.Server | net.Server): Promise<void> {
    return new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // A raw TCP listener stands in for the provider so no certificate is needed: the first bytes an
  // https dial sends are a TLS ClientHello (record type 0x16) carrying the ORIGINAL hostname as SNI,
  // even though the socket itself was pinned to 127.0.0.1.
  it('speaks TLS for an https URL and sends the original hostname as SNI while dialing the pinned address', async () => {
    let firstBytes: Buffer | undefined;
    const server = net.createServer((socket) => {
      socket.once('data', (chunk: Buffer) => {
        firstBytes = chunk;
        socket.destroy();
      });
    });
    const port = await listen(server);
    try {
      await expect(pinnedFetch({ url: `https://provider.test:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: { address: '127.0.0.1', family: 4 } })).rejects.toThrow('Client network socket disconnected before secure TLS connection was established');
      expect(firstBytes?.[0]).toBe(0x16);
      expect(firstBytes?.includes(Buffer.from('provider.test'))).toBe(true);
    } finally {
      await close(server);
    }
  });

  // The family the guard approved travels with the address: an IPv4 literal declared as family 6
  // is handed to an IPv6 connect and fails (EINVAL), where a family-4 pin to the same address
  // succeeds (proved by the rebinding test above). A transport that re-guessed the family would
  // connect here instead.
  it('dials with the pinned address family rather than re-deriving it', async () => {
    const server = http.createServer((_req, res) => res.end('reached'));
    const port = await listen(server);
    try {
      await expect(pinnedFetch({ url: `http://provider.test:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: { address: '127.0.0.1', family: 6 } })).rejects.toThrow(/EINVAL/);
    } finally {
      await close(server);
    }
  });

  it('rejects a redirect that carries no Location header without naming a target', async () => {
    const server = http.createServer((_req, res) => {
      res.statusCode = 302;
      res.end();
    });
    const port = await listen(server);
    try {
      const failure = pinnedFetch({ url: `http://127.0.0.1:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: undefined });
      await expect(failure).rejects.toThrow(/^pinnedFetch: refused to follow a 302 redirect\. Matches fetch/);
    } finally {
      await close(server);
    }
  });

  it('destroys a request whose connection goes silent for longer than the idle timeout', async () => {
    const server = http.createServer(() => {
      // Accepts the request and never speaks again.
    });
    const port = await listen(server);
    try {
      await expect(pinnedFetch({ url: `http://provider.test:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}' }, pinnedAddress: { address: '127.0.0.1', family: 4 } }, { idleTimeoutMs: 40 })).rejects.toThrow('pinnedFetch: no activity for 40ms');
    } finally {
      server.closeAllConnections();
      await close(server);
    }
  });

  it('destroys an in-flight request when the signal aborts after the request was sent', async () => {
    const controller = new AbortController();
    const server = http.createServer(() => {
      // Never responds: the request is already on the wire when the caller aborts.
      controller.abort();
    });
    const port = await listen(server);
    try {
      await expect(pinnedFetch({ url: `http://provider.test:${port}/v1`, init: { method: 'POST', headers: {}, body: '{}', signal: controller.signal }, pinnedAddress: { address: '127.0.0.1', family: 4 } })).rejects.toThrow('The operation was aborted');
    } finally {
      server.closeAllConnections();
      await close(server);
    }
  });
});

describe('defaultDnsLookup', () => {
  it('resolves loopback for localhost via the real node:dns module', async () => {
    const addresses = await defaultDnsLookup({ hostname: 'localhost' });
    expect(addresses.length).toBeGreaterThan(0);
    expect(addresses.every((a) => typeof a.address === 'string' && typeof a.family === 'number')).toBe(true);
  });
});

describe('redactSecrets', () => {
  it('returns an empty string for non-string/empty input', () => {
    expect(redactSecrets({ input: '' })).toBe('');
  });

  it('redacts a Bearer token', () => {
    expect(redactSecrets({ input: 'Authorization: Bearer sk-abc123.def' })).toBe('Authorization: Bearer [REDACTED:bearer_token]');
  });

  it('redacts x-api-key / api-key / x-goog-api-key style headers', () => {
    expect(redactSecrets({ input: 'x-api-key: secret123' })).toBe('x-api-key: [REDACTED:api_key_header]');
    expect(redactSecrets({ input: 'api-key=secret123' })).toBe('api-key=[REDACTED:api_key_header]');
    expect(redactSecrets({ input: 'x-goog-api-key: secret123' })).toBe('x-goog-api-key: [REDACTED:api_key_header]');
  });

  it('redacts a ?key= query value', () => {
    expect(redactSecrets({ input: 'https://example.com?key=abc123&other=1' })).toBe(
      'https://example.com?key=[REDACTED:api_key_query]&other=1',
    );
  });

  it('redacts every occurrence of an exact secret, escaping regex metacharacters', () => {
    expect(redactSecrets({ input: 'key is a.b+c-key and again a.b+c-key' }, { exactSecrets: ['a.b+c-key'] })).toBe(
      'key is [REDACTED:exact_secret] and again [REDACTED:exact_secret]',
    );
  });

  it('ignores blank/undefined/null entries in exactSecrets', () => {
    expect(redactSecrets({ input: 'hello world' }, { exactSecrets: [undefined, null, ''] })).toBe('hello world');
  });
});

// PARITY: provider model/request/correlation identifiers are diagnostics, never opaque secrets.
it('retains model and request IDs in a provider error while removing its exact credential', () => {
  const message = 'model claude-sonnet-4-5-20250929 request req_abcdefghijklmnopqrstuvwxyz012345 credential echoed-key';
  expect(redactSecrets({ input: message }, { exactSecrets: ['echoed-key'] })).toBe(
    'model claude-sonnet-4-5-20250929 request req_abcdefghijklmnopqrstuvwxyz012345 credential [REDACTED:exact_secret]',
  );
});
// PARITY: the conservative contract leaves identifier, commit and path contexts readable.
it.each([
  'dcafcbaa-abcd-4cde-abcd-abcdefabcdef',
  'abcdefabcdefabcdefabcdefabcdefabcdefabcd',
  'claude-sonnet-4-5-20250929',
  '/srv/models/claude-sonnet-4-5-20250929/config.json',
  'ERR-ABCD-ABCD-ABCD-ABCD',
])('keeps non-secret diagnostic context %s', input => {
  expect(redactSecrets({ input })).toBe(input);
});
