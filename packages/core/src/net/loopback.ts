import { isLoopbackLiteral } from '../loopback-address.js';

export { isLoopbackPeerAddress } from '../loopback-address.js';

/** True when `hostname` is `localhost`, an IPv6 loopback literal, or a `127.0.0.0/8` IPv4 literal. */
export function isLoopbackHostname({ hostname }: { readonly hostname: unknown }, _optional: Record<string, never> = {}): boolean {
  const normalized = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  return normalized === 'localhost' || isLoopbackLiteral({ address: normalized });
}
