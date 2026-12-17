/**
 * Connect the provider-free snapshot builder to the existing SQLite catalog.
 * The host owns the connection: retiring a live binding does not close shared resources.
 * Use one connection/database per independent snapshot; reusing one deliberately
 * replaces its shared catalog, matching the storage adapter's reseed semantics.
 * Reseeding stays in the storage adapter; ranking is the shared `@jini-ai/core/tool-search-ranker`,
 * so this store orders hits exactly as `createMemoryCatalogStoreFactory` does. `engine` swaps the
 * scoring engine for both.
 * Keep this on a separate Node subpath so browser consumers never load storage imports.
 */
import type { ToolSearchEngine } from '@jini-ai/core/tool-search-ranker';
import { ensureToolCatalogTables, getToolCatalogEntry, reseedToolCatalog, searchToolCatalog, type ToolCatalogSqliteDb } from '../tool-catalog/sqlite.js';
import type { CatalogStoreFactory } from './ports.js';

export function createSqliteCatalogStoreFactory(
  { db }: { db: ToolCatalogSqliteDb }, { engine }: { engine?: ToolSearchEngine | undefined } = {},
): CatalogStoreFactory {
  return {
    create({ entries, builtAtIso }) {
      const now = Date.parse(builtAtIso);
      if (!Number.isFinite(now)) throw new RangeError('catalog build timestamp must be valid');
      ensureToolCatalogTables({ db });
      reseedToolCatalog({ db, entries }, { now });
      return {
        search: (required, optional) => [...searchToolCatalog({ db, query: required.query }, { ...optional, engine })],
        describe: ({ id }) => getToolCatalogEntry({ db, id }),
      };
    },
  };
}
