/**
 * Returns the parsed plain-HTTP loopback URL or throws a reason-specific refusal.
 * Call immediately before sending credentials; async transports turn refusal into
 * rejection before issuing a request. Parsing and normalization follow URL semantics.
 */
export function assertLoopbackHttpUrl(
  required: { url: string },
  optional: { message?: (required: { reason: 'invalid' | 'scheme' | 'host'; detail: string }, optional?: Record<string, never>) => string } = {},
): URL {
  const message: NonNullable<typeof optional.message> = optional.message ?? (({ reason, detail }) => `loopback guard refused: ${reason}: ${detail}`);
  let parsed: URL;
  try {
    parsed = new URL(required.url);
  } catch {
    throw new Error(message({ reason: 'invalid', detail: required.url }));
  }
  if (parsed.protocol !== 'http:') {
    throw new Error(message({ reason: 'scheme', detail: parsed.protocol }));
  }
  // Names may resolve elsewhere; only literal addresses are admitted. URL brackets IPv6 hosts.
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== '[::1]') {
    throw new Error(message({ reason: 'host', detail: parsed.hostname }));
  }
  return parsed;
}
