import { OfficeError } from '../core/errors.js';
import ExcelJS from 'exceljs';
import type { CellValue, Worksheet as ExcelSheet } from 'exceljs';
import { fromBufferPromise, type Entry, type ZipFile } from 'yauzl';
import type { NumberFormat } from './workbook.js';
import type { SheetCell, SheetEdit, SheetValue } from './ports.js';

async function validateEntrySize(zip: ZipFile, entry: Entry) {
  const stream = await zip.openReadStreamPromise(entry);
  // yauzl verifies that decompression matches the declared entry size.
  for await (const _chunk of stream) { /* Validate size without retaining the expanded data. */ }
}

async function checkArchive({ bytes }: { bytes: Uint8Array }) {
  const zip = await fromBufferPromise(Buffer.from(bytes), { lazyEntries: true, autoClose: false });
  try {
    const names = new Set<string>();
    for await (const entry of zip.eachEntry()) {
      if (names.has(entry.fileName)) {
        throw new OfficeError('bad-format', 'The workbook archive contains duplicate entries.');
      }
      names.add(entry.fileName);
      if (!entry.fileName.endsWith('/')) await validateEntrySize(zip, entry);
    }
    if (!names.has('xl/workbook.xml')) throw new OfficeError('bad-format', 'Choose an unencrypted XLSX workbook.');
  } finally {
    zip.close();
  }
}

function scalar({ value }: { value: CellValue }): SheetValue {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return value.toJSON();
  if (!value) return null;
  if ('richText' in value) return value.richText.map(({ text }) => text).join('');
  if ('text' in value) return value.text;
  if ('error' in value) return value.error;
  return null;
}

function readSheet({ sheet }: { sheet: ExcelSheet }) {
  const rows = sheet.rowCount;
  const columns = sheet.columnCount;
  const cells: SheetCell[] = [];
  sheet.eachRow((line, rowNum) => line.eachCell((cell, colNum) => {
    if (cell.isMerged && cell.master !== cell) return;
    const expression = cell.formula;
    const value = scalar({ value: expression ? cell.result : cell.value });
    const formula = expression ? `=${expression}` : undefined;
    cells.push({ row: rowNum - 1, column: colNum - 1, value, formula });
  }));
  return { name: sheet.name, rows, columns, cells };
}

async function workbookFrom({ bytes }: { bytes: Uint8Array }) {
  await checkArchive({ bytes });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(bytes).buffer);
  if (!workbook.worksheets.length) {
    throw new OfficeError('bad-format', 'The workbook has no worksheets.');
  }
  return workbook;
}

function readSheets({ workbook }: { workbook: ExcelJS.Workbook }) {
  const sheets = workbook.worksheets.map((sheet) => readSheet({ sheet }));
  return sheets;
}

type ProcessorCell = Omit<SheetCell, 'value'> & { value: SheetValue | Date | { error: string } };

export interface WorkbookFileProcessor {
  readXlsx(input: { bytes: Uint8Array }): Promise<readonly { name: string; rows: number; columns: number; cells: readonly ProcessorCell[] }[]>;
  writeXlsx(input: { document: ReadonlyArray<{ name: string; rows: number; columns: number;
    cells: readonly (Omit<SheetCell, 'formula'> & { formula?: string; numberFormat?: string })[] }>; limits: Record<string, never> }):
    Promise<{ bytes: Uint8Array }>;
  detectCsvDelimiter(text: string): string;
}

export async function readXlsx({ bytes }: { bytes: Uint8Array }, readTypedXlsx: WorkbookFileProcessor['readXlsx']) {
  const sheets = await readTypedXlsx({ bytes });
  return sheets.map((sheet) => ({ ...sheet, cells: sheet.cells.map(({ value, ...cell }) => ({
    ...cell, value: value instanceof Date ? value.toISOString() : typeof value === 'object' && value !== null ? value.error : value,
  })) }));
}

function formulaForCopy({ value, formula }: { value: CellValue; formula: string }) {
  // ExcelJS exposes array metadata at runtime without declaring it on the formula value type.
  if (value && typeof value === 'object' && 'shareType' in value && value.shareType === 'array' && 'ref' in value && typeof value.ref === 'string') {
    return { formula, shareType: 'array' as const, ref: value.ref };
  }
  return { formula };
}

function clearFormulaCaches({ workbook }: { workbook: ExcelJS.Workbook }) {
  for (const sheet of workbook.worksheets) {
    // Resolve shared formulas before an edit can replace their master cell.
    const formulas: Array<{ row: number; col: number; value: ReturnType<typeof formulaForCopy> }> = [];
    sheet.eachRow((line, row) => line.eachCell((cell, col) => {
      if (cell.formula) formulas.push({ row, col, value: formulaForCopy({ value: cell.value, formula: cell.formula }) });
    }));
    for (const { row, col, value } of formulas) sheet.getCell(row, col).value = value;
  }
  workbook.calcProperties.fullCalcOnLoad = true;
}

function applyEdits({ workbook, edits }: { workbook: ExcelJS.Workbook; edits: SheetEdit[] }) {
  for (const { sheet, row, column, value, formula } of edits) {
    const target = workbook.getWorksheet(sheet);
    if (!target) throw new OfficeError('bad-format', 'The edited worksheet no longer exists.');
    const cell = target.getCell(row + 1, column + 1);
    if (cell.isMerged && cell.master !== cell) throw new OfficeError('bad-format', 'Edit the top-left cell of a merged range.');
    cell.value = formula ? { formula: formula.slice(1) } : value;
  }
}

export async function saveXlsx({ bytes, edits }: { bytes: Uint8Array; edits: SheetEdit[] }) {
  const workbook = await workbookFrom({ bytes });
  readSheets({ workbook });
  clearFormulaCaches({ workbook });
  applyEdits({ workbook, edits });
  readSheets({ workbook });
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

export async function exportXlsx(sheets: ReturnType<typeof readSheets>, writeXlsx: WorkbookFileProcessor['writeXlsx'], original?: Uint8Array, formats?: Map<string, NumberFormat[]>) {
  // The shared writer handles new workbooks. The template path retains rich cells and array metadata.
  if (!original) return writeNewWorkbook(sheets, writeXlsx, formats);
  const workbook = await workbookFrom({ bytes: original });
  const names = new Set(sheets.map(({ name }) => name));
  for (const existing of workbook.worksheets) if (!names.has(existing.name)) workbook.removeWorksheet(existing.id);
  for (const sheet of sheets) putWorksheet(workbook, sheet, formats?.get(sheet.name) ?? []);
  workbook.calcProperties.fullCalcOnLoad = true;
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());
  return bytes;
}

async function writeNewWorkbook(sheets: ReturnType<typeof readSheets>, writeXlsx: WorkbookFileProcessor['writeXlsx'], formats?: Map<string, NumberFormat[]>) {
  const document = sheets.map((sheet) => {
    const cells = new Map(sheet.cells.map(({ formula, ...cell }) => [
      cell.row * 16_384 + cell.column, { ...cell, ...(formula ? { formula } : {}), numberFormat: '' },
    ]));
    for (const { row, column, pattern } of formats?.get(sheet.name) ?? []) {
      const key = row * 16_384 + column;
      cells.set(key, { ...(cells.get(key) ?? { row, column, value: null }), numberFormat: pattern });
    }
    const rows = Math.max(sheet.rows, ...Array.from(formats?.get(sheet.name) ?? [], cell => cell.row + 1));
    const columns = Math.max(sheet.columns, ...Array.from(formats?.get(sheet.name) ?? [], cell => cell.column + 1));
    return { ...sheet, rows, columns, cells: [...cells.values()].map(({ numberFormat, ...cell }) =>
      numberFormat ? { ...cell, numberFormat } : cell) };
  });
  return (await writeXlsx({ document, limits: {} })).bytes;
}

function putWorksheet(workbook: ExcelJS.Workbook, sheet: ReturnType<typeof readSheet>, formats: NumberFormat[]) {
  const target = workbook.getWorksheet(sheet.name) ?? workbook.addWorksheet(sheet.name);
  const next = new Map(sheet.cells.map((cell) => [cell.row * 16_384 + cell.column, cell]));
  for (const previous of readSheet({ sheet: target }).cells) {
    if (!next.has(previous.row * 16_384 + previous.column)) target.getCell(previous.row + 1, previous.column + 1).value = null;
  }
  for (const source of sheet.cells) putCell(target, source);
  for (const { row, column, pattern } of formats) target.getCell(row + 1, column + 1).numFmt = pattern;
}

function putCell(target: ExcelSheet, { row, column, value, formula }: SheetCell) {
  const cell = target.getCell(row + 1, column + 1);
  if (cell.isMerged && cell.master !== cell) throw new OfficeError('bad-format', 'Edit the top-left cell of a merged range.');
  if (formula) {
    const result = value === null ? undefined : value;
    cell.value = { ...formulaForCopy({ value: cell.value, formula: formula.slice(1) }), ...(result === undefined ? {} : { result }) };
  } else if (cell.formula || scalar({ value: cell.value }) !== value) cell.value = value;
}
