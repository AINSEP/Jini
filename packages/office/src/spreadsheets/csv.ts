import { detectUnicodeEncoding } from '@jini-ai/core/text';
import { OfficeError } from '../core/errors.js';
import { parse } from 'csv-parse/sync';
import { csvBytes } from './csv-bytes.js';
import { checkSheetSize, checkWorksheets, type SheetLimits } from './limits.js';
import type { SheetCell, SheetEdit, SheetResult, SheetValue } from './ports.js';

/** A number only when writing it back gives the same text, so a saved copy keeps every original value.
 * Integers past the safe range and more than 15 significant digits stay text, because a grid cannot hold them. */
function csvValue(text: string): string | number {
  const value = Number(text);
  if (!Number.isFinite(value) || String(value) !== text) return text;
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) return text;
  const [significand = ''] = text.split('e', 1);
  const digits = significand.replace(/\D/gu, '').replace(/^0+/u, '');
  return digits.length > 15 ? text : value;
}

export function readCsv({ bytes }: { bytes: Uint8Array }, detectCsvDelimiter: (text: string) => string) {
  const text = new TextDecoder(detectUnicodeEncoding({ bytes }), { fatal: true }).decode(bytes);
  const records: string[][] = parse(text, {
    bom: true, relax_column_count: true, delimiter: detectCsvDelimiter(text),
  });
  let columns = 0;
  const cells: SheetCell[] = [];
  for (const [row, record] of records.entries()) {
    columns = Math.max(columns, record.length);
    checkSheetSize({ rows: records.length, columns });
    for (const [column, value] of record.entries()) {
      if (value !== '') cells.push({ row, column, value: csvValue(value) });
    }
  }
  return { name: 'Sheet1', rows: records.length, columns, cells };
}

export function saveCsv({ bytes, edits, limits = {} }: { bytes: Uint8Array; edits: SheetEdit[]; limits?: SheetLimits | undefined }, detectCsvDelimiter: (text: string) => string) {
  if (edits.some(({ sheet, formula }) => sheet !== 'Sheet1' || formula !== undefined)) {
    throw new OfficeError('bad-format', 'CSV copies support values in a single worksheet.');
  }
  const sheet = readCsv({ bytes }, detectCsvDelimiter);
  const height = edits.reduce((rows, edit) => Math.max(rows, edit.row + 1), sheet.rows);
  const width = edits.reduce((columns, edit) => Math.max(columns, edit.column + 1), sheet.columns);
  checkSheetSize({ rows: height, columns: width });
  const cells = new Map([...sheet.cells, ...edits].map(cell => [cell.row * 16_384 + cell.column, cell]));
  // An empty cell is not one when the copy is read back. Check before laying out every row and column.
  checkWorksheets(limits, [{ name: sheet.name, rows: height, columns: width,
    cells: [...cells.values()].filter(({ value }) => value !== null && value !== '') }]);
  const rows = Array.from({ length: height }, () => Array<SheetValue>(width).fill(null));
  for (const { row, column, value } of cells.values()) rows[row]![column] = value;
  return csvBytes({ rows, escape: false });
}

export function encodeResult({ result }: { result: SheetResult }) {
  if (result.truncated) throw new OfficeError('bad-format', 'Add a SQL LIMIT or narrow the columns before saving this result.');
  return csvBytes({ rows: [result.columns, ...result.rows], escape: true });
}

export function exportCsv(sheet: ReturnType<typeof readCsv>) {
  const rows = Array.from({ length: sheet.rows }, () => Array<SheetValue>(sheet.columns).fill(null));
  for (const { row, column, value } of sheet.cells) rows[row]![column] = value;
  return csvBytes({ rows, escape: true });
}
