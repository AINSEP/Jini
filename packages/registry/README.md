# `@jini-ai/registry`

Host-driven tool descriptor catalogs with memory and SQLite storage. Sources, search enrichment,
classification and clocks are injected by the host; the host owns database connections and disposal.

The published entries are:

- `./tool-catalog`: neutral `ToolCatalogEntry`, `ToolCatalogSearchHit` and `ToolCatalogQuery` types.
- `./tool-catalog/sqlite`: atomic reseed, search and describe over a borrowed SQLite handle, with
  external-content FTS5/BM25 ranking, schema/inputSchema/source preservation and query sanitization.
- `./tool-catalog-builder`: source enumeration, memory storage, search enrichment, revision refresh
  and permission-scoped views. This entry is universal and does not import a database driver.
- `./tool-catalog-builder/sqlite`: a Node storage factory over a borrowed SQLite connection.

`better-sqlite3` remains an optional peer for hosts using SQLite. No entry opens an implicit connection.
The former package-root content-registry backends are retired; existing database tables are untouched.
Versioning and signature-verification source modules and their independent tests remain internal.
See [the cut log](../../development/cut-log/w2-138.md) for the retired surface and restoration commands.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0,
inherited from Open Design — see the repo `NOTICE`.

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
  nothing. It merges the result with its own keyword map and hands it to `createSearchEnricher`.
