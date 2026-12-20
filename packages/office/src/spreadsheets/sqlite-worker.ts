import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import type Database from 'better-sqlite3';
import type { SheetResult, SheetTable, SheetValue } from './ports.js';
import type { WorkbookSqlQuery } from './sql.js';

export type SqliteInput = Omit<WorkbookSqlQuery, 'signal'> & {
  peer: string;
  responseBudget: { bytes: number; embeddedJson?: boolean } | undefined;
};

export type SqliteReply = { ok: true; result: SheetResult } | { ok: false; code: string; message: string };

const storageTypes = { VARCHAR: 'TEXT', DOUBLE: 'REAL', BOOLEAN: 'INTEGER' } as const;
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

function loadSheet(db: Database.Database, { columns, rows }: SheetTable) {
  const fields = columns.map(({ name, type }) => quote(name) + ' ' + storageTypes[type]);
  db.exec('CREATE TABLE sheet (' + fields.join(', ') + ')');
  const insert = db.prepare('INSERT INTO sheet VALUES (' + columns.map(() => '?').join(', ') + ')');
  db.transaction(() => {
    for (const row of rows) {
      insert.run(columns.map((_, index) => {
        const value = row[index] ?? null;
        // SQLite accepts integers for boolean bindings.
        return typeof value === 'boolean' ? Number(value) : value;
      }));
    }
  })();
}

function columnNames(fields: Database.ColumnDefinition[]) {
  const used = new Set<string>();
  return fields.map(({ name }) => {
    let unique = name;
    // SQLite permits repeated aliases. Preserve every projected column in record consumers.
    for (let suffix = 1; used.has(unique.toLowerCase()); suffix++) unique = name + '_' + suffix;
    used.add(unique.toLowerCase());
    return unique;
  });
}

function sheetValue(value: unknown, boolean: boolean): SheetValue {
  if (value === null || typeof value === 'string') return value;
  // A direct projection of a boolean worksheet cell keeps its original result type.
  if (boolean) return value === 1n;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  // Keep integers beyond JSON's safe range exact.
  if (typeof value === 'bigint' && Number.isSafeInteger(Number(value))) return Number(value);
  // Native blobs arrive as bytes; represent them as a JSON-safe hex string.
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
  return String(value);
}

function responseBytes(value: unknown, embeddedJson?: boolean) {
  const json = JSON.stringify(value);
  return Buffer.byteLength(embeddedJson ? JSON.stringify(json) : json);
}

function resultRows(
  statement: Database.Statement<[], unknown[]>,
  input: SqliteInput,
): SheetResult {
  const fields = statement.columns();
  const columns = columnNames(fields);
  const booleanColumns = new Set(input.table.columns.filter(({ type }) => type === 'BOOLEAN').map(({ name }) => name));
  const booleans = fields.map(field => field.table === 'sheet' && booleanColumns.has(field.column ?? ''));
  const rows: SheetValue[][] = [];
  const budget = input.responseBudget;
  let remaining = (budget?.bytes ?? Infinity) - responseBytes(columns, budget?.embeddedJson);
  let skip = input.offset ?? 0;
  for (const cells of statement.raw().safeIntegers().iterate()) {
    // Skip previous pages before converting values or spending response bytes.
    if (skip > 0) {
      skip--;
      continue;
    }
    // Read one extra row to report truncation without scanning a complete result.
    if (rows.length >= input.limit) return { columns, rows, truncated: true };
    const row = cells.map((value, index) => sheetValue(value, booleans[index]!));
    // Only callers carrying an explicit response budget pay for serializing each row.
    if (budget) remaining -= responseBytes(Object.fromEntries(columns.map((name, index) => [name, row[index]])), budget.embeddedJson) + 1;
    if (remaining < 0) return { columns, rows, truncated: true };
    rows.push(row);
  }
  return { columns, rows, truncated: remaining < 0 };
}

function select(db: Database.Database, input: SqliteInput): SqliteReply {
  loadSheet(db, input.table);
  db.pragma('query_only = ON');
  // SQLite marks some connection-level statements read-only, so keep the worksheet SELECT contract.
  if (!/^\s*(?:SELECT|WITH|VALUES)\b/iu.test(input.sql)) return badSql();
  const statement = db.prepare<[], unknown[]>(input.sql);
  if (!statement.reader || !statement.readonly) return badSql();
  return { ok: true, result: resultRows(statement, input) };
}

function badSql(): SqliteReply {
  return { ok: false, code: 'bad_sql', message: 'SQLite could not run the query. Use one read-only statement over sheet and check its syntax and quoted column names.' };
}

function run(input: SqliteInput): SqliteReply {
  let db: Database.Database;
  try {
    const Sqlite = createRequire(input.peer)(input.peer) as typeof Database;
    db = new Sqlite(':memory:');
  } catch {
    return { ok: false, code: 'sqlite-native-unavailable', message: 'SQLite could not load better-sqlite3. Check its installed version and native binary.' };
  }
  try {
    return select(db, input);
  } catch {
    // Native SQL diagnostics can contain worksheet contents and local paths.
    return badSql();
  } finally {
    db.close();
  }
}

parentPort!.postMessage(run(workerData as SqliteInput));
