import { nonEmptyString } from '@jini-ai/core/contracts/agents/proxy-provider-kit';
import { isNonArrayRecord } from '@jini-ai/core/records';
/**
 * @module research
 *
 * `POST /api/research/search` — a thin route wrapper over Tavily's real Search API
 * (`POST {baseUrl}/search`), ported from OD's `apps/daemon/src/research/tavily.ts` (the low-level
 * Tavily client) **and** `apps/daemon/src/research/index.ts#searchResearch` (the findings-assembly
 * wrapper the real `/api/research/search` route in `apps/daemon/src/routes/media.ts` actually
 * calls). Verified against a **live** boot of OD's real daemon (`apps/daemon/bin/od.mjs`, from the
 * sibling `/Users/la/Desktop/Programming/OSS-Repos/open-design` checkout on this machine) hitting
 * the real route with a mock Tavily backend, not just static reading — see the field-by-field notes
 * below for what that live diff actually found. The request/response shape and defaults are ported
 * (`search_depth: 'basic'`, `include_answer: true`, `include_raw_content: false`, a 20-result hard
 * cap, the `results[]` -> `ResearchSource[]` mapping, the 1000-char query cap, the
 * `Math.floor`+clamp-to-`[1,20]` `maxSources` normalization, and the `NO_RESEARCH_SOURCES`-style
 * "zero sources is a failure, not an empty success" behavior) — OD's own `TavilyError`/
 * `ResearchError` classes and `requestInit.dispatcher` passthrough are not carried over; this route
 * pack's own SEC-005 error-handling convention (a generic `INTERNAL_ERROR` + correlation id,
 * matching every other route pack in this package) replaces the origin's thrown-error shape for
 * genuinely unexpected failures. OD's `AbortController`-based 30s timeout **is** carried over
 * (added after an external audit flagged its absence — a stalled/malicious upstream could otherwise
 * hold a request indefinitely, since bare `fetch` has no default timeout): `tavilySearch` aborts
 * the request after `DEFAULT_TAVILY_TIMEOUT_MS` and clears the timer in a `finally` regardless of
 * outcome. No other request-level knobs (connection pooling, `dispatcher`) are exposed yet — a
 * future pass can add them the same way `media.ts#MediaGenerationRequestInit` optionally threads a
 * `dispatcher` through, if a real need for one shows up.
 *
 * **`ResearchSource` field names match OD's real `@open-design/contracts/api/research.ts`
 * `ResearchSource` shape** (`title`/`url`/`snippet`/`publishedAt?`/`provider`). **`ResearchSearchResponse`
 * matches that same contract file's `ResearchFindings` shape** (`query`/`summary`/`sources`/
 * `provider`/`depth`/`fetchedAt`) — an earlier version of this port conflated the *raw Tavily
 * client's* return shape (`tavily.ts`'s `{ answer, sources }`) with the *route's actual HTTP
 * response* shape (`research/index.ts#searchResearch`'s `ResearchFindings`), which the live daemon
 * diff caught: hitting the real `/api/research/search` with a mock Tavily backend returned
 * `{"query":"...","summary":"...","sources":[...],"provider":"tavily","depth":"shallow",
 * "fetchedAt":<ms>}`, never `{answer, sources}`. `depth` is hardcoded to the `'shallow'` literal
 * (rather than OD's full `'shallow' | 'medium' | 'deep'` `ResearchDepth` union) since this port, like
 * OD's real Phase-1 `searchResearch`, only ever produces `'shallow'` — there is no depth-selection
 * request field on either side yet.
 *
 * **`providers` request field**: OD's real route accepts an optional `providers: string[]` and only
 * inspects `providers[0]` (defaulting to `'tavily'` when absent/empty); a non-array value is treated
 * as absent (not rejected), and a first element other than `'tavily'` is rejected with a 400 before
 * credentials are even resolved (`UNSUPPORTED_RESEARCH_PROVIDER` in OD; this port's own generic
 * `BAD_REQUEST` validation-error convention here, same as every other `parse`-time rejection in this
 * file). Confirmed live: `providers: ["bing"]` 400s on the real daemon, `providers: ["tavily"]`
 * succeeds identically to omitting the field.
 *
 * **Credential resolution**: `resolveCredentials` defaults to this transport's narrow
 * `TAVILY_API_KEY` environment seam. A host with its own secrets layer supplies its own resolver
 * instead; this daemon route pack deliberately does not depend on the incubating media implementation
 * package. Note OD's real env-var precedence is
 * `['OD_TAVILY_API_KEY', 'TAVILY_API_KEY']` (checked live via `apps/daemon/tests/research.test.ts`'s
 * `TAVILY_ENV_KEYS`) — this package's own `@jini-ai/media#PROVIDER_CREDENTIAL_ENV_VARS.tavily` only
 * lists `['TAVILY_API_KEY']`, deliberately dropping the `OD_`-prefixed variant: this repo's own
 * `AGENTS.md` boundary rule bans product-identity strings (including the `OD_` prefix) inside
 * `packages/@jini-ai/**`, so that omission is a hard constraint, not a port gap.
 *
 * **Missing credentials is a clean `NOT_CONFIGURED` (503), not an `INTERNAL_ERROR`.** No API key
 * configured is an expected, non-exceptional state (matching `connectors.ts`'s "capability exists,
 * reachable, inert until configured" shape) — it never reaches the SEC-005 sink, since there is no
 * real exception or secret to hide, just an honest "not set up yet" answer. OD's real behavior here
 * (confirmed live) is a 400 `TAVILY_API_KEY_MISSING`, not a 503 — this is a deliberate, documented
 * divergence from OD (this package's own generic-error-code convention, applied consistently across
 * every route pack) rather than an oversight, so it is intentionally **not** changed to match OD's
 * 400.
 *
 * **Zero sources is a `NOT_FOUND` (404), not a `200` with an empty array.** OD's real
 * `searchResearch` throws `ResearchError('no sources found', 404, 'NO_RESEARCH_SOURCES')` when
 * Tavily's `results[]` maps to zero usable sources (confirmed live against a mock Tavily backend
 * that returns `results: []`) — this port matches that with the package's own generic `NOT_FOUND`
 * code (mapped to 404 by `response.ts#ERROR_STATUS_BY_CODE`) rather than inventing a
 * research-specific code, same rationale as the `NOT_CONFIGURED` choice above.
 *
 * **Query normalization**: OD's real `searchResearch` trims the query and caps it at 1000 characters
 * before ever calling Tavily (`(input.query?.trim() || '').slice(0, 1000)`) — confirmed live by
 * sending a padded, 1112-char query and observing the daemon forward exactly 1000 trimmed
 * characters to the mock Tavily backend. This port replicates both the trim and the cap in
 * `parseResearchSearch`.
 *
 * **`maxSources` normalization**: OD's real `clampMaxSources` is `Math.max(1, Math.min(Math.floor(value),
 * 20))` — confirmed live by sending `maxSources: 2.7` and observing `max_results: 2` (not `2.7`) on
 * the wire to the mock Tavily backend. An earlier version of this port only clamped the range
 * (`Math.max(0, Math.min(value, 20))`) without flooring, which could forward a fractional
 * `max_results` straight to Tavily's real API for any non-integer input (e.g. `maxSources: 0.5`
 * would have clamped to `0.5`, not `1`); this port now floors first, matching OD.
 *
 * **SEC-005 for everything else**: a genuine Tavily request/response failure is caught, reported
 * through the injected `reportInternalError` (the host's one incident path, as in every other route pack), and
 * surfaced to the caller as a generic `INTERNAL_ERROR` — the raw error message (which can echo
 * request details) is never sent to the HTTP caller directly. `redactSecrets` (reused from
 * `@jini-ai/core`'s `connection-guard.ts`, already reachable via this package's existing
 * `@jini-ai/agent-runtime` dependency — the same "shared primitive, one implementation" reuse this
 * task's agent-runtime work applied to `sse-decode.ts`/`turn-end-guard.ts`) strips the bearer
 * token out of any upstream error text before it is even logged, belt-and-braces alongside the
 * generic-message substitution.
 */
import {
  createWebSearchRegistry, selectWebSearchProvider, type ResearchSearchRequest, type ResearchSource,
  type WebSearchOptions, type WebSearchRegistry, type WebSearchResult,
} from '@jini-ai/core/contracts/web-search';
import { invokeProvider } from '@jini-ai/core/provider-entry';
import { PROVIDER_ID_PATTERN, type ProviderResult } from '@jini-ai/core/provider-registry';
import { createResearchProviderEntry, validSourceLimit, type ResearchProviderCredentials, type ResearchTransport as ResearchProvider } from './research-entry.js';
export type { ResearchSearchRequest, ResearchSource } from '@jini-ai/core/contracts/web-search';
export type { ResearchProviderCredentials, ResearchTransport as ResearchProvider } from './research-entry.js';
import { createTavilyWebSearchEntry } from './research-tavily.adapter.js';
import type { BaseUrlGuardPort } from '@jini-ai/core/contracts/agents';
import { createApiError } from '@jini-ai/protocol';
import type { DaemonRouteHost } from './route-host.js';
import { gatedJsonRoute, type DaemonRoute } from './route-table.js';
import {
  withHostReporter,
  defineJsonRoute,
  err,
  ok,
  validationError,
  type ReportRouteInternalError,
  type Result,
  type RouteInputContext,
} from '@jini-ai/core/contracts/server';

/** Matches OD's real `research/index.ts#searchResearch` query cap — see module doc. */
const MAX_QUERY_LENGTH = 1000;

/** Matches OD's real `@open-design/contracts/api/research.ts` `ResearchFindings` shape — see module doc. */
export interface ResearchSearchResponse {
  readonly query: string;
  readonly summary: string;
  readonly sources: readonly ResearchSource[];
  readonly provider: string;
  readonly depth: 'shallow';
  readonly fetchedAt: number;
}

export interface ResearchInternalErrorContext {
  readonly correlationId: string;
  readonly error: unknown;
}

export interface ResearchWebSearch extends Omit<WebSearchOptions, 'explicitId'> {
  readonly registry: WebSearchRegistry;
}

export interface ResearchHttpDeps {
  readonly provider?: ResearchProvider;
  /** Opt into a host registry and workspace preference in place of the single transport. */
  readonly webSearch?: ResearchWebSearch;
  /** The host-bound base-URL SSRF guard the built-in Tavily transport runs before every call out (the host binds `validateBaseUrl`). */
  readonly baseUrlGuard: BaseUrlGuardPort;
  readonly fetch?: typeof globalThis.fetch;
  /** Host-bound outbound decorator for the built-in raw transport only. */
  readonly trackFetch?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Resolves per-provider credentials. Defaults to `TAVILY_API_KEY` for the built-in Tavily transport. */
  readonly resolveCredentials?: ({ providerId }: { providerId: string }) => Promise<ResearchProviderCredentials>;
  /** Required for direct handlers; {@link researchRoutes} binds the host's reporter. */
  readonly reportInternalError: ReportRouteInternalError;
}

type RouteSearch = ResearchSearchRequest & { readonly explicitId?: string };

function requestedProvider(rawProviders: unknown): string | undefined {
  if (!Array.isArray(rawProviders)) return undefined;
  return rawProviders.find((p): p is string => typeof p === 'string' && p.length > 0);
}

function parseResearchSearch(input: RouteInputContext, providerId: string | undefined): Result<RouteSearch> {
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const rawQuery = nonEmptyString({ value: bodyRecord.value.query });
  if (!rawQuery) return err({ error: validationError({ message: 'query must be a non-empty string' }, { issues: [{ path: 'query', message: 'required non-empty string' }] }) });
  const query = rawQuery.trim().slice(0, MAX_QUERY_LENGTH);
  const maxSources = bodyRecord.value.maxSources;
  if (!validSourceLimit(maxSources)) {
    return err({ error: validationError({ message: 'maxSources must be a positive number when provided' }) });
  }
  const request = { query, ...(maxSources !== undefined ? { maxSources } : {}) };
  const requested = requestedProvider(bodyRecord.value.providers);
  if (providerId === undefined && requested) return ok({ value: { ...request, explicitId: requested } });
  if (providerId !== undefined && requested !== undefined && requested !== providerId) {
    return err({ error: validationError({ message: `provider "${requested}" is not supported — only "${providerId}" is available` }) });
  }
  return ok({ value: request });
}

/** Ported verbatim from OD's real `research/index.ts#synthesizeFallbackSummary` — see module doc. Used when Tavily returns no `answer` text so the caller still gets a usable `summary`. */
function synthesizeFallbackSummary(sources: readonly ResearchSource[]): string {
  const lead = sources
    .slice(0, 5)
    .map((s, i) => `- [${i + 1}] ${s.title}: ${s.snippet.slice(0, 200)}`)
    .join('\n');
  return `(No provider summary; top snippets follow.)\n${lead}`;
}

/** Uses the injected resolver, or the environment key for Tavily when there is no override. */
async function resolveResearchCredentials({ providerId, deps }: {
  readonly providerId: string;
  readonly deps: ResearchHttpDeps;
}, _optional: Record<string, never> = {}): Promise<ResearchProviderCredentials> {
  const { resolveCredentials } = deps;
  if (resolveCredentials) return resolveCredentials({ providerId });
  const apiKey = providerId === 'tavily' ? (deps.env ?? process.env).TAVILY_API_KEY?.trim() : undefined;
  return apiKey ? { apiKey } : {};
}

/** Reports `error` to the host sink under a fresh correlation id and returns the generic SEC-005 public error. */
function reportInternalError({ deps, error }: { readonly deps: ResearchHttpDeps; readonly error: unknown }, _optional: Record<string, never> = {}): ReturnType<typeof createApiError> {
  return deps.reportInternalError<Omit<ResearchInternalErrorContext, 'correlationId'>>({ report: { error }, logSource: 'research/search', message: 'The web research request could not be completed. Try again; if it keeps failing, copy the request ID and report this problem.' });
}

interface SearchBinding extends ResearchWebSearch {
  readonly legacyId?: string;
  readonly failure?: () => Error | undefined;
}

/** Preserve existing host ids (including hyphens) on the wire and at the resolver.
 * Each legacy route has exactly one transport, so its private registry needs only one slot. */
async function bindTransport(transport: ResearchProvider | undefined, deps: ResearchHttpDeps): Promise<SearchBinding> {
  const providerId = transport?.id ?? 'tavily';
  const credentials = await resolveResearchCredentials({ providerId, deps });
  let failure: Error | undefined;
  const onFailure = (error: Error) => { failure = error; };
  // A host-owned provider already owns its transport; the built-in guard still runs before send.
  // Both paths now expose the transport through a single-entry compatibility registry.
  const definition = transport
    ? createResearchProviderEntry({ transport, credentials }, {
      id: PROVIDER_ID_PATTERN.test(providerId) ? providerId : 'host_research', onFailure,
    })
    : createTavilyWebSearchEntry({ baseUrlGuard: deps.baseUrlGuard, credentials }, {
      fetch: deps.trackFetch?.(deps.fetch ?? globalThis.fetch) ?? deps.fetch ?? globalThis.fetch, onFailure,
    });
  return {
    registry: createWebSearchRegistry({ providers: [definition] }, { defaultProviderId: definition.id }),
    credentialsPresent: () => Boolean(credentials.apiKey?.trim()),
    legacyId: providerId, failure: () => failure,
  };
}

type SearchFailure = Exclude<ProviderResult<unknown>, { status: 'ok' }>;

function searchFailure(result: SearchFailure, binding: SearchBinding, deps: ResearchHttpDeps): Result<ResearchSearchResponse> {
  const { code, message } = result.error;
  if (code === 'not_configured') {
    const detail = binding.legacyId === undefined ? message : `${binding.legacyId} provider not configured`;
    return err({ error: createApiError({ code: 'NOT_CONFIGURED', message: detail }) });
  }
  if (code === 'unsupported' || code === 'invalid_request') return err({ error: validationError({ message }) });
  if (code === 'not_found') return err({ error: createApiError({ code: 'NOT_FOUND', message: 'no sources found' }) });
  return err({ error: reportInternalError({ deps, error: binding.failure?.() ?? new Error(message) }) });
}

function findings(query: string, provider: string, raw: WebSearchResult): Result<ResearchSearchResponse> {
  // Matches OD's real `NO_RESEARCH_SOURCES` (404) — see module doc. Zero usable sources is a
  // failure, not an empty success, even when the upstream Tavily call itself succeeded.
  // The same check applies to results from a host registry.
  if (raw.sources.length === 0) {
    return err({ error: createApiError({ code: 'NOT_FOUND', message: 'no sources found' }) });
  }
  return ok({ value: {
    query, summary: raw.answer || synthesizeFallbackSummary(raw.sources), sources: raw.sources,
    provider, depth: 'shallow', fetchedAt: Date.now(),
  } });
}

async function searchResearch(input: RouteSearch, binding: SearchBinding, deps: ResearchHttpDeps): Promise<Result<ResearchSearchResponse>> {
  const { explicitId, ...request } = input;
  const { registry, legacyId, failure: _failure, ...options } = binding;
  const selected = await selectWebSearchProvider({ registry, request }, {
    ...options, ...(explicitId === undefined ? {} : { explicitId }),
  });
  if (selected.status !== 'ok') return searchFailure(selected, binding, deps);
  const result = await invokeProvider(selected.value, 'search', (port, options) => port.search(request, options));
  if (result.status !== 'ok') return searchFailure(result, binding, deps);
  return findings(request.query, legacyId ?? selected.value.id, result.value);
}

/**
 * Builds one route over a host-selected provider, preserving the default Tavily validation contract.
 * A route-bound registry opts into registry-based provider selection instead of single-provider validation.
 */
export function createResearchSearchRoute(
  { provider, webSearch }: { provider?: ResearchProvider; webSearch?: ResearchWebSearch },
  _optional: Record<string, never> = {},
) {
  const providerId = webSearch ? undefined : provider?.id ?? 'tavily';
  return defineJsonRoute<RouteSearch, ResearchSearchResponse, ResearchHttpDeps>({
    method: 'post', path: '/api/research/search', parse: input => parseResearchSearch(input, providerId),
    handle: async ({ input, deps }) => {
      try {
        const configured = webSearch ?? (provider ? undefined : deps.webSearch);
        // Legacy fallback order: The route-bound provider, else the host's `deps.provider`, else the built-in Tavily transport over `deps.fetch`.
        // A configured registry takes precedence over this fallback.
        const binding = configured ?? await bindTransport(provider ?? deps.provider, deps);
        return await searchResearch(input, binding, deps);
      } catch (error) {
        return err({ error: reportInternalError({ deps, error }) });
      }
    },
  }, { requireSameOrigin: true });
}

export const researchSearchRoute = createResearchSearchRoute({});

/** `POST /api/research/search` as data, behind the same-origin gate its spec declares. Internal failures are reported through the host's reporter. */
export function researchRoutes({ deps, host }: { readonly deps: Omit<ResearchHttpDeps, 'reportInternalError'>; readonly host: DaemonRouteHost }, _optional: Record<string, never> = {}): DaemonRoute[] {
  const spec = createResearchSearchRoute(deps);
  return [gatedJsonRoute({ spec, deps: withHostReporter({ deps, host }), host })];
}
