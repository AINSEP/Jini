import type { CellValue, Workbook, Worksheet } from 'exceljs';
import { loadEngine } from '../base/optional-engine.js';
import { FileProcessingError, type FileExporter, type FileOperationOptions } from '../base/contracts.js';
import { jsonByteLength } from '../base/content.js';
import { requireWithin, resolveLimits } from '../base/limits.js';
import { checkCellLengths, spreadsheetLimits, type XlsxCell, type XlsxSheet } from '../base/spreadsheet.js';
import { preflightXlsxArchive } from '../read/xlsx-preflight.js';
import { writeBounded, writeBudget } from './limits.js';

export type { SpreadsheetError, SpreadsheetValue, XlsxCell, XlsxSheet } from '../base/spreadsheet.js';

export interface XlsxExportDocument {
  readonly sheets: readonly XlsxSheet[];
  /** A template whose supported worksheet and cell settings are kept when applying the supplied cells. */
  readonly original?: Uint8Array;
}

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
    requireWithin({ count: cell.numberFormat?.length ?? 0, max: 255, message: 'An Excel number format exceeds the length limit.' });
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
  { sheets, budget, originalBytes }: { sheets: readonly XlsxSheet[]; budget: ReturnType<typeof writeBudget>; originalBytes: number },
): void {
  if (sheets.length === 0) throw new FileProcessingError({ code: 'denied', message: 'The Excel workbook must contain a worksheet.' });
  const { maxSheets, maxRows, maxColumns, maxCells } = spreadsheetLimits;
  requireWithin({ count: sheets.length, max: maxSheets, message: 'The Excel workbook contains too many worksheets.' });
  let slots = 0;
  let count = 0;
  let bytes = originalBytes;
  requireWithin({ count: bytes, max: budget.maxInputBytes, message: 'The original Excel workbook exceeds the input byte limit.' });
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

function dateNumberFormat(source: XlsxCell, existing: string | undefined, dateFormat: string | undefined): string | undefined {
  // Excel serial dates need a number format for date types to survive reading and writing.
  if (!(source.value instanceof Date)) return undefined;
  return dateFormat ?? existing ?? 'yyyy-mm-dd hh:mm:ss';
}

function putCell(worksheet: Worksheet, source: XlsxCell, dateFormat?: string): void {
  const cell = worksheet.getCell(source.row + 1, source.column + 1);
  // Assigning to a merged follower would overwrite its master through ExcelJS.
  if (cell.isMerged && cell.master !== cell) {
    throw new FileProcessingError({ code: 'denied', message: 'Edit the top-left cell of an Excel merged range.' });
  }
  cell.value = excelValue(source);
  const numFmt = source.numberFormat ?? dateNumberFormat(source, cell.numFmt, dateFormat);
  // Imported cells can share a style object. Copy it before applying a format to one cell.
  if (numFmt !== undefined) cell.style = { ...structuredClone(cell.style), numFmt };
}

function applySheet(worksheet: Worksheet, sheet: XlsxSheet, { signal, dateFormat }: XlsxWriteOptions): void {
  const positions = new Set(sheet.cells.map(({ row, column }) => `${row}:${column}`));
  worksheet.eachRow((line, row) => line.eachCell((cell, column) => {
    // Omitted cells are removed from the requested snapshot. Never clear a merge through a follower.
    if (cell.master === cell && !positions.has(`${row - 1}:${column - 1}`)) cell.value = null;
  }));
  for (const source of sheet.cells) {
    signal?.throwIfAborted();
    putCell(worksheet, source, dateFormat);
  }
}

async function loadTemplate(original: Uint8Array | undefined, signal?: AbortSignal): Promise<Workbook> {
  const { default: engine } = await loadEngine(() => import('exceljs'), 'exceljs');
  const workbook = new engine.Workbook();
  // Workbooks without a template use the existing blank-workbook path.
  if (original === undefined) return workbook;
  const checked = await preflightXlsxArchive({
    bytes: original, limits: resolveLimits({ maxInputBytes: original.byteLength }), xlsxByteBudget: true, signal, includeColumns: true,
  });
  await workbook.xlsx.load(new Uint8Array(checked).buffer);
  return workbook;
}

async function encodeXlsx({ sheets, original }: XlsxExportDocument, options: XlsxWriteOptions): Promise<Uint8Array> {
  const workbook = await loadTemplate(original, options.signal);
  workbook.calcProperties.fullCalcOnLoad = true;
  const names = new Set(sheets.map(sheet => sheet.name));
  for (const worksheet of workbook.worksheets) {
    // Keep only the sheets supplied by the caller, even if the template has other tabs.
    if (!names.has(worksheet.name)) workbook.removeWorksheet(worksheet.id);
  }
  for (const sheet of sheets) {
    const worksheet = workbook.getWorksheet(sheet.name) ?? workbook.addWorksheet(sheet.name);
    applySheet(worksheet, sheet, options);
  }
  // Stored parts keep highly repetitive legitimate sheets within the Office reader's expansion ratio.
  const zip = options.compression === 'deflate'
    ? { compression: 'DEFLATE' as const, compressionOptions: { level: 3 } }
    : { compression: 'STORE' as const };
  return new Uint8Array(await workbook.xlsx.writeBuffer({ zip }));
}

function asWorkbook(document: readonly XlsxSheet[] | XlsxExportDocument): XlsxExportDocument {
  return 'sheets' in document ? document : { sheets: document };
}

export const xlsxExporter = {
  types: [mime],
  async write({ document, limits }, options: XlsxWriteOptions = {}) {
    options.signal?.throwIfAborted();
    const model = asWorkbook(document);
    const budget = writeBudget({ maxBlocks: spreadsheetLimits.maxCells, maxOutputBytes: spreadsheetLimits.maxOutputBytes, ...limits });
    requireWithin({ count: options.dateFormat?.length ?? 0, max: 255, message: 'The Excel date format is too long.' });
    assertWorkbook({ sheets: model.sheets, budget, originalBytes: model.original?.byteLength ?? 0 });
    return writeBounded({ mime, format: 'Excel workbook', budget, encode: () => encodeXlsx(model, options) }, options);
  },
} satisfies FileExporter<readonly XlsxSheet[] | XlsxExportDocument>;
