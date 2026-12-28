import type { SqliteTraceDatabase, SqliteTraceRow, SqlValue } from './contract.js';
import { tableNames } from './signal-tables.js';

export const TRACE_TABLE_CATALOG = 'trace_table_catalog';

export const CREATE_TRACE_TABLE_CATALOG = `CREATE TABLE IF NOT EXISTS ${TRACE_TABLE_CATALOG} (
  id INTEGER PRIMARY KEY,
  table_name TEXT NOT NULL UNIQUE,
  time_column TEXT NOT NULL,
  text_columns TEXT NOT NULL CHECK (json_valid(text_columns)),
  max_bytes INTEGER NOT NULL CHECK (max_bytes >= 0),
  max_percent INTEGER
) STRICT`;

export interface ExtraTraceTable {
  readonly table: string;
  readonly time: string;
  readonly text: Readonly<Record<string, 'text' | 'json'>>;
  readonly maxBytes: number;
  /** A share of the store's size limit. When set it replaces `maxBytes`, so a changed limit, or the
   * limit an older build runs with, applies to the table without re-registering it. */
  readonly maxPercent?: number;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/u;
const PROTECTED = new Set(['rowid', '_rowid_', 'oid', 'trace_id', 'app', 'scenario', 'commit', 'clear_generation']);

function validColumn(name: string, time: string): boolean {
  return IDENTIFIER.test(name) && !PROTECTED.has(name) && name !== time;
}

function catalogEntry(row: SqliteTraceRow): ExtraTraceTable {
  const table = String(row.table_name);
  const time = String(row.time_column);
  const maxBytes = Number(row.max_bytes);
  // Only the provider's extra tables are eligible for catalog-driven SQL. A malformed file fails closed.
  if (!table.startsWith('trace_extra_') || !IDENTIFIER.test(table) || !validColumn(time, '')) {
    throw new TypeError('Invalid SQLite trace table catalog identifier.');
  }
  return { table, time, text: textColumns(row.text_columns, time), maxBytes,
    ...(row.max_percent == null ? {} : { maxPercent: Number(row.max_percent) }) };
}

function textColumns(encoded: unknown, time: string): ExtraTraceTable['text'] {
  const text: unknown = JSON.parse(String(encoded));
  if (text === null || typeof text !== 'object' || Array.isArray(text)) {
    throw new TypeError('Invalid SQLite trace table catalog text columns.');
  }
  for (const [column, format] of Object.entries(text)) {
    // Masking may rewrite evidence, but it must leave row identity and retention order intact.
    if (!validColumn(column, time) || (format !== 'text' && format !== 'json')) {
      throw new TypeError('Invalid SQLite trace table catalog text column.');
    }
  }
  return text as ExtraTraceTable['text'];
}

/** Entries remain in registration order so an in-progress evidence sweep can resume after upgrade.
 * Each table has a rowid, the standard app/scenario/commit/trace_id keys, and a time index. */
export async function extraTraceTables(db: SqliteTraceDatabase, present?: ReadonlySet<string>): Promise<ExtraTraceTable[]> {
  const tables = present ?? await tableNames(db);
  if (!tables.has(TRACE_TABLE_CATALOG)) return [];
  const rows = await db.query({ sql: `SELECT * FROM ${TRACE_TABLE_CATALOG}` });
  // The catalog is small. Preserve registration order without adding a maintenance candidate sort.
  return rows.toSorted((left, right) => Number(left.id) - Number(right.id)).map(catalogEntry);
}

export async function registerTraceTable(db: SqliteTraceDatabase, entry: ExtraTraceTable): Promise<void> {
  const { table, time, text, maxBytes, maxPercent = null } = entry;
  const textColumns = JSON.stringify(text);
  catalogEntry({ table_name: table, time_column: time, text_columns: textColumns, max_bytes: maxBytes });
  await db.run({ sql: `INSERT INTO ${TRACE_TABLE_CATALOG} (table_name, time_column, text_columns, max_bytes, max_percent)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT (table_name)
    DO UPDATE SET max_bytes = excluded.max_bytes, max_percent = excluded.max_percent`,
  params: [table, time, textColumns, maxBytes, maxPercent] });
}

const LIMIT = 100;

async function tableBytes(db: SqliteTraceDatabase, table: string): Promise<number> {
  const [row] = await db.query({
    sql: `SELECT sum(pgsize - unused) AS bytes FROM dbstat
      WHERE name = ? OR name IN (SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = ?)`,
    params: [table, table],
  });
  return Number(row?.bytes ?? 0);
}

/** First let a table that exceeds its own budget make room from its own rows. The caller repeats
 * bounded passes before charging that excess to built-in telemetry. Empty table overhead is fixed. */
export async function trimExtraTable(db: SqliteTraceDatabase, entry: ExtraTraceTable, storeMaxBytes: number): Promise<number> {
  const { table, time, maxBytes, maxPercent } = entry;
  const cap = maxPercent === undefined ? maxBytes : Math.floor(storeMaxBytes * maxPercent / 100);
  if ((await db.query({ sql: `SELECT 1 FROM ${table} LIMIT 1` })).length === 0) return 0;
  if (await tableBytes(db, table) <= cap) return 0;
  return db.transaction({ work: async () => {
    const rows = await db.query({ sql: `SELECT rowid AS rowid FROM ${table} ORDER BY "${time}", rowid LIMIT ?`, params: [LIMIT] });
    // Read and delete the same rows under one lock so a concurrent clear cannot reuse a chosen rowid.
    if (rows.length === 0) return 0;
    return db.run({
      sql: `DELETE FROM ${table} WHERE rowid IN (${rows.map(() => '?').join(',')})`,
      params: rows.map(row => row.rowid as SqlValue),
    });
  } });
}
