import { assertOutsideTransaction, StorageOpError, type KyselyKernel, type StorageOps } from "../index.js";
import { sqliteConnectionOf } from "./driver.js";

/** Minimal borrowed synchronous read handle; the caller keeps ownership. */
export interface SqliteReadClient {
  prepare(source: string): { all(...parameters: unknown[]): unknown[] };
}

/** Host-owned driver acquisition; these operations never create a missing database. */
export type SqliteReadonlyOpener = (path: string, options: { readonly: true; fileMustExist: true }) =>
  SqliteReadClient & { close(): unknown };

export interface SqliteMigrationLedgerEntry { id: string; checksum: string }

function sqliteIdentifier({ name }: { name: string }, _optional = {}): string {
  if (name.length === 0 || name.includes("\0")) throw new Error("A SQLite identifier must be non-empty and contain no null characters.");
  return `"${name.replaceAll('"', '""')}"`;
}

function sqliteRow({ value }: { value: unknown }, _optional = {}): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

function readRows({ client, statement }: { client: SqliteReadClient; statement: string }, { parameters = [] }: { parameters?: unknown[] } = {}): unknown[] {
  try { return client.prepare(statement).all(...parameters); }
  // Driver diagnostics may contain file paths or row contents. Hosts supply their own refusal.
  catch { throw new Error("The SQLite database could not be read."); }
}

function readOwnedRows({ open, path, statement }: { open: SqliteReadonlyOpener; path: string; statement: string }, _optional = {}): unknown[] {
  try {
    const client = open(path, { readonly: true, fileMustExist: true });
    try { return readRows({ client, statement }); }
    finally { client.close(); }
  } catch { throw new Error("The SQLite database could not be read."); }
}

/** Read a stopped file's ledger in applied_at, id order; validate every id/checksum and close.
 * The host decides whether the returned steps belong to its migration history.
 * @throws A redacted error on open/read/close failure or a malformed ledger row.
 * @complexity O(n log n) database ordering and O(n) result storage.
 */
export function readSqliteMigrationLedger(
  { open, path, table }: { open: SqliteReadonlyOpener; path: string; table: string }, _optional = {},
): SqliteMigrationLedgerEntry[] {
  const statement = `SELECT id, checksum FROM ${sqliteIdentifier({ name: table })} ORDER BY applied_at, id`;
  return readOwnedRows({ open, path, statement }).map(row => {
    const value = sqliteRow({ value: row });
    if (typeof value?.id !== "string" || typeof value.checksum !== "string") {
      throw new Error("The SQLite migration ledger contains an invalid row.");
    }
    return { id: value.id, checksum: value.checksum };
  });
}

/** Synchronous column-presence probe on a borrowed handle; names are bound as values.
 * @throws A redacted error on read failure. A missing table/column returns false.
 * @complexity O(columns) catalog scan; no writes or connection lifecycle changes.
 */
export function sqliteHasColumn(
  { client, table, column }: { client: SqliteReadClient; table: string; column: string }, _optional = {},
): boolean {
  const statement = "SELECT 1 FROM pragma_table_info(?) WHERE name = ?";
  return readRows({ client, statement }, { parameters: [table, column] }).length > 0;
}

/** Project a text column on a borrowed handle, preserving duplicates and empty strings.
 * Each name is quoted as one identifier, never a SQL fragment. Hosts filter empty references.
 * @throws A redacted error on missing tables/columns, non-text values or read failure.
 * @complexity O(rows) time and result storage. No ordering is promised.
 */
export function readSqliteTextColumn(
  { client, table, column }: { client: SqliteReadClient; table: string; column: string }, _optional = {},
): string[] {
  // Qualifying the column prevents SQLite's legacy double-quoted-string fallback for a typo.
  const statement = `SELECT source.${sqliteIdentifier({ name: column })} AS value FROM ${sqliteIdentifier({ name: table })} AS source`;
  return readRows({ client, statement }).map(row => {
    const value = sqliteRow({ value: row });
    if (typeof value?.value !== "string") throw new Error("The SQLite text column contains an invalid value.");
    return value.value;
  });
}

/** A borrowed handle, or an owned read-only file opened and closed for this check. */
export type SqliteQuickCheckSource = { client: SqliteReadClient } | { open: SqliteReadonlyOpener; path: string };

/** True only for SQLite's single exact 'ok' result. The optional limit bounds reported errors.
 * Borrowed handles stay open; file sources use readonly + fileMustExist and always close.
 * @throws A redacted error on open/read/close failure or an invalid limit. Hosts map refusals.
 * @complexity O(database pages) SQLite work, O(reported errors) result storage.
 */
export function quickCheckSqlite(source: SqliteQuickCheckSource, { maxErrors }: { maxErrors?: number } = {}): boolean {
  if (maxErrors !== undefined && (!Number.isInteger(maxErrors) || maxErrors < 1 || maxErrors > 2_147_483_647)) {
    throw new Error("The SQLite quick-check error limit must be a positive 32-bit integer.");
  }
  const statement = maxErrors === undefined ? "PRAGMA quick_check" : `PRAGMA quick_check(${maxErrors})`;
  const rows = "client" in source ? readRows({ client: source.client, statement }) : readOwnedRows({ ...source, statement });
  return rows.length === 1 && sqliteRow({ value: rows[0] })?.quick_check === "ok";
}

/** Synchronous WAL-safe snapshot for admission code that must commit under a synchronous lock.
 * Accepts either the host's SQLite client or Node's built-in DatabaseSync; the caller owns it.
 * @throws SQLite errors, including an existing destination or an active transaction.
 * @complexity O(database bytes), performed by SQLite without buffering the database in JS.
 */
export function copySqliteInto({ source, targetPath }: {
  source: { prepare(sql: string): { run(targetPath: string): unknown } }; targetPath: string;
}, _options = {}): void {
  // Bind the destination: quotes in a folder name must never become SQL syntax.
  source.prepare("VACUUM INTO ?").run(targetPath);
}

/**
 * The storage ops (`@jini-ai/db/kernel`'s `StorageOps`) for a kernel the sqlite driver built:
 * `VACUUM INTO` for the copy; `VACUUM` + WAL checkpoint + `integrity_check` for compacting. Must be
 * used outside a transaction.
 *
 * @throws {Error} a kernel this driver did not build (no connection to act on); an op called inside
 *   a transaction.
 * @complexity each op is one full pass over the database file, O(size).
 */
export function sqliteOps<DB>({ kernel }: { kernel: KyselyKernel<DB> }, _optional: Record<string, never> = {}): StorageOps {
  const client = sqliteConnectionOf({ kernel });
  if (client === undefined) throw new Error("sqliteOps: this SQLite kernel was not built by the sqlite driver");
  return {
    async copyTo(targetPath) {
      assertOutsideTransaction({ kernel: kernel as KyselyKernel<unknown>, op: "copyTo" });
      copySqliteInto({ source: client, targetPath });
    },
    async compactAndVerify() {
      assertOutsideTransaction({ kernel: kernel as KyselyKernel<unknown>, op: "compactAndVerify" });
      client.exec("VACUUM");
      // WAL switch and checkpoint BEFORE integrity_check: running the check first on a just-VACUUMed
      // connection reproducibly left a lock that failed the checkpoint with SQLITE_LOCKED.
      client.pragma("journal_mode = WAL");
      const [checkpoint] = client.pragma("wal_checkpoint(TRUNCATE)") as Array<{ busy: number }>;
      if (checkpoint === undefined || checkpoint.busy !== 0) {
        throw new StorageOpError(`final WAL checkpoint on ${client.name} reported busy=${checkpoint?.busy}`);
      }
      const [integrity] = client.pragma("integrity_check") as Array<{ integrity_check: string }>;
      if (integrity?.integrity_check !== "ok") {
        throw new StorageOpError(`${client.name} failed integrity_check: ${JSON.stringify(integrity)}`);
      }
    },
  };
}
