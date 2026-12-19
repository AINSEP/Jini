/**
 * Connect the provider-free snapshot builder to the existing SQLite catalog.
 * The host owns the connection: retiring a live binding does not close shared resources.
 * Snapshots sharing a connection reactivate their own rows before they read the catalog.
 * Reseeding stays in the storage adapter; ranking is the shared `@jini-ai/core/tool-search-ranker`,
 * so this store orders hits exactly as `createMemoryCatalogStoreFactory` does. `engine` swaps the
 * scoring engine for both.
 * Keep this on a separate Node subpath so browser consumers never load storage imports.
 */
import { randomUUID } from 'node:crypto';
import type { ToolSearchEngine } from '@jini-ai/core/tool-search-ranker';
import { ensureToolCatalogTables, getToolCatalogEntry, reseedToolCatalog, searchToolCatalog, type ToolCatalogSqliteDb } from '../tool-catalog/sqlite.js';
import type { CatalogStoreFactory } from './ports.js';

// Track the active snapshot across factories borrowing the same connection.
// A host rollback can restore an older token while the ranker still caches newer rows.
const activeSnapshots = new WeakMap<ToolCatalogSqliteDb, string>();

export function createSqliteCatalogStoreFactory(
  { db }: { db: ToolCatalogSqliteDb }, { engine }: { engine?: ToolSearchEngine | undefined } = {},
): CatalogStoreFactory {
  return {
    create({ entries, builtAtIso }) {
      const now = Date.parse(builtAtIso);
      // Reject before creating tables so invalid input leaves the borrowed database untouched.
      if (!Number.isFinite(now)) {
        throw Object.assign(new RangeError('catalog build timestamp must be valid'), {
          code: 'TOOL_CATALOG_INVALID_BUILD_TIMESTAMP' as const,
        });
      }
      ensureToolCatalogTables({ db });
      // Callers can reuse their input array to build another scope between activations.
      const snapshotEntries = entries.map(entry => ({ ...entry }));
      const snapshotToken = randomUUID();
      const reseed = () => {
        reseedToolCatalog({ db, entries: snapshotEntries }, { now, snapshotToken });
        activeSnapshots.set(db, snapshotToken);
      };
      const activate = () => {
        // Check the transactionally stored token as well as the last seed on this connection.
        // Together they detect a rollback, a direct reseed or a switch through another factory.
        const markerTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'tool_catalog_snapshot'").get();
        // A rollback can also undo the table creation if the snapshot was built in a transaction.
        if (markerTable === undefined) {
          ensureToolCatalogTables({ db });
          reseed();
          return;
        }
        const stored = db.prepare('SELECT token FROM tool_catalog_snapshot WHERE singleton = 1').get() as
          { token: string } | undefined;
        if (stored?.token !== snapshotToken || activeSnapshots.get(db) !== snapshotToken) reseed();
      };
      reseed();
      // Index switching and reads are synchronous on the borrowed connection.
      return {
        search: ({ query }, optional) => {
          activate();
          return [...searchToolCatalog({ db, query }, { ...optional, engine })];
        },
        describe: ({ id }) => {
          activate();
          return getToolCatalogEntry({ db, id });
        },
      };
    },
  };
}
