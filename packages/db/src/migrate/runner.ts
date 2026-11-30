import fs from "node:fs";
import path from "node:path";

import { sql } from "kysely";
import { nowIso, type Clock } from "@jini-ai/core/primitives";

import { listTables, type KyselyKernel, tableExists } from "../kernel/index.js";
import { ownedTransactionOf } from "../kernel/owned-transaction.js";
import { ensureLegacyLedger, insertLegacyRow, readLegacyLedger, validateLegacyMapping, type LegacyLedgerMapping } from "./legacy-ledger.js";
import type { Ledger, LedgerRow } from "./ledger-contracts.js";
export type { Ledger, LedgerRow } from "./ledger-contracts.js";
import {
  MIGRATION_ID,
  MigrationChecksumError,
  UnknownAppliedMigrationError,
} from "./step.js";
import { type MigrationContext, type MigrationStep } from "@jini-ai/core/contracts/storage";

/**
 * @file The migration runner: applies an ordered list of {@link MigrationStep}s to one database on
 * any dialect and records each in a ledger table the consumer names (required, no default: this
 * package ships no tables, so no name of its own can leak into a consumer's database).
 *
 * - Default ledger `<ledgerTable>(id, checksum, applied_at)`, created by the runner inside the first step's
 *   transaction (so a step's pre-change backup has no trace of the runner), same on every dialect.
 * - Before anything is applied, every recorded id must be one this runtime knows
 *   (unless an additive history opts into `allowUnknownApplied`)
 *   ({@link UnknownAppliedMigrationError}) with the checksum this runtime has
 *   ({@link MigrationChecksumError}). Nothing is applied on a mismatch.
 * - Serialized: by default each pending step runs in ONE kernel transaction that first takes
 *   `lockKey(<ledgerTable>)` (Postgres advisory lock; SQLite's `BEGIN IMMEDIATE` write lock) and
 *   re-reads and verifies the full ledger, so two processes starting at once apply a step exactly once
 *   and an older runtime refuses history committed by a newer one while it was waiting.
 * - A kernel without interactive transactions is refused (`require`), never downgraded.
 * - Given {@link MigrationOptions.backupPath}, a database that already holds tables is copied there
 *   once, outside any transaction, before the first pending step (ledger absent or behind). Nothing
 *   pending, an empty database or a driver without `backup` (Postgres): no copy.
 * - One runner, several histories: each history names its own ledger
 *   ({@link MigrationOptions.ledgerTable}) and, on Postgres, may name the schema that ledger lives in
 *   ({@link MigrationOptions.schema}). Ledger statements
 *   go through Kysely `withSchema`, never `SET search_path` (no session state on a shared PGlite).
 */

type LedgerDb = Record<string, LedgerRow>;

export interface MigrationOptions {
  /** The ledger table (REQUIRED, no default); also the migration lock's key. */
  ledgerTable: string;
  /** Additive host histories may be opened by an older runtime; known checksums still must match. */
  allowUnknownApplied?: boolean;
  /** Where to copy an existing database before the first pending step changes it (see the file header). */
  backupPath?: string;
  /** Opt-in host recovery policy. Without it every backup failure still aborts migration. */
  onBackupError?: MigrationContext['onBackupError'];
  /** Host-owned retention runs on successful copies even when a subsequent migration fails. */
  onBackupComplete?: MigrationContext['onBackupComplete'];
  /** Postgres only: the schema holding the ledger, created with it when missing. */
  schema?: string;
  /** Names the newer runtime in {@link UnknownAppliedMigrationError}'s message (default "version"). */
  appName?: string;
  /** Opt in to one owned transaction for the entire pending batch. Default: per-step commits. */
  atomicity?: "step" | "batch";
  /** Opt in to requiring recorded history to be an exact prefix of the supplied steps. */
  historyCheck?: "known" | "ordered-prefix";
  /** Sampled once for each inserted ISO timestamp, never for already-recorded rows. */
  clock?: Clock;
  /** Explicit persisted identities and column names for an existing version/name ledger. */
  legacyLedger?: LegacyLedgerMapping;
}

function ledgerFor(kernel: KyselyKernel<unknown>, options: MigrationOptions): Ledger {
  const table = options.ledgerTable;
  if (typeof table !== "string" || table.length === 0) throw new Error("runMigrations: options.ledgerTable is required");
  const { schema } = options;
  if (schema !== undefined && kernel.dialect !== "postgres") throw new Error(`a migration ledger schema ('${schema}') needs Postgres, not ${kernel.dialect}`);
  const store = kernel as KyselyKernel<LedgerDb>;
  return {
    table,
    schema,
    lockKey: schema === undefined ? table : `${schema}.${table}`,
    mapping: options.legacyLedger,
    run: (fn) => store.run((db) => fn(schema === undefined ? db : db.withSchema(schema))),
  };
}

export interface MigrationReport {
  /** Steps this call applied, in order. */
  applied: string[];
  /** Steps already recorded (by an earlier run or a concurrent process). */
  alreadyApplied: string[];
  notes: string[];
}

/** Throws on duplicate, unordered or malformed ids and on a checksum that is not sha256 hex. */
export function assertValidSteps({ steps }: { steps: readonly MigrationStep<KyselyKernel<unknown>>[] }, _optional: Record<string, never> = {}): void {
  let previous = "";
  for (const step of steps) {
    if (!MIGRATION_ID.test(step.id)) throw new Error(`migration id '${step.id}' is not NNNN_snake_name`);
    if (step.id <= previous) throw new Error(`migration '${step.id}' is out of order or duplicated (after '${previous}')`);
    if (!/^[0-9a-f]{64}$/.test(step.checksum)) throw new Error(`migration '${step.id}' has no sha256 checksum`);
    previous = step.id;
  }
}

/** Inside the step's transaction, under the lock: two Postgres sessions racing `CREATE TABLE IF NOT
 * EXISTS` can otherwise still collide. Created with the first step, so a backup a step takes in
 * `prepare` is the database exactly as it was. */
async function ensureLedger(kernel: KyselyKernel<unknown>, ledger: Ledger): Promise<void> {
  if (ledger.schema !== undefined) await kernel.run((db) => db.schema.createSchema(ledger.schema as string).ifNotExists().execute());
  if (ledger.mapping !== undefined) {
    await ensureLegacyLedger({ ledger, mapping: ledger.mapping, dialect: kernel.dialect });
    return;
  }
  await ledger.run((db) =>
    db.schema
      .createTable(ledger.table)
      .ifNotExists()
      .addColumn("id", "text", (column) => column.primaryKey())
      .addColumn("checksum", "text", (column) => column.notNull())
      .addColumn("applied_at", "text", (column) => column.notNull())
      .execute()
  );
}

async function readLedger(ledger: Ledger): Promise<LedgerRow[]> {
  if (ledger.mapping !== undefined) return readLegacyLedger({ ledger, mapping: ledger.mapping });
  return ledger.run((db) => db.selectFrom(ledger.table).selectAll().orderBy("id").execute());
}

function verifyRecorded(rows: readonly LedgerRow[], steps: readonly MigrationStep<KyselyKernel<unknown>>[], options: MigrationOptions): void {
  const known = new Map(steps.map((step) => [step.id, step]));
  const unknown = rows.filter((row) => !known.has(row.id)).map((row) => row.id);
  if (unknown.length > 0 && !options.allowUnknownApplied) throw new UnknownAppliedMigrationError(unknown, options.appName);
  for (const row of rows) {
    const step = known.get(row.id);
    if (!step) continue;
    if (row.checksum !== step.checksum) throw new MigrationChecksumError(row.id, row.checksum, step.checksum);
  }
  if (options.historyCheck === "ordered-prefix" && rows.some((row, index) => row.id !== steps[index]?.id)) {
    throw new Error("recorded migration history is not an ordered prefix");
  }
}

async function insertRow({ ledger, step, options }: { ledger: Ledger; step: MigrationStep<KyselyKernel<unknown>>; options: MigrationOptions }, _optional: {} = {}): Promise<void> {
  const timestamp = () => options.clock === undefined ? new Date().toISOString() : nowIso({ clock: options.clock });
  if (ledger.mapping !== undefined) {
    await insertLegacyRow({ ledger, mapping: ledger.mapping, step, timestamp });
    return;
  }
  await ledger.run((db) => db.insertInto(ledger.table).values({ id: step.id, checksum: step.checksum, applied_at: timestamp() }).execute());
}

async function recordedStep({ ledger, step, steps, options }: { ledger: Ledger; step: MigrationStep<KyselyKernel<unknown>>; steps: readonly MigrationStep<KyselyKernel<unknown>>[]; options: MigrationOptions }, _optional: {} = {}): Promise<boolean> {
  const rows = await readLedger(ledger);
  verifyRecorded(rows, steps, options);
  return rows.some((row) => row.id === step.id);
}

function validateExtensions({ options, steps }: { options: MigrationOptions; steps: readonly MigrationStep<KyselyKernel<unknown>>[] }, _optional: {} = {}): void {
  if (options.legacyLedger === undefined) return;
  validateLegacyMapping({ mapping: options.legacyLedger, steps });
  if (options.clock !== undefined && options.legacyLedger.timestamps !== "iso") {
    throw new Error("a migration clock requires ISO legacy ledger timestamps");
  }
}

function assertBatchSteps({ steps, done }: { steps: readonly MigrationStep<KyselyKernel<unknown>>[]; done: ReadonlySet<string> }, _optional: {} = {}): void {
  if (steps.some((step) => !done.has(step.id) && step.prepare !== undefined)) throw new Error("batch migrations cannot run pending prepare hooks");
}

async function applyBatch({ kernel, ledger, steps, options, context, report }: {
  kernel: KyselyKernel<unknown>; ledger: Ledger; steps: readonly MigrationStep<KyselyKernel<unknown>>[];
  options: MigrationOptions; context: MigrationContext; report: MigrationReport;
}, _optional: {} = {}): Promise<MigrationReport> {
  const control = ownedTransactionOf({ kernel });
  kernel.require("transactionalDdl");
  control.assertAvailable();
  const initiallyDone = new Set(report.alreadyApplied);
  const pending = steps.filter((step) => !initiallyDone.has(step.id));
  assertBatchSteps({ steps, done: initiallyDone });
  if (pending.length === 0) return report;
  await backUpBeforeChange(kernel, context);
  return control.transaction(async () => {
    await kernel.lockKey(ledger.lockKey);
    await ensureLedger(kernel, ledger);
    const rows = await readLedger(ledger);
    verifyRecorded(rows, steps, options);
    const done = new Set(rows.map((row) => row.id));
    assertBatchSteps({ steps, done });
    report.alreadyApplied = [...done];
    for (const step of steps) {
      if (done.has(step.id)) continue;
      await step.up(kernel, context);
      await insertRow({ ledger, step, options });
      report.applied.push(step.id);
    }
    return report;
  });
}

/** Object-input facade over the existing runner; all extensions remain opt-in. */
export function migrate<DB>(
  required: { kernel: KyselyKernel<DB>; steps: readonly MigrationStep<KyselyKernel<unknown>>[]; ledgerTable: string },
  optional: Omit<MigrationOptions, "ledgerTable"> = {}
): Promise<MigrationReport> {
  return runMigrations(required.kernel, required.steps, { ...optional, ledgerTable: required.ledgerTable });
}

/**
 * Applies every pending step of `steps`, in order, to `kernel`'s database.
 *
 * @param options.ledgerTable the ledger table (required).
 * @param options.backupPath where an existing database is copied before the first pending step.
 * @throws UnknownAppliedMigrationError / MigrationChecksumError before applying anything; whatever a
 *   step throws (its transaction is rolled back, later steps are not attempted).
 */
export async function runMigrations<DB>(
  typedKernel: KyselyKernel<DB>,
  steps: readonly MigrationStep<KyselyKernel<unknown>>[],
  options: MigrationOptions
): Promise<MigrationReport> {
  // Histories use schema-independent steps; erase only the table view and retain kernel identity
  // so transaction ownership and the runner's private ledger view keep using the same connection.
  const kernel = typedKernel as unknown as KyselyKernel<unknown>;
  assertValidSteps({ steps });
  kernel.require("interactiveTransactions");
  validateExtensions({ options, steps });
  if (options.atomicity === "batch") ownedTransactionOf({ kernel }).assertAvailable();
  const ledger = ledgerFor(kernel, options);
  const recorded = (await ledgerExists(kernel, ledger)) ? await readLedger(ledger) : [];
  verifyRecorded(recorded, steps, options);

  const report: MigrationReport = { applied: [], alreadyApplied: recorded.map((row) => row.id), notes: [] };
  const note = (message: string) => {
    report.notes.push(message);
  };
  const context = migrationContext({ options, note });
  if (options.atomicity === "batch") return applyBatch({ kernel, ledger, steps, options, context, report });
  const done = new Set(report.alreadyApplied);
  let backedUp = false;
  for (const step of steps) {
    if (done.has(step.id)) continue;
    await preparePendingStep({ kernel, context, step, backedUp });
    backedUp = true;
    const applied = await kernel.transaction(async () => {
      await kernel.lockKey(ledger.lockKey);
      await ensureLedger(kernel, ledger);
      if (await recordedStep({ ledger, step, steps, options })) return false;
      await step.up(kernel, context);
      await insertRow({ ledger, step, options });
      return true;
    });
    (applied ? report.applied : report.alreadyApplied).push(step.id);
  }
  return report;
}

/** Expose only step context, retaining absent optional fields for existing prepare hooks.
 * @complexity O(1), no I/O. */
function migrationContext({ options, note }: { options: MigrationOptions; note: MigrationContext['note'] }, _optional = {}): MigrationContext {
  return {
    note,
    ...(options.backupPath === undefined ? {} : { backupPath: options.backupPath }),
    ...(options.onBackupError === undefined ? {} : { onBackupError: options.onBackupError }),
    ...(options.onBackupComplete === undefined ? {} : { onBackupComplete: options.onBackupComplete }),
  };
}

async function preparePendingStep({ kernel, context, step, backedUp }: { kernel: KyselyKernel<unknown>; context: MigrationContext; step: MigrationStep<KyselyKernel<unknown>>; backedUp: boolean }): Promise<void> {
  if (!backedUp) await backUpBeforeChange(kernel, context);
  await step.prepare?.(kernel, context);
}

/** The pre-change copy (see the file header). Outside any transaction: a backup cannot run inside one. */
async function backUpBeforeChange(kernel: KyselyKernel<unknown>, context: MigrationContext): Promise<void> {
  const target = context.backupPath;
  if (target === undefined || !kernel.capabilities.backup || (await listTables({ kernel })).length === 0) return;
  // The folder is made only when a copy is taken, so a run with nothing to copy leaves none behind.
  fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  try {
    await kernel.backupTo(target);
  } catch (error) {
    if (context.onBackupError === undefined) throw error;
    context.onBackupError({ error, backupPath: target });
    return;
  }
  context.note(`backed up the database to ${target} before migrating it`);
  await context.onBackupComplete?.({ backupPath: target });
}

async function ledgerExists(kernel: KyselyKernel<unknown>, ledger: Ledger): Promise<boolean> {
  if (ledger.schema === undefined) return tableExists({ kernel, table: ledger.table });
  const [row] = await kernel.query<{ found: string | null }>(sql`SELECT to_regclass(${ledger.schema + "." + ledger.table})::text AS found`);
  return row?.found != null;
}

/** True when `kernel`'s database has the ledger `ledgerTable` (it has been through {@link runMigrations}). */
export async function hasLedger({ kernel, ledgerTable }: { kernel: KyselyKernel<unknown>; ledgerTable: string }, _optional: Record<string, never> = {}): Promise<boolean> {
  return tableExists({ kernel, table: ledgerTable });
}
