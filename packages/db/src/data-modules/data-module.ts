/**
 * @file The core-mediated plugin dataModule engine.
 *
 * A plugin DECLARES its desired tables as data; CORE alone executes the DDL. A plugin never
 * authors a migration and never holds a raw DB handle. The flow, in order:
 *   1. validate the declaration (namespace `p_{pluginId}__*` §5, column shape, tier §3/T6) —
 *      before any I/O;
 *   2. reconcile missing tables, columns and indexes (idempotent, state-based reconciliation §2);
 *   3. namespace-adoption guard (§5/§6/T5) — fails closed on an unresolved provenance mismatch;
 *   4. disk-headroom preflight (§3/T4) — fails closed before any file is touched;
 *   5. **snapshot the whole db FIRST** (§4) — the never-brick anchor;
 *   6. open a durable phase-journal entry (§2/T3);
 *   7. run all DDL, the post-DDL verification, AND the journal's own COMMITTED transition inside
 *      ONE transaction (see this file's POST-COMMIT DATA-LOSS WINDOW section for why verification
 *      and the journal write are in-transaction too, not just the DDL) so a failure rolls the live
 *      db AND the journal back together to a working, truthfully-recorded state (§9: recoverable,
 *      not zero-loss) — SQLite's own transaction rollback handles this same-process, non-crash
 *      case; the snapshot/journal exist for the CRASH case, recovered at next boot by
 *      `migration-recovery.ts` (see that file and `restore.ts` for why restore only ever runs
 *      there, never live).
 *
 * CURRENT RULES (historical fixes are retained in git):
 *
 * PREFLIGHT: validate all identifiers, types, column references and plugin tier before I/O.
 * Reconcile existing tables as well as missing ones; a no-op needs no snapshot or journal.
 * Namespace adoption fails closed on unresolved provenance changes. File-backed SQLite also
 * checks disk headroom before taking a whole-database snapshot through the open connection.
 * The configured path is checked against the open file by device/inode; a mismatch warns.
 * Snapshot location and capacity checks use the open file, never an unrelated configured file.
 *
 * COLUMN-LEVEL RECONCILIATION: add only nullable, non-primary-key columns to existing tables.
 * Adding NOT NULL without a default or adding a primary key requires a rebuild and is refused.
 * Type, nullability and primary-key drift fail closed in both directions. Introspection treats
 * every ordinal of a composite primary key as a key member. Undeclared live columns stay intact.
 *
 * INDEX-LEVEL RECONCILIATION: compare explicitly created indexes by generated name, ordered
 * columns and uniqueness. Add missing indexes; drop and recreate changed indexes in the same
 * transaction. Constraint-backed indexes are excluded. Undeclared live indexes stay intact.
 * Duplicate data that prevents a unique index fails and rolls back the entire migration.
 *
 * POST-COMMIT DATA-LOSS WINDOW: DDL, post-DDL verification and the COMMITTED journal marker
 * belong to ONE transaction. A verification or marker failure rolls back everything, so the
 * catch path can truthfully record ROLLED_BACK while retaining the snapshot for forensics.
 * Writing COMMITTED with the DDL closes the crash window between database commit and return
 * to JavaScript: recovery can never see committed DDL with an uncommitted completion marker.
 * Never leave a recoverable non-terminal marker after a caught post-commit error: next boot
 * would restore the whole pre-DDL file and erase unrelated writes accepted in the meantime.
 * Older non-terminal phases, including VERIFYING, remain recognized by boot recovery.
 *
 * CHECKPOINT ORDER: stageJournalPhase writes the marker without checkpointing inside the
 * transaction; a checkpoint on that connection would fail while its write transaction is open.
 * After commit, finishCommittedMigration best-effort rewrites COMMITTED and checkpoints before
 * discarding the snapshot. Housekeeping failures must not report a committed migration as failed.
 *
 * STORAGE KERNEL: SQLite, PGlite and Postgres use kernel introspection and dialect-specific DDL.
 * Only file-backed SQLite needs headroom, snapshot and recovery-journal work. In-memory SQLite
 * and Postgres/PGlite rely on the transaction; their snapshotPath and journalId remain null.
 * No live restore or exclusive file-lock mode runs here. Whole-file restore runs only at boot,
 * before serving traffic and with the old connection closed; snapshots tolerate live writers.
 *
 * Regressions: __tests__/snapshot-recovery.test.ts covers journal/checkpoint and crash recovery;
 * the host's data-module tests cover reconciliation, rollback and writes surviving restart.
 *
 * NOTE (§0 access-control caveat): a Tier-3 in-process plugin could bypass this by opening the db
 * file directly. The RECOVERABILITY guarantee here (who snapshots + who runs DDL = core) holds
 * unconditionally for core-mediated DDL; the access-control framing is advisory until
 * Rung 2 (capability sandbox) ships — see the original design for the full, precise wording.
 */
import { createConsoleLogger, type Logger } from "@jini-ai/core/primitives";
import type { ColumnInfo } from "@jini-ai/core/contracts/storage";
import { statSync } from "node:fs";
import { sql } from "kysely";

import {
  autoIdColumnSql,
  columnTypeSql,
  type IndexInfo,
  listColumns,
  listIndexes,
  listTables,
} from "../kernel/index.js";
import { checkDiskHeadroom, type HeadroomCheck } from "./disk-headroom.js";
import { advanceJournalPhase, beginJournalEntry, ensureMigrationJournal, stageJournalPhase, type JournalPhase } from "./migration-journal.js";
import { checkNamespaceAdoption, type PluginProvenance } from "./plugin-identity.js";
import { type PluginKernel, type PluginStore, pluginKernel } from "./plugin-store.js";
import { discardCommittedSnapshot, isInMemoryDbPath, snapshotDb } from "./snapshot.js";
import type { ColumnType, ColumnDecl, IndexDecl, TableDecl, DataModuleDecl } from "@jini-ai/core/contracts/site/db-data-modules";

export type { ColumnType, PluginTier, ColumnDecl, IndexDecl, TableDecl, DataModuleDecl } from "@jini-ai/core/contracts/site/db-data-modules";

export interface DeclareResult {
  readonly ok: boolean;
  /** Fully-qualified names of tables created this call. */
  readonly created: string[];
  /**
   * Fully-qualified names of already-existing tables that had one or more declared columns added
   * and/or declared indexes added or recreated this call (the column- and index-level
   * reconciliation described in this file's header comment). A table name never appears in both
   * `created` and `altered` — it is either newly made or already existed.
   */
  readonly altered: string[];
  /** Path to the pre-DDL snapshot, or null when nothing needed doing / the input was invalid. */
  readonly snapshotPath: string | null;
  /** On failure: the snapshot that remains as the named recovery point (§9). */
  readonly recoveryPoint?: string | undefined;
  readonly error?: { code: string; message: string };
}

const IDENT = /^[a-z][a-z0-9_]*$/;
const TYPES: ReadonlySet<ColumnType> = new Set<ColumnType>(["TEXT", "INTEGER", "REAL", "BLOB"]);

class DeclError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const fqName = (pluginId: string, name: string): string => `p_${pluginId}__${name}`;
const pluginIndexName = ({ table, index }: { table: string; index: string }): string => `idx_${table}__${index}`;

/** Validate the declaration entirely before any I/O (§5 namespace + column shape + §3/T6 tier). */
/**
 * PostgreSQL's hard identifier ceiling (`NAMEDATALEN - 1`). SQLite has no limit at all, which is
 * exactly why this needs checking here rather than being discovered later: nothing in a
 * SQLite-only world ever fails, so a too-long name ships silently and only becomes a defect on a
 * Postgres-backed site.
 */
const MAX_IDENTIFIER_BYTES = 63;

/**
 * Fails a declaration whose generated identifier would exceed what PostgreSQL accepts.
 *
 * Why reject rather than truncate: PostgreSQL truncates over-long identifiers *silently* — no
 * error, no warning. The name in the catalog then differs from the name this module computed, so
 * `existingTables`-style idempotency checks look for a name that is not there, conclude the object
 * is missing, and try to create it again on every activation. Failing closed at declare time (like
 * every other check in this function, all of which run before any I/O) turns a silent divergence on
 * one backend into an install-time error the plugin author sees immediately.
 *
 * Index prefixes and separators consume 10 bytes, leaving 53 for plugin, table and index names.
 */
function assertIdentifierFits(identifier: string, what: string): void {
  const bytes = Buffer.byteLength(identifier, "utf8");
  if (bytes <= MAX_IDENTIFIER_BYTES) return;
  throw new DeclError(
    "IDENTIFIER_TOO_LONG",
    `${what} generates the identifier "${identifier}" (${bytes} bytes), ` +
      `which exceeds PostgreSQL's ${MAX_IDENTIFIER_BYTES}-byte limit and would be silently truncated. ` +
      `Shorten the plugin id, table name, or index name.`
  );
}

/**
 * Validates one table's columns and returns the set of names its indexes are allowed to reference.
 *
 * Returning the set rather than recomputing it in the index pass is what keeps the two loops
 * independent — an index can only be checked against columns this same table declared, and pulling
 * that dependency out into a return value is what allows both loops to be top-level functions
 * rather than nested inside `validate`.
 */
function validateColumns(table: TableDecl): Set<string> {
  if (table.columns.length === 0) throw new DeclError("NO_COLUMNS", `table ${table.name} declares no columns`);
  const declaredColumns = new Set<string>();
  for (const col of table.columns) {
    if (!IDENT.test(col.name)) throw new DeclError("BAD_COLUMN", `invalid column name: ${col.name}`);
    if (!TYPES.has(col.type)) throw new DeclError("BAD_TYPE", `unsupported column type for ${col.name}: ${col.type}`);
    declaredColumns.add(col.name);
  }
  return declaredColumns;
}

/** Validates one index's declared columns against the table's actual columns — declared at TOP
 *  LEVEL (not a closure inside `validateIndexes`' loop) so it does not inherit that loop's own
 *  nesting; see `validate()`'s own doc above for why a nested closure would change nothing. */
function validateIndexColumns(idx: IndexDecl, table: TableDecl, declaredColumns: Set<string>): void {
  if (idx.columns.length === 0) throw new DeclError("EMPTY_INDEX", `index ${idx.name} on table ${table.name} declares no columns`);
  for (const col of idx.columns) {
    if (!declaredColumns.has(col)) {
      throw new DeclError("INDEX_UNKNOWN_COLUMN", `index ${idx.name} on table ${table.name} references undeclared column: ${col}`);
    }
  }
}

/** Validates one table's index declarations against the columns that table actually declared. */
function validateIndexes(pluginId: string, table: TableDecl, declaredColumns: Set<string>): void {
  for (const idx of table.indexes ?? []) {
    if (!IDENT.test(idx.name)) throw new DeclError("BAD_INDEX_NAME", `invalid index name: ${idx.name}`);
    assertIdentifierFits(pluginIndexName({ table: fqName(pluginId, table.name), index: idx.name }), `index ${idx.name} on table ${table.name}`);
    validateIndexColumns(idx, table, declaredColumns);
  }
}

/** Validates one table declaration end to end: name, generated identifier length, columns, indexes. */
function validateTable(pluginId: string, table: TableDecl): void {
  if (!IDENT.test(table.name)) throw new DeclError("BAD_TABLE_NAME", `invalid table name: ${table.name}`);
  assertIdentifierFits(fqName(pluginId, table.name), `table ${table.name}`);
  validateIndexes(pluginId, table, validateColumns(table));
}

/**
 * Every declaration check, run before any I/O so the whole engine fails closed on a bad manifest.
 *
 * Split into `validateTable`/`validateColumns`/`validateIndexes` rather than one nested triple
 * loop: as a single function this measured cyclomatic 16 / cognitive 31 against this repo's
 * ceiling of 10 for both. The nesting was the cognitive driver — SonarJS charges depth to every
 * control-flow structure inside an enclosing loop, so extraction has to be to **top level** to pay
 * off. A closure declared inside the loop body would inherit the loop's nesting and change nothing.
 */
function validate(decl: DataModuleDecl): void {
  if (!IDENT.test(decl.pluginId)) throw new DeclError("BAD_PLUGIN_ID", `invalid pluginId: ${decl.pluginId}`);
  if (decl.pluginTier === "tier-1") {
    throw new DeclError("TIER1_NOT_ALLOWED", "dataModule requires executable code (Tier-2 or Tier-3); Tier-1 plugins cannot request it");
  }
  if (decl.tables.length === 0) throw new DeclError("EMPTY", "declaration lists no tables");
  for (const table of decl.tables) validateTable(decl.pluginId, table);
}

/**
 * One column's DDL. Identifiers are validated (`IDENT`) before any DDL is built, so quoting them
 * into the text is safe; the type is the dialect's spelling of the declared affinity (unchanged on
 * SQLite). The same text is what `_plugin_migrations.ddl` records.
 */
function columnSql(kernel: PluginKernel, col: ColumnDecl): string {
  let ddl = `"${col.name}" ${columnTypeSql({ dialect: kernel.dialect, affinity: col.type })}`;
  if (col.primaryKey) ddl += " PRIMARY KEY";
  if (col.notNull) ddl += " NOT NULL";
  return ddl;
}

/** Runs one DDL statement this module built from validated identifiers. */
async function executeDdl(kernel: PluginKernel, ddl: string): Promise<void> {
  await kernel.execute(sql.raw(ddl));
}

function indexSql(fqTableName: string, idx: IndexDecl): { indexName: string; sql: string } {
  const indexName = pluginIndexName({ table: fqTableName, index: idx.name });
  const unique = idx.unique ? "UNIQUE " : "";
  const columns = idx.columns.map((c) => `"${c}"`).join(", ");
  return { indexName, sql: `CREATE ${unique}INDEX "${indexName}" ON "${fqTableName}" (${columns})` };
}

/** Core's own migration timeline, extended to admit plugin entries later. */
async function ensureJournal(kernel: PluginKernel): Promise<void> {
  const text = sql.raw(columnTypeSql({ dialect: kernel.dialect, affinity: "TEXT" }));
  await kernel.execute(sql`CREATE TABLE IF NOT EXISTS _plugin_migrations (
       id ${sql.raw(autoIdColumnSql({ dialect: kernel.dialect }))},
       plugin_id ${text} NOT NULL,
       table_name ${text} NOT NULL,
       ddl ${text} NOT NULL,
       snapshot_path ${text},
       at ${sql.raw(columnTypeSql({ dialect: kernel.dialect, affinity: "INTEGER" }))} NOT NULL
     )`);
}

async function existingTables(kernel: PluginKernel, names: string[]): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  return new Set(await listTables({ kernel }));
}

/**
 * A plan to ALTER an already-existing table: declared-but-missing columns to add, declared
 * indexes missing live to add, and declared indexes whose live shape no longer matches to drop
 * and recreate (see this file's header comment, INDEX-LEVEL RECONCILIATION).
 */
interface TableAlterationPlan {
  readonly fqTableName: string;
  readonly columnsToAdd: readonly ColumnDecl[];
  readonly indexesToAdd: readonly IndexDecl[];
  readonly indexesToRecreate: readonly IndexDecl[];
}

interface ReconciliationPlan {
  readonly toCreate: readonly TableDecl[];
  readonly toAlter: readonly TableAlterationPlan[];
}

/**
 * Reads `fqTableName`'s live column shape through the kernel's `listColumns` (SQLite:
 * `pragma_table_info`, whose ordinal `pk` it already reads as "is part of the primary key").
 */
async function getExistingColumns(kernel: PluginKernel, fqTableName: string): Promise<Map<string, ColumnInfo>> {
  const columns = await listColumns({ kernel, table: fqTableName });
  return new Map(columns.map((c) => [c.name, c]));
}

/**
 * Decides whether a declared-but-missing column on an already-existing table is safely addable
 * via `ALTER TABLE ADD COLUMN`, throwing a fail-closed `DeclError` for the two cases SQLite
 * cannot express as an `ADD COLUMN` at all (see this file's header comment for the full
 * reasoning). Returns `col` unchanged when it is safe to add.
 */
function planMissingColumn(tableName: string, col: ColumnDecl): ColumnDecl {
  if (col.primaryKey) {
    throw new DeclError(
      "COLUMN_ADD_PRIMARY_KEY",
      `table ${tableName} is missing declared column "${col.name}", which is a PRIMARY KEY. ` +
        `SQLite's ALTER TABLE has no way to add a primary key to an existing table — only a full ` +
        `table rebuild can, and this engine does not perform rebuilds. Ship "${col.name}" under a ` +
        `new table name instead, or coordinate an explicit, out-of-band migration.`
    );
  }
  if (col.notNull) {
    throw new DeclError(
      "COLUMN_ADD_NOT_NULL_WITHOUT_DEFAULT",
      `table ${tableName} is missing declared column "${col.name}", declared NOT NULL. SQLite's ` +
        `ALTER TABLE ADD COLUMN refuses a NOT NULL column unless a non-NULL default is also given, ` +
        `and this declaration grammar (ColumnDecl) has no default field to supply one. Declare ` +
        `"${col.name}" as nullable (omit notNull) so it can be added, and enforce NOT NULL at the ` +
        `application layer, or backfill it before requiring the constraint here.`
    );
  }
  return col;
}

/**
 * Fails closed when a column that already exists on the live table no longer matches its
 * declared type. A type change (e.g. TEXT → INTEGER) needs a table rebuild, the same as the
 * missing-column PRIMARY KEY case above — this module never attempts one.
 */
function assertColumnTypeMatches(kernel: PluginKernel, tableName: string, col: ColumnDecl, existingCol: ColumnInfo): void {
  // Type names compare case-insensitively (SQLite's own rule): `listColumns` reports lower case.
  if (existingCol.type === columnTypeSql({ dialect: kernel.dialect, affinity: col.type }).toLowerCase()) return;
  throw new DeclError(
    "COLUMN_TYPE_MISMATCH",
    `table ${tableName} column "${col.name}" is declared ${col.type} but the live column is ` +
      `${existingCol.type.toUpperCase()}. Changing a column's type needs a table rebuild, which this engine ` +
      `does not perform.`
  );
}

/**
 * Fails closed when a column that already exists on the live table no longer matches its
 * declared `NOT NULL` constraint, in EITHER direction (see this file's header comment,
 * CONSTRAINT-LEVEL RECONCILIATION, for why this is deliberately symmetric rather than only
 * catching the tightening direction). SQLite's `ALTER TABLE` cannot flip `NOT NULL` on an
 * existing column either way without a table rebuild, the same reason `assertColumnTypeMatches`
 * fails closed on a type change.
 */
function assertColumnNotNullMatches(kernel: PluginKernel, tableName: string, col: ColumnDecl, existingCol: ColumnInfo): void {
  // Postgres makes every PRIMARY KEY column NOT NULL; SQLite does not (a legacy quirk it keeps).
  const declaredNotNull = (col.notNull ?? false) || (kernel.dialect === "postgres" && col.primaryKey === true);
  if (existingCol.notNull === declaredNotNull) return;
  throw new DeclError(
    "COLUMN_NOT_NULL_MISMATCH",
    `table ${tableName} column "${col.name}" is declared ${declaredNotNull ? "NOT NULL" : "nullable"} but ` +
      `the live column is ${existingCol.notNull ? "NOT NULL" : "nullable"}. Changing a column's NOT NULL ` +
      `constraint needs a table rebuild, which this engine does not perform.`
  );
}

/**
 * Fails closed when a column that already exists on the live table no longer matches its
 * declared `PRIMARY KEY` membership, in EITHER direction (same symmetric reasoning as
 * `assertColumnNotNullMatches`). Compares against `existingCol.primaryKey`, which
 * `getExistingColumns` already normalizes from `PRAGMA table_info`'s ordinal `pk` column via
 * `pk !== 0` — see this file's header comment for why that read is what keeps a composite primary
 * key from producing a false positive here.
 */
function assertColumnPrimaryKeyMatches(tableName: string, col: ColumnDecl, existingCol: ColumnInfo): void {
  const declaredPrimaryKey = col.primaryKey ?? false;
  if (existingCol.primaryKey === declaredPrimaryKey) return;
  throw new DeclError(
    "COLUMN_PRIMARY_KEY_MISMATCH",
    `table ${tableName} column "${col.name}" is declared ${declaredPrimaryKey ? "a PRIMARY KEY" : "not a PRIMARY KEY"} ` +
      `but the live column ${existingCol.primaryKey ? "is" : "is not"} part of the table's primary key. SQLite's ` +
      `ALTER TABLE cannot add or remove a primary key on an existing table — only a full table rebuild can, ` +
      `and this engine does not perform rebuilds.`
  );
}

/**
 * Diffs one already-existing table's declared columns against its live shape (§2's own text:
 * "diffs declared-state against live-state"). A live column absent from `table.columns` is
 * deliberately not inspected here at all — see this file's header comment for why that drift is
 * left alone rather than dropped.
 */
async function planColumnReconciliation(kernel: PluginKernel, table: TableDecl, fqTableName: string): Promise<ColumnDecl[]> {
  const existingColumns = await getExistingColumns(kernel, fqTableName);
  const columnsToAdd: ColumnDecl[] = [];
  for (const col of table.columns) {
    const existingCol = existingColumns.get(col.name);
    if (existingCol === undefined) {
      columnsToAdd.push(planMissingColumn(table.name, col));
      continue;
    }
    assertColumnTypeMatches(kernel, table.name, col, existingCol);
    assertColumnNotNullMatches(kernel, table.name, col, existingCol);
    assertColumnPrimaryKeyMatches(table.name, col, existingCol);
  }
  return columnsToAdd;
}

/** True when a declared index's shape (column list, in order, and uniqueness) matches its live index. */
function indexMatches(idx: IndexDecl, existing: IndexInfo): boolean {
  const declaredUnique = idx.unique ?? false;
  if (existing.unique !== declaredUnique) return false;
  if (existing.columns.length !== idx.columns.length) return false;
  return existing.columns.every((col, i) => col === idx.columns[i]);
}

interface IndexReconciliationPlan {
  readonly indexesToAdd: readonly IndexDecl[];
  readonly indexesToRecreate: readonly IndexDecl[];
}

/**
 * Diffs one already-existing table's declared indexes against its live shape (see this file's
 * header comment, INDEX-LEVEL RECONCILIATION, for the full reasoning behind `indexesToAdd` vs.
 * `indexesToRecreate` vs. leaving an undeclared live index alone).
 *
 * The kernel's `listIndexes` keys explicitly-authored indexes by their live names. Only
 * `CREATE INDEX` indexes are listed — the implicit ones a `UNIQUE` column constraint or a
 * `PRIMARY KEY` makes (SQLite origin `u`/`pk`, e.g. `sqlite_autoindex_*`; Postgres constraint-backed
 * indexes) were never declared through `IndexDecl` or created by this module's own `indexSql`.
 */
async function planIndexReconciliation(kernel: PluginKernel, table: TableDecl, fqTableName: string): Promise<IndexReconciliationPlan> {
  const existingIndexes = await listIndexes({ kernel, table: fqTableName });
  const indexesToAdd: IndexDecl[] = [];
  const indexesToRecreate: IndexDecl[] = [];
  for (const idx of table.indexes ?? []) {
    const indexName = pluginIndexName({ table: fqTableName, index: idx.name });
    const existing = existingIndexes.get(indexName);
    if (existing === undefined) {
      indexesToAdd.push(idx);
      continue;
    }
    if (!indexMatches(idx, existing)) indexesToRecreate.push(idx);
  }
  return { indexesToAdd, indexesToRecreate };
}

/**
 * Builds the full reconciliation plan for a validated declaration: which declared tables don't
 * exist yet at all (`toCreate`, the pre-existing behavior) and which already-existing tables need
 * one or more columns added and/or indexes added or recreated (`toAlter`). Throws a fail-closed
 * `DeclError` if any existing table's live column shape can't be reconciled by a plain
 * `ALTER TABLE ADD COLUMN` — index drift never throws here; see `planIndexReconciliation`.
 */
async function planReconciliation(
  kernel: PluginKernel,
  decl: DataModuleDecl,
  existingTableNames: ReadonlySet<string>
): Promise<ReconciliationPlan> {
  const toCreate: TableDecl[] = [];
  const toAlter: TableAlterationPlan[] = [];
  for (const table of decl.tables) {
    const fqTableName = fqName(decl.pluginId, table.name);
    if (!existingTableNames.has(fqTableName)) {
      toCreate.push(table);
      continue;
    }
    const columnsToAdd = await planColumnReconciliation(kernel, table, fqTableName);
    const { indexesToAdd, indexesToRecreate } = await planIndexReconciliation(kernel, table, fqTableName);
    if (columnsToAdd.length > 0 || indexesToAdd.length > 0 || indexesToRecreate.length > 0) {
      toAlter.push({ fqTableName, columnsToAdd, indexesToAdd, indexesToRecreate });
    }
  }
  return { toCreate, toAlter };
}

/** Records one applied DDL statement in the site-wide migration timeline (dedupes what was 3 inline call sites). */
async function recordMigration(
  kernel: PluginKernel,
  pluginId: string,
  objectName: string,
  ddl: string,
  snapshotPath: string | null,
  at: number
): Promise<void> {
  await kernel.run((db) =>
    db
      .insertInto("_plugin_migrations")
      .values({ plugin_id: pluginId, table_name: objectName, ddl, snapshot_path: snapshotPath, at })
      .execute()
  );
}

/**
 * Re-reads one altered table's live indexes and reports any declared-added-or-recreated index
 * (`indexesToAdd` or `indexesToRecreate`) not actually there under its generated name. Indexes on
 * a brand-new table (`plan.toCreate`) are pre-existing, out-of-scope-for-this-fix behavior — this
 * only covers the alter path this fix adds, matching `missingColumns`'s scope one level up.
 */
async function verifyAlteredIndexes(kernel: PluginKernel, alteration: TableAlterationPlan): Promise<string[]> {
  const nowExistingIndexes = await listIndexes({ kernel, table: alteration.fqTableName });
  const declaredIndexes = [...alteration.indexesToAdd, ...alteration.indexesToRecreate];
  return declaredIndexes
    .map((idx) => pluginIndexName({ table: alteration.fqTableName, index: idx.name }))
    .filter((indexName) => !nowExistingIndexes.has(indexName))
    .map((indexName) => `index ${indexName}`);
}

/**
 * Post-DDL sanity check (§2): re-reads live state and returns a description of anything the DDL
 * just run in this same transaction claims to have applied but that isn't actually there. Empty
 * means the DDL is confirmed applied; a non-empty result makes the caller throw (see
 * `declareDataModule`, POST-COMMIT DATA-LOSS WINDOW in this file's header) — called as the LAST
 * statement inside the DDL transaction, so a non-empty result rolls the whole transaction back
 * atomically with the DDL, even though SQLite itself reported no DDL error. `PRAGMA table_info` /
 * `index_list` reads mid-transaction see this transaction's own uncommitted writes exactly like
 * committed ones (same connection, standard SQLite read-your-writes semantics — confirmed directly,
 * not merely assumed), so this check is exactly as sensitive to a real drift now as it was
 * post-commit.
 */
async function verifyPostDdl(kernel: PluginKernel, decl: DataModuleDecl, plan: ReconciliationPlan): Promise<string[]> {
  const createdNames = plan.toCreate.map((t) => fqName(decl.pluginId, t.name));
  const nowExistingTables = await existingTables(kernel, createdNames);
  const missingTables = createdNames.filter((name) => !nowExistingTables.has(name));
  const missingColumns: string[] = [];
  const missingIndexes: string[] = [];
  for (const alteration of plan.toAlter) {
    const nowExisting = await getExistingColumns(kernel, alteration.fqTableName);
    for (const c of alteration.columnsToAdd) {
      if (!nowExisting.has(c.name)) missingColumns.push(`${alteration.fqTableName}.${c.name}`);
    }
    missingIndexes.push(...(await verifyAlteredIndexes(kernel, alteration)));
  }
  return [...missingTables, ...missingColumns, ...missingIndexes];
}

/** Namespace-adoption (§5/§6/T5) and disk-headroom (§3/T4) preflight, both fail-closed, before any snapshot/lock/DDL. */
async function runPreflightChecks(
  kernel: PluginKernel,
  dbPath: string,
  decl: DataModuleDecl,
  recoverable: boolean,
  checkHeadroom: (required: { dbPath: string }, optional?: Record<string, never>) => HeadroomCheck
): Promise<{ ok: true } | { ok: false; error: { code: string; message: string } }> {
  const adoption = await checkNamespaceAdoption({ db: kernel, pluginId: decl.pluginId, provenance: decl.provenance });
  if (!adoption.allowed) {
    return { ok: false, error: { code: "IDENTITY_ADOPTION_REQUIRES_CONSENT", message: adoption.reason } };
  }
  // Headroom is for the snapshot file, so only a recoverable (file-backed SQLite) database needs it.
  // `checkDiskHeadroom` itself also no-ops to `ok: true` for an in-memory `dbPath` (BUG FIX 2026-07-28).
  if (!recoverable) return { ok: true };
  const headroom = checkHeadroom({ dbPath });
  if (!headroom.ok) {
    return {
      ok: false,
      error: {
        code: "INSUFFICIENT_DISK_HEADROOM",
        message: `dataModule declare refused: needs ~${headroom.requiredBytes} bytes free, only ${headroom.freeBytes ?? "unknown"} available`,
      },
    };
  }
  return { ok: true };
}

/**
 * Opens the phase journal only when there's a real file behind `snapshotPath` to recover to — an
 * in-memory db has no next boot to recover at (see this file's header comment), so `journalId`
 * stays null and every phase transition below becomes a no-op for that case.
 */
async function openJournalIfFileBacked(kernel: PluginKernel, pluginId: string, snapshotPath: string | null): Promise<number | null> {
  if (snapshotPath === null) return null;
  await ensureMigrationJournal({ store: kernel });
  return beginJournalEntry({ db: kernel, pluginId, snapshotPath });
}

/** No-ops when there is no journal entry to advance (in-memory `dbPath` case). */
async function advancePhaseIfJournaled(kernel: PluginKernel, journalId: number | null, phase: JournalPhase): Promise<void> {
  if (journalId === null) return;
  await advanceJournalPhase({ db: kernel, id: journalId, phase });
}

/**
 * No-ops when there is no journal entry to advance (in-memory `dbPath` case, matching
 * `advancePhaseIfJournaled`'s own guard) — but writes WITHOUT checkpointing, for use strictly
 * inside an already-open kernel transaction on the same connection (see `migration-journal.ts`'s
 * `stageJournalPhase` and this file's header comment, POST-COMMIT DATA-LOSS WINDOW, for why a
 * checkpoint cannot run there).
 */
async function stagePhaseIfJournaled(kernel: PluginKernel, journalId: number | null, phase: JournalPhase): Promise<void> {
  if (journalId === null) return;
  await stageJournalPhase({ db: kernel, id: journalId, phase });
}

/** Runs one `CREATE INDEX` and records it. Shared by the create-table path and the add-index alter path. */
async function applyIndexAdd(
  kernel: PluginKernel,
  pluginId: string,
  fqTableName: string,
  idx: IndexDecl,
  snapshotPath: string | null,
  at: number
): Promise<void> {
  const { indexName, sql: createDdl } = indexSql(fqTableName, idx);
  await executeDdl(kernel, createDdl);
  await recordMigration(kernel, pluginId, indexName, createDdl, snapshotPath, at);
}

/**
 * Drops then recreates one index whose live shape no longer matches its declaration (this file's
 * header comment, INDEX-LEVEL RECONCILIATION) — two DDL statements, both recorded, both inside the
 * caller's single transaction so either one failing rolls both back together with everything else.
 */
async function applyIndexRecreate(
  kernel: PluginKernel,
  pluginId: string,
  fqTableName: string,
  idx: IndexDecl,
  snapshotPath: string | null,
  at: number
): Promise<void> {
  const indexName = pluginIndexName({ table: fqTableName, index: idx.name });
  const dropDdl = `DROP INDEX "${indexName}"`;
  await executeDdl(kernel, dropDdl);
  await recordMigration(kernel, pluginId, indexName, dropDdl, snapshotPath, at);
  await applyIndexAdd(kernel, pluginId, fqTableName, idx, snapshotPath, at);
}

/** Creates one brand-new table and its declared indexes, inside the caller's transaction. Returns the fully-qualified name created. */
async function applyTableCreate(kernel: PluginKernel, pluginId: string, table: TableDecl, snapshotPath: string | null, at: number): Promise<string> {
  const name = fqName(pluginId, table.name);
  // No IF NOT EXISTS: a within-call duplicate is a malformed manifest → fail → roll back.
  const ddl = `CREATE TABLE "${name}" (${table.columns.map((col) => columnSql(kernel, col)).join(", ")})`;
  await executeDdl(kernel, ddl);
  await recordMigration(kernel, pluginId, name, ddl, snapshotPath, at);
  for (const idx of table.indexes ?? []) await applyIndexAdd(kernel, pluginId, name, idx, snapshotPath, at);
  return name;
}

/** Applies one already-existing table's queued column additions and index add/recreate, inside the caller's transaction. */
async function applyTableAlteration(
  kernel: PluginKernel,
  pluginId: string,
  alteration: TableAlterationPlan,
  snapshotPath: string | null,
  at: number
): Promise<void> {
  for (const col of alteration.columnsToAdd) {
    const ddl = `ALTER TABLE "${alteration.fqTableName}" ADD COLUMN ${columnSql(kernel, col)}`;
    await executeDdl(kernel, ddl);
    await recordMigration(kernel, pluginId, alteration.fqTableName, ddl, snapshotPath, at);
  }
  for (const idx of alteration.indexesToRecreate) await applyIndexRecreate(kernel, pluginId, alteration.fqTableName, idx, snapshotPath, at);
  for (const idx of alteration.indexesToAdd) await applyIndexAdd(kernel, pluginId, alteration.fqTableName, idx, snapshotPath, at);
}

/** Completes housekeeping after the DDL and its COMMITTED journal marker are durable. */
async function finishCommittedMigration(
  { kernel, journalId, snapshotPath }: { kernel: PluginKernel; journalId: number | null; snapshotPath: string | null },
  _optional: Record<string, never> = {}
): Promise<void> {
  // The transaction already committed the DDL AND the journal's "COMMITTED" marker
  // atomically and durably (SQLite's own WAL commit) — recovery already reads this attempt
  // correctly even if nothing below this line ever runs. What follows is housekeeping only:
  // `advancePhaseIfJournaled` re-writes the (already correct) row purely to force the WAL→main-file
  // checkpoint `stagePhaseIfJournaled` could not request from inside the open transaction (see
  // migration-journal.ts); `discardCommittedSnapshot` deletes a snapshot the never-brick
  // guarantee no longer needs (see the inline comment on `discardCommittedSnapshot`). Neither can
  // undo a result that is already correct, so neither failing here is reported as a migration
  // failure — matching `discardCommittedSnapshot`'s own "must not turn a successful migration into
  // a reported failure" contract.
  try {
    await advancePhaseIfJournaled(kernel, journalId, "COMMITTED");
    // No-ops when no snapshot file was ever written (in-memory `dbPath` case) — nothing to discard.
    if (snapshotPath === null) return;
    await discardCommittedSnapshot({ snapshotPath });
  } catch {
    // Best-effort only — see the comment above. The migration itself already succeeded.
  }
}

/** The SQLite file this connection really has open, warning when the configured path names another file.
 * Unchanged for an in-memory path or a Postgres/PGlite kernel. */
async function resolveOpenDbPath(
  { kernel, dbPath, logger, pluginId }: { kernel: PluginKernel; dbPath: string; logger: Pick<Logger, "warn">; pluginId: string },
  _optional: Record<string, never> = {}
): Promise<string> {
  let openDbPath = dbPath;
  if (kernel.dialect === "sqlite" && !isInMemoryDbPath({ dbPath })) {
    const [main] = await kernel.query<{ file: string }>(sql`SELECT file FROM pragma_database_list WHERE name = 'main'`);
    openDbPath = main?.file || ":memory:";
    warnIfNotOpenFile({ dbPath, openFile: main?.file, logger, pluginId });
  }
  return openDbPath;
}

/** File identity is the filesystem's (dev, ino); a configured path naming another file warns and never blocks the install. */
function warnIfNotOpenFile(
  { dbPath, openFile, logger, pluginId }: { dbPath: string; openFile: string | undefined; logger: Pick<Logger, "warn">; pluginId: string },
  _optional: Record<string, never> = {}
): void {
  const named = statSync(dbPath, { throwIfNoEntry: false });
  const open = openFile ? statSync(openFile, { throwIfNoEntry: false }) : undefined;
  if (!named || !open || named.dev !== open.dev || named.ino !== open.ino) {
    // Paths are left out of the line (they can name private locations); the plugin id says which one.
    logger.warn({ message: `${pluginId}: the configured database path is not the database this connection has open (${openFile ? "another file is open" : "an in-memory database is open"}). Its tables are installed in the open database, and the safety snapshot and disk-space check use it too. Fix the configured database path.` });
  }
}

/** Run all DDL for the plan in one transaction; any throw rolls it back and is reported as DDL_FAILED. */
async function applyPlanAtomically(
  { kernel, decl, plan, journalId, snapshotPath, logger }: {
    kernel: ReturnType<typeof pluginKernel>; decl: DataModuleDecl; plan: ReconciliationPlan;
    journalId: Awaited<ReturnType<typeof openJournalIfFileBacked>>; snapshotPath: string | null; logger: Pick<Logger, "error">;
  },
): Promise<DeclareResult> {
  const created: string[] = [];
  const altered: string[] = [];
  try {
    await advancePhaseIfJournaled(kernel, journalId, "DDL_IN_PROGRESS");
    // One transaction for ALL DDL — new tables, column additions, and index add/recreate on
    // existing tables — PLUS the post-DDL verification AND the journal's own COMMITTED write (this
    // file's header comment, POST-COMMIT DATA-LOSS WINDOW). Folding all four into one atomic unit
    // is what makes "the DDL committed" and "the journal says COMMITTED" the same fact: either this
    // whole callback returns and every one of those things is durably true together, or it throws
    // and the kernel rolls every one of them back together (§9).
    await kernel.transaction(async () => {
      await ensureJournal(kernel);
      const at = Date.now();
      for (const table of plan.toCreate) created.push(await applyTableCreate(kernel, decl.pluginId, table, snapshotPath, at));
      for (const alteration of plan.toAlter) {
        await applyTableAlteration(kernel, decl.pluginId, alteration, snapshotPath, at);
        altered.push(alteration.fqTableName);
      }
      const problems = await verifyPostDdl(kernel, decl, plan);
      if (problems.length > 0) {
        throw new Error(`post-DDL verification failed: ${problems.join(", ")} not found after DDL`);
      }
      await stagePhaseIfJournaled(kernel, journalId, "COMMITTED");
    });
  } catch (err) {
    // `kernel.transaction()` above threw — DDL, verification, and the in-transaction "COMMITTED" write
    // are now one atomic unit, so the transaction's own rollback really did undo ALL of them; the
    // live db is unchanged and working (same-process, catchable-failure case — no restore needed,
    // restore only ever runs at next-boot recovery for a CRASH, see migration-recovery.ts).
    // `ROLLED_BACK` is therefore always truthful here now (this file's header comment, POST-COMMIT
    // DATA-LOSS WINDOW) — there is no remaining case where this catch fires with the DDL actually
    // live. The snapshot remains as the named recovery point (§9) for operator forensics; for an
    // in-memory db, `snapshotPath`/`journalId` are both null (see above) — the same-process
    // rollback just performed IS the full recovery, no crash-recovery boot path can ever exist for
    // `:memory:` to need one.
    await advancePhaseIfJournaled(kernel, journalId, "ROLLED_BACK");
    // The native DDL error goes to the reporter only; the result names the plugin and the rollback.
    const error = reportedFailure({ code: "DDL_FAILED", message: `The tables for plugin ${decl.pluginId} could not be created or altered; the change was rolled back.`, err, logger });
    return { ok: false, created: [], altered: [], snapshotPath, recoveryPoint: snapshotPath ?? undefined, error };
  }

  return { ok: true, created, altered, snapshotPath };
}

/** A declaration refusal keeps its own text; anything else is reported and named without native text. */
function preflightError({ err, pluginId, logger }: { err: unknown; pluginId: string; logger: Pick<Logger, "error"> }, _optional: Record<string, never> = {}): { code: string; message: string } {
  if (err instanceof DeclError) return { code: err.code, message: err.message };
  return reportedFailure({ code: "PREFLIGHT_FAILED", message: `The existing tables for plugin ${pluginId} could not be read, so nothing was changed.`, err, logger });
}

/** Sends the native error to the reporter and returns only the plain-words answer. */
function reportedFailure({ code, message, err, logger }: { code: string; message: string; err: unknown; logger: Pick<Logger, "error"> }, _optional: Record<string, never> = {}): { code: string; message: string } {
  logger.error({ message }, { error: err });
  return { code, message };
}

/**
 * Declare (reconcile) a plugin's tables. Core snapshots first, then runs the DDL transactionally.
 *
 * `db` is the storage kernel (or a SQLite connection, bridged to its kernel). `dbPath` names the
 * SQLite file behind it, for the snapshot; it is ignored for a Postgres/PGlite kernel.
 * `checkHeadroom` replaces only disk measurement; the existing disk-headroom adapter is the default.
 *
 * @agent-note `dbPath` must name the file behind `db`. `":memory:"`, `""` or a memory URI for a
 * file-backed database skips the snapshot, journal and headroom check with no error. Another
 * file's path still snapshots `db`, but beside that file, and sizes headroom from that file.
 * `decl.provenance` is checked against the stored identity row; see {@link PluginProvenance}.
 */
export async function declareDataModule(
  required: { db: PluginStore; dbPath: string; decl: DataModuleDecl },
  { checkHeadroom = ({ dbPath }, _optional = {}) => checkDiskHeadroom({ dbPath }), report: logger = createConsoleLogger({ prefix: "[data-module]" }) }: {
    checkHeadroom?: (required: { dbPath: string }, optional?: Record<string, never>) => HeadroomCheck;
    report?: Pick<Logger, "warn" | "error">;
  } = {}
): Promise<DeclareResult> {
  const { dbPath, decl } = required;
  const kernel = pluginKernel({ store: required.db });
  let plan: ReconciliationPlan;
  try {
    // Validate entirely before any I/O (§5 namespace + column shape + §3/T6 tier), then diff
    // declared-state against live-state (§2) — both table presence AND, for a table that already
    // exists, its declared columns against its live columns (this file's header comment).
    validate(decl);
    kernel.require("transactionalDdl");
    const fq = decl.tables.map((t) => fqName(decl.pluginId, t.name));
    const existing = await existingTables(kernel, fq);
    plan = await planReconciliation(kernel, decl, existing);
  } catch (err) {
    return { ok: false, created: [], altered: [], snapshotPath: null, error: preflightError({ err, pluginId: decl.pluginId, logger }) };
  }

  if (plan.toCreate.length + plan.toAlter.length === 0) {
    return { ok: true, created: [], altered: [], snapshotPath: null }; // idempotent no-op — nothing to snapshot
  }

  // Snapshot + journal exist for next-boot restore of a whole SQLite file (this file's header,
  // STORAGE KERNEL): nothing to restore for an in-memory db or a Postgres/PGlite kernel.
  // The snapshot, its boot restore and the headroom check bind to the file this connection has open,
  // not to the named path. Identity is the filesystem's (dev, ino): two paths (a second bind mount,
  // a hard link) can name one file. A path naming another file warns and never blocks the install.
  const openDbPath = await resolveOpenDbPath({ kernel, dbPath, logger, pluginId: decl.pluginId });
  const recoverable = kernel.dialect === "sqlite" && !isInMemoryDbPath({ dbPath: openDbPath });
  const preflight = await runPreflightChecks(kernel, openDbPath, decl, recoverable, checkHeadroom);
  if (!preflight.ok) {
    return { ok: false, created: [], altered: [], snapshotPath: null, error: preflight.error };
  }

  // §4 — snapshot the WHOLE db BEFORE any DDL. This is the never-brick anchor.
  // `snapshotDb` returns `null` for an in-memory `dbPath` (BUG FIX 2026-07-28, see `snapshot.ts`) —
  // no file was ever written, so there is nothing to journal a recovery pointer to.
  const snapshotPath = recoverable ? await snapshotDb({ db: kernel, dbPath: openDbPath, label: decl.pluginId }) : null;

  // The phase-journal (§2/T3) exists solely to let `migration-recovery.ts` restore a crash-
  // interrupted attempt at NEXT BOOT. An in-memory db has no next boot — the whole database
  // vanishes with the process — so there is nothing for the journal to ever recover, and
  // `_plugin_migration_journal.snapshot_path` is `NOT NULL` (see `migration-journal.ts`) and could
  // not hold a null `snapshotPath` even if we tried. `journalId` stays `null` and every phase
  // transition below is then a no-op for this case; the transaction's own same-process rollback
  // (§9, the only failure mode a same-process in-memory db can ever hit) is unaffected and remains
  // the complete safety net.
  const journalId = await openJournalIfFileBacked(kernel, decl.pluginId, snapshotPath);

  const applied = await applyPlanAtomically({ kernel, decl, plan, journalId, snapshotPath, logger });
  if (applied.ok) await finishCommittedMigration({ kernel, journalId, snapshotPath });
  return applied;
}
