import ExcelJS, { type CellValue, type Worksheet } from 'exceljs';
import { FileProcessingError, type FileExporter, type FileOperationOptions } from '../base/contracts.js';
import { jsonByteLength } from '../base/content.js';
import { requireWithin } from '../base/limits.js';
import { checkCellLengths, spreadsheetLimits, type XlsxCell, type XlsxSheet } from '../base/spreadsheet.js';
import { writeBounded, writeBudget } from './limits.js';

export type { SpreadsheetError, SpreadsheetValue, XlsxCell, XlsxSheet } from '../base/spreadsheet.js';

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function validIndex(index: number, length: number): boolean {
  return Number.isSafeInteger(index) && index >= 0 && index < length;
}

function assertDimension({ size, max, name }: { size: number; max: number; name: string }): void {
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new FileProcessingError({ code: 'denied', message: `An Excel worksheet has an invalid ${name} count.` });
  }
  requireWithin({ count: size, max, message: `An Excel worksheet exceeds the ${name} limit.` });
}

function assertFormula({ formula, formulaRange }: XlsxCell): void {
  if (formula !== undefined && (!formula.startsWith('=') || formula.length === 1)) {
    throw new FileProcessingError({ code: 'denied', message: 'An Excel formula must start with an equals sign and contain an expression.' });
  }
  // Only accept a local cell range. A range without a formula has no XLSX representation.
  if (formulaRange !== undefined && (formula === undefined || !/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/u.test(formulaRange))) {
    throw new FileProcessingError({ code: 'denied', message: 'An Excel array formula must have a local cell range and an expression.' });
  }
}

function assertValue({ value }: XlsxCell): void {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new FileProcessingError({ code: 'denied', message: 'An Excel numeric cell must contain a finite number.' });
  }
  if (value instanceof Date && !Number.isFinite(value.getTime())) {
    throw new FileProcessingError({ code: 'denied', message: 'An Excel date cell must contain a valid date.' });
  }
}

function assertCells({ sheet: { rows, columns, cells }, remainingBytes }: { sheet: XlsxSheet; remainingBytes: number }): number {
  const seen = new Set<number>();
  let bytes = 0;
  for (const cell of cells) {
    const { row, column } = cell;
    if (!validIndex(row, rows) || !validIndex(column, columns)) {
      throw new FileProcessingError({ code: 'denied', message: 'An Excel cell lies outside its worksheet dimensions.' });
    }
    const slot = row * columns + column;
    // Reject ambiguous edits instead of silently letting a later cell overwrite an earlier one.
    if (seen.has(slot)) throw new FileProcessingError({ code: 'denied', message: 'An Excel worksheet contains duplicate cell coordinates.' });
    seen.add(slot);
    checkCellLengths(cell);
    assertFormula(cell);
    assertValue(cell);
    bytes += jsonByteLength(cell);
    requireWithin({ count: bytes, max: remainingBytes, message: 'The Excel source cells exceed the input byte limit.' });
  }
  return bytes;
}

function assertSheetName(name: string, names: Set<string>): void {
  // Excel otherwise truncates long names, which can create a collision on export.
  const key = name.toLowerCase();
  const unsupported = /[\[\]:*?/\\]|^'|'$/u;
  if (!key || key.length > 31 || unsupported.test(key)) {
    throw new FileProcessingError({ code: 'denied', message: 'An Excel worksheet name is empty or contains unsupported characters.' });
  }
  if (names.has(key)) throw new FileProcessingError({ code: 'denied', message: 'The Excel workbook contains duplicate worksheet names.' });
  names.add(key);
}

function assertWorkbook(
  { sheets, budget }: { sheets: readonly XlsxSheet[]; budget: ReturnType<typeof writeBudget> },
): void {
  if (sheets.length === 0) throw new FileProcessingError({ code: 'denied', message: 'The Excel workbook must contain a worksheet.' });
  const { maxSheets, maxRows, maxColumns, maxCells } = spreadsheetLimits;
  requireWithin({ count: sheets.length, max: maxSheets, message: 'The Excel workbook contains too many worksheets.' });
  let slots = 0;
  let count = 0;
  let bytes = 0;
  const names = new Set<string>();
  for (const sheet of sheets) {
    assertDimension({ size: sheet.rows, max: maxRows, name: 'row' });
    assertDimension({ size: sheet.columns, max: maxColumns, name: 'column' });
    slots += sheet.rows * sheet.columns;
    requireWithin({ count: slots, max: maxCells, message: 'The Excel workbook exceeds the total cell limit.' });
    count += sheet.cells.length;
    requireWithin({ count, max: budget.maxBlocks, message: 'The Excel workbook contains too many supplied cells.' });
    assertSheetName(sheet.name, names);
    bytes += Buffer.byteLength(sheet.name);
    requireWithin({ count: bytes, max: budget.maxInputBytes, message: 'The Excel source cells exceed the input byte limit.' });
    bytes += assertCells({ sheet, remainingBytes: budget.maxInputBytes - bytes });
  }
}

function excelValue({ value, formula, formulaRange }: XlsxCell): CellValue {
  if (formula === undefined) return value;
  const result = value === null ? {} : { result: value };
  const range = formulaRange === undefined ? {} : { shareType: 'array', ref: formulaRange };
  return { formula: formula.slice(1), ...result, ...range };
}

export interface XlsxWriteOptions extends FileOperationOptions {
  /** Excel number format for Date values. It changes the display, leaving the serial timestamp intact. */
  dateFormat?: string;
  /** Opt into ZIP deflate for compact output. Highly compressible files may need a byte-budget reader. */
  compression?: 'store' | 'deflate';
}

function putCell(worksheet: Worksheet, source: XlsxCell, dateFormat: string): void {
  const cell = worksheet.getCell(source.row + 1, source.column + 1);
  cell.value = excelValue(source);
  // Excel serial dates need a number format for date types to survive reading and writing.
  if (source.value instanceof Date) cell.numFmt = dateFormat;
}

async function encodeXlsx(sheets: readonly XlsxSheet[], { signal, dateFormat = 'yyyy-mm-dd hh:mm:ss', compression = 'store' }: XlsxWriteOptions): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.calcProperties.fullCalcOnLoad = true;
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name);
    for (const source of sheet.cells) {
      signal?.throwIfAborted();
      putCell(worksheet, source, dateFormat);
    }
  }
  // Stored parts keep highly repetitive legitimate sheets within the Office reader's expansion ratio.
  const zip = compression === 'deflate'
    ? { compression: 'DEFLATE' as const, compressionOptions: { level: 3 } }
    : { compression: 'STORE' as const };
  return new Uint8Array(await workbook.xlsx.writeBuffer({ zip }));
}

export const xlsxExporter = {
  types: [mime],
  async write({ document: sheets, limits }, options: XlsxWriteOptions = {}) {
    options.signal?.throwIfAborted();
    const budget = writeBudget({ maxBlocks: spreadsheetLimits.maxCells, maxOutputBytes: spreadsheetLimits.maxOutputBytes, ...limits });
    // A custom number format contributes styles XML even for a workbook with very few cells.
    requireWithin({ count: options.dateFormat?.length ?? 0, max: 255, message: 'The Excel date format is too long.' });
    assertWorkbook({ sheets, budget });
    return writeBounded({ mime, format: 'Excel workbook', budget, encode: () => encodeXlsx(sheets, options) }, options);
  },
} satisfies FileExporter<readonly XlsxSheet[]>;
