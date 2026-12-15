/**
 * @file Registry wire validation and normalization into connector listings.
 *
 * The registry is a remote, untrusted source: a page is validated with zod
 * before any field reaches a listing. Validation is per entry, deliberately: one
 * malformed server must not hide the other thirty on the page, so bad entries are
 * dropped and counted rather than failing the page.
 */

import { z } from 'zod';
import type { ConnectorListing } from '../ports/index.js';

const RegistryHeaderSchema = z.union([
  z.string().min(1),
  z.object({ name: z.string().min(1) }),
]);

const RegistryRemoteSchema = z.object({
  type: z.string().min(1),
  url: z.string().min(1),
  headers: z.array(RegistryHeaderSchema).optional(),
});

/** One `servers[].server` object, as documented by the registry. */
export const RegistryServerEntrySchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  version: z.string().min(1),
  remotes: z.array(RegistryRemoteSchema).optional(),
  packages: z.array(z.unknown()).optional(),
});

export type RegistryServerEntry = z.infer<typeof RegistryServerEntrySchema>;
type RegistryRemote = z.infer<typeof RegistryRemoteSchema>;

/** One `servers[]` row; `_meta` is carried by the registry and ignored here. */
export const RegistryServerRowSchema = z.object({
  server: RegistryServerEntrySchema,
  _meta: z.unknown().optional(),
});

/** The page envelope. `servers` stays `unknown[]` so each row can be validated and counted on its own. */
export const RegistryResponseSchema = z.object({
  servers: z.array(z.unknown()),
  metadata: z
    .object({
      nextCursor: z.string().nullish(),
      count: z.number().optional(),
    })
    .optional(),
});

export type RegistryResponse = z.infer<typeof RegistryResponseSchema>;

/** Header NAMES only: a listing never carries a header value. */
function headerNames({ headers }: { headers: readonly (string | { name: string })[] | undefined }): string[] {
  if (headers === undefined) return [];
  const names = headers
    .map((header) => (typeof header === 'string' ? header : header.name).trim())
    .filter((name) => name.length > 0);
  return [...new Set(names)];
}

function remoteAuth({ remote, requiredHeaders }: { remote: RegistryRemote; requiredHeaders: readonly string[] }): ConnectorListing['auth'] {
  if (/oauth/i.test(remote.type)) return 'oauth';
  return requiredHeaders.length > 0 ? 'headers' : 'none';
}

/**
 * A namespace is treated as reverse-DNS when it has at least two dot-separated
 * labels. That is a heuristic, not proof: the registry publishes no ownership
 * list, so `acme.tools` reads as verified while `acme` does not. `io.github.*`
 * is explicitly excluded, and a host may add namespaces it does not trust.
 *
 * @complexity O(labels) in the namespace length.
 */
export function isReverseDnsNamespace({ namespace }: { namespace: string }): boolean {
  const labels = namespace.split('.');
  return labels.length >= 2 && labels.every((label) => /^[a-z0-9][a-z0-9-]*$/i.test(label));
}

/**
 * @param publisher - The namespace before the first `/`.
 * @param untrustedNamespaces - Host-supplied namespaces to distrust even when
 *   they look reverse-DNS.
 * @complexity O(n) in the namespace list length.
 */
export function isVerifiedPublisher({
  publisher,
  untrustedNamespaces = [],
}: {
  publisher: string;
  untrustedNamespaces?: readonly string[];
}): boolean {
  if (untrustedNamespaces.includes(publisher)) return false;
  if (publisher === 'io.github' || publisher.startsWith('io.github.')) return false;
  return isReverseDnsNamespace({ namespace: publisher });
}

/**
 * Normalizes one validated registry entry.
 *
 * @param entry - A `RegistryServerEntrySchema` result.
 * @param untrustedNamespaces - Passed through to {@link isVerifiedPublisher}.
 * @returns A listing: the first remote decides transport, URL and auth; an
 *   entry with no remote is a local (package) listing.
 * @complexity O(headers) in the entry size.
 */
export function normalizeEntry({
  entry,
  untrustedNamespaces = [],
}: {
  entry: RegistryServerEntry;
  untrustedNamespaces?: readonly string[];
}): ConnectorListing {
  const slash = entry.name.indexOf('/');
  const publisher = slash === -1 ? entry.name : entry.name.slice(0, slash);
  const title = slash === -1 ? entry.name : entry.name.slice(slash + 1);
  const remote = entry.remotes?.[0];
  const requiredHeaders = headerNames({ headers: remote?.headers });
  return {
    id: entry.name,
    name: entry.name,
    publisher,
    title,
    description: entry.description ?? '',
    version: entry.version,
    transport: remote === undefined ? 'local' : 'remote',
    ...(remote === undefined ? {} : { remoteUrl: remote.url }),
    auth: remote === undefined ? 'none' : remoteAuth({ remote, requiredHeaders }),
    requiredHeaders,
    verifiedPublisher: isVerifiedPublisher({ publisher, untrustedNamespaces }),
    source: 'registry',
  };
}
