/**
 * Node's own strict dotted-quad IPv4 pattern (lib/internal/net.js). Core carries no Node imports,
 * so this regex stands in for the runtime's own IPv4 check; a parity test in platform proves they agree.
 */
const STRICT_IPV4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;

function isLoopbackLiteral({ address }: { address: string }): boolean {
  return address === '::1' || address === '0:0:0:0:0:0:0:1' || (STRICT_IPV4.test(address) && address.startsWith('127.'));
}

/** True when `hostname` is `localhost`, an IPv6 loopback literal, or a `127.0.0.0/8` IPv4 literal. */
export function isLoopbackHostname({ hostname }: { readonly hostname: unknown }, _optional: Record<string, never> = {}): boolean {
  const normalized = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  return normalized === 'localhost' || isLoopbackLiteral({ address: normalized });
}

function canonicalPeerIpv6(address: string): string | undefined {
  const zoneStart = address.indexOf('%');
  const literal = zoneStart < 0 ? address : address.slice(0, zoneStart);
  // URL does not handle zone IDs, so validate the zone separately and use only the literal.
  if (zoneStart >= 0 && !/^[a-zA-Z0-9.:-]+$/.test(address.slice(zoneStart + 1))) return undefined;
  // Restrict the parser to a literal so it cannot accept URL syntax or normalize embedded whitespace.
  if (literal.length > 45 || /[^0-9a-fA-F:.]/.test(literal)) return undefined;
  try {
    return new URL(`http://[${literal}]`).hostname;
  } catch {
    return undefined;
  }
}

/**
 * The original peer contract described the two address families this way:
 *
 * True when `address` (typically `req.socket.remoteAddress`) is a loopback peer, unwrapping an IPv4-mapped
 * IPv6 prefix first. IPv4 is judged by the same strict dotted-quad pattern `isLoopbackHostname` uses, which
 * rejects leading-zero octets and trailing text exactly as the runtime's own IPv4 check does.
 *
 * Parse the complete IPv6 literal before checking its mapped range so equivalent spellings agree.
 */
export function isLoopbackPeerAddress({ address }: { readonly address: unknown }, _optional: Record<string, never> = {}): boolean {
  if (typeof address !== 'string') return false;
  const normalized = address.trim().replace(/^\[(.*)\]$/, '$1');
  if (STRICT_IPV4.test(normalized)) return normalized.startsWith('127.');
  const ipv6 = canonicalPeerIpv6(normalized);
  // URL serializes the two mapped IPv4 groups in hex, with no leading zeros.
  return ipv6 === '[::1]' || (ipv6 !== undefined && /^\[::ffff:7f[0-9a-f]{2}:/.test(ipv6));
}
