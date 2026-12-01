# `@jini-ai/registry`

Tool catalog construction and search over host-supplied descriptors, classification,
vocabulary, clocks and storage. Content-registry backends, signature verification,
and version resolution were retired because neither Jini nor Tovu used them.
See [the cut log](../../development/cut-log/w2-139.md) for behavior and restoration details.

- `@jini-ai/registry/tool-catalog-builder` builds catalogs with `buildToolCatalogQuery`,
  lists entries with `listToolCatalogEntries`, and refreshes snapshots when registrations
  change through `createRefreshingToolCatalogQuery`. Hosts inject classification and enrichment.
- `@jini-ai/registry/tool-catalog-builder/sqlite` provides `createSqliteCatalogStoreFactory`
  over a borrowed SQLite connection. The host owns its lifetime.
- `@jini-ai/registry/tool-catalog/sqlite` provides atomic reseeding, descriptor lookup,
  and FTS5/BM25 search. Install the optional `better-sqlite3` peer for SQLite storage.

The in-memory builder remains storage independent. Search returns authored descriptions,
compact input signatures and effect metadata while enriched vocabulary stays in the index.
