import type { DuckDBConnection, DuckDBResult, DuckDBValueConverter } from '@duckdb/node-api';
import type { SheetResult, SheetTable, SheetValue } from './ports.js';
import { defaultLimits, fail, type Result } from './types.js';

export interface DuckDbInput {
  table: SheetTable;
  query: string;
  limit: number;
  offset: number;
}

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

async function loadSheet(connection: DuckDBConnection, table: SheetTable) {
  const fields = table.columns.map(({ name, type }) => quote(name) + (type === 'number' ? ' DOUBLE' : ' VARCHAR'));
  await connection.run('CREATE TABLE sheet (' + fields.join(', ') + ')');
  const appender = await connection.createAppender('sheet');
  try {
    for (let row = 0; row < table.rowCount; row++) {
      for (const { id } of table.columns) appender.appendValue(table.data[id]![row] ?? null);
      appender.endRow();
    }
  } finally {
    appender.closeSync();
  }
}

function sheetValue(value: unknown): SheetValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint' && Number.isSafeInteger(Number(value))) return Number(value);
  // Preserve large native numeric and temporal values as text at the JSON boundary.
  return String(value);
}

function rowBytes(value: unknown, preview: boolean) {
  const json = JSON.stringify(value);
  return Buffer.byteLength(preview ? JSON.stringify(json) : json);
}

async function page(
  result: DuckDBResult,
  { limit, offset }: DuckDbInput,
  convert: DuckDBValueConverter<unknown>,
): Promise<Result<SheetResult>> {
  const columns = result.deduplicatedColumnNames();
  const rows: SheetResult['rows'] = [];
  const preview = limit <= 100;
  let remaining = (preview ? 48 * 1024 : defaultLimits.maxBytes) - rowBytes(columns, preview);
  // A wide schema can exceed the preview budget even when the page has no rows.
  if (remaining < 0) return fail({ code: 'output_too_large', message: 'The SQL result columns exceed the response limit.' });
  let skip = offset;
  for await (const chunk of result) {
    // Skip whole native chunks before converting their cells to JavaScript.
    const start = Math.min(skip, chunk.rowCount);
    skip -= start;
    for (let index = start; index < chunk.rowCount; index++) {
      const cells = chunk.convertRowValues(index, convert);
      const row = Object.fromEntries(columns.map((name, index) => [name, sheetValue(cells[index])]));
      remaining -= rowBytes(row, preview) + 1;
      // Read one extra row to decide whether a continuation is needed.
      if (rows.length === limit || remaining < 0) return truncatedPage({ columns, rows, offset });
      rows.push(row);
    }
  }
  return { ok: true, value: { columns, rows, truncated: false } };
}

function truncatedPage({ columns, rows, offset }: Pick<SheetResult, 'columns' | 'rows'> & { offset: number }): Result<SheetResult> {
  // A page with no rows would return the same continuation forever.
  if (!rows.length) return fail({ code: 'output_too_large', message: 'A SQL result row exceeds the response limit.' });
  return { ok: true, value: { columns, rows, truncated: true, nextOffset: offset + rows.length } };
}

async function run(input: DuckDbInput): Promise<Result<SheetResult>> {
  const api = await import('@duckdb/node-api').catch(() => undefined);
  // The peer is loaded only in the opt-in subprocess.
  if (!api) return fail({ code: 'duckdb_unavailable', message: 'Install the optional DuckDB native dependency to enable this engine.' });
  const instance = await api.DuckDBInstance.create(':memory:', {
    enable_external_access: 'false', allow_unsigned_extensions: 'false',
    autoload_known_extensions: 'false', autoinstall_known_extensions: 'false',
    lock_configuration: 'true', memory_limit: '128MB', max_temp_directory_size: '0B', threads: '1',
  });
  try {
    const connection = await instance.connect();
    try {
      return await querySheet(connection, input, api);
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

async function querySheet(connection: DuckDBConnection, input: DuckDbInput, api: typeof import('@duckdb/node-api')) {
  await loadSheet(connection, input.table);
  const statements = await connection.extractStatements(input.query);
  // Inspect the parsed statement instead of trusting a leading keyword.
  if (statements.count !== 1) throw new Error('Expected one statement');
  const statement = await statements.prepare(0);
  // A valid parsed statement may still modify database state.
  if (statement.statementType !== api.StatementType.SELECT) throw new Error('Expected a select statement');
  return page(await statement.stream(), input, api.JSDuckDBValueConverter);
}

process.once('message', (message: DuckDbInput) => {
  void run(message)
    // Native errors can include SQL, cell contents, and host paths.
    .catch(() => fail({ code: 'bad_sql', message: 'DuckDB could not run the query. Use one read-only statement over sheet.' }))
    .then(result => process.send!(result, () => process.disconnect!()));
});
