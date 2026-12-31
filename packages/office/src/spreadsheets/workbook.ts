import { OfficeError } from '../core/errors.js';
import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { checkCoordinates, checkSheetSize } from './limits.js';
import { offsetFormula } from './references.js';
import type { SheetCell, SheetDocument, Worksheet } from './ports.js';

export function idFor({ index }: { index: number }) { return `sheet-${index}`; }

/** The grid engine re-infers a plain string cell's type on Enter. Forced strings keep text that reads
 * as a formula, number or boolean, at the cost of a leading apostrophe in the editor. */
function textType(text: string) {
  const trimmed = text.trim();
  const retyped = text.startsWith('=') || (trimmed !== '' && !Number.isNaN(Number(trimmed))) || /^(?:true|false)$/iu.test(text);
  return retyped ? 4 : 1;
}

export function toGridCell({ formula, value }: SheetCell): ICellData {
  if (formula) return { f: formula, v: value };
  if (typeof value === 'string') return { v: value, t: textType(value) };
  if (typeof value === 'boolean') return { v: value ? 1 : 0, t: 3 };
  return { v: value };
}

function importedWidths(cells: Worksheet['cells']) {
  const columns: NonNullable<IWorksheetData['columnData']> = {};
  for (const { column, value } of cells) {
    const current = columns[column]?.w ?? 88;
    if (value == null || current === 400) continue;
    for (const line of String(value).split(/\r\n?|\n/u)) {
      const width = Math.min(400, 16 + 8 * line.length);
      if (width > (columns[column]?.w ?? current)) columns[column] = { w: width };
    }
  }
  return columns;
}

function gridSheet(id: string, sheet: Worksheet, inferWidths = true): Partial<IWorksheetData> {
  const cellData: IWorksheetData['cellData'] = {};
  for (const cell of sheet.cells) (cellData[cell.row] ??= {})[cell.column] = toGridCell(cell);
  return {
    id, name: sheet.name, cellData,
    ...(inferWidths && { columnData: importedWidths(sheet.cells) }),
    rowCount: Math.max(60, sheet.rows + 20),
    columnCount: Math.max(26, sheet.columns + 6),
  };
}

export function initialWorkbook({ name, worksheets }: { name: string; worksheets: Worksheet[] }): Partial<IWorkbookData> {
  const sheetOrder = worksheets.map((_sheet, index) => idFor({ index }));
  const sheets = Object.fromEntries(worksheets.map((sheet, index) => {
    const id = idFor({ index });
    return [id, gridSheet(id, sheet)];
  }));
  return { name, sheets, sheetOrder };
}

export function readGridCell({ row, column, cell }: { row: number; column: number; cell: ICellData }): SheetCell {
  const value = cell.p?.body?.dataStream?.replace(/\r\n$/u, '') ?? cell.v ?? null;
  return { row, column, value: cell.t === 3 ? value === true || value === 1 : value,
    formula: cell.f || undefined };
}

export function workbookGrid(grid?: string): Partial<IWorkbookData> {
  if (!grid) return {};
  try {
    const parsed = JSON.parse(grid) as Partial<IWorkbookData> | null;
    if (parsed && typeof parsed === 'object') return parsed;
  } catch (cause) {
    throw new OfficeError('bad-format', 'The spreadsheet grid contains malformed JSON.', { cause });
  }
  throw new OfficeError('bad-format', 'The spreadsheet grid must contain a workbook object.');
}

function savedWorksheetId(name: string, previous: Partial<IWorkbookData>) {
  return previous.sheetOrder?.find((id) => previous.sheets?.[id]?.name === name);
}

function worksheetIds(worksheets: Worksheet[], previous: Partial<IWorkbookData>) {
  const reserved = new Set([...Object.keys(previous.sheets ?? {}), ...previous.sheetOrder ?? []]);
  return worksheets.map(({ name }, index) => {
    const saved = savedWorksheetId(name, previous);
    if (saved !== undefined) return saved;
    const base = `sheet-${index}-${encodeURIComponent(name)}`;
    let id = base;
    // Renaming or moving a saved tab can leave the generated id in use by a different tab.
    for (let suffix = 2; reserved.has(id); suffix++) id = `${base}-${suffix}`;
    reserved.add(id);
    return id;
  });
}

function cellStyles(base: Partial<IWorksheetData>) {
  const data: IWorksheetData['cellData'] = {};
  for (const [row, cells] of Object.entries(base.cellData ?? {})) {
    for (const [column, cell] of Object.entries(cells as Record<string, ICellData | undefined>)) {
      if (!cell) continue;
      const { f: _formula, v: _value, t: _type, p: _rich, si: _sharedFormula, ...style } = cell;
      if (Object.keys(style).length) (data[Number(row)] ??= {})[Number(column)] = style;
    }
  }
  return data;
}

function currentCell(existing: ICellData | undefined, entry: SheetCell) {
  if (!existing) return toGridCell(entry);
  const original = readGridCell({ ...entry, cell: existing });
  if (original.formula !== entry.formula || original.value !== entry.value) return toGridCell(entry);
  // Earlier saves forced every string.
  return existing.t === 4 && typeof existing.v === 'string' ? { ...existing, t: textType(existing.v) } : existing;
}

function mergeGridSheet(base: Partial<IWorksheetData> | undefined, id: string, tab: Worksheet) {
  const clean = gridSheet(id, tab, !base);
  if (!base) return clean;
  return { ...base, ...clean, ...worksheetDimensions(base, clean), cellData: mergedCells(base, tab) };
}

function worksheetDimensions(base: Partial<IWorksheetData>, clean: Partial<IWorksheetData>) {
  return { rowCount: Math.max(base.rowCount ?? 0, clean.rowCount ?? 0),
    columnCount: Math.max(base.columnCount ?? 0, clean.columnCount ?? 0) };
}

function mergedCells(base: Partial<IWorksheetData>, tab: Worksheet) {
  const data = cellStyles(base);
  for (const entry of tab.cells) {
    const row = data[entry.row] ??= {};
    row[entry.column] = { ...row[entry.column], ...currentCell(base.cellData?.[entry.row]?.[entry.column], entry) };
  }
  return data;
}

export function restoreWorkbook(document: SheetDocument, name: string, capture?: string): Partial<IWorkbookData> {
  // A retained capture already describes the workbook. Overlaying saved cells would discard unsaved edits.
  if (capture !== undefined) {
    const { id: _id, ...captured } = workbookGrid(capture);
    return { ...captured, name };
  }
  if (!document.grid) {
    const initial = initialWorkbook({ name, worksheets: document.worksheets });
    // Keep the omission notice when a values-only import later produces its first screen capture.
    if (document.xlsxStylesOmitted) initial.custom = { xlsxStylesOmitted: true };
    return initial;
  }
  const previous = workbookGrid(document.grid);
  const order = worksheetIds(document.worksheets, previous);
  const sheets = Object.fromEntries(document.worksheets.map((tab, index) => {
    const id = order[index]!;
    return [id, mergeGridSheet(previous.sheets?.[id], id, tab)];
  }));
  const { id: _id, ...rest } = previous;
  return { ...rest, name, sheetOrder: order, sheets };
}

/** The one rule for a name typed in the grid, so that the grid and the saved workbook agree on every tab. */
export function fitTabName(name: string, others: readonly string[]) {
  const base = name.replace(/[\\/*?:[\]]/gu, ' ').trim().slice(0, 31).trim() || 'Sheet';
  const taken = new Set(others.map(other => other.toLowerCase()));
  let fitted = base;
  for (let number = 2; taken.has(fitted.toLowerCase()); number++) {
    const suffix = ` ${number}`;
    fitted = base.slice(0, 31 - suffix.length).trim() + suffix;
  }
  return fitted;
}

function projectedWorksheet(source: Partial<IWorksheetData>): Worksheet {
  const name = source.name;
  if (typeof name !== 'string' || !name.trim()) throw new OfficeError('invalid-data', 'Enter a worksheet name.');
  const cells = projectCells(source);
  const rows = cells.reduce((max, cell) => Math.max(max, cell.row + 1), 0);
  const columns = cells.reduce((max, cell) => Math.max(max, cell.column + 1), 0);
  checkSheetSize({ rows, columns });
  return { name, cells, rows, columns };
}

type SharedMaster = { row: number; column: number; formula: string };

/**
 * A filled block keeps one formula and lets its neighbours refer to it by id. This returns any cell's
 * own formula, so a neighbour is not read as a plain value.
 */
export function formulaReader(cellData: Partial<IWorksheetData>['cellData']) {
  const masters = new Map<string, SharedMaster>();
  for (const [row, columns] of Object.entries(cellData ?? {})) {
    for (const [column, cell] of Object.entries(columns as Record<string, ICellData | undefined>)) {
      if (cell?.f && cell.si) masters.set(cell.si, { row: Number(row), column: Number(column), formula: cell.f });
    }
  }
  return (row: number, column: number, cell: ICellData) => {
    const master = !cell.f && cell.si ? masters.get(cell.si) : undefined;
    if (!master) return cell.f || undefined;
    return offsetFormula(master.formula, row - master.row, column - master.column) ?? undefined;
  };
}

function projectCells({ cellData }: Partial<IWorksheetData>) {
  const cells: SheetCell[] = [];
  const formulaOf = formulaReader(cellData);
  for (const [row, columns] of Object.entries(cellData ?? {})) {
    for (const [column, cell] of Object.entries(columns)) {
      if (!cell) continue;
      const read = readGridCell({ row: Number(row), column: Number(column), cell });
      const entry = { ...read, formula: formulaOf(read.row, read.column, cell) };
      validateCell(entry);
      if (entry.value !== null || entry.formula) cells.push(entry);
    }
  }
  return cells;
}

function validateCell({ row, column, value }: SheetCell) {
  checkCoordinates(row, column);
  if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
    throw new OfficeError('invalid-data', 'This cell has an unsupported value.');
  }
}

export function captureWorkbook(grid: string, format: SheetDocument['format']): SheetDocument {
  const { sheetOrder, sheets } = workbookGrid(grid);
  if (!Array.isArray(sheetOrder) || !sheetOrder.length || !sheets) throw new OfficeError('invalid-data', 'A workbook must contain a worksheet.');
  const worksheets = sheetOrder.map((id) => {
    if (typeof id !== 'string' || !Object.hasOwn(sheets, id) || !sheets[id]) throw new OfficeError('invalid-data', 'This workbook contains an invalid sheet.');
    return projectedWorksheet(sheets[id]!);
  });
  if (new Set(worksheets.map(({ name }) => name.toLowerCase())).size !== worksheets.length) throw new OfficeError('invalid-data', 'Use unique names for worksheet tabs.');
  return { format, grid, worksheets };
}


type CellArea = { start: { row: number; column: number }; end: { row: number; column: number } };

function formatGridCells(tab: Partial<IWorksheetData>, styles: Partial<IWorkbookData>['styles'], { start, end }: CellArea, pattern: string) {
  const data = (tab.cellData ??= {});
  tab.rowCount = Math.max(tab.rowCount ?? 0, end.row + 1);
  tab.columnCount = Math.max(tab.columnCount ?? 0, end.column + 1);
  for (let r = start.row; r <= end.row; r++) {
    const row = (data[r] ??= {});
    for (let c = start.column; c <= end.column; c++) {
      const cell = row[c] ?? {};
      const style = typeof cell.s === 'string' ? styles?.[cell.s] : cell.s;
      row[c] = { ...cell, s: { ...style, n: { pattern } } };
    }
  }
}

export function applyNumberFormat(document: SheetDocument, name: string, range: CellArea, pattern: string) {
  const grid = restoreWorkbook(document, 'Workbook');
  const id = grid.sheetOrder?.find((value) => grid.sheets?.[value]?.name === name);
  const tab = id && grid.sheets?.[id];
  if (!tab) throw new OfficeError('invalid-data', 'Choose an existing worksheet.');
  formatGridCells(tab, grid.styles, range, pattern);
  return { ...document, grid: JSON.stringify(grid) };
}

export type NumberFormat = { row: number; column: number; pattern: string };

function formatPattern(cell: ICellData | undefined, styles: Partial<IWorkbookData>['styles']) {
  const style = cell?.s;
  return (typeof style === 'string' ? styles?.[style] : style)?.n?.pattern;
}

export function numberFormats(document: SheetDocument) {
  const grid = workbookGrid(document.grid);
  const formats = new Map<string, NumberFormat[]>();
  for (const tab of document.worksheets) {
    const id = savedWorksheetId(tab.name, grid);
    const data = id === undefined ? undefined : grid.sheets?.[id]?.cellData;
    if (!data) continue;
    const cells = Object.entries(data).flatMap(([row, entries]) =>
      Object.entries(entries as Record<string, ICellData | undefined>).flatMap(([column, cell]) => {
        const pattern = formatPattern(cell, grid.styles);
        return pattern ? [{ row: Number(row), column: Number(column), pattern }] : [];
      }));
    if (cells.length) formats.set(tab.name, cells);
  }
  return formats;
}
