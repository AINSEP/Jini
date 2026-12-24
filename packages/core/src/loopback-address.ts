/** @file Whether an address names this computer. Outside `net/`, so that redaction and error grouping
 * can use it without reaching into the network feature. `net/loopback` is the public entry. */

/**
 * Node's own strict dotted-quad IPv4 pattern (lib/internal/net.js). Core carries no Node imports,
 * so this regex stands in for the runtime's own IPv4 check; a parity test in platform proves they agree.
 */
const STRICT_IPV4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;

export function isLoopbackLiteral({ address }: { address: string }): boolean {
  return address === '::1' || address === '0:0:0:0:0:0:0:1' || (STRICT_IPV4.test(address) && address.startsWith('127.'));
}

/**
 * True when `address` (typically `req.socket.remoteAddress`) is a loopback peer, unwrapping an IPv4-mapped
 * IPv6 prefix first. IPv4 is judged by the same strict dotted-quad pattern as `isLoopbackHostname` in
 * `net/loopback`: it
 * rejects leading-zero octets and trailing text exactly as the runtime's own IPv4 check does.
 */
export function isLoopbackPeerAddress({ address }: { readonly address: unknown }, _optional: Record<string, never> = {}): boolean {
  if (typeof address !== 'string') return false;
  const normalized = address.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalized) return false;
  if (normalized.startsWith('::ffff:')) return isLoopbackPeerAddress({ address: normalized.slice('::ffff:'.length) });
  return isLoopbackLiteral({ address: normalized });
}
