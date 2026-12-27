import type { RecordKind } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceDatabase } from './contract.js';
import { registerTraceTable } from './trace-table-catalog.js';

export const RECORDS = 'trace_extra_records';
export const KINDS = 'trace_record_kinds';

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

async function definition(db: SqliteTraceDatabase, kind: RecordKind): Promise<void> {
  const [row] = await db.query({ sql: `SELECT declaration FROM ${KINDS} WHERE name = ?`, params: [kind.name] });
  // Declarations are add-only. The previous declaration describes every row already in the file.
  if (row) requireAdditions(JSON.parse(String(row.declaration)) as RecordKind, kind);
  await db.run({
    sql: `INSERT INTO ${KINDS} (name, declaration) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET declaration = excluded.declaration`,
    params: [kind.name, JSON.stringify(kind)],
  });
}

function requireAdditions(prior: RecordKind, next: RecordKind): void {
  for (const [name, old] of Object.entries(prior.fields)) {
    const field = Object.hasOwn(next.fields, name) ? next.fields[name] : undefined;
    const label = `Record kind ${prior.name}`;
    // Reinterpreting a stored value would require rewriting history.
    if (!field || field.type !== old.type) throw new TypeError(`${label} changed type or removed field ${name}.`);
    requireFieldMetadata(old, field, label, name);
  }
  if (prior.latestBy !== next.latestBy) throw new TypeError(`Record kind ${prior.name} changed latestBy.`);
}

function requireFieldMetadata(old: RecordKind['fields'][string], field: RecordKind['fields'][string], label: string, name: string) {
  if (old.type === 'number' && field.type === 'number' && old.unit !== field.unit) {
    throw new TypeError(`${label} changed unit of field ${name}.`);
  }
  if (old.type === 'oneOf' && field.type === 'oneOf' && old.values.some(value => !field.values.includes(value))) {
    throw new TypeError(`${label} removed a choice from field ${name}.`);
  }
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

export async function installRecords(db: SqliteTraceDatabase, kinds: readonly RecordKind[], maxBytes: number): Promise<void> {
  if (kinds.length === 0) return;
  await db.transaction({ work: async () => {
    await db.exec({ sql: CREATE_KINDS });
    await db.exec({ sql: CREATE_RECORDS });
    for (const sql of INDEXES) await db.exec({ sql });
    await sizeTriggers(db);
    for (const kind of kinds) await definition(db, kind);
    await registerTraceTable(db, { table: RECORDS, time: 'at', text: { fields: 'json', latest_id: 'text' }, maxBytes: Math.floor(maxBytes * 0.4) });
  } });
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

async function trimKinds(db: SqliteTraceDatabase, limit: number): Promise<boolean> {
  const [above] = await db.query({ sql: `SELECT name, bytes FROM ${KINDS} WHERE bytes > ? ORDER BY name LIMIT 1`, params: [limit] });
  return above !== undefined && await trim(db, Number(above.bytes) - limit, String(above.name)) > 0;
}

export async function trimRecordSlice(db: SqliteTraceDatabase, maxBytes: number): Promise<boolean> {
  // A kind above its own cap frees its own space first, including when the shared cap also binds.
  if (await trimKinds(db, Math.floor(maxBytes * 0.2))) return true;
  const [row] = await db.query({ sql: `SELECT coalesce(sum(bytes), 0) AS bytes FROM ${KINDS}` });
  const excess = Number(row?.bytes) - Math.floor(maxBytes * 0.4);
  return excess > 0 && await trim(db, excess) > 0;
}

export async function applyRecordBudget(db: SqliteTraceDatabase, maxBytes: number, yieldTurn: () => Promise<unknown>): Promise<void> {
  while (await db.transaction({ work: () => trimRecordSlice(db, maxBytes) })) await yieldTurn();
}
