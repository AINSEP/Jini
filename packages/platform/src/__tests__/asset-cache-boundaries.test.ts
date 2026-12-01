import { describe, expect, it } from 'vitest';
import { AssetCacheError, assertSafePublicUrl, createValidatingLookup } from '../asset-cache.js';

type LookupCallback = (err: Error | null, address?: unknown, family?: number) => void;

function refusal(fn: () => unknown): AssetCacheError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AssetCacheError) return error;
    throw error;
  }
  throw new Error('expected an AssetCacheError');
}

describe('assertSafePublicUrl refusals (status + message)', () => {
  it.each([
    ['not a url', 'invalid url'],
    ['ftp://host/x.png', 'unsupported url scheme'],
    ['file:///etc/passwd.png', 'unsupported url scheme'],
    ['https://user@host.example/x.png', 'url credentials are not allowed'],
    ['https://:secret@host.example/x.png', 'url credentials are not allowed'],
    ['http://localhost/x.png', 'localhost is not allowed'],
    ['http://LOCALHOST/x.png', 'localhost is not allowed'],
    ['http://cdn.localhost/x.png', 'localhost is not allowed'],
    ['http://127.0.0.1/x.png', 'url points at a private address'],
    ['http://10.1.2.3/x.png', 'url points at a private address'],
    ['http://[::1]/x.png', 'url points at a private address'],
    ['http://[::ffff:127.0.0.1]/x.png', 'url points at a private address'],
  ])('refuses %s with 400 "%s"', (raw, message) => {
    const error = refusal(() => assertSafePublicUrl(raw));
    expect(error.status).toBe(400);
    expect(error.message).toBe(message);
    expect(error.name).toBe('AssetCacheError');
  });

  it('accepts a public IPv4 literal', () => {
    expect(assertSafePublicUrl('http://93.184.216.34/x.png').hostname).toBe('93.184.216.34');
  });

  it('accepts a public IPv6 literal (brackets are stripped before the private check)', () => {
    expect(assertSafePublicUrl('http://[2606:4700::1111]/x.png').hostname).toBe('[2606:4700::1111]');
  });

  it('does not treat a host that merely contains "localhost" as localhost', () => {
    expect(assertSafePublicUrl('http://notlocalhost.example/x.png').hostname).toBe('notlocalhost.example');
  });
});

describe('createValidatingLookup refusal', () => {
  it('refuses a private answer with 400 "host resolves to a private address" and never returns the address', async () => {
    const lookupImpl = ((_h: string, _o: unknown, cb: LookupCallback) => cb(null, '::1', 6)) as never;
    const result = await new Promise<{ err: Error | null; address: unknown }>((resolve) => {
      createValidatingLookup(lookupImpl)('host.example', {}, (err, address) => resolve({ err, address }));
    });
    expect(result.err).toBeInstanceOf(AssetCacheError);
    expect((result.err as AssetCacheError).status).toBe(400);
    expect(result.err?.message).toBe('host resolves to a private address');
    expect(result.address).toBeUndefined();
  });

  it('forwards the caller options object to the resolver unchanged', async () => {
    let seen: unknown;
    const lookupImpl = ((_h: string, opts: unknown, cb: LookupCallback) => {
      seen = opts;
      cb(null, '93.184.216.34', 4);
    }) as never;
    const options = { all: true, family: 4 };
    await new Promise<void>((resolve) => {
      createValidatingLookup(lookupImpl)('host.example', options, () => resolve());
    });
    expect(seen).toBe(options);
  });

  it('passes the resolved family through on success', async () => {
    const lookupImpl = ((_h: string, _o: unknown, cb: LookupCallback) => cb(null, '93.184.216.34', 4)) as never;
    const family = await new Promise<number | undefined>((resolve) => {
      createValidatingLookup(lookupImpl)('host.example', {}, (_err, _address, fam) => resolve(fam));
    });
    expect(family).toBe(4);
  });
});
