import type ExcelJS from 'exceljs';
import type { Cell, CellValue, Row, Worksheet } from 'exceljs';
import { loadEngine } from '../base/optional-engine.js';
import { FileProcessingError, type ExtractedContent, type FileExtractor, type FileOperationOptions, type FileReadLimits } from '../base/contracts.js';
import { nextPage, requireWithin, resolveLimits } from '../base/limits.js';
import { jsonByteLength } from '../base/content.js';
import { checkCellLengths, spreadsheetLimits, type XlsxCell, type XlsxSheet } from '../base/spreadsheet.js';
import { preflightXlsxArchive } from './xlsx-preflight.js';

export type { SpreadsheetError, SpreadsheetValue, XlsxCell, XlsxSheet } from '../base/spreadsheet.js';

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
type Sheet = Extract<ExtractedContent, { kind: 'workbook' }>['sheets'][number];

function readRow({ row, limits }: { row: Row; limits: FileReadLimits }): string[] {
  requireWithin({ count: row.cellCount, max: limits.maxColumns, message: 'An Excel row has too many columns.' });
  // Use cached display values. Never evaluate formulas or follow hyperlinks from a workbook.
  return Array.from({ length: row.cellCount }, (_, index) => {
    const cell = row.getCell(index + 1);
    // The declared result type omits booleans returned by the runtime.
    const result: unknown = cell.master.result;
    // ExcelJS's formula text getter treats these cached results as blank.
    return result === 0 || result === false ? String(result) : cell.text;
  });
}

function readSheet({ worksheet, offset, limits }: { worksheet: Worksheet; offset: number; limits: FileReadLimits }): Sheet {
  const rows: string[][] = [];
  const total = Math.max(0, worksheet.rowCount - 1);
  const stop = Math.min(total, offset + limits.maxRows);
  const header = readRow({ row: worksheet.getRow(1), limits });
  let bytes = Buffer.byteLength(JSON.stringify(header));
  for (let index = offset; index < stop; index++) {
    const row = readRow({ row: worksheet.getRow(index + 2), limits });
    bytes += Buffer.byteLength(JSON.stringify(row));
    requireWithin({ count: bytes, max: limits.maxOutputBytes, message: 'These Excel rows exceed the output byte limit.' });
    rows.push(row);
  }
  return { name: worksheet.name, header, rows, ...nextPage({ offset, returned: rows.length, total }) };
}

async function loadWorkbook(
  { bytes, limits, xlsxByteBudget, includeColumns }: { bytes: Uint8Array; limits: FileReadLimits; xlsxByteBudget?: boolean; includeColumns?: boolean },
  options: FileOperationOptions,
) {
  const { default: engine } = await loadEngine(() => import('exceljs'), 'exceljs');
  const workbook = new engine.Workbook();
  // Validation and column formatting ranges can allocate objects for cells absent from the XML.
  // Neither is needed to read underlying values or formulas.
  const ignoreNodes = ['drawing', 'picture', 'hyperlinks', 'extLst', 'dataValidations', 'conditionalFormatting', 'tableParts'];
  if (!includeColumns) ignoreNodes.push('cols');
  // Workbook loading preserves sparse rows and names even when archive parts are out of order.
  try {
    const checked = await preflightXlsxArchive({ bytes, limits, xlsxByteBudget, includeColumns, signal: options.signal });
    await workbook.xlsx.load(Uint8Array.from(checked).buffer, { ignoreNodes });
  } catch (cause) {
    options.signal?.throwIfAborted();
    if (cause instanceof FileProcessingError) throw cause;
    throw new FileProcessingError({ code: 'denied', message: 'The Excel workbook contains invalid worksheet or formula data.', cause });
  }
  options.signal?.throwIfAborted();
  return { workbook, mergeType: engine.ValueType.Merge };
}

function scalar(value: CellValue): XlsxCell['value'] {
  if (value == null || typeof value !== 'object') return value ?? null;
  if (value instanceof Date || 'error' in value) return value;
  // Text and hyperlinks are exposed as content without an actionable destination.
  if ('richText' in value) return value.richText.map(run => run.text).join('');
  if ('text' in value) return value.text;
  return null;
}

function arrayRange(value: CellValue): string | undefined {
  // ExcelJS exposes array-formula metadata on its model even though the public type omits it.
  if (value == null || typeof value !== 'object') return undefined;
  if ('shareType' in value && value.shareType === 'array' && 'ref' in value) {
    return typeof value.ref === 'string' ? value.ref : undefined;
  }
  return undefined;
}

function typedCell({ cell, row, column }: { cell: Cell; row: number; column: number }): XlsxCell {
  // ExcelJS resolves relative references for shared formulas without evaluating them.
  const expression = cell.formula;
  const formula = expression === undefined ? {} : { formula: `=${expression}` };
  const range = arrayRange(cell.value);
  const value = scalar(expression === undefined ? cell.value : cell.result);
  const result = { row, column, value, ...formula, ...(range === undefined ? {} : { formulaRange: range }) };
  checkCellLengths(result);
  return result;
}

function typedSheets(
  { workbook, mergeType, limits, signal }: { workbook: ExcelJS.Workbook; mergeType: ExcelJS.ValueType; limits: FileReadLimits; signal?: AbortSignal | undefined },
): XlsxSheet[] {
  if (workbook.worksheets.length === 0) {
    throw new FileProcessingError({ code: 'denied', message: 'The Excel file does not contain any worksheets.' });
  }
  requireWithin({ count: workbook.worksheets.length, max: limits.maxSheets, message: 'The Excel workbook contains too many worksheets.' });
  let slots = 0;
  let bytes = 2;
  return workbook.worksheets.map(sheet => {
    const rows = sheet.rowCount;
    requireWithin({ count: rows, max: limits.maxRows, message: 'An Excel worksheet exceeds the row limit.' });
    const columns = sheet.columnCount;
    requireWithin({ count: columns, max: limits.maxColumns, message: 'An Excel worksheet exceeds the column limit.' });
    slots += rows * columns;
    requireWithin({ count: slots, max: spreadsheetLimits.maxCells, message: 'The Excel workbook exceeds the total cell limit.' });
    const result: { name: string; rows: number; columns: number; cells: XlsxCell[] } = { name: sheet.name, rows, columns, cells: [] };
    bytes += jsonByteLength(result) + 1;
    sheet.eachRow((row, rowNumber) => {
      signal?.throwIfAborted();
      row.eachCell((cell, column) => {
        // The typed model needs original cells only. The paged display keeps bounded merged-cell followers.
        if (cell.type === mergeType) return;
        const value = typedCell({ cell, row: rowNumber - 1, column: column - 1 });
        bytes += jsonByteLength(value) + 1;
        requireWithin({ count: bytes, max: limits.maxOutputBytes, message: 'The typed Excel workbook exceeds the output byte limit.' });
        result.cells.push(value);
      });
    });
    requireWithin({ count: bytes, max: limits.maxOutputBytes, message: 'The typed Excel workbook exceeds the output byte limit.' });
    return result;
  });
}

/** Replace the default 500:1 ratio checks with explicit compressed and expanded byte caps.
 * The original budget choice was to replace the default 100:1 ratio checks with explicit compressed and expanded byte caps.
 * The byte caps still apply when the general ratio is 500:1. */
export type XlsxArchiveBudget = Pick<FileReadLimits, 'maxInputBytes' | 'maxExpandedBytes'>;

/** Read every populated cell and cached formula result without evaluating formulas. */
export async function readXlsx(
  { bytes, limits: overrides = {}, archiveBudget, onLayout }: {
    bytes: Uint8Array; limits?: Partial<FileReadLimits>; archiveBudget?: XlsxArchiveBudget;
    /** Inspect the decoded workbook after validation. Treat the workbook as read-only. */
    onLayout?: (workbook: ExcelJS.Workbook) => void;
  },
  options: FileOperationOptions = {},
): Promise<readonly XlsxSheet[]> {
  const { maxColumns, maxRows, maxSheets, maxOutputBytes } = spreadsheetLimits;
  const limits = resolveLimits({ maxInputBytes: maxOutputBytes, maxColumns, maxRows, maxSheets, maxOutputBytes, ...overrides });
  // Require both explicit caps before opting out of the ratio, including for JavaScript callers.
  const archiveLimits = archiveBudget === undefined ? limits : resolveLimits({
    ...limits, maxInputBytes: archiveBudget.maxInputBytes, maxExpandedBytes: archiveBudget.maxExpandedBytes,
  });
  const { workbook, mergeType } = await loadWorkbook({ bytes, limits: archiveLimits, xlsxByteBudget: archiveBudget !== undefined, includeColumns: Boolean(onLayout) }, options);
  try {
    const sheets = typedSheets({ workbook, mergeType, limits, signal: options.signal });
    onLayout?.(workbook);
    return sheets;
  } catch (cause) {
    options.signal?.throwIfAborted();
    if (cause instanceof FileProcessingError) throw cause;
    throw new FileProcessingError({ code: 'denied', message: 'The Excel workbook contains an invalid cell or shared formula.', cause });
  }
}

export const xlsxExtractor: FileExtractor = {
  types: [mime],
  async extract({ bytes, limits }, { cursor = 0, sheet, signal } = {}): Promise<ExtractedContent> {
    const { workbook } = await loadWorkbook({ bytes, limits }, { signal });
    const allSheets = workbook.worksheets;
    const worksheets = sheet === undefined ? allSheets.slice(0, limits.maxSheets) : allSheets.slice(sheet, sheet + 1);
    return { kind: 'workbook', totalSheets: allSheets.length, sheets: worksheets.map(worksheet => readSheet({ worksheet, offset: cursor, limits })) };
  },
};
