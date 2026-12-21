import { OfficeError } from '../core/errors.js';
import type { WorkbookSqlEngine } from './sql.js';
import type { SheetCodec, SheetFormat, SheetValue, Worksheet } from './ports.js';
import { sheetTable } from './table.js';

type Source = { format: SheetFormat; bytes: Uint8Array };
type Selection = Source & { sheet?: string | undefined };

function chosenSheet({ sheets, name }: { sheets: Worksheet[]; name?: string | undefined }) {
  const sheet = name === undefined ? sheets[0] : sheets.find((candidate) => candidate.name === name);
  if (!sheet) throw new OfficeError('not-found', 'The requested worksheet is unavailable.');
  return sheet;
}

function sampleRows({ rows }: { rows: SheetValue[][] }) {
  let truncated = false;
  const sample = rows.slice(0, 5).map((row) => row.map((value) => {
    if (typeof value !== 'string' || value.length <= 120) return value;
    truncated = true;
    return `${value.slice(0, 120)}…`;
  }));
  return { sample, sampleCellsTruncated: truncated };
}

function checkCancellation(signal: AbortSignal) {
  if (signal.aborted) throw new OfficeError('cancelled', 'The spreadsheet query was cancelled.', { cause: signal.reason });
}

export function createSheets({ codec, analysis, limits }: {
  codec: SheetCodec;
  analysis: WorkbookSqlEngine;
  limits?: { queryRows?: number; saveRows?: number; sqlChars?: number };
}) {
  const table = async (input: Selection) => {
    const sheets = await codec.open(input);
    const sheet = chosenSheet({ sheets, name: input.sheet });
    return { sheets: sheets.map(({ name }) => name), sheet: sheet.name,
      table: sheetTable({ sheet, csv: input.format === 'csv' }) };
  };
  return {
    open: codec.open,
    save: codec.save,
    inspect: async (input: Selection) => {
      const { table: data, ...source } = await table(input);
      return { ...source, columns: data.columns, rowCount: data.rows.length, ...sampleRows({ rows: data.rows }) };
    },
    query: async (input: Selection & { sql: string; signal: AbortSignal }, { save = false }: { save?: boolean } = {}) => {
      checkCancellation(input.signal);
      // A host can bound SQL before opening and decoding the worksheet.
      if (input.sql.length > (limits?.sqlChars ?? Infinity)) {
        throw new OfficeError('invalid-data', 'The SQL query exceeds the host’s configured length limit.');
      }
      const selected = await table(input);
      checkCancellation(input.signal);
      return analysis.query({ table: selected.table, sql: input.sql, signal: input.signal,
        limit: (save ? limits?.saveRows : limits?.queryRows) ?? Infinity });
    },
    encodeResult: codec.result,
  };
}

export type Sheets = ReturnType<typeof createSheets>;
