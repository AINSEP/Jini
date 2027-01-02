import type { Cell, Style, Workbook, Worksheet } from 'exceljs';
import type { ICellData, IRange, IStyleData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { checkCoordinates } from './limits.js';
import { assertVisible, nonOverlappingMerges } from './merges.js';
import type { Worksheet as Sheet } from './ports.js';
import { excelColor, fromGridStyle, remainingStyle, toGridStyle } from './xlsx-style.js';

type Grid = Partial<IWorkbookData>;
type Tab = Partial<IWorksheetData>;
type Origin = [row: number, column: number, residualId: number];

function cellAddress(address: string) {
  const [_, letters = '', number] = /^([A-Z]+)(\d+)$/u.exec(address) ?? [];
  const column = [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  return { row: Number(number) - 1, column };
}

function mergeRange(address: string): IRange {
  const [first = '', last = first] = address.split(':');
  const start = cellAddress(first);
  const end = cellAddress(last);
  return { startRow: start.row, startColumn: start.column, endRow: end.row, endColumn: end.column };
}

function forEachCell(sheet: Worksheet, visit: (cell: Cell, row: number, column: number) => void) {
  // Null-valued cells may still have explicit formatting. Walk model entries without filling gaps.
  sheet.findRows(1, sheet.rowCount)?.forEach(row => {
    for (const entry of row.model?.cells ?? []) {
      const position = cellAddress(String(entry.address));
      const cell = sheet.findCell(row.number, position.column + 1);
      if (cell) visit(cell, position.row, position.column);
    }
  });
}

function tabSizes(tab: Tab, sheet: Worksheet) {
  const rows: NonNullable<Tab['rowData']> = {};
  const columns: NonNullable<Tab['columnData']> = {};
  sheet.findRows(1, sheet.rowCount)?.forEach(row => {
    if (row.height === undefined && !row.hidden) return;
    const index = row.number - 1;
    rows[index] = { ...(row.height === undefined ? {} : { h: Math.round(row.height * 4 / 3) }), ...(row.hidden && { hd: 1 }) };
    tab.rowCount = Math.max(tab.rowCount ?? 0, row.number);
  });
  sheet.columns?.forEach((column, index) => {
    if (column.width === undefined && !column.hidden) return;
    columns[index] = { ...(column.width === undefined ? {} : { w: Math.round(column.width * 7 + 5) }), ...(column.hidden && { hd: 1 }) };
    tab.columnCount = Math.max(tab.columnCount ?? 0, index + 1);
  });
  tab.rowData = rows;
  tab.columnData = columns;
}

// Univer uses a distinct worksheet flag for tabs omitted from the Unhide menu.
const gridVisibility = { visible: 0, hidden: 1, veryHidden: 2 } as const;
const xlsxVisibility = ['visible', 'hidden', 'veryHidden'] as const;

function tabState(tab: Tab, sheet: Worksheet) {
  if (sheet.state !== 'visible') tab.hidden = gridVisibility[sheet.state];
  const argb = sheet.properties.tabColor?.argb;
  if (argb) tab.tabColor = `#${argb.slice(-6)}`;
}

function applyTabState(tab: Tab, sheet: Worksheet) {
  // Older captures can omit visibility. Keep the template state unless the grid supplies a flag.
  if (tab.hidden != null) sheet.state = xlsxVisibility[tab.hidden] ?? 'visible';
  const color = tab.tabColor ? excelColor({ rgb: tab.tabColor }) : undefined;
  if (color) {
    sheet.properties.tabColor = color;
    return;
  }
  // The grid never showed a theme or indexed color, so nobody can have cleared it there.
  if (sheet.properties.tabColor?.argb) delete (sheet.properties as Partial<Worksheet['properties']>).tabColor;
}

function carriesWidths(tab: Tab, sheet: Worksheet) {
  // The file's default width is undeclared on the type when the file states none.
  const { defaultColWidth }: { defaultColWidth?: number } = sheet.properties;
  return defaultColWidth !== undefined || Object.values(tab.columnData ?? {}).some(column => column?.w !== undefined);
}

/** A file with values only gets the widths its text needs, as a CSV does. Its hidden columns stay hidden. */
function withInferredWidths(inferred: Tab['columnData'], columns: Tab['columnData']) {
  const sized: NonNullable<Tab['columnData']> = { ...inferred };
  for (const [key, column] of Object.entries(columns ?? {})) sized[Number(key)] = { ...sized[Number(key)], ...column };
  return sized;
}

export function importSizes(grid: Grid, workbook: Workbook) {
  // Older grids and ones first captured on screen do not know the file's merges and sizes.
  grid.custom = { ...grid.custom, xlsxSizes: 1 };
  for (const [index, id] of (grid.sheetOrder ?? []).entries()) {
    const sheet = workbook.worksheets[index];
    const tab = grid.sheets?.[id];
    if (!sheet || !tab) continue;
    tab.mergeData = sheet.model.merges.map(mergeRange);
    const inferred = tab.columnData;
    tabSizes(tab, sheet);
    if (!carriesWidths(tab, sheet)) tab.columnData = withInferredWidths(inferred, tab.columnData);
    tabState(tab, sheet);
  }
}

function styleTable<T>(initialize: T[]) {
  const ids = new Map<string, number>();
  return {
    entries: initialize,
    intern(value: T) {
      const key = JSON.stringify(value);
      const existing = ids.get(key);
      if (existing !== undefined) return existing;
      const id = initialize.length;
      initialize.push(value);
      ids.set(key, id);
      return id;
    },
  };
}

function importTabStyles(input: {
  tab: Tab; source: Worksheet; styles: ReturnType<typeof styleTable<IStyleData>>;
  residual: ReturnType<typeof styleTable<Partial<Style>>>; limit: number;
}) {
  const { tab, source, styles, residual, limit } = input;
  const data = (tab.cellData ??= {});
  let estimatedBytes = 0;
  forEachCell(source, (cell, row, column) => {
    if (estimatedBytes > limit || !Object.keys(cell.style).length) return;
    const style = toGridStyle(cell.style);
    const rest = remainingStyle(cell.style);
    if (!Object.keys(style).length && !Object.keys(rest).length) return;
    const styleIndex = styles.intern(style);
    const origin: Origin = [row, column, residual.intern(rest)];
    const entry = (data[row] ??= {});
    entry[column] = { ...entry[column], s: 'xlsx-' + styleIndex, custom: { xlsx: origin } };
    tab.rowCount = Math.max(tab.rowCount ?? 0, row + 1);
    tab.columnCount = Math.max(tab.columnCount ?? 0, column + 1);
    // Only count new metadata here. The exact budget is checked once on the finished grid.
    estimatedBytes += JSON.stringify(entry[column]?.custom).length;
  });
  return estimatedBytes;
}

export function importStyles(grid: Grid, workbook: Workbook, remainingBytes: number): boolean {
  const styles = styleTable<IStyleData>([]);
  const residual = styleTable<Partial<Style>>([]);
  for (const [index, id] of (grid.sheetOrder ?? []).entries()) {
    const source = workbook.worksheets[index];
    const tab = grid.sheets?.[id];
    if (!source || !tab) return false;
    remainingBytes -= importTabStyles({ tab, source, styles, residual, limit: remainingBytes });
    if (remainingBytes < 0) return false;
  }
  grid.styles = Object.fromEntries(styles.entries.map((style, index) => ['xlsx-' + index, style]));
  grid.custom = { ...grid.custom, xlsxLayout: 1, xlsxBorders: true, xlsxResidual: residual.entries };
  return true;
}

function readOrigin(custom: unknown): Origin | undefined {
  if (!Array.isArray(custom) || custom.length !== 3 || !custom.every(Number.isSafeInteger)) return undefined;
  return custom as Origin;
}

function styleAtOrigin(grid: Grid, sheet: Worksheet, [row, column, residualId]: Origin) {
  checkCoordinates(row, column);
  const original = sheet.findCell(row + 1, column + 1);
  if (original) return remainingStyle(original.style, grid.custom?.xlsxBorders === true);
  return (grid.custom?.xlsxResidual as Array<Partial<Style>> | undefined)?.[residualId] ?? {};
}

function originalStyles(grid: Grid, tab: Tab, sheet: Worksheet) {
  const styles = new Map<string, Partial<Style>>();
  for (const cells of Object.values(tab.cellData ?? {})) {
    for (const cell of Object.values(cells as Record<string, ICellData | undefined>)) {
      const origin = readOrigin(cell?.custom?.xlsx);
      if (!origin) continue;
      styles.set(origin[0] + ':' + origin[1], styleAtOrigin(grid, sheet, origin));
    }
  }
  return styles;
}

function clearLayout(sheet: Worksheet) {
  for (const address of sheet.model.merges) sheet.unMergeCells(address);
  forEachCell(sheet, cell => { cell.style = {}; });
  sheet.findRows(1, sheet.rowCount)?.forEach(row => {
    Object.assign(row, { style: {} });
    delete (row as Partial<typeof row>).height;
    row.hidden = false;
  });
  sheet.columns?.forEach(column => {
    column.style = {};
    delete column.width;
    column.hidden = false;
  });
}

function applyMerges(tab: Tab, sheet: Worksheet, values: Sheet) {
  const merges = nonOverlappingMerges(tab.mergeData ?? []);
  assertVisible(merges, values.cells);
  for (const { startRow, startColumn, endRow, endColumn } of merges) {
    if (startRow === endRow && startColumn === endColumn) continue;
    sheet.mergeCellsWithoutStyle(startRow + 1, startColumn + 1, endRow + 1, endColumn + 1);
  }
}

function applySizes(tab: Tab, sheet: Worksheet) {
  for (const [key, data] of Object.entries(tab.columnData ?? {})) {
    const index = Number(key);
    checkCoordinates(0, index);
    const column = sheet.getColumn(index + 1);
    if (data.w !== undefined) column.width = Math.max(0, (data.w - 5) / 7);
    column.hidden = data.hd === 1;
  }
  for (const [key, data] of Object.entries(tab.rowData ?? {})) {
    const index = Number(key);
    checkCoordinates(index, 0);
    const row = sheet.getRow(index + 1);
    if (typeof data.h === 'number') row.height = data.h * 3 / 4;
    else if (data.hd === 1 && !row.hasValues) row.height = sheet.properties.defaultRowHeight;
    row.hidden = data.hd === 1;
  }
}

function restoredStyle(grid: Grid, cell: ICellData, origins: ReturnType<typeof originalStyles>) {
  const style = typeof cell.s === 'string' ? grid.styles?.[cell.s] : cell.s;
  const origin = readOrigin(cell.custom?.xlsx);
  if (!style && !origin) return undefined;
  const residual = origin && origins.get(origin[0] + ':' + origin[1]);
  return fromGridStyle({ grid: style ?? {}, residual: residual ?? {} });
}

function applyStyles(grid: Grid, tab: Tab, sheet: Worksheet, origins: ReturnType<typeof originalStyles>) {
  for (const [row, cells] of Object.entries(tab.cellData ?? {})) {
    for (const [column, cell] of Object.entries(cells as Record<string, ICellData | undefined>)) {
      if (!cell) continue;
      const style = restoredStyle(grid, cell, origins);
      if (!style) continue;
      checkCoordinates(Number(row), Number(column));
      sheet.getCell(Number(row) + 1, Number(column) + 1).style = style;
    }
  }
}

type Size = { h?: number; w?: number; hd?: number } | undefined;

const sameSize = (before: Size, after: NonNullable<Size>) =>
  before?.h === after.h && before?.w === after.w && (before?.hd === 1) === (after.hd === 1);

/** The sizes that differ from the file's own. Grid units are rounded, so writing the others back would move them. */
function changedSizes(rowsOrColumns: Tab['rowData'] | Tab['columnData'], edited: Tab['rowData'] | Tab['columnData']) {
  const original = { ...rowsOrColumns } as Record<string, Size>;
  const current = { ...edited } as Record<string, Size>;
  return Object.fromEntries([...new Set([...Object.keys(original), ...Object.keys(current)])].flatMap(key => {
    const after = current[key] ?? { hd: 0 };
    return sameSize(original[key], after) ? [] : [[key, after]];
  }));
}

/** For a grid without the file's cell styles: only what the grid did hold is written, and only where it changed. */
function prepareSizes(tab: Tab, sheet: Worksheet, values: Sheet) {
  const original: Tab = {};
  tabSizes(original, sheet);
  const merges = sheet.model.merges.map(mergeRange);
  const merged = (ranges: readonly IRange[]) => JSON.stringify(ranges
    .map(({ startRow, startColumn, endRow, endColumn }) => [startRow, startColumn, endRow, endColumn].join()).sort());
  const remerged = merged(merges) !== merged(tab.mergeData ?? []);
  // Before the values are written, so a cell that is no longer covered can take one.
  if (remerged) for (const address of sheet.model.merges) sheet.unMergeCells(address);
  return () => {
    if (remerged) applyMerges(tab, sheet, values);
    applySizes({ rowData: changedSizes(original.rowData, tab.rowData),
      columnData: changedSizes(original.columnData, tab.columnData) }, sheet);
    applyTabState(tab, sheet);
  };
}

/** A complete grid owns its layout. Template-only rules retain their original ranges. */
export function prepareLayout(grid: Grid, sheet: Worksheet, values: Sheet, hasOriginal: boolean) {
  const complete = !hasOriginal || grid.custom?.xlsxLayout === 1;
  const tab = complete || grid.custom?.xlsxSizes === 1
    ? Object.values(grid.sheets ?? {}).find(tab => tab.name === values.name) : undefined;
  if (!tab) return undefined;
  if (!complete) return { ownsStyles: false, finish: prepareSizes(tab, sheet, values) };
  const origins = originalStyles(grid, tab, sheet);
  clearLayout(sheet);
  return { ownsStyles: true, finish: () => {
    applyMerges(tab, sheet, values);
    applySizes(tab, sheet);
    applyTabState(tab, sheet);
    applyStyles(grid, tab, sheet, origins);
  } };
}
