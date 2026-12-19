/**
 * Connect the provider-free snapshot builder to the existing SQLite catalog.
 * The host owns the connection: retiring a live binding does not close shared resources.
 * Factories borrowing the same connection share a single active index. Use the factory
 * for catalog writes on that connection so requests can track the active snapshot.
 * Reseeding, tokenization, BM25 weights and score inversion remain in the storage adapter.
 * Keep this on a separate Node subpath so browser consumers never load storage imports.
 */
import { ensureToolCatalogTables, getToolCatalogEntry, reseedToolCatalog, searchToolCatalog, type ToolCatalogSqliteDb } from '../tool-catalog/sqlite.js';
import type { CatalogStoreFactory } from './ports.js';

// Track the active snapshot across factories borrowing the same connection.
const activeSnapshots = new WeakMap<ToolCatalogSqliteDb, symbol>();

export function createSqliteCatalogStoreFactory({ db }: { db: ToolCatalogSqliteDb }, _optional: Record<string, never> = {}): CatalogStoreFactory {
  return {
    create({ entries, builtAtIso }) {
      const now = Date.parse(builtAtIso);
      if (!Number.isFinite(now)) throw new RangeError('catalog build timestamp must be valid');
      ensureToolCatalogTables({ db });
      // Callers can reuse their input array to build another scope between activations.
      const snapshotEntries = entries.map(entry => ({ ...entry }));
      const snapshot = Symbol();
      const activate = () => {
        // Index switching and reads are synchronous on the borrowed connection.
        if (activeSnapshots.get(db) === snapshot) return;
        reseedToolCatalog({ db, entries: snapshotEntries }, { now });
        activeSnapshots.set(db, snapshot);
      };
      activate();
      return {
        search: (required, optional) => {
          activate();
          return [...searchToolCatalog({ db, query: required.query }, optional)];
        },
        describe: ({ id }) => {
          activate();
          return getToolCatalogEntry({ db, id });
        },
      };
    },
  };
}
