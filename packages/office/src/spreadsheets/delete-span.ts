import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { OfficeError } from '../core/errors.js';
import { shiftFeatures } from './features.js';
import { eachFormula, gridTab, sameName } from './layout.js';
import { checkCoordinates } from './limits.js';
import type { SheetChart, SheetGridSpan, SheetPatch, WorkbookContent } from './model.js';
import { formatPoints, mapCellReferences, parsePoint, type RefPoint } from './references.js';
import { captureWorkbook, restoreWorkbook, workbookGrid } from './workbook.js';

/** Deleting whole rows or columns, with everything that points into or past them. */

type DeletePatch = Extract<SheetPatch, { op: 'sheet.delete_rows' | 'sheet.delete_columns' }>;
type Axis = 'row' | 'column';
type Grid = Partial<IWorkbookData>;
type Tab = Partial<IWorksheetData>;
interface Span { axis: Axis; from: number; to: number }
type DeleteOptions = { allowBrokenReferences?: boolean | undefined };

export type NamedRangeDeletion = Span & { sheetId: string };

const nameDeletionKey = 'xlsxNamedRangeDeletions';

function validNameDeletion(value: NamedRangeDeletion) {
  if (!value || typeof value !== 'object') return false;
  return typeof value.sheetId === 'string' && ['row', 'column'].includes(value.axis)
    && Number.isSafeInteger(value.from) && Number.isSafeInteger(value.to) && value.from >= 0 && value.from <= value.to;
}

export function namedRangeDeletions(grid: Grid): readonly NamedRangeDeletion[] {
  const deletions = grid.custom?.[nameDeletionKey];
  return Array.isArray(deletions) ? deletions.filter(validNameDeletion) : [];
}

function rememberNamedRangeDeletions(grid: Grid, deletions: readonly NamedRangeDeletion[]) {
  if (!deletions.length) return;
  // Defined names survive only in the XLSX template, so replay these edits against it on export.
  grid.custom = { ...grid.custom, [nameDeletionKey]: deletions };
}

function idByName(grid: Grid) {
  return new Map(grid.sheetOrder?.map(id => [grid.sheets?.[id]?.name, id]));
}

/** A full capture already contains the edited cells. Carry the structural edits forward for the template. */
export function captureNamedRangeDeletions(grid: string, previous: string | undefined, spans: readonly SheetGridSpan[] = []) {
  const deletes = spans.filter(span => span.action === 'delete');
  // Captures without template history or new deletions can keep the incoming grid verbatim.
  if (!deletes.length && !previous?.includes(`"${nameDeletionKey}"`)) return grid;
  const snapshot = workbookGrid(grid);
  const prior = workbookGrid(previous);
  const currentIds = idByName(snapshot);
  const savedIds = idByName(prior);
  const deletions = deletes.flatMap(({ sheet, axis, from, to }) => {
    // A tab renamed during capture can still be identified by its previous name.
    const sheetId = currentIds.get(sheet) ?? savedIds.get(sheet);
    return sheetId === undefined ? [] : [{ sheetId, axis, from, to }];
  });
  rememberNamedRangeDeletions(snapshot, [...namedRangeDeletions(prior), ...deletions]);
  return JSON.stringify(snapshot);
}

const shapes = { row: /^[1-9][0-9]*:[1-9][0-9]*$/u, column: /^[A-Z]{1,3}:[A-Z]{1,3}$/iu };

function invalid(message: string): never {
  throw new OfficeError('invalid-range', message);
}

export function deletedSpan(patch: DeletePatch): Span {
  const [axis, text] = patch.op === 'sheet.delete_rows' ? ['row', patch.rows] as const : ['column', patch.columns] as const;
  if (!shapes[axis].test(text)) invalid(axis === 'row' ? 'Enter whole rows, such as 2:5.' : 'Enter whole columns, such as B:D.');
  const [from, to] = text.split(':').map((part) => parsePoint(part)[axis]!) as [number, number];
  if (to < from) invalid(`Enter the ${axis}s from first to last.`);
  checkCoordinates(axis === 'row' ? to : 0, axis === 'column' ? to : 0);
  return { axis, from, to };
}

/** Where first..last end up once the span is removed, or null when all of it was in the span. */
function shrink({ from, to }: Span, first: number, last: number): [number, number] | null {
  if (first >= from && last <= to) return null;
  const count = to - from + 1;
  return [first < from ? first : Math.max(from, first - count), last > to ? last - count : Math.min(last, from - 1)];
}

function shiftPoints(points: RefPoint[], span: Span): RefPoint[] | null {
  const [start, end = start] = points;
  const first = start![span.axis];
  const last = end![span.axis];
  // A whole-column reference is unaffected by deleted rows, and the reverse.
  if (first === undefined || last === undefined) return points;
  const kept = shrink(span, Math.min(first, last), Math.max(first, last));
  if (!kept) return null;
  const values = first <= last ? kept : [kept[1], kept[0]];
  return points.map((point, index) => ({ ...point, [span.axis]: values[index] }));
}

function shiftFormulas(
  { grid, target, span }: { grid: Grid; target: string; span: Span },
  { allowBrokenReferences }: DeleteOptions = {},
) {
  eachFormula(grid, (formula, sheetId, cell) => {
    const own = grid.sheets![sheetId]!.name!;
    return mapCellReferences(formula, (sheet, points) => {
      // A bracketed workbook qualifier points outside this workbook.
      if (sheet?.includes('[') || !sameName(sheet ?? own, target)) return undefined;
      const kept = shiftPoints(points, span);
      if (kept) return kept;
      if (!allowBrokenReferences) invalid(`Formulas on "${own}" use only ${span.axis}s being deleted. Change them before deleting.`);
      // The previous cached value is invalid, and the surrounding formula may handle the error itself.
      cell.v = null;
      delete cell.t;
      return '#REF!';
    });
  });
}

type SharedCell = { f?: string | null; si?: string | null };
type Master = { formula: string; row: number; column: number };

function sharedCells(tab: Tab | undefined) {
  return Object.entries(tab?.cellData ?? {}).flatMap(([row, cells]) =>
    Object.entries(cells as Record<string, SharedCell | undefined>).flatMap(([column, cell]) =>
      cell?.si ? [{ cell, row: Number(row), column: Number(column) }] : []));
}

function offsetFormula(master: Master, row: number, column: number) {
  return mapCellReferences(master.formula, (_sheet, points) => points.map((point) => ({
    ...point,
    ...(point.row !== undefined && !point.rowMark && { row: point.row + row - master.row }),
    ...(point.column !== undefined && !point.columnMark && { column: point.column + column - master.column }),
  })));
}

// Filled-down cells borrow one formula by offset, which stops holding once lines between them go.
// Each gets its own copy first. The masters come from the saved grid, which recalculation leaves alone.
function expandSharedFormulas(grid: Grid, saved: Grid) {
  for (const [id, tab] of Object.entries(grid.sheets ?? {})) {
    const masters = new Map<string, Master>(sharedCells(saved.sheets?.[id]).flatMap(({ cell, row, column }): [string, Master][] =>
      cell.f ? [[cell.si!, { formula: cell.f, row, column }]] : []));
    for (const { cell, row, column } of sharedCells(tab)) {
      const master = masters.get(cell.si!);
      if (!cell.f && master) cell.f = offsetFormula(master, row, column);
      delete cell.si;
    }
  }
}

function shiftKeys<T>(data: { [key: number]: T } | undefined, span: Span): { [key: number]: T } {
  return Object.fromEntries(Object.entries(data ?? {}).flatMap(([key, value]) => {
    const kept = shrink(span, Number(key), Number(key));
    return kept ? [[kept[0], value]] : [];
  }));
}

function shiftCells(tab: Tab, span: Span) {
  if (span.axis === 'row') {
    tab.cellData = shiftKeys(tab.cellData, span);
    tab.rowData = shiftKeys(tab.rowData, span);
    return;
  }
  tab.cellData = Object.fromEntries(Object.entries(tab.cellData ?? {}).map(([row, cells]) => [row, shiftKeys<ICellData>(cells, span)]));
  tab.columnData = shiftKeys(tab.columnData, span);
}

const lineKeys = {
  row: { start: 'startRow', end: 'endRow', split: 'ySplit' },
  column: { start: 'startColumn', end: 'endColumn', split: 'xSplit' },
} as const;

function shiftMerges(tab: Tab, span: Span) {
  const { start, end } = lineKeys[span.axis];
  tab.mergeData = (tab.mergeData ?? []).flatMap((merge) => {
    const kept = shrink(span, merge[start], merge[end]);
    if (!kept) return [];
    const next = { ...merge, [start]: kept[0], [end]: kept[1] };
    return next.startRow === next.endRow && next.startColumn === next.endColumn ? [] : [next];
  });
}

function shiftFreeze(tab: Tab, span: Span) {
  const { start, split } = lineKeys[span.axis];
  const size = tab.freeze?.[split];
  if (!size) return;
  const freeze = tab.freeze!;
  const kept = shrink(span, freeze[start] - size, freeze[start] - 1);
  tab.freeze = { ...freeze, [split]: kept ? kept[1] - kept[0] + 1 : 0, [start]: kept ? kept[1] + 1 : -1 };
}

/** The chart over what is left of its data, or nothing when no plottable pair of columns remains. */
function shiftChart(chart: SheetChart, span: Span): SheetChart[] {
  const points = chart.range.split(':').map(parsePoint);
  const kept = shiftPoints(points, span);
  if (!kept || kept.at(-1)!.column! - kept[0]!.column! !== 1) return [];
  return [{ ...chart, range: formatPoints(kept) }];
}

export function deleteSpan({ content, patch }: { content: WorkbookContent; patch: DeletePatch }, options: DeleteOptions = {}) {
  const span = deletedSpan(patch);
  const first = content.workbook.worksheets[0]!.name;
  const target = patch.sheet ?? first;
  const grid = restoreWorkbook(content.workbook, 'Workbook');
  deleteGridSpan(grid, workbookGrid(content.workbook.grid), { ...span, sheet: target }, options);
  shiftFeatures(grid, gridTab(grid, target).id, { ...span, action: 'delete' });
  content.charts = deleteGridCharts(content.charts, first, { ...span, sheet: target });
  content.workbook = captureWorkbook(JSON.stringify(grid), content.workbook.format);
}

export function deleteGridSpan(grid: Grid, saved: Grid, span: Pick<SheetGridSpan, 'axis' | 'from' | 'to' | 'sheet'>,
  options: DeleteOptions = {},
) {
  const { id, tab } = gridTab(grid, span.sheet);
  expandSharedFormulas(grid, saved);
  shiftCells(tab, span);
  shiftMerges(tab, span);
  shiftFreeze(tab, span);
  shiftFormulas({ grid, target: span.sheet, span }, options);
  rememberNamedRangeDeletions(grid, [
    ...namedRangeDeletions(grid), { sheetId: id, axis: span.axis, from: span.from, to: span.to },
  ]);
}

export function deleteGridCharts(charts: SheetChart[], first: string, span: Pick<SheetGridSpan, 'axis' | 'from' | 'to' | 'sheet'>) {
  return charts.flatMap(chart => (chart.sheet ?? first) === span.sheet ? shiftChart(chart, span) : [chart]);
}
