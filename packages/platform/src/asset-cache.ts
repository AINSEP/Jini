/** Public URL and connection-time DNS guards for hosts opening outbound sockets. */
import { lookup as dnsLookupCb } from 'node:dns';
import { isIP } from 'node:net';
import { isPrivateAddress } from './net/address.js';

/** Error carrying the HTTP status the route should surface. */
export class AssetCacheError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'AssetCacheError';
    this.status = status;
  }
}

/** Cheap up-front rejection: enforce http(s), no embedded credentials, no
 *  localhost, and no *literal* private IP. This is NOT the DNS-rebinding guard
 *  (that is `createValidatingLookup`, applied at connection time) — it only
 *  fast-fails the obvious cases before any socket is opened. */
export function assertSafePublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AssetCacheError(400, 'invalid url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AssetCacheError(400, 'unsupported url scheme');
  }
  if (url.username || url.password) {
    throw new AssetCacheError(400, 'url credentials are not allowed');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const lowerHost = host.toLowerCase();
  if (lowerHost === 'localhost' || lowerHost.endsWith('.localhost')) {
    throw new AssetCacheError(400, 'localhost is not allowed');
  }
  if (isIP(host) && isPrivateAddress({ address: host })) {
    throw new AssetCacheError(400, 'url points at a private address');
  }
  return url;
}

type DnsLookupCb = typeof dnsLookupCb;

/** Wrap a `dns.lookup`-shaped resolver so the resolved address is rejected when
 *  it is private. Installed as the undici Agent's connection-time `lookup`, so
 *  the validated address IS the one the socket connects to — closing the
 *  DNS-rebinding / TOCTOU gap a separate pre-validation lookup would leave open.
 *  Exported so the guard can be unit-tested without standing up a server. */
export function createValidatingLookup(lookupImpl: DnsLookupCb = dnsLookupCb) {
  return function validatingLookup(
    hostname: string,
    options: unknown,
    callback?: (err: Error | null, address?: unknown, family?: number) => void,
  ): void {
    const cb = (typeof options === 'function' ? options : callback) as (
      err: Error | null,
      address?: unknown,
      family?: number,
    ) => void;
    const opts = (typeof options === 'function' ? {} : (options ?? {})) as Record<string, unknown>;
    (lookupImpl as unknown as (h: string, o: unknown, c: (e: Error | null, a?: unknown, f?: number) => void) => void)(
      hostname,
      opts,
      (err, address, family) => {
        if (err) return cb(err);
        const list = Array.isArray(address) ? address : [{ address, family }];
        for (const entry of list) {
          // A malformed entry (null/undefined/non-object) is refused like any non-public one, never thrown on.
          const addr = typeof entry === 'string' ? entry : ((entry as { address?: string } | null | undefined)?.address ?? '');
          if (isPrivateAddress({ address: addr })) {
            return cb(new AssetCacheError(400, 'host resolves to a private address'));
          }
        }
        return cb(null, address, family);
      },
    );
  };
}
