Spec ID: SPEC-JINI-REGISTRY-API
Version: 2.0.0
Last Edited: 2026-10-03T04:10:53Z
Hash: sha256:da20f97921e9d97f55d05b4cd719b66112efb49f85b176f194c4e8312d567b0d
spec_mode: reverse_spec

# API Contract: @jini-ai/registry

## Entry points and dependencies

The four supported entries are `./tool-catalog`, `./tool-catalog/sqlite`, `./tool-catalog-builder`
and `./tool-catalog-builder/sqlite`. The unused marketplace root, backends and trust/version
helpers were retired in w2-137. Existing stored data is untouched.

## ./tool-catalog

This entry exports only three interfaces, with no factory or singleton:

```ts
interface ToolCatalogEntry {
  readonly id: string; readonly description: string;
  readonly inputSchema?: unknown; readonly source: string;
}
interface ToolCatalogSearchHit {
  readonly id: string; readonly description: string;
  readonly source: string; readonly score: number;
}
interface ToolCatalogQuery {
  search(required: {query: string}, optional?: {limit?: number}): readonly ToolCatalogSearchHit[];
  describe(required: {id: string}): ToolCatalogEntry | null;
}
```

The consumer supplies an implementation. Catalog discovery does not authorize or execute tools.

## ./tool-catalog/sqlite

| Export | Current signature and return |
|---|---|
| `ensureToolCatalogTables` | `({db: SqliteDb}): void` |
| `reseedToolCatalog` | `({db, entries: readonly ToolCatalogEntry[]}, {now = Date.now()} = {}): void` |
| `getToolCatalogEntry` | `({db, id: string}): ToolCatalogEntry | null` |
| `searchToolCatalog` | `({db, query: string}, {limit = 10} = {}): readonly ToolCatalogSearchHit[]` |

This entry also re-exports the `ToolCatalogEntry` and `ToolCatalogSearchHit` types. `SqliteDb` is imported from `@jini-ai/db/sqlite`; consumers provide synchronous `exec`, `prepare`, and `transaction` operations with SQLite FTS5 and JSON support. The adapter opens/closes no connection.

```ts
import type { ToolCatalogQuery } from '@jini-ai/registry/tool-catalog';
import { ensureToolCatalogTables, reseedToolCatalog, searchToolCatalog, getToolCatalogEntry } from '@jini-ai/registry/tool-catalog/sqlite';
ensureToolCatalogTables({ db });
reseedToolCatalog({ db, entries: [{ id: 'echo', description: 'Echo text', source: 'first-party' }] });
const tools: ToolCatalogQuery = {
  search: ({ query }, options) => searchToolCatalog({ db, query }, options),
  describe: ({ id }) => getToolCatalogEntry({ db, id }),
};
```

## ./tool-catalog-builder and ./tool-catalog-builder/sqlite

`buildToolCatalogQuery(required: CatalogBuilderArgs, {includeSearchKeywords = true, includeDoc2query = true} = {}): ToolCatalogQuery`. Required dependencies are `{source, storeFactory, enricher, classifier, clock}`. Clock is core Clock. Source provides `list(): readonly ToolDescriptor[]` with id, optional description/inputSchema. Store factory `create({entries, builtAtIso})` returns a query. Enricher supplies `indexedDescription({id, description}, {includeDoc2query})` and `authoredDescription({description})`; classifier supplies `classify({id})`. The builder rejects duplicate IDs before backend allocation. Search takes `({query}, {limit = 10} = {})` and rejects negative or unsafe-integer limits; describe takes `{id}`. Returned descriptions are authored text even when indexed text contains enrichment.

`listToolCatalogEntries({source, enricher, classifier}): ToolCatalogEntry[]` rereads the source in registration order and returns id/source/authored description; it does not include inputSchema. `createLiveToolCatalogQuery({initial}): LiveToolCatalogQuery` returns a stable query forwarding to the latest snapshot plus `rebind({next}): void`. Rebinding does not dispose the old backend.

`createSearchEnricher({marker, keywords, questions}): SearchEnricher` is imported from `@jini-ai/core/tool-catalog-memory`. It requires a nonempty marker and host dictionaries. It strips text from the first marker for authored descriptions; indexed descriptions append keywords and optional questions. `createPrefixSourceClassifier({separator, fallbackSource}): SourceClassifier` requires nonempty separator/fallback and uses the ID's first segment or fallback. Exported structural types are CatalogBuilderArgs, CatalogStoreFactory, SearchEnricher, SourceClassifier, ToolDescriptor, ToolDescriptorSource, ToolCatalogEntry, ToolCatalogHit, ToolCatalogQuery and LiveToolCatalogQuery. Builder ToolCatalogQuery is structurally compatible with the catalog port, but its search result type also carries optional inputSchema.

`createSqliteCatalogStoreFactory({db: SqliteDb}): CatalogStoreFactory` borrows a host connection, validates builtAtIso, creates tables and replaces the shared catalog using its parsed timestamp. Snapshots sharing the connection reactivate their own rows and original timestamp before search or describe. Neither entry authorizes or executes tools.

## Current manifest boundary

The current `package.json` exposes `./tool-catalog`, `./tool-catalog/sqlite`, `./tool-catalog-builder`, `./tool-catalog-builder/sqlite`. Internal source exports do not create additional supported import paths. The contracts above describe source, not generated output.
