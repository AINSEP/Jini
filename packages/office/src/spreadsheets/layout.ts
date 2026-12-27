import { OfficeError } from '../core/errors.js';
import type { ICellData, IStyleData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import type { SheetPatch, WorkbookContent } from './model.js';
import { duplicateSheet, setSheetHidden, setTabColor } from './arrange-patches.js';
import { dropSheetFeatures } from './features.js';
import { gridTab } from './grid-tab.js';
import { captureWorkbook, restoreWorkbook } from './workbook.js';

/** Cell style, merge, sizing, visibility, freeze and tab operations on the workbook grid. */

export interface CellArea { start: { row: number; column: number }; end: { row: number; column: number } }
export type FormatPatch = Extract<SheetPatch, { op: 'sheet.format' }>;
type SheetsPatch = Extract<SheetPatch, { op: 'sheet.manage_sheet' }>;
type Grid = Partial<IWorkbookData>;
type Tab = Partial<IWorksheetData>;

function invalid(message: string): never {
  throw new OfficeError('invalid-range', message);
}

export { gridTab };

const styleFields = {
  bold: value => ({ bl: Number(value) }),
  italic: value => ({ it: Number(value) }),
  underline: value => ({ ul: { s: Number(value) } }),
  strikethrough: value => ({ st: { s: Number(value) } }),
  fontSize: value => ({ fs: value }),
  fontFamily: value => ({ ff: value }),
  color: value => ({ cl: { rgb: value } }),
  background: value => ({ bg: { rgb: value } }),
  align: value => ({ ht: ['left', 'center', 'right'].indexOf(String(value)) + 1 }),
  verticalAlign: value => ({ vt: ['top', 'middle', 'bottom'].indexOf(String(value)) + 1 }),
  // The grid's wrap strategies: 1 lets text overflow, 3 wraps it.
  wrap: value => ({ tb: value ? 3 : 1 }),
  // The grid's baseline offsets: 1 is normal, 2 subscript, 3 superscript.
  script: value => ({ va: ['normal', 'subscript', 'superscript'].indexOf(String(value)) + 1 }),
  // The grid turns text clockwise for a positive angle; a request counts counter-clockwise, as Excel does.
  rotation: value => ({ tr: value === 'vertical' ? { a: 0, v: 1 } : { a: -Number(value) } }),
} satisfies Record<keyof NonNullable<FormatPatch['style']>, (value: unknown) => object>;

function styleCells(required: { grid: Grid; tab: Tab; area: CellArea; style: NonNullable<FormatPatch['style']> }) {
  const { grid, tab, area: { start, end } } = required;
  const changes: object = Object.assign({}, ...Object.entries(required.style).flatMap(([key, value]) =>
    value === undefined ? [] : [styleFields[key as keyof typeof styleFields](value)]));
  const data = (tab.cellData ??= {});
  for (let r = start.row; r <= end.row; r++) {
    const row = (data[r] ??= {});
    for (let c = start.column; c <= end.column; c++) {
      const cell = row[c] ?? {};
      const style = typeof cell.s === 'string' ? grid.styles?.[cell.s] : cell.s;
      row[c] = { ...cell, s: { ...style, ...changes } as IStyleData };
    }
  }
}

function cellHoldsData(cell: ICellData | null | undefined) {
  // An explicit empty string is a stored value and would be lost by the merge.
  return cell?.v != null || Boolean(cell?.f || cell?.p);
}

function holdsData(tab: Tab, { start, end }: CellArea) {
  for (let r = start.row; r <= end.row; r++) {
    for (let c = start.column; c <= end.column; c++) {
      if (r === start.row && c === start.column) continue;
      if (cellHoldsData(tab.cellData?.[r]?.[c])) return true;
    }
  }
  return false;
}

function mergeCells(required: { tab: Tab; area: CellArea; merge: boolean }) {
  const { tab, area: { start, end }, merge } = required;
  const range = { startRow: start.row, startColumn: start.column, endRow: end.row, endColumn: end.column };
  const overlaps = (other: typeof range) => other.startRow <= range.endRow && other.endRow >= range.startRow &&
    other.startColumn <= range.endColumn && other.endColumn >= range.startColumn;
  const existing = tab.mergeData ?? [];
  if (!merge) {
    tab.mergeData = existing.filter(other => !overlaps(other));
    return;
  }
  if (start.row === end.row && start.column === end.column) invalid('Choose at least two cells to merge.');
  if (existing.some(overlaps)) invalid('The range overlaps a merged range. Unmerge it first.');
  if (holdsData(tab, required.area)) invalid('Merging would hide data. Keep values only in the top-left cell.');
  tab.mergeData = [...existing, range];
}

function sizeAxis(required: { tab: Tab; key: 'rowData' | 'columnData'; from: number; to: number; change: object }) {
  if (!Object.keys(required.change).length) return;
  const data = (required.tab[required.key] ??= {}) as Record<number, object>;
  for (let index = required.from; index <= required.to; index++) data[index] = { ...data[index], ...required.change };
}

function sizeCells(required: { tab: Tab; area: CellArea; patch: FormatPatch }) {
  const { tab, area: { start, end }, patch } = required;
  sizeAxis({ tab, key: 'columnData', from: start.column, to: end.column, change: {
    ...(patch.columnWidth === undefined ? {} : { w: patch.columnWidth }),
    ...(patch.hideColumns === undefined ? {} : { hd: Number(patch.hideColumns) }),
  } });
  sizeAxis({ tab, key: 'rowData', from: start.row, to: end.row, change: {
    // ia: 0 turns off auto height, which would otherwise override h.
    ...(patch.rowHeight === undefined ? {} : { h: patch.rowHeight, ia: 0 }),
    ...(patch.hideRows === undefined ? {} : { hd: Number(patch.hideRows) }),
  } });
}

function freezePanes(tab: Tab, { rows, columns }: NonNullable<FormatPatch['freeze']>) {
  tab.freeze = { ySplit: rows, xSplit: columns, startRow: rows || -1, startColumn: columns || -1 };
}

function sourceStyles(grid: Grid, tab: Tab, { start, end }: CellArea) {
  return Array.from({ length: end.row - start.row + 1 }, (_row, row) => Array.from({ length: end.column - start.column + 1 }, (_column, column) => {
    const style = tab.cellData?.[start.row + row]?.[start.column + column]?.s;
    return structuredClone(typeof style === 'string' ? grid.styles?.[style] : style);
  }));
}

type SourceStyles = ReturnType<typeof sourceStyles>;

/** The source block repeats across the area. */
function tiledStyle(styles: SourceStyles | undefined, rowOffset: number, columnOffset: number) {
  const painted = styles?.[rowOffset % styles.length];
  return painted?.[columnOffset % painted.length];
}

function paintCell(data: NonNullable<Tab['cellData']>, row: number, column: number, style: ReturnType<typeof tiledStyle>) {
  const cell = data[row]?.[column];
  if (!cell && !style) return;
  const { s: _style, ...rest } = cell ?? {};
  (data[row] ??= {})[column] = style ? { ...rest, s: style } : rest;
}

/** Removes formatting, or repeats a source block's formatting across the area as a format painter does. */
function paintCells({ tab, area: { start, end }, styles }: { tab: Tab; area: CellArea; styles: SourceStyles | undefined }) {
  const data = (tab.cellData ??= {});
  for (let r = start.row; r <= end.row; r++) {
    for (let c = start.column; c <= end.column; c++) paintCell(data, r, c, tiledStyle(styles, r - start.row, c - start.column));
  }
}

/** Clears formatting and then paints a source block's formatting, when the request asks for either. */
export function repaint(content: WorkbookContent, sheet: string, area: CellArea, source: CellArea | undefined) {
  const grid = restoreWorkbook(content.workbook, 'Workbook');
  const { tab } = gridTab(grid, sheet);
  // Read before clearing, so that a source overlapping the target keeps its formatting.
  const styles = source && sourceStyles(grid, tab, source);
  tab.rowCount = Math.max(tab.rowCount ?? 0, area.end.row + 1);
  tab.columnCount = Math.max(tab.columnCount ?? 0, area.end.column + 1);
  paintCells({ tab, area, styles });
  content.workbook = { ...content.workbook, grid: JSON.stringify(grid) };
}

export const layoutKeys = ['style', 'merge', 'columnWidth', 'rowHeight', 'hideColumns', 'hideRows', 'freeze'] as const;

/** Apply everything in a format patch except its number format. */
export function applyLayout(content: WorkbookContent, patch: FormatPatch, sheet: string, area: CellArea) {
  const grid = restoreWorkbook(content.workbook, 'Workbook');
  const { tab } = gridTab(grid, sheet);
  tab.rowCount = Math.max(tab.rowCount ?? 0, area.end.row + 1);
  tab.columnCount = Math.max(tab.columnCount ?? 0, area.end.column + 1);
  if (patch.style) styleCells({ grid, tab, area, style: patch.style });
  if (patch.merge !== undefined) mergeCells({ tab, area, merge: patch.merge });
  sizeCells({ tab, area, patch });
  if (patch.freeze) freezePanes(tab, patch.freeze);
  content.workbook = { ...content.workbook, grid: JSON.stringify(grid) };
  return content;
}

// Workbook-qualified names can include a sheet span. Consume the whole qualifier together.
const sheetReference = /"(?:[^"]|"")*"|(?:'((?:[^']|'')+)'|(\[[^\[\]\r\n]+\](?:[\p{L}_][\p{L}\p{N}_.]*:)?)?([\p{L}_][\p{L}\p{N}_.]*))!/gu;

/** Rewrite sheet-qualified references, leaving quoted text in the formula alone. */
function mapReferences(formula: string, map: (name: string, match: string, external: boolean) => string) {
  return formula.replace(sheetReference,
    (match, quoted: string | undefined, workbook: string | undefined, bare: string | undefined) => {
      const name = quoted?.replaceAll("''", "'") ?? bare;
      // The string alternative has no worksheet capture.
      if (name === undefined) return match;
      return map(name, match, workbook !== undefined || name.includes('['));
    });
}

export function eachFormula(grid: Grid, map: (formula: string, sheetId: string, cell: ICellData) => string) {
  for (const [id, tab] of Object.entries(grid.sheets ?? {})) {
    for (const row of Object.values(tab.cellData ?? {})) {
      for (const cell of Object.values(row as Record<string, ICellData>)) {
        if (cell?.f) cell.f = map(cell.f, id, cell);
      }
    }
  }
}

export const sameName = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

function renameSheet(content: WorkbookContent, grid: Grid, from: string, to: string | undefined) {
  if (!to) invalid('Supply the new worksheet name.');
  const { id, tab } = gridTab(grid, from);
  if (grid.sheetOrder!.some(other => other !== id && sameName(grid.sheets![other]!.name!, to))) invalid('Choose a unique worksheet name.');
  const quoted = `'${to.replaceAll("'", "''")}'!`;
  eachFormula(grid, formula => mapReferences(formula, (name, match, external) => (!external && sameName(name, from) ? quoted : match)));
  tab.name = to;
  for (const chart of content.charts) if (chart.sheet === from) chart.sheet = to;
}

function deleteSheet(content: WorkbookContent, grid: Grid, sheet: string) {
  const { id } = gridTab(grid, sheet);
  if (grid.sheetOrder!.length === 1) invalid('A workbook needs at least one worksheet.');
  eachFormula(grid, (formula, sheetId) => {
    mapReferences(formula, (name, match) => {
      if (sheetId !== id && sameName(name, sheet)) invalid(`Formulas on other sheets use "${sheet}". Change them before deleting it.`);
      return match;
    });
    return formula;
  });
  grid.sheetOrder = grid.sheetOrder!.filter(other => other !== id);
  delete grid.sheets![id];
  dropSheetFeatures(grid, id);
  content.charts = content.charts.filter(chart => chart.sheet !== sheet);
}

function moveSheet(grid: Grid, sheet: string, position: number | undefined) {
  if (position === undefined) invalid('Supply the new worksheet position.');
  const { id } = gridTab(grid, sheet);
  const order = grid.sheetOrder!.filter(other => other !== id);
  order.splice(Math.min(position, order.length), 0, id);
  grid.sheetOrder = order;
}

export function manageSheet(content: WorkbookContent, patch: SheetsPatch) {
  const grid = restoreWorkbook(content.workbook, 'Workbook');
  const first = content.workbook.worksheets[0]!.name;
  // A chart without a sheet means the first one, which these operations can change.
  for (const chart of content.charts) chart.sheet ??= first;
  const sheet = patch.sheet ?? first;
  const actions: Record<SheetsPatch['action'], () => void> = {
    rename: () => renameSheet(content, grid, sheet, patch.name),
    delete: () => deleteSheet(content, grid, sheet),
    move: () => moveSheet(grid, sheet, patch.position),
    duplicate: () => duplicateSheet(content, grid, sheet, patch.name),
    hide: () => setSheetHidden(grid, sheet, true),
    show: () => setSheetHidden(grid, sheet, false),
    color: () => setTabColor(grid, sheet, patch.color),
  };
  actions[patch.action]();
  content.workbook = captureWorkbook(JSON.stringify(grid), content.workbook.format);
  return content;
}
