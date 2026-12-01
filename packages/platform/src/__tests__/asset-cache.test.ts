import { describe, expect, it, vi } from 'vitest';
import { AssetCacheError, assertSafePublicUrl, createValidatingLookup } from '../asset-cache.js';

describe('assertSafePublicUrl (up-front rejection)', () => {
  it('rejects unsupported schemes and embedded credentials', () => {
    expect(() => assertSafePublicUrl('ftp://host/x.png')).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => assertSafePublicUrl('https://user:pass@host/x.png')).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => assertSafePublicUrl('not a url')).toThrow(AssetCacheError);
  });

  it('rejects localhost and literal private IPs before any socket opens', () => {
    expect(() => assertSafePublicUrl('http://localhost/x.png')).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => assertSafePublicUrl('http://127.0.0.1/x.png')).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => assertSafePublicUrl('http://169.254.169.254/x.png')).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    // IPv4-mapped IPv6 literal — the URL parser normalizes the bracketed host
    // to `::ffff:7f00:1`, which must still be rejected as loopback.
    expect(() => assertSafePublicUrl('http://[::ffff:127.0.0.1]/x.png')).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });

  it('accepts a public host (DNS is validated later, at connection time)', () => {
    expect(assertSafePublicUrl('https://res.cloudinary.com/x/a.png').hostname).toBe('res.cloudinary.com');
  });
});

describe('createValidatingLookup (DNS-rebinding / TOCTOU guard)', () => {
  // The lookup the Agent actually connects through: whatever address it
  // resolves is the address that must pass, so a rebinding resolver cannot
  // hand a public IP to a pre-check and a private IP to the real fetch.
  function run(lookupImpl: (h: string, o: unknown, cb: (e: Error | null, a?: unknown, f?: number) => void) => void) {
    return new Promise<{ err: Error | null; address?: unknown }>((resolve) => {
      createValidatingLookup(lookupImpl as never)('host.example', { all: false }, (err, address) =>
        resolve({ err, address }),
      );
    });
  }

  it('passes a public resolved address through', async () => {
    const { err, address } = await run((_h, _o, cb) => cb(null, '93.184.216.34', 4));
    expect(err).toBeNull();
    expect(address).toBe('93.184.216.34');
  });

  it('rejects when the resolved address is private (the rebinding case)', async () => {
    const { err } = await run((_h, _o, cb) => cb(null, '169.254.169.254', 4));
    expect(err).toBeInstanceOf(AssetCacheError);
    expect((err as AssetCacheError).status).toBe(400);
  });

  it('rejects when any address in an all:true result is private', async () => {
    const { err } = await run((_h, _o, cb) =>
      cb(null, [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.9', family: 4 },
      ]),
    );
    expect(err).toBeInstanceOf(AssetCacheError);
  });

  it('accepts an all:true result whose entries are raw address strings (not {address} objects)', async () => {
    const { err, address } = await run((_h, _o, cb) => cb(null, ['93.184.216.34', '1.1.1.1']));
    expect(err).toBeNull();
    expect(address).toEqual(['93.184.216.34', '1.1.1.1']);
  });

  it('rejects when a raw-string entry in the list is private', async () => {
    const { err } = await run((_h, _o, cb) => cb(null, ['93.184.216.34', '127.0.0.1']));
    expect(err).toBeInstanceOf(AssetCacheError);
  });

  it('propagates a lookup error untouched', async () => {
    const boom = new Error('dns resolution failed');
    const { err } = await run((_h, _o, cb) => cb(boom));
    expect(err).toBe(boom);
  });

  it('supports the 2-arg dns.lookup call form (options omitted, callback in its place)', () => {
    return new Promise<void>((resolve) => {
      const lookupImpl = ((_h: string, _o: unknown, cb: (e: Error | null, a?: unknown, f?: number) => void) =>
        cb(null, '93.184.216.34', 4)) as never;
      const wrapped = createValidatingLookup(lookupImpl);
      // Real dns.lookup allows `lookup(hostname, callback)` — the wrapper
      // must detect the 2nd positional arg is itself the callback.
      (wrapped as unknown as (h: string, cb: (e: Error | null, a?: unknown) => void) => void)(
        'host.example',
        (err, address) => {
          expect(err).toBeNull();
          expect(address).toBe('93.184.216.34');
          resolve();
        },
      );
    });
  });

  it('defaults options to {} when called with options explicitly undefined', () => {
    return new Promise<void>((resolve) => {
      const lookupImpl = ((_h: string, opts: unknown, cb: (e: Error | null, a?: unknown, f?: number) => void) => {
        expect(opts).toEqual({});
        cb(null, '93.184.216.34', 4);
      }) as never;
      const wrapped = createValidatingLookup(lookupImpl);
      wrapped('host.example', undefined, (err) => {
        expect(err).toBeNull();
        resolve();
      });
    });
  });
});
