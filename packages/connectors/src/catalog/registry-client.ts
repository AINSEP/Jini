/**
 * @file Reads the MCP registry's server list through injected ports.
 *
 * One page at a time: `GET /v0/servers?search=&version=latest&limit=&cursor=`.
 * The page is validated with zod (`./normalize.ts`), invalid entries are dropped
 * and counted, and a successful page is cached. When the registry fails, a
 * cached page for the same query is served with `stale: true`; with no cache the
 * call throws `CONNECTOR_REGISTRY_UNAVAILABLE` naming the registry URL.
 */

import { ConnectorError } from '../core/errors.js';
import { displayConnectorEndpoint } from '../core/url.js';
import type { Clock, ConnectorListing, ListingCache, RegistryFetch } from '../ports/index.js';
import { isVerifiedPublisher, normalizeEntry, RegistryResponseSchema, RegistryServerRowSchema } from './normalize.js';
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
  return ['connectors', 'registry', baseUrl, input.search ?? '', input.cursor ?? '', input.limit ?? ''].join(':');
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

/** Reads a page this client wrote. Anything else is a miss, never a crash. */
function parseCachedPage({ raw }: { raw: string }): RegistryPage | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return undefined;
    const record = value as Record<string, unknown>;
    const listings = record.listings;
    const dropped = record.dropped;
    const nextCursor = record.nextCursor;
    if (!Array.isArray(listings) || typeof dropped !== 'number') return undefined;
    if (nextCursor !== null && typeof nextCursor !== 'string') return undefined;
    return {
      listings: listings as ConnectorListing[],
      nextCursor: nextCursor as string | null,
      dropped,
      stale: true,
    };
  } catch {
    return undefined;
  }
}

class RegistryResponseError extends Error {}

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
    const response = await deps.fetch({ url: requestUrl({ baseUrl, input }) });
    if (!response.ok) throw new RegistryResponseError(`the registry responded with HTTP ${response.status}`);
    const parsed = RegistryResponseSchema.safeParse(await response.json());
    if (!parsed.success) throw new RegistryResponseError('the registry response did not match its documented shape');
    return toPage({ response: parsed.data, trust });
  }

  async function attemptFetch(input: RegistryListInput): Promise<{ ok: true; page: RegistryPage } | { ok: false; error: unknown }> {
    try {
      return { ok: true, page: await fetchPage(input) };
    } catch (error) {
      deps.onDiagnostic?.({ code: 'CONNECTOR_REGISTRY_UNAVAILABLE', cause: error });
      return { ok: false, error };
    }
  }

  async function serveStale({ key, error }: { key: string; error: unknown }): Promise<RegistryPage> {
    const raw = await deps.cache?.get({ key, nowMs: clock.nowMs() });
    const page = raw === undefined ? undefined : parseCachedPage({ raw });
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
      // A cache failure is its own error, never reported as an unreachable registry.
      await deps.cache?.set({
        key,
        value: JSON.stringify(outcome.page),
        expiresAtMs: clock.nowMs() + DEFAULT_CACHE_TTL_MS,
      });
      return outcome.page;
    },
  };
}
