import { statSync } from 'node:fs';
import { serializeTraceAccess, type SqliteTraceDatabase, type SqlValue } from './contract.js';
import { CREATE_CRASHES } from './crash-import.js';
import { installLaunchSchema, LAUNCH_TABLES } from './launch.js';
import { createSignalTable, SIGNAL_TIMES, type SignalTableName } from './signal-tables.js';
import { withTraceFile, type TraceTimingSource, type Query } from './timings.js';

interface ImportSource extends TraceTimingSource {
  destination: string;
  use<T>(work: (db: SqliteTraceDatabase) => Promise<T>): Promise<T>;
}

function distinctFiles(path: string, destination: string) {
  const target = statSync(destination, { throwIfNoEntry: false });
  if (!target) return;
  const source = statSync(path);
  if (source.dev === target.dev && source.ino === target.ino) throw new Error('Choose another trace file.');
}

export async function importTraceFile(source: ImportSource) {
  distinctFiles(source.path, source.destination);
  return withTraceFile(source, query => source.use(db => mergeInTransaction(db, query)));
}

function mergeInTransaction(db: SqliteTraceDatabase, query: Query) {
  return serializeTraceAccess(db, () => db.transaction({ work: () => merge(db, query) }));
}

async function merge(db: SqliteTraceDatabase, query: Query) {
  const present = new Set(query("SELECT name FROM sqlite_schema WHERE type = 'table'").map(row => row.name));
  if (present.has('launches')) await installLaunchSchema(db);
  if (present.has('crashes')) await db.exec({ sql: CREATE_CRASHES });
  const signals = Object.keys(SIGNAL_TIMES) as SignalTableName[];
  for (const name of signals.filter(name => present.has(name))) {
    for (const statement of createSignalTable(name)) await db.exec(statement);
  }
  let inserted = 0;
  for (const table of ['launches', ...LAUNCH_TABLES, 'crashes', ...signals]) {
    if (present.has(table)) inserted += await copyRows(db, query, table);
  }
  return { inserted };
}

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

// Some signals have no event ID. Compare the entire stored event, including nulls.
function insertSql(table: string, columns: string[], keyed: boolean) {
  const fields = columns.map(quote);
  const values = fields.map(() => '?').join(',');
  const insert = `INSERT INTO ${table} (${fields.join(',')})`;
  if (keyed) return `${insert} VALUES (${values}) ON CONFLICT DO NOTHING`;
  const same = fields.map(field => `present.${field} IS incoming.${field}`).join(' AND ');
  return `WITH incoming (${fields.join(',')}) AS (VALUES (${values})) ${insert}
    SELECT * FROM incoming WHERE NOT EXISTS (SELECT 1 FROM ${table} present WHERE ${same})`;
}

async function copyRows(db: SqliteTraceDatabase, query: Query, table: string) {
  const info = `PRAGMA table_info(${table})`;
  const source = new Set(query(info).map(row => row.name));
  const fields = await db.query({ sql: info });
  const columns = fields.map(row => String(row.name)).filter(name => source.has(name));
  const keyed = fields.some(row => Number(row.pk) > 0) || table === 'resource_samples';
  const sql = insertSql(table, columns, keyed);
  let inserted = 0;
  let cursor: SqlValue = null;
  for (;;) {
    const rows = query(`SELECT rowid AS position, ${columns.map(quote).join(',')} FROM ${table}
      ${cursor === null ? '' : 'WHERE rowid > ?'} ORDER BY rowid LIMIT 128`, cursor === null ? [] : [cursor]);
    if (!rows.length) return inserted;
    for (const row of rows) {
      inserted += await db.run({ sql, params: columns.map(name => row[name] as SqlValue) });
      cursor = row.position as number;
    }
  }
}
