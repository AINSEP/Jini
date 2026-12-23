/**
 * @file Registry wire validation and normalization into connector listings.
 *
 * The registry is a remote, untrusted source: a page is validated with zod
 * before any field reaches a listing. Validation is per entry, deliberately: one
 * malformed server must not hide the other thirty on the page, so bad entries are
 * dropped and counted rather than failing the page.
 */

import { z } from 'zod';
import { assertConnectorHttpsUrl } from '../core/url.js';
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
  title: z.string().optional(),
  // Missing or malformed artwork must not hide an otherwise usable connector.
  publisherName: z.string().optional().catch(undefined),
  iconUrl: z.string().optional().catch(undefined),
  icons: z.array(z.looseObject({ src: z.string() })).optional().catch(undefined),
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

export const MAX_REGISTRY_ROWS = 1000;

/** The page envelope. `servers` stays `unknown[]` so each row can be validated and counted on its own. */
export const RegistryResponseSchema = z.object({
  servers: z.array(z.unknown()).max(MAX_REGISTRY_ROWS),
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

// An entry that names neither OAuth nor a header may still need sign-in, so it is not called `none`.
function remoteAuth({ remote, requiredHeaders }: { remote: RegistryRemote; requiredHeaders: readonly string[] }): ConnectorListing['auth'] {
  if (/oauth/i.test(remote.type)) return 'oauth';
  return requiredHeaders.length > 0 ? 'headers' : 'unknown';
}

/** Checks syntax only. Namespace shape provides no evidence of ownership. */
export function isReverseDnsNamespace({ namespace }: { namespace: string }): boolean {
  const labels = namespace.split('.');
  return labels.length >= 2 && labels.every((label) => /^[a-z0-9][a-z0-9-]*$/i.test(label));
}

export interface PublisherTrust {
  /** Exact publisher namespaces independently verified by the host. */
  readonly verifiedNamespaces?: readonly string[];
  /** Explicit exclusions take precedence over host verification. */
  readonly untrustedNamespaces?: readonly string[];
}

export function isVerifiedPublisher({
  publisher,
  verifiedNamespaces = [],
  untrustedNamespaces = [],
}: PublisherTrust & { publisher: string }): boolean {
  return verifiedNamespaces.includes(publisher) && !untrustedNamespaces.includes(publisher);
}

function cardDetails(entry: RegistryServerEntry) {
  const publisherName = entry.publisherName?.trim();
  const iconUrl = entry.iconUrl ?? entry.icons?.[0]?.src;
  return {
    ...(publisherName ? { publisherName } : {}),
    ...(iconUrl ? { iconUrl } : {}),
  };
}

/**
 * Normalizes one validated registry entry.
 *
 * @param entry - A `RegistryServerEntrySchema` result.
 * @param trust - Host verification policy.
 * @returns A listing: the first remote decides transport, URL and auth; an
 *   entry with no remote is a local (package) listing.
 * @complexity O(headers) in the entry size.
 */
export function normalizeEntry({
  entry,
  ...trust
}: PublisherTrust & { entry: RegistryServerEntry }): ConnectorListing {
  const slash = entry.name.indexOf('/');
  const publisher = slash === -1 ? entry.name : entry.name.slice(0, slash);
  const title = slash === -1 ? entry.name : entry.name.slice(slash + 1);
  const remote = entry.remotes?.[0];
  const requiredHeaders = headerNames({ headers: remote?.headers });
  return {
    id: entry.name,
    name: entry.name,
    publisher,
    ...cardDetails(entry),
    title: entry.title ?? title,
    description: entry.description ?? '',
    version: entry.version,
    transport: remote === undefined ? 'local' : 'remote',
    ...(remote === undefined ? {} : { remoteUrl: assertConnectorHttpsUrl({ url: remote.url }).href }),
    auth: remote === undefined ? 'none' : remoteAuth({ remote, requiredHeaders }),
    requiredHeaders,
    verifiedPublisher: isVerifiedPublisher({ publisher, ...trust }),
    source: 'registry',
  };
}
