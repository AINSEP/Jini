# @jini-ai/search

A generic site-search capability: one provider contract every search backend implements, a
registry for those providers, a single-writer indexer, a query service that re-checks access before
showing a hit, agent tools, and a conformance kit that every provider must pass unchanged.

The engine holds no product wiring. A host supplies its document sources, its index bookkeeping
table, its per-site target pointer and its access check as ports (`src/ports.ts`), and binds the
results through injected search ports.

## Entry points

| Import | Runtime | What it gives you |
|---|---|---|
| `@jini-ai/search` | universal | The contract (`SearchProvider`, documents, keys, revisions, tombstones), host ports, the `SearchService`/`SearchIndexer` APIs, `createSearchProviderRegistry`, `validateSearchProvider`. |
| `@jini-ai/search/tools` | universal | Agent tools over a `SearchService`. |
| `@jini-ai/search/contribution` | node | `defineSearchProviderContribution({ filename, define })` for plugin-contributed providers: search owns the manifest parser, the restricted-content refusal and the manifest-id check; the host passes `define` (`spec => defineProviderContribution(spec, recovery)` from `@jini-ai/agent-plugins/lifecycle`), and offers the loaded result to that package's `contributeProviders`. |
| `@jini-ai/search/site/index-state-store` | node | `createSqlSearchIndexStore({ kernel, now, tables })` returns `{ indexState, targets }`: SQL `SearchIndexStatePort` and `SearchTargetPort` over four host-created tables (state, watermarks, targets, retired) whose names the host injects. One Kysely body for SQLite, PGlite and Postgres; `kysely` is an optional, type-only peer. |
| `@jini-ai/search/testkit` | universal | `runSearchProviderConformance`, the in-memory reference provider, and fakes (`createFakeHttpClient`, `createUnavailableHttpClient`, `createInMemorySearchState`, `createStaticAccessPort`, `createPredicateAccessPort`). Test-only. |

## Wiring

**Site settings** (`@jini-ai/search/site/settings`): `ensureSearchProviderSetting` takes the settings
ledger's registrar as `deps.ensureSettingDefinitions` (`EnsureSettingDefinitionsPort`) and
`readSearchProviderSetting` takes its reader as `getEffective` (`GetEffectivePort`) on the existing
required args; the host binds both from `@jini-ai/core/settings`. `writeSearchProviderSetting` takes
the host settings write as `writeSetting`. See
[`DR-005`](../../docs/decisions/DR-005-portable-package-boundaries.md).

**CMS document sources and access port** (`@jini-ai/search/site/cms-document-source`,
`@jini-ai/search/site/access`): `createCmsSearchDocumentSources` and `createCmsSearchAccessPort` borrow
the host kernel (`StorageKernel<Kysely<DB>, DB>`, generic over the host schema) through a local
structural slice of the `posts` table (`CmsSearchDatabase`, the columns the queries read; `kysely` is a
type-only peer). The host rules are required fields on the same args object: `isLiveAt` (the public
site's publish rule) and `resolveMemberAccess` (the raw `member_access_json` decoder) on both, plus
`postPublicPath` and `toSearchText` (plain-text title and body of a whole host row) on the sources.
`cmsSearchVisibility` and `isRowLive` take the same rule on their args. The host binds all four once
and spreads them into both calls. See
[`DR-005`](../../docs/decisions/DR-005-portable-package-boundaries.md).

## Plugin providers

A plugin ships a manifest at its package root, under the filename the host chooses:

```json
{ "schemaVersion": 1, "providers": [{ "id": "meilisearch", "label": "Meilisearch", "module": "dist/provider.mjs" }] }
```

The module's default export must be a `SearchProvider` whose `id` equals the manifest id. Plugin
providers are public-only: one that declares `capabilities.acceptsRestricted: true` is refused,
because audience-restricted content may only live in the host's own built-in provider. Every fault
becomes a refusal line, never a boot crash.

## Running the conformance kit

```ts
import { test } from 'vitest';
import { runSearchProviderConformance, createUnavailableHttpClient } from '@jini-ai/search/testkit';

runSearchProviderConformance({
  name: 'my provider',
  test,
  makeProvider: () => createMyProvider(),
  makeContext: ({ siteId, indexName }) => ({ workspaceId: 'w', siteId, indexName, mode: 'test', credentials, httpClient, timeoutMs: 5000, now: Date.now }),
}, { makeUnavailableContext: input => ({ ...contextFor(input), httpClient: createUnavailableHttpClient() }) });
```

The runner is injected, so the kit works with vitest, node:test or jest. Each case uses its own
index name, drops and re-creates it first, and settles `pending` writes through `awaitTask` when the
provider declares `asyncIndexing`.

## What a built-in provider must implement

The owner's built-in provider is a plain `SearchProvider`, registered by the composition root as a
core provider (`createSearchProviderRegistry({}, { seed: [{ id: 'builtin', provider }] })`). It must:

- use `id: 'builtin'` (`BUILTIN_SEARCH_PROVIDER_ID`, also the registry's default) and
  `credentialKeys: []`;
- declare honest capabilities. `acceptsRestricted: true` is allowed here and only here, since the
  built-in is the one provider that may hold audience-restricted documents. It must then return a
  restricted document only to a query whose `audiences` intersect the document's;
- keep its data in its own tables, reached through `ctx.storage`, created by its own TS migration.
  It never reads or writes host tables;
- partition everything by `ctx.indexName`, so two sites or two generations never see each
  other's documents;
- follow the revision rules. Revisions are numbers. A write (document or tombstone) whose revision
  is not strictly greater than what is held for the key is `stale` and changes nothing. `remove`
  writes a versioned tombstone, also for a key that was never indexed, so a delayed lower-revision
  upsert can never resurrect a removed document. `revisionOf` reports absent as
  `{ revision: null, deleted: false }` and a tombstone as `{ revision, deleted: true }`;
- report one write outcome per input, in input order;
- return plain-text snippets (never HTML) with highlight ranges as UTF-16 offsets inside the snippet;
- reject empty or whitespace query text as `invalid_request`, and paginate with an opaque cursor that
  gives stable pages with no overlap;
- never throw. A definite refusal is `rejected`. An indeterminate outcome (timeout, storage down) is
  `unknown`;
- pass `runSearchProviderConformance` unchanged. The in-memory reference provider in the testkit
  shows the expected semantics, but it is not the built-in and must never be registered in a host.

## Hybrid search strategy

Keyword retrieval is the default for each site. Tune the keyword baseline with title and exact
phrase boosts before enabling semantic retrieval. Include exact identifiers, rare terms,
paraphrases, ambiguous queries and queries with no relevant results in a judged fixture set.
Track nDCG@10 for ranking, Recall@50 for candidate retrieval and top-result accuracy for
identifier queries. Compare changes against the keyword baseline on the same judgments.

An optional semantic provider should be separately enabled per site, with explicit configuration
for its embedding model and data destination. The provider should retrieve up to 50 candidates
per lane and fuse the lists by reciprocal rank, weighting the keyword lane twice as heavily as
the semantic lane initially. Deduplicate by document key and break score ties by encoded key.
Keep the candidate order and retrieval mode stable across any cursor chain. If semantic retrieval
fails or misses its budget, use keyword results for that chain. Both lanes must honor the search
contract's scope, visibility and tombstone rules. The service still verifies every returned hit.

For representative warm queries, target p95 of 150 ms for keyword retrieval and 300 ms for hybrid
retrieval including ranking and access checks. A hybrid provider should cut off the semantic lane
at 120 ms so that it can still answer with keyword results. The configurable service deadline
defaults to 3000 ms and covers target resolution, provider execution and access checks. Measure
latencies separately for cold queries and use a fixed corpus, query mix and concurrency when
comparing providers. New implementations must pass the existing provider conformance kit and test
duplicate candidates, deterministic ordering, stale visibility, pagination and keyword fallback.
