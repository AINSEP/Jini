import { OfficeError } from '../core/errors.js';
import { checkCellText, checkLimit, checkWorksheet, sheetLimits as defaults, type SheetLimits } from './limits.js';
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

export function createSheets({ codec, analysis, sheetLimits }: {
  codec: SheetCodec; analysis: WorkbookSqlEngine; sheetLimits?: SheetLimits;
}) {
  const limits = { ...defaults, ...sheetLimits };
  const open: SheetCodec['open'] = async input => {
    const sheets = await codec.open(input);
    for (const sheet of sheets) checkWorksheet(limits, sheet);
    return sheets;
  };
  const save: SheetCodec['save'] = input => {
    checkLimit(limits, 'cells', input.edits.length);
    for (const cell of input.edits) {
      checkLimit(limits, 'rows', cell.row + 1);
      checkLimit(limits, 'columns', cell.column + 1);
      checkCellText(limits, cell);
    }
    return codec.save(input);
  };
  const table = async (input: Selection) => {
    const sheets = await open(input);
    const sheet = chosenSheet({ sheets, name: input.sheet });
    return { sheets: sheets.map(({ name }) => name), sheet: sheet.name,
      table: sheetTable({ sheet, csv: input.format === 'csv' }) };
  };
  const loadWorkbook = codec.importWorkbook;
  const importWorkbook: SheetCodec['importWorkbook'] = loadWorkbook && (async input => {
    const workbook = await loadWorkbook({ ...input, maxGridBytes: input.maxGridBytes ?? limits.gridBytes });
    for (const sheet of workbook.worksheets) checkWorksheet(limits, sheet);
    return workbook;
  });
  return {
    open,
    ...(importWorkbook && { importWorkbook }),
    save,
    inspect: async (input: Selection) => {
      const { table: data, ...source } = await table(input);
      return { ...source, columns: data.columns, rowCount: data.rows.length, ...sampleRows({ rows: data.rows }) };
    },
    query: async (input: Selection & { sql: string; signal: AbortSignal }, { save = false }: { save?: boolean } = {}) => {
      checkCancellation(input.signal);
      // A host can bound SQL before opening and decoding the worksheet.
      checkLimit(limits, 'sqlChars', input.sql.length);
      const key = save ? 'saveRows' : 'queryRows';
      const max = limits[key];
      const selected = await table(input);
      checkCancellation(input.signal);
      // Request one extra row so results at the configured limit still succeed.
      const result = await analysis.query({ table: selected.table, sql: input.sql, signal: input.signal,
        limit: max === undefined ? Number.MAX_SAFE_INTEGER : max + 1 });
      checkLimit(limits, key, result.rows.length);
      return result;
    },
    encodeResult: codec.result,
  };
}

export type Sheets = ReturnType<typeof createSheets>;
