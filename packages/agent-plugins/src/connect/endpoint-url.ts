/**
 * Whether a stored connection URL and a declared one name the same endpoint.
 *
 * The external-MCP store saves a URL in its parsed form (`https://host` becomes `https://host/`),
 * while a plugin's `mcp.json` keeps what its author typed, so comparing the two texts would treat a
 * plugin's own row as somebody else's. Only that serialization is ignored: a different scheme, host,
 * port, path or query stays different.
 *
 * @complexity O(n) in the URL length.
 */
export function isSameEndpointUrl({ stored, declared }: { stored: string | null; declared: string }, _optional: Record<string, never> = {}): boolean {
  if (stored === null) return false;
  if (stored === declared) return true;
  const parsed = URL.parse(stored)?.href;
  return parsed !== undefined && parsed === URL.parse(declared)?.href;
}
