/**
 * @file Boot-time crash recovery for the dataModule engine, on the storage kernel.
 * The site opener calls {@link recoverIncompleteDataModuleMigrations} right after it opens the
 * content database and before anything else reads it — before the SQLite migrations run.
 *
 * Any journal entry not in a terminal phase (`COMMITTED`/`ROLLED_BACK`) is a crash-interrupted
 * attempt (or one whose phase write failed) — mandatory, blocking. Every dialect commits DDL and
 * its `_plugin_migrations` ledger rows in one transaction, so the ledger says what happened:
 * - no ledger row for the attempt's snapshot: nothing landed. The entry is marked `ROLLED_BACK`.
 * - ledger rows present: the DDL landed. The database is kept and the entry marked `COMMITTED`;
 *   the next declare reconciles the live tables against the declared ones.
 *
 * Automatic recovery never restores a snapshot: a whole-file restore erases everything written
 * since, by every plugin, and there is no half-applied DDL for it to repair. Snapshots are still
 * taken, and {@link restoreSqliteSnapshots} remains for a restore a person asks for. No restore
 * may run against a file a connection still holds open (T2/T8's corruption vector).
 */
import { sql } from "kysely";

import { tableExists } from "../kernel/index.js";
import { advanceJournalPhase, findIncompleteJournalEntries, type JournalEntry } from "./migration-journal.js";
import { type PluginKernel, type PluginStore, pluginKernel } from "./plugin-store.js";
import { restoreFromSnapshot } from "./restore.js";

export interface RecoveryResult {
  recovered: number;
  entries: Array<{
    pluginId: string;
    snapshotPath: string;
    /** `kept`: the DDL had committed. `rolled-back`: none of it had. Neither changes the data. */
    action: "rolled-back" | "kept";
    reason: string;
  }>;
}

const JOURNAL_TABLE = "_plugin_migration_journal";
const LEDGER_TABLE = "_plugin_migrations";

/**
 * Finds and settles every crash-interrupted dataModule attempt in `store`'s database. A database
 * with no journal table yet has none. The returned `entries` list says what was done for each
 * attempt and why; the caller must log it.
 *
 * @param required.restoreSnapshots Deprecated and never called; accepted so existing hosts compile.
 *
 * @agent-note Run this right after opening the database, before anything else reads or migrates
 * it. `store` stays open and usable. To put a snapshot back by hand, close every connection to the
 * file first, then call {@link restoreSqliteSnapshots}.
 */
export async function recoverIncompleteDataModuleMigrations(required: {
  store: PluginStore;
  /** @deprecated Automatic recovery no longer restores snapshots. */
  restoreSnapshots?: (entries: readonly JournalEntry[]) => void | Promise<void>;
}, _optional: Record<string, never> = {}): Promise<RecoveryResult> {
  const kernel = pluginKernel({ store: required.store });
  if (!(await tableExists({ kernel, table: JOURNAL_TABLE }))) return { recovered: 0, entries: [] };
  const incomplete = await findIncompleteJournalEntries({ store: kernel });
  const entries: RecoveryResult["entries"] = [];
  for (const entry of incomplete) entries.push(await settleEntry(kernel, entry));
  return { recovered: entries.length, entries };
}

/** Marks one interrupted attempt terminal according to what the ledger shows landed. */
async function settleEntry(kernel: PluginKernel, entry: JournalEntry): Promise<RecoveryResult["entries"][number]> {
  const { id, pluginId, snapshotPath, phase } = entry;
  const landed = await ledgerRecords(kernel, entry);
  await advanceJournalPhase({ db: kernel, id, phase: landed ? "COMMITTED" : "ROLLED_BACK" });
  return {
    pluginId,
    snapshotPath,
    action: landed ? "kept" : "rolled-back",
    reason: landed
      ? `${LEDGER_TABLE} records this attempt's DDL, so it had committed (journal phase was ${phase}). The database was kept and the attempt marked COMMITTED.`
      : `${LEDGER_TABLE} has no row for this attempt, so none of its DDL committed (journal phase was ${phase}). The attempt was marked ROLLED_BACK and nothing was restored.`,
  };
}

/** True when the ledger holds a DDL row written by this attempt (same plugin, same snapshot). */
async function ledgerRecords(kernel: PluginKernel, { pluginId, snapshotPath }: JournalEntry): Promise<boolean> {
  // The ledger is created inside the first DDL transaction, so a rolled-back first attempt leaves none.
  if (!(await tableExists({ kernel, table: LEDGER_TABLE }))) return false;
  const rows = await kernel.query(
    sql`SELECT 1 AS found FROM _plugin_migrations WHERE plugin_id = ${pluginId} AND snapshot_path = ${snapshotPath} LIMIT 1`
  );
  return rows.length > 0;
}

/** Restores each entry's snapshot over the SQLite file at `dbPath`. No connection may hold it open. */
export function restoreSqliteSnapshots(
  { dbPath, entries }: { dbPath: string; entries: readonly JournalEntry[] },
  _optional: Record<string, never> = {}
): void {
  // The journal scan returns oldest first. Newer whole-file snapshots may contain older pending
  // journal rows, so unwind newest first or the final copy revives an attempt already restored.
  for (const entry of [...entries].reverse()) {
    restoreFromSnapshot({ dbPath, snapshotPath: entry.snapshotPath });
  }
}
