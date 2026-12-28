import type { RecordField, RecordKind } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceDatabase } from './contract.js';
import { registerTraceTable } from './trace-table-catalog.js';

export const RECORDS = 'trace_extra_records';
export const KINDS = 'trace_record_kinds';

/** Shares of the store's size limit: one kind, and all declared records together. */
const KIND_PERCENT = 20;
const SHARED_PERCENT = 40;

const CREATE_RECORDS = `CREATE TABLE IF NOT EXISTS ${RECORDS} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL, at INTEGER NOT NULL, app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  version TEXT, launch_id TEXT, trace_id TEXT, run_id TEXT, test_run_id TEXT, outcome TEXT, duration_ms REAL,
  fields TEXT NOT NULL CHECK (json_valid(fields)), latest_id TEXT, failed INTEGER NOT NULL, bytes INTEGER NOT NULL
) STRICT`;

const CREATE_KINDS = `CREATE TABLE IF NOT EXISTS ${KINDS} (
  name TEXT PRIMARY KEY, declaration TEXT NOT NULL CHECK (json_valid(declaration)), bytes INTEGER NOT NULL DEFAULT 0
) STRICT`;

const INDEXES = [
  `CREATE INDEX IF NOT EXISTS records_time ON ${RECORDS} (at)`,
  `CREATE INDEX IF NOT EXISTS records_kind_time ON ${RECORDS} (kind, at)`,
  `CREATE INDEX IF NOT EXISTS records_latest ON ${RECORDS} (kind, latest_id, at, id)`,
  `CREATE INDEX IF NOT EXISTS records_trace ON ${RECORDS} (app, scenario, "commit", trace_id)`,
  `CREATE INDEX IF NOT EXISTS records_test ON ${RECORDS} (test_run_id, at)`,
];

/** What would make a value already in the file mean something else under `next`, if anything does. */
function changedMeaning(prior: RecordKind, next: RecordKind): string | undefined {
  if (prior.latestBy !== next.latestBy) return 'latestBy';
  for (const [name, old] of Object.entries(prior.fields)) {
    const field = Object.hasOwn(next.fields, name) ? next.fields[name]! : old;
    // Reinterpreting a stored value would require rewriting history.
    if (field.type !== old.type) return `the type of field ${name}`;
    if (old.type === 'number' && field.type === 'number' && old.unit !== field.unit) return `the unit of field ${name}`;
  }
  return undefined;
}

/**
 * A build that declares fewer fields or choices than the file holds is usually one an app was rolled
 * back to, so the file keeps what either side declares and still describes every row in it.
 */
function withPriorDeclaration(prior: RecordKind, next: RecordKind): RecordKind {
  const fields: Record<string, RecordField> = { ...next.fields };
  for (const [name, old] of Object.entries(prior.fields)) {
    const field = Object.hasOwn(fields, name) ? fields[name]! : old;
    fields[name] = old.type === 'oneOf' && field.type === 'oneOf'
      ? { ...field, values: [...new Set([...field.values, ...old.values])] } : field;
  }
  return { ...next, fields };
}

/** Saves what the file now declares for one kind, or says why this build cannot write that kind. */
async function definition(db: SqliteTraceDatabase, kind: RecordKind): Promise<TypeError | undefined> {
  const [row] = await db.query({ sql: `SELECT declaration FROM ${KINDS} WHERE name = ?`, params: [kind.name] });
  const prior = row ? JSON.parse(String(row.declaration)) as RecordKind : undefined;
  const changed = prior && changedMeaning(prior, kind);
  // The stored declaration stays as it is, so the rows already written keep their meaning.
  if (changed) return new TypeError(`Record kind ${kind.name} changed ${changed}. Its records are not saved.`);
  await db.run({
    sql: `INSERT INTO ${KINDS} (name, declaration) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET declaration = excluded.declaration`,
    params: [kind.name, JSON.stringify(prior ? withPriorDeclaration(prior, kind) : kind)],
  });
  return undefined;
}

async function sizeTriggers(db: SqliteTraceDatabase): Promise<void> {
  for (const trigger of [
    { event: 'INSERT', delta: 'new.bytes', row: 'new' },
    { event: 'DELETE', delta: '-old.bytes', row: 'old' },
  ]) {
    // Catalog-driven Clear and retention can delete rows even on a build that has no record API.
    await db.exec({ sql: `CREATE TRIGGER IF NOT EXISTS records_size_${trigger.event} AFTER ${trigger.event} ON ${RECORDS}
      BEGIN UPDATE ${KINDS} SET bytes = bytes + ${trigger.delta} WHERE name = ${trigger.row}.kind; END` });
  }
}

/** Returns the kinds this build cannot write to this file. Every other kind is ready. */
export async function installRecords(
  db: SqliteTraceDatabase, kinds: readonly RecordKind[], maxBytes: number,
): Promise<ReadonlyMap<string, TypeError>> {
  const refused = new Map<string, TypeError>();
  if (kinds.length === 0) return refused;
  await db.transaction({ work: async () => {
    await db.exec({ sql: CREATE_KINDS });
    await db.exec({ sql: CREATE_RECORDS });
    for (const sql of INDEXES) await db.exec({ sql });
    await sizeTriggers(db);
    for (const kind of kinds) {
      const conflict = await definition(db, kind);
      if (conflict) refused.set(kind.name, conflict);
    }
    await registerTraceTable(db, { table: RECORDS, time: 'at', text: { fields: 'json', latest_id: 'text' },
      maxBytes: recordLimits(maxBytes).shared, maxPercent: SHARED_PERCENT });
  } });
  return refused;
}

const SLICE = 100;

async function trim(db: SqliteTraceDatabase, excess: number, kind?: string): Promise<number> {
  const where = kind === undefined ? '' : 'WHERE kind = ?';
  // A bounded prefix finds just enough old rows to make room, even for many small rows.
  return db.run({
    sql: `WITH oldest AS (SELECT id, at, bytes FROM ${RECORDS} ${where} ORDER BY at, id LIMIT ?),
      prefix AS (SELECT id, sum(bytes) OVER (ORDER BY at, id) - bytes AS preceding FROM oldest)
      DELETE FROM ${RECORDS} WHERE id IN (SELECT id FROM prefix WHERE preceding < ?)`,
    params: kind === undefined ? [SLICE, excess] : [kind, SLICE, excess],
  });
}

export interface RecordLimits {
  readonly kind: number;
  readonly shared: number;
  /** Trims only this kind's own cap. Absent trims any kind above the cap. */
  readonly name?: string;
}

export function recordLimits(maxBytes: number): RecordLimits {
  return { kind: Math.floor(maxBytes * KIND_PERCENT / 100), shared: Math.floor(maxBytes * SHARED_PERCENT / 100) };
}

/**
 * What one write may leave behind, read before its insert: the caps, or the usage it found while a
 * lowered size limit is still being applied. So a write makes room for itself only, and no single
 * transaction carries the whole excess; maintenance removes the rest in slices.
 */
export async function writeLimits(db: SqliteTraceDatabase, maxBytes: number, name: string): Promise<RecordLimits> {
  const caps = recordLimits(maxBytes);
  const [row] = await db.query({ sql: `SELECT coalesce(sum(bytes), 0) AS total,
    coalesce(sum(CASE WHEN name = ? THEN bytes END), 0) AS own FROM ${KINDS}`, params: [name] });
  return { name, kind: Math.max(caps.kind, Number(row?.own)), shared: Math.max(caps.shared, Number(row?.total)) };
}

async function trimKinds(db: SqliteTraceDatabase, { kind: limit, name }: RecordLimits): Promise<boolean> {
  const [above] = await db.query({
    sql: `SELECT name, bytes FROM ${KINDS} WHERE bytes > ? ${name === undefined ? '' : 'AND name = ?'} ORDER BY name LIMIT 1`,
    params: name === undefined ? [limit] : [limit, name],
  });
  return above !== undefined && await trim(db, Number(above.bytes) - limit, String(above.name)) > 0;
}

export async function trimRecordSlice(db: SqliteTraceDatabase, limits: RecordLimits): Promise<boolean> {
  // A kind above its own cap frees its own space first, including when the shared cap also binds.
  if (await trimKinds(db, limits)) return true;
  const [row] = await db.query({ sql: `SELECT coalesce(sum(bytes), 0) AS bytes FROM ${KINDS}` });
  const excess = Number(row?.bytes) - limits.shared;
  return excess > 0 && await trim(db, excess) > 0;
}

/** Applies the caps in short transactions, yielding between them. Returns how many removed rows.
 * With `keepGoing`, it stops when the caller's time is up and leaves the rest for a later call. */
export async function applyRecordBudget(db: SqliteTraceDatabase, maxBytes: number, yieldTurn: () => Promise<unknown>,
  keepGoing: () => boolean = () => true): Promise<number> {
  const limits = recordLimits(maxBytes);
  let slices = 0;
  while (await db.transaction({ work: () => trimRecordSlice(db, limits) })) {
    slices += 1;
    if (!keepGoing()) break;
    await yieldTurn();
  }
  return slices;
}
