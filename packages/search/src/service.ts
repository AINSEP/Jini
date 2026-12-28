/**
 * @file The ONE reader of every search index (lot S4).
 *
 * Queries the site's ACTIVE target only, under a hard deadline, and then FAILS CLOSED: a hit is
 * returned only when it belongs to this site and workspace and the host's access port confirms it
 * is visible right now. A provider's index may lag a publish/unpublish; the access port never does.
 */
import { createProviderContextResolver, guarded } from './indexer-write.js';
import type { ProviderRegistry, ProviderResult } from '@jini-ai/core/provider-registry';
import { encodeSearchKey } from './contract.js';
import type { SearchPage, SearchProvider, SearchProviderContext, SearchQuery, SearchServiceResult } from '@jini-ai/core/contracts/site/search';
import type { SearchService, SearchTargetStatus } from './api.js';
import type { SearchAccessPort, SearchIndexStatePort, SearchTarget, SearchTargetPort } from './ports.js';

export interface SearchServiceRequired {
  readonly registry: ProviderRegistry<SearchProvider>;
  readonly targets: SearchTargetPort;
  readonly state: SearchIndexStatePort;
  readonly access: SearchAccessPort;
  contextFor(required: { readonly target: SearchTarget; readonly workspaceId: string }): Promise<SearchProviderContext | null>;
}

export interface SearchServiceOptional {
  /** Service deadline per query (default 3000 ms); an overrun answers `unavailable/timeout`. */
  readonly timeoutMs?: number;
  /** Resolves after `ms`; injected so tests control time. */
  readonly delay?: (ms: number) => Promise<void>;
}

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
const TIMED_OUT: unique symbol = Symbol('timed-out');

async function withDeadline<T>(result: Promise<T>, timeoutMs: number, delay: SearchServiceOptional['delay']): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = delay?.(timeoutMs) ?? new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); });
    return await Promise.race([result, deadline.then((): typeof TIMED_OUT => TIMED_OUT)]);
  } finally {
    // A fast provider response should release its timer immediately.
    clearTimeout(timer);
  }
}

/** The provider's answer as a service result, or the page to revalidate. */
function pageOrFailure(result: ProviderResult<SearchPage>): SearchPage | SearchServiceResult {
  if (result.status === 'unknown') return { status: 'unavailable', reason: 'provider_unavailable' };
  if (result.status === 'ok') return result.value;
  if (result.error.code === 'invalid_request') return { status: 'invalid', message: result.error.message };
  return { status: 'unavailable', reason: 'provider_error' };
}

/** The limit clamped to 1..100 (default 10), or the invalid result for a non-integer. */
function readLimit(limit: number | undefined): number | SearchServiceResult {
  if (limit === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(limit)) return { status: 'invalid', message: 'limit must be an integer' };
  return Math.min(MAX_LIMIT, Math.max(1, limit));
}

/**
 * Build the query service.
 * @param required - Registry, target pointer, index state, access port and the context resolver.
 * @param optional.timeoutMs - Per-query deadline (default 3000).
 * @param optional.delay - Timer port (default `setTimeout`).
 * @returns The {@link SearchService} consumers receive.
 * @complexity query O(hits) plus one provider call and one access check; status O(1) port calls.
 */
export function createSearchService(required: SearchServiceRequired, optional: SearchServiceOptional = {}): SearchService {
  const { registry, targets, state, access } = required;
  const { timeoutMs = 3000, delay } = optional;
  const resolve = createProviderContextResolver({ registry, contextFor: input => required.contextFor(input) });

  /** The active target's provider and context, or null when search is not configured. */
  const activeProvider = async ({ siteId, workspaceId }: { siteId: string; workspaceId: string }) => {
    const { active } = await targets.get({ siteId });
    if (active === null) return null;
    const resolved = await resolve({ target: active, workspaceId });
    return resolved ? { active, ...resolved } : null;
  };

  /** Fail closed: only this site's and workspace's hits that the access port confirms right now. */
  const revalidate = createSearchRevalidator(access);

  const queryWithinDeadline = async (
    { siteId, workspaceId, query }: Parameters<SearchService['query']>[0],
    { text, limit, audiences }: { text: string; limit: number; audiences: readonly string[] | undefined },
  ): Promise<SearchServiceResult> => {
    const configured = await activeProvider({ siteId, workspaceId });
    if (!configured) return { status: 'unavailable', reason: 'not_configured' };
    const { active, provider, ctx } = configured;
    // Vendors are public-only: a viewer's audiences reach only a provider that may hold restricted
    // content. The query object is rebuilt so a caller cannot smuggle audiences in through it.
    const rest: { -readonly [K in keyof SearchQuery]?: SearchQuery[K] } = { ...(query as SearchQuery) };
    delete rest.audiences;
    const effective = provider.capabilities.acceptsRestricted ? (audiences ?? []) : [];
    const providerQuery: SearchQuery = { ...rest, text, limit, ...(provider.capabilities.acceptsRestricted ? { audiences: effective } : {}) };
    const answer = await guarded({ call: () => provider.query(ctx, { query: providerQuery }) });
    const answered = pageOrFailure(answer);
    if ('status' in answered) return answered;
    const page = await revalidate({ siteId, workspaceId, page: answered, audiences: effective });
    if (page === null) return { status: 'unavailable', reason: 'access_check_failed' };
    return { status: 'ok', providerId: active.providerId, page };
  };

  return {
    async query(input, { audiences } = {}): Promise<SearchServiceResult> {
      const text = input.query.text.trim();
      if (text.length === 0) return { status: 'invalid', message: 'text is required' };
      const limit = readLimit(input.query.limit);
      if (typeof limit !== 'number') return limit;
      // Provider resolution and the fail-closed access check share the same request budget.
      const result = await withDeadline(queryWithinDeadline(input, { text, limit, audiences }), timeoutMs, delay);
      return result === TIMED_OUT ? { status: 'unavailable', reason: 'timeout' } : result;
    },

    status: createSearchStatus({ registry, state, targets }),
  };
}

function createSearchStatus(
  { registry, state, targets }: Pick<SearchServiceRequired, 'registry' | 'state' | 'targets'>,
  _optional: Record<string, never> = {},
): SearchService['status'] {
  const targetStatus = async ({ target }: { target: SearchTarget | null }): Promise<SearchTargetStatus | null> => {
    if (target === null) return null;
    return {
      providerId: target.providerId, generation: target.generation,
      registered: registry.has({ id: target.providerId }),
      counts: await state.counts({ target }),
    };
  };
  return async ({ siteId }) => {
    const { active, building } = await targets.get({ siteId });
    return { siteId, active: await targetStatus({ target: active }), building: await targetStatus({ target: building }) };
  };
}

function createSearchRevalidator(access: SearchAccessPort) {
  return async (input: { siteId: string; workspaceId: string; page: SearchPage; audiences: readonly string[] }): Promise<SearchPage | null> => {
    const { siteId, workspaceId, page } = input;
    // Index isolation defence: a shared vendor index or a provider bug must never leak another site.
    const own = page.hits.filter(hit => hit.key.siteId === siteId && hit.key.workspaceId === workspaceId);
    let visible: ReadonlySet<string> = new Set();
    if (own.length > 0) {
      try {
        visible = await access.visibleKeys({ siteId, keys: own.map(hit => hit.key), audiences: input.audiences });
      } catch {
        return null;
      }
    }
    const hits = own.filter(hit => visible.has(encodeSearchKey({ key: hit.key })));
    return page.nextCursor === undefined ? { hits } : { hits, nextCursor: page.nextCursor };
  };
}
