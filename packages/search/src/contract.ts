import type { SearchDocumentKey, SearchVisibility, SearchFieldValue, SearchDocument, SearchTombstone, SearchQuery, SearchHighlight, SearchHit, SearchPage, SearchCapabilities, SearchWriteStatus, SearchWriteOutcome, SearchWriteResult, SearchTaskState, SearchRevisionState, SearchProviderContext, SearchProvider } from "@jini-ai/core/contracts/site/search";
export type { SearchDocumentKey, SearchVisibility, SearchFieldValue, SearchDocument, SearchTombstone, SearchQuery, SearchHighlight, SearchHit, SearchPage, SearchCapabilities, SearchWriteStatus, SearchWriteOutcome, SearchWriteResult, SearchTaskState, SearchRevisionState, SearchProviderContext, SearchProvider };
/**
 * @file The site-search provider contract (FROZEN for this build, 2026-10-21; change additively).
 *
 * One interface every search backend implements: the owner's built-in provider, vendor plugins
 * (Meilisearch first) and the in-memory reference provider the conformance kit runs against. The
 * host never talks to a backend except through {@link SearchProvider}; the indexer
 * (`indexer.ts`) is the ONE writer and the query service (`service.ts`) the ONE reader.
 *
 * Decisions folded in from the 2026-10-21 provider gap check (they override the first design):
 * - Keys are namespaced site/workspace/collection/document, so two sites can never collide even when
 *   they share a vendor index or a document id.
 * - `revision` is a NUMBER (a string version sorts "10" before "9"). A write whose revision is not
 *   strictly greater than what the provider holds for that key — including a tombstone — is `stale`
 *   and changes nothing, so a delayed write can never resurrect a removed document.
 * - Removal writes a versioned tombstone, also for a key that was never indexed.
 * - Vendors are PUBLIC-ONLY: only a provider declaring `acceptsRestricted` may receive a document
 *   with restricted visibility (the indexer turns such a write into a removal for every other
 *   provider). Snippets are plain text plus highlight ranges, never HTML.
 * - Facets are not in v1 (declared-but-never-returned was a contract bug).
 * - Methods never throw: definite refusals are `rejected`, indeterminate outcomes (timeout, network,
 *   provider down) are `unknown` and are reconciled, never blindly retried.
 */
import { trimChars } from '@jini-ai/core/primitives';
import { sha256Hex } from './digest.js';

/** The contract name used by the provider registry and plugin contributions. */
export const SEARCH_CONTRACT = 'search';

/** The id the owner's in-process provider registers under; also the per-site default. */
export const BUILTIN_SEARCH_PROVIDER_ID = 'builtin';

/** What a plugin module's default export must be (validated by `contribution.ts`). */
export type SearchProviderModule = SearchProvider;

const SEP = '/';

/**
 * The single string form of a key, for maps, state rows and vendor document ids. Each part is
 * `encodeURIComponent`-ed so a `/` inside a part can never forge another key.
 * @complexity O(total key length).
 */
export function encodeSearchKey(required: { readonly key: SearchDocumentKey }): string {
  const { siteId, workspaceId, collection, documentId } = required.key;
  return [siteId, workspaceId, collection, documentId].map(part => encodeURIComponent(part)).join(SEP);
}

/** Inverse of {@link encodeSearchKey}; `undefined` for anything that is not exactly four parts. */
export function decodeSearchKey(required: { readonly encoded: string }): SearchDocumentKey | undefined {
  const parts = required.encoded.split(SEP);
  if (parts.length !== 4) return undefined;
  try {
    const [siteId, workspaceId, collection, documentId] = parts.map(part => decodeURIComponent(part)) as [string, string, string, string];
    return { siteId, workspaceId, collection, documentId };
  } catch {
    return undefined;
  }
}

/**
 * The backend index name for one install, site, provider and generation. Derived from the install
 * id (never the site slug) so two installs sharing a vendor account cannot collide, and the
 * generation suffix is what makes a provider switch or full rebuild an atomic pointer flip.
 * The identity is a SHA-256 digest (160 bits kept) of the COMPLETE, unambiguously encoded
 * (installId, siteId, providerId) tuple: a lossy slug (`site-a` vs `site_a`, two long ids sharing a
 * prefix) would give two sites one index, and dropping one site's generation would delete the
 * other's. The generation stays a distinct, readable suffix, never truncated; the provider prefix is
 * only a readable label.
 * Output grammar `[a-z0-9_]`, at most 120 chars (fits Meilisearch and Algolia index-name rules).
 * @complexity O(input length).
 */
export function searchIndexName(required: { readonly installId: string; readonly siteId: string; readonly providerId: string; readonly generation: number }): string {
  const label = trimChars({ text: required.providerId.toLowerCase().replace(/[^a-z0-9]+/g, '_'), chars: '_' }).slice(0, 24) || 'x';
  const identity = sha256Hex({ text: JSON.stringify([required.installId, required.siteId, required.providerId]) }).slice(0, 40);
  return `js_${label}_${identity}_g${required.generation}`;
}
