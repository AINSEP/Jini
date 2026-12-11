# `@jini-ai/registry`

Tool discovery catalogs over host-owned descriptor sources and storage. The public entries are
`./tool-catalog`, `./tool-catalog/sqlite`, `./tool-catalog-builder` and `./tool-catalog-builder/sqlite`.
Catalog discovery does not authorize or execute tools. There is no root entry.

The universal builder accepts the descriptor source, store factory, classifier, enrichment policy
and clock. The SQLite adapters borrow the host connection and preserve atomic reseeding, FTS5/BM25
ranking and query sanitization. They never open or close a connection.

`createSqliteToolSearchEngine({ db })` is the default ranking adapter for the server tool catalog.
It implements `ToolSearchEngine` with an atomic snapshot replacement and returns IDs, BM25 scores,
and matched query terms in rank order. The existing SQLite catalog functions still serve callers
that use its search and descriptor reads directly.

The unused content-marketplace backends were retired in w2-137; see
[the cut log](../../development/cut-log/w2-137.md) for behavior and restoration paths.

## Wiring

- **Revision-refreshing tool catalog** (`@jini-ai/registry/tool-catalog-builder`'s
  `createRefreshingToolCatalogQuery({ seed, registry })`): the host injects `registry` (a core
  `ToolRegistry` whose revocable scopes advance `toolRegistryRevision`) and a `seed()` returning
  `{ query, ...anythingElse }` built from ONE `registry.list({})` snapshot — typically
  `buildToolCatalogQuery` over a store factory bound to the same backend connection, so reseeding
  never leaks a connection. Search/describe reseed only when the revision moved; hosts that answer
  extra describe fallbacks (renamed ids, namespace overviews) read `current()` so both come from the
  same seed. The host keeps the backend connection, its disposal, and its enricher/classifier.
- **Declared search keywords** (`@jini-ai/registry/tool-catalog-builder`'s
  `collectDeclaredToolKeywords({ listSources, readDeclaration, isKnownTool })` and
  `mergeKeywordMaps({ maps })`): the host injects its trusted manifest enumeration (e.g. bundled,
  never installed, packages), a `readDeclaration({ source })` that reads one manifest's keyword
  declaration, and `isKnownTool({ id })` over its native tools; a failing list or read contributes
  nothing. It merges the result with its own keyword map and hands it to `createSearchEnricher`
  from `@jini-ai/core/tool-catalog-memory`.
