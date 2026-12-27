import { OfficeError } from '../core/errors.js';
import { namedRangeDeletions } from './delete-span.js';
import ExcelJS from 'exceljs';
import type { CellValue, Worksheet as ExcelSheet } from 'exceljs';
import { fromBufferPromise, type Entry, type ZipFile } from 'yauzl';
import type { IWorkbookData } from '@univerjs/core';
import { fitTabName, idFor, initialWorkbook, type NumberFormat } from './workbook.js';
import { checkLimit, checkWorksheets, sheetLimits, type SheetLimits } from './limits.js';
import { checkXlsxBudget } from './xlsx-budget.js';
import { applySheetFeatures, importFeatures } from './xlsx-features.js';
import { parsePoint } from './references.js';
import { applyNamedRangeDeletions } from './xlsx-names.js';
import { importSizes, importStyles, prepareLayout } from './xlsx-layout.js';
import type { SheetCell, SheetDocument, SheetEdit, SheetValue } from './ports.js';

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
  readXlsx(input: { bytes: Uint8Array; onLayout?: (workbook: ExcelJS.Workbook) => void }): Promise<readonly { name: string; rows: number; columns: number; cells: readonly ProcessorCell[] }[]>;
  writeXlsx(input: { document: ReadonlyArray<{ name: string; rows: number; columns: number;
    cells: readonly (Omit<SheetCell, 'formula'> & { formula?: string; numberFormat?: string })[] }>; limits: Record<string, never> }):
    Promise<{ bytes: Uint8Array }>;
  detectCsvDelimiter(text: string): string;
}

type XlsxOpen = Parameters<WorkbookFileProcessor['readXlsx']>[0] & { limits?: SheetLimits | undefined };

export async function readXlsx({ limits = {}, ...input }: XlsxOpen, readTypedXlsx: WorkbookFileProcessor['readXlsx']) {
  await checkXlsxBudget(input.bytes, limits);
  const sheets = await readTypedXlsx(input);
  const worksheets = sheets.map((sheet) => ({ ...sheet, cells: sheet.cells.map(({ value, ...cell }) => ({
    ...cell, value: value instanceof Date ? value.toISOString() : typeof value === 'object' && value !== null ? value.error : value,
  })) }));
  checkWorksheets(limits, worksheets);
  return worksheets;
}

/** ExcelJS builds one object per cell a validation rule covers, so a rule over whole columns is not expanded. */
const validationCellLimit = 100_000;

function rangeCellCount(range: string) {
  const [first = '', last = first] = range.split(':');
  const start = parsePoint(first);
  const end = parsePoint(last);
  return (Math.abs((end.row ?? 1_048_575) - (start.row ?? 0)) + 1) * (Math.abs((end.column ?? 16_383) - (start.column ?? 0)) + 1);
}

/** The cells covered by every validation rule in one worksheet's XML. */
function listedCells(xml: string) {
  let total = 0;
  for (const [, list] of xml.matchAll(/<(?:\w+:)?dataValidation\b[^>]*?\bsqref="([^"]*)"/gu)) {
    for (const range of list!.split(/\s+/u)) total += rangeCellCount(range);
  }
  return total;
}

async function validationCells({ bytes }: { bytes: Uint8Array }) {
  const zip = await fromBufferPromise(Buffer.from(bytes), { lazyEntries: true, autoClose: false });
  let total = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      if (!/^xl\/worksheets\/[^/]+\.xml$/u.test(entry.fileName)) continue;
      const chunks: Buffer[] = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk as Buffer);
      total += listedCells(Buffer.concat(chunks).toString('utf8'));
    }
  } finally {
    zip.close();
  }
  return total;
}

/** The typed reader skips links, rules, tables and pictures, so they are read in a second pass over the checked file. */
async function featureWorkbook({ bytes }: { bytes: Uint8Array }) {
  const skipValidation = await validationCells({ bytes }) > validationCellLimit;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(bytes).buffer, { ignoreNodes: ['extLst', ...(skipValidation ? ['dataValidations'] : [])] });
  return { workbook, skipValidation };
}

export async function importXlsx(
  { bytes, name, limits, maxGridBytes = limits?.gridBytes ?? sheetLimits.gridBytes }:
    { bytes: Uint8Array; name: string; maxGridBytes?: number; limits?: SheetLimits | undefined },
  readTypedXlsx: WorkbookFileProcessor['readXlsx'],
): Promise<SheetDocument> {
  let source: ExcelJS.Workbook | undefined;
  const worksheets = await readXlsx({ bytes, limits, onLayout: workbook => { source = workbook; } }, readTypedXlsx);
  const document = { format: 'xlsx' as const, worksheets };
  if (!source) return document;
  const basic = initialWorkbook({ name, worksheets });
  importSizes(basic, source);
  // The values remain usable even when the template's basic layout is too large for the editor.
  if (Buffer.byteLength(gridWithoutStyles(basic)) > maxGridBytes) {
    return { ...document, xlsxStylesOmitted: true };
  }
  const grid = await gridWithOptionalFeatures(basic, bytes, maxGridBytes);
  // The same grid without cell styles, flagged so that the editor can say they were left out.
  const minimal = gridWithoutStyles(grid);
  const remaining = maxGridBytes - Buffer.byteLength(minimal);
  // The explicit empty resource list can use the last few bytes of the basic layout budget.
  if (remaining < 0) return { ...document, xlsxStylesOmitted: true };
  if (importStyles(grid, source, remaining)) {
    const styled = JSON.stringify(grid);
    if (Buffer.byteLength(styled) <= maxGridBytes) return { ...document, grid: styled };
  }
  // Without the layout ownership flag, export keeps the template's original layout.
  return { ...document, grid: minimal };
}

async function gridWithOptionalFeatures(basic: Partial<IWorkbookData>, bytes: Uint8Array, maxGridBytes: number) {
  const grid = structuredClone(basic);
  const features = await featureWorkbook({ bytes });
  importFeatures(grid, features.workbook, features.skipValidation ? ['validation'] : []);
  // Add-on data that does not fit, such as large pictures, stays in the original file only.
  if (Buffer.byteLength(gridWithoutStyles(grid)) <= maxGridBytes) return grid;
  // Without the marker, export leaves the original file's add-ons alone instead of replacing them with nothing.
  return { ...basic, resources: [] };
}

function gridWithoutStyles(grid: Partial<IWorkbookData>) {
  return JSON.stringify({ ...grid, custom: { ...grid.custom, xlsxStylesOmitted: true } });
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

export async function saveXlsx({ bytes, edits, limits = {} }: {
  bytes: Uint8Array; edits: SheetEdit[]; limits?: SheetLimits | undefined;
}) {
  await checkXlsxBudget(bytes, limits);
  // A no-op copy needs to decode the workbook only when it must check the number of tabs.
  if (!edits.length && limits.tabs === undefined) return bytes;
  const workbook = await workbookFrom({ bytes });
  checkLimit(limits, 'tabs', workbook.worksheets.length);
  if (!edits.length) return bytes;
  readSheets({ workbook });
  clearFormulaCaches({ workbook });
  applyEdits({ workbook, edits });
  readSheets({ workbook });
  const output = new Uint8Array(await workbook.xlsx.writeBuffer());
  await checkXlsxBudget(output, limits);
  return output;
}

export async function exportXlsx(
  sheets: ReturnType<typeof readSheets>, writeXlsx: WorkbookFileProcessor['writeXlsx'], original?: Uint8Array,
  formats?: Map<string, NumberFormat[]>, grid: Partial<IWorkbookData> = {},
) {
  // The shared writer handles new workbooks. The template path retains rich cells and array metadata.
  // A new workbook with a captured grid takes the layout writer too, to keep its layout.
  if (!original && !grid.sheetOrder) return writeNewWorkbook(sheets, writeXlsx, formats);
  const workbook = original ? await workbookFrom({ bytes: original }) : new ExcelJS.Workbook();
  const targets = exportTargets(workbook, sheets, grid);
  for (const [index, sheet] of sheets.entries()) {
    const target = targets[index] ?? workbook.addWorksheet(sheet.name);
    target.name = sheet.name;
    // ExcelJS serializes by orderNo, which is present at runtime but missing from its types.
    Object.assign(target, { orderNo: index });
    writeSheetLayout(workbook, target, { sheet, grid, hasOriginal: Boolean(original), formats });
  }
  workbook.calcProperties.fullCalcOnLoad = true;
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());
  return bytes;
}

type ExportSheets = ReturnType<typeof readSheets>;
type ExportGrid = Partial<IWorkbookData>;

function exportTargets(workbook: ExcelJS.Workbook, sheets: ExportSheets, grid: ExportGrid) {
  const originals = workbook.worksheets;
  const byId = new Map(originals.map((sheet, index) => [idFor({ index }), sheet]));
  const ids = new Map(grid.sheetOrder?.map(id => [grid.sheets?.[id]?.name, id]));
  // Imported ids are assigned in the source file's order and follow the tab through rename and move.
  const stable = sheets.map(({ name }) => byId.get(ids.get(name) ?? ''));
  const claimed = new Set(stable);
  const targets = sheets.map(({ name }, index) => stable[index] ?? originalByName(workbook, name, ids.get(name), claimed));
  applyNamedRangeDeletions({ workbook, targets, sheets, ids }, namedRangeDeletions(grid));
  for (const sheet of originals) {
    if (!targets.includes(sheet)) workbook.removeWorksheet(sheet.id);
  }
  freeRenamedSheetNames(workbook, sheets, targets);
  return targets;
}

function originalByName(workbook: ExcelJS.Workbook, name: string, id: string | undefined, claimed: Set<ExcelSheet | undefined>) {
  // Older grids and gridless imports can still match by name. Added tabs use an index and name,
  // and duplicated tabs use a 12-character base-36 id. Neither should claim a deleted template tab.
  if (id && /^sheet-(?:[0-9]+-|[0-9a-z]{12}$)/u.test(id)) return undefined;
  const candidate = workbook.getWorksheet(name);
  return claimed.has(candidate) ? undefined : candidate;
}

function freeRenamedSheetNames(workbook: ExcelJS.Workbook, sheets: ExportSheets, targets: (ExcelSheet | undefined)[]) {
  const reserved = [...workbook.worksheets.map(({ name }) => name), ...sheets.map(({ name }) => name)];
  for (const [index, target] of targets.entries()) {
    if (!target || target.name === sheets[index]!.name) continue;
    // A renamed tab may now use another original tab's name, including in a name swap.
    target.name = fitTabName('Export worksheet', reserved);
    reserved.push(target.name);
  }
}

function writeSheetLayout(workbook: ExcelJS.Workbook, target: ExcelSheet, { sheet, grid, hasOriginal, formats }: {
  sheet: ReturnType<typeof readSheet>; grid: Partial<IWorkbookData>; hasOriginal: boolean; formats: Map<string, NumberFormat[]> | undefined;
}) {
  const finish = prepareLayout(grid, target, sheet, hasOriginal);
  putWorksheet(target, sheet, finish ? [] : formats?.get(sheet.name) ?? []);
  finish?.();
  const id = grid.sheetOrder?.find(value => grid.sheets?.[value]?.name === sheet.name);
  if (id !== undefined) applySheetFeatures(workbook, target, grid, id, hasOriginal);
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

function putWorksheet(target: ExcelSheet, sheet: ReturnType<typeof readSheet>, formats: NumberFormat[]) {
  const next = new Map(sheet.cells.map((cell) => [cell.row * 16_384 + cell.column, cell]));
  for (const previous of readSheet({ sheet: target }).cells) {
    if (!next.has(previous.row * 16_384 + previous.column)) target.getCell(previous.row + 1, previous.column + 1).value = null;
  }
  for (const source of sheet.cells) putCell(target, source);
  for (const { row, column, pattern } of formats) {
    const cell = target.getCell(row + 1, column + 1);
    cell.style = { ...structuredClone(cell.style), numFmt: pattern };
  }
}

function putCell(target: ExcelSheet, { row, column, value, formula }: SheetCell) {
  const cell = target.getCell(row + 1, column + 1);
  if (cell.isMerged && cell.master !== cell) throw new OfficeError('bad-format', 'Edit the top-left cell of a merged range.');
  if (formula) {
    const result = value === null ? undefined : value;
    cell.value = { ...formulaForCopy({ value: cell.value, formula: formula.slice(1) }), ...(result === undefined ? {} : { result }) };
  } else if (cell.formula || scalar({ value: cell.value }) !== value) cell.value = value;
}
