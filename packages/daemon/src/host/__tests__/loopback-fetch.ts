/** @file Calls a test daemon's loopback listener through the guarded egress boundary (DR-002). */
import type { EgressPolicy } from '@jini-ai/core/contracts/runtime';
import { createHttpClient, createNodeGuardedHttpPorts, guardedFetch } from '@jini-ai/platform/http/guarded';

/** A GET that may reach only the given daemon's own origin among private addresses. */
export function loopbackGet(
  { daemonUrl, path }: { daemonUrl: string; path: string },
  { headers = {} }: { headers?: Record<string, string> } = {},
): Promise<Response> {
  const policy: EgressPolicy = {
    allowedSchemes: ['http'], denyPrivateAddresses: true, devHostAllowlist: [],
    loopbackOriginAllowlist: [new URL(daemonUrl).origin],
    maxRedirects: 0, connectTimeoutMs: 5000, maxResponseBytes: 4 * 1024 * 1024, maxDecompressedBytes: 4 * 1024 * 1024,
  };
  const client = createHttpClient({ ...createNodeGuardedHttpPorts({}), policy, userAgent: 'jini-test' });
  return guardedFetch({ client, url: `${daemonUrl}${path}`, timeoutMs: 5000 }, { headers });
}
