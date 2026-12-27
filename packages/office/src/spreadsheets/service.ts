import { OfficeError } from '../core/errors.js';
import { checkCellText, checkLimit, checkWorksheets, sheetLimits as defaults, type SheetLimits } from './limits.js';
import type { WorkbookSqlEngine } from './sql.js';
import type { SheetCodec, SheetFormat, SheetValue, Worksheet } from './ports.js';
import { sheetTable } from './table.js';

type Source = { format: SheetFormat; bytes: Uint8Array; limits?: SheetLimits | undefined };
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
    const policy = { ...limits, ...input.limits };
    checkLimit(policy, 'fileBytes', input.bytes.byteLength);
    const sheets = await codec.open({ ...input, limits: policy });
    checkWorksheets(policy, sheets);
    return sheets;
  };
  const save: SheetCodec['save'] = async input => {
    const policy = { ...limits, ...input.limits };
    checkLimit(policy, 'fileBytes', input.bytes.byteLength);
    checkLimit(policy, 'cells', input.edits.length);
    for (const cell of input.edits) {
      checkLimit(policy, 'rows', cell.row + 1);
      checkLimit(policy, 'columns', cell.column + 1);
      checkCellText(policy, cell);
    }
    const bytes = await codec.save({ ...input, limits: policy });
    checkLimit(policy, 'fileBytes', bytes.byteLength);
    return bytes;
  };
  const table = async (input: Selection) => {
    const sheets = await open(input);
    const sheet = chosenSheet({ sheets, name: input.sheet });
    return { sheets: sheets.map(({ name }) => name), sheet: sheet.name,
      table: sheetTable({ sheet, csv: input.format === 'csv' }) };
  };
  const loadWorkbook = codec.importWorkbook;
  const importWorkbook: SheetCodec['importWorkbook'] = loadWorkbook && (async input => {
    const policy = { ...limits, ...input.limits };
    checkLimit(policy, 'fileBytes', input.bytes.byteLength);
    const workbook = await loadWorkbook({ ...input, limits: policy, maxGridBytes: input.maxGridBytes ?? policy.gridBytes });
    checkWorksheets(policy, workbook.worksheets);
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
