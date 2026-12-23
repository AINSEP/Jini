/**
 * @file Reads the MCP registry's server list through injected ports.
 *
 * One page at a time: `GET /v0/servers?search=&version=latest&limit=&cursor=`.
 * The page is validated with zod (`./normalize.ts`), invalid entries are dropped
 * and counted, and a successful page is cached. When the registry fails, a
 * cached page for the same query is served with `stale: true`; with no cache the
 * call throws `CONNECTOR_REGISTRY_UNAVAILABLE` naming the registry URL.
 */

import { z } from 'zod';
import { readRegistryPage, RegistryResponseError } from './registry-response.js';
import { ConnectorError } from '../core/errors.js';
import { displayConnectorEndpoint } from '../core/url.js';
import type { Clock, ConnectorListing, ListingCache, RegistryFetch } from '../ports/index.js';
import { isVerifiedPublisher, MAX_REGISTRY_ROWS, normalizeEntry, RegistryServerRowSchema } from './normalize.js';
import type { PublisherTrust, RegistryResponse } from './normalize.js';

const DEFAULT_BASE_URL = 'https://registry.modelcontextprotocol.io';
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

export interface RegistryListInput {
  readonly search?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface RegistryPage {
  readonly listings: ConnectorListing[];
  readonly nextCursor: string | null;
  /** Registry rows that failed validation on this page. */
  readonly dropped: number;
  /** True only when a cached page replaced a failed registry call. */
  readonly stale: boolean;
}

export interface RegistryClient {
  list(input?: RegistryListInput): Promise<RegistryPage>;
}

export interface RegistryClientDeps extends PublisherTrust {
  readonly fetch: RegistryFetch;
  readonly baseUrl?: string;
  readonly cache?: ListingCache;
  readonly clock?: Clock;
  readonly maxResponseBytes?: number;
  readonly timeoutMs?: number;
  readonly onCacheError?: (error: ConnectorError) => void;
  /** Protected host diagnostics. The exception can contain sensitive transport details. */
  readonly onDiagnostic?: (event: { code: 'CONNECTOR_REGISTRY_UNAVAILABLE'; cause: unknown }) => void;
}

function requestUrl({ baseUrl, input }: { baseUrl: string; input: RegistryListInput }): string {
  const url = new URL('/v0/servers', baseUrl);
  url.searchParams.set('version', 'latest');
  if (input.search !== undefined && input.search !== '') url.searchParams.set('search', input.search);
  if (input.limit !== undefined) url.searchParams.set('limit', String(input.limit));
  if (input.cursor !== undefined && input.cursor !== '') url.searchParams.set('cursor', input.cursor);
  return url.toString();
}

function cacheKey({ baseUrl, input }: { baseUrl: string; input: RegistryListInput }): string {
  return JSON.stringify(['connectors', 'registry', 1, baseUrl, input.search ?? '', input.cursor ?? '', input.limit ?? null]);
}

function toPage({
  response,
  trust,
}: {
  response: RegistryResponse;
  trust: PublisherTrust;
}): RegistryPage {
  const listings: ConnectorListing[] = [];
  let dropped = 0;
  for (const row of response.servers) {
    const parsed = RegistryServerRowSchema.safeParse(row);
    if (!parsed.success) {
      dropped += 1;
      continue;
    }
    try {
      listings.push(normalizeEntry({ entry: parsed.data.server, ...trust }));
    } catch (error) {
      // Endpoint policy failures are invalid rows, just like wire schema failures.
      if (!(error instanceof ConnectorError) || error.code !== 'CONNECTOR_INVALID_URL') throw error;
      dropped += 1;
    }
  }
  return { listings, nextCursor: response.metadata?.nextCursor ?? null, dropped, stale: false };
}

const CachedPage = z.object({
  listings: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    publisher: z.string(),
    publisherName: z.string().optional(),
    iconUrl: z.string().optional(),
    title: z.string(),
    description: z.string(),
    version: z.string().min(1),
    transport: z.enum(['local', 'remote']),
    remoteUrl: z.string().min(1).optional(),
    auth: z.enum(['oauth', 'headers', 'none', 'unknown']),
    requiredHeaders: z.array(z.string()),
    verifiedPublisher: z.boolean(),
    source: z.enum(['registry', 'curated', 'url']),
  }).refine((row) => (row.transport === 'remote') === (row.remoteUrl !== undefined),
    'Remote listings require an endpoint and local listings have none')).max(MAX_REGISTRY_ROWS),
  nextCursor: z.string().nullable(),
  dropped: z.number().int().min(0).max(MAX_REGISTRY_ROWS),
});

/** Reads a page this client wrote. Anything else is a miss, never a crash. */
function parseCachedPage(raw: string): RegistryPage {
  const page = CachedPage.parse(JSON.parse(raw));
  const listings = page.listings.map(({ remoteUrl, ...row }) => remoteUrl === undefined ? row : { ...row, remoteUrl });
  return { ...page, listings, stale: true };
}

/**
 * Creates the registry client.
 *
 * @param deps.fetch - Required transport.
 * @param deps.baseUrl - Registry origin; defaults to the public MCP registry.
 * @param deps.cache - Optional TTL cache for stale fallback.
 * @param deps.clock - Time source for cache expiry; defaults to `Date.now`.
 * @complexity O(page size) per call.
 */
export function createRegistryClient(deps: RegistryClientDeps): RegistryClient {
  const baseUrl = deps.baseUrl ?? DEFAULT_BASE_URL;
  const clock: Clock = deps.clock ?? { nowMs: () => Date.now() };
  const trust = {
    verifiedNamespaces: deps.verifiedNamespaces ?? [],
    untrustedNamespaces: deps.untrustedNamespaces ?? [],
  };

  async function fetchPage(input: RegistryListInput): Promise<RegistryPage> {
    const response = await readRegistryPage(deps, requestUrl({ baseUrl, input }));
    return toPage({ response, trust });
  }

  async function attemptFetch(input: RegistryListInput): Promise<{ ok: true; page: RegistryPage } | { ok: false; error: unknown }> {
    try {
      return { ok: true, page: await fetchPage(input) };
    } catch (error) {
      deps.onDiagnostic?.({ code: 'CONNECTOR_REGISTRY_UNAVAILABLE', cause: error });
      return { ok: false, error };
    }
  }

  function reportCacheError(error: ConnectorError): void {
    try {
      deps.onCacheError?.(error);
    } catch {
      // Observability must not change the response from an optional cache.
    }
  }

  async function readCache(key: string): Promise<RegistryPage | undefined> {
    let raw: string | undefined;
    try {
      raw = await deps.cache?.get({ key, nowMs: clock.nowMs() });
    } catch (cause) {
      reportCacheError(new ConnectorError({ code: 'CONNECTOR_CACHE_READ_FAILED', message: 'Could not read the cached connector registry page', cause }));
      return undefined;
    }
    if (raw === undefined) return undefined;
    try {
      return parseCachedPage(raw);
    } catch (cause) {
      reportCacheError(new ConnectorError({ code: 'CONNECTOR_CACHE_INVALID', message: 'The cached connector registry page has an invalid shape', cause }));
      return undefined;
    }
  }

  async function writeCache(key: string, page: RegistryPage): Promise<void> {
    try {
      await deps.cache?.set({ key, value: JSON.stringify(page), expiresAtMs: clock.nowMs() + DEFAULT_CACHE_TTL_MS });
    } catch (cause) {
      // A cache failure is its own error, never reported as an unreachable registry.
      reportCacheError(new ConnectorError({ code: 'CONNECTOR_CACHE_WRITE_FAILED', message: 'Could not cache the fetched connector registry page', cause }));
    }
  }

  async function serveStale({ key, error }: { key: string; error: unknown }): Promise<RegistryPage> {
    const page = await readCache(key);
    if (page !== undefined) {
      // A cache can outlive a policy change or be shared between hosts.
      return {
        ...page,
        listings: page.listings.map((listing) => ({
          ...listing,
          verifiedPublisher: isVerifiedPublisher({ publisher: listing.publisher, ...trust }),
        })),
      };
    }
    // Only client-generated errors may supply public response codes and messages.
    if (error instanceof RegistryResponseError && error.code !== 'CONNECTOR_REGISTRY_UNAVAILABLE') {
      throw new ConnectorError({ code: error.code, message: error.message });
    }
    const endpoint = displayConnectorEndpoint({ url: baseUrl }) ?? 'the configured endpoint';
    const reason = error instanceof RegistryResponseError ? error.message : 'the request or response read failed';
    throw new ConnectorError({
      code: 'CONNECTOR_REGISTRY_UNAVAILABLE',
      message: `connector registry at ${endpoint} is unavailable: ${reason}`,
    });
  }

  return {
    async list(input: RegistryListInput = {}): Promise<RegistryPage> {
      const key = cacheKey({ baseUrl, input });
      const outcome = await attemptFetch(input);
      if (!outcome.ok) return serveStale({ key, error: outcome.error });
      await writeCache(key, outcome.page);
      return outcome.page;
    },
  };
}
