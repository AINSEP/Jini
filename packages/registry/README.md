# `@jini-ai/registry`

Tool discovery catalogs over host-owned descriptor sources and storage. The public entries are
`./tool-catalog`, `./tool-catalog/sqlite`, `./tool-catalog-builder`, `./tool-catalog-builder/sqlite` and
the four `./tool-search-engines/*` adapters.
Catalog discovery does not authorize or execute tools. There is no root entry.

The universal builder accepts the descriptor source, store factory, classifier, enrichment policy
and clock. The SQLite adapters borrow the host connection and preserve atomic reseeding. They rank with
`@jini-ai/core/tool-search-ranker`, the same ranker as the in-memory catalog, so both order the same
rows identically; `engine` swaps its scoring engine. The FTS5 table is still built but does not rank. They never open or close a connection.

## Swappable tool search engines

The default engine is the BM25F engine in `@jini-ai/core`. Four library-backed engines implement the same
`ToolSearchEngine` port, so a host can compare them on its own catalog. Each one needs its library,
an optional peer dependency pinned to the version the adapter was written against:

| Entry point | Factory | Library (optional peer) |
|---|---|---|
| `./tool-search-engines/minisearch` | `createMiniSearchToolSearchEngine()` | `minisearch` 7.2.0 |
| `./tool-search-engines/fuse` | `createFuseToolSearchEngine()` | `fuse.js` 7.5.0 |
| `./tool-search-engines/orama` | `createOramaToolSearchEngine()` | `@orama/orama` 3.1.18 |
| `./tool-search-engines/sqlite-fts5` | `createSqliteFts5ToolSearchEngine({ db })` | none; uses a lent SQLite connection |

The core ranker still tokenizes, stems, drops query stopwords, adds the phrase/NEAR bonus and computes
`matchedTermCoverage`; an engine only scores the analyzed terms. Swap one in where search is configured:

```ts
createMemoryCatalogStoreFactory({}, { engine: createMiniSearchToolSearchEngine() });
```

Library defaults are kept, so the adapters are not tuned to win. Each file's header comment covers its
library's behaviour: Fuse matches fuzzily, and Orama's prefix matching is narrowed to whole terms.
The SQLite FTS5 adapter creates a temp table on each build that lives until the connection closes.

The unused content-marketplace backends were retired in w2-137; see
[the cut log](../../development/cut-log/w2-137.md) for behavior and restoration paths.

## Wiring

- **Revision-refreshing tool catalog** (`@jini-ai/registry/tool-catalog-builder`'s
  `createRefreshingToolCatalogQuery({ seed, registry })`): the host injects `registry` (a core
  `ToolRegistry` whose revocable scopes advance `toolRegistryRevision`) and a `seed()` returning
  `{ query, ...anythingElse }` built from ONE `registry.list({})` snapshot — typically
  `buildToolCatalogQuery` over a store factory bound to the same backend connection, so reseeding
  never leaks a connection. Pass an optional `revision: () => string | number | undefined` for
  inputs such as plugins and vocabulary. Reads reseed when either revision changes; hosts that answer
  extra describe fallbacks (renamed ids, namespace overviews) read `current()` so both come from the
  same seed. The host keeps the backend connection, its disposal, and its enricher/classifier.
- **Declared search keywords** (`@jini-ai/registry/tool-catalog-builder`'s
  `collectDeclaredToolKeywords({ listSources, readDeclaration, isKnownTool })` and
  `mergeKeywordMaps({ maps })`): the host injects its trusted manifest enumeration (e.g. bundled,
  never installed, packages), a `readDeclaration({ source })` that reads one manifest's keyword
  declaration, and `isKnownTool({ id })` over its native tools; a failing list or read contributes
  nothing. It merges the result with its own keyword map and hands it to `createSearchEnricher`
  from `@jini-ai/core/tool-catalog-memory`.
