import type { ICellData, IStyleData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { OfficeError } from '../core/errors.js';
import { deleteGridCharts, deleteGridSpan } from './delete-span.js';
import { eachFormula, gridTab, sameName } from './layout.js';
import { checkCoordinates, checkSheetSize } from './limits.js';
import { assertVisible, nonOverlappingMerges } from './merges.js';
import type { SheetDocument } from './ports.js';
import type { SheetChart, SheetGridChange, SheetGridPatch, SheetGridRange, SheetGridSpan, WorkbookContent } from './model.js';
import { formatPoints, mapCellReferences, parsePoint, type RefPoint } from './references.js';
import { captureWorkbook, restoreWorkbook, workbookGrid } from './workbook.js';

type Grid = Partial<IWorkbookData>;
type Tab = Partial<IWorksheetData>;

function axisPosition({ axis }: SheetGridSpan, index: number) {
  checkCoordinates(axis === 'row' ? index : 0, axis === 'column' ? index : 0);
}

function slideIndex(index: number, { from, to }: SheetGridSpan) {
  return index < from ? index : index + to - from + 1;
}

function insertKeys<T>(data: Record<number, T> | undefined, span: SheetGridSpan) {
  return Object.fromEntries(Object.entries(data ?? {}).map(([key, value]) => [slideIndex(Number(key), span), value]));
}

function insertCells(tab: Tab, span: SheetGridSpan) {
  if (span.axis === 'row') {
    tab.cellData = insertKeys(tab.cellData, span);
    tab.rowData = insertKeys(tab.rowData, span);
    return;
  }
  tab.cellData = Object.fromEntries(Object.entries(tab.cellData ?? {}).map(([row, cells]) => [row, insertKeys<ICellData>(cells, span)]));
  tab.columnData = insertKeys(tab.columnData, span);
}

function insertMerges(tab: Tab, span: SheetGridSpan) {
  const [start, end] = span.axis === 'row' ? ['startRow', 'endRow'] as const : ['startColumn', 'endColumn'] as const;
  tab.mergeData = (tab.mergeData ?? []).map(merge => ({
    ...merge, [start]: slideIndex(merge[start], span), [end]: slideIndex(merge[end], span),
  }));
}

function insertPoints(points: RefPoint[], span: SheetGridSpan) {
  return points.map(point => {
    const value = point[span.axis];
    if (value === undefined) return point;
    const index = slideIndex(value, span);
    axisPosition(span, index);
    return { ...point, [span.axis]: index };
  });
}

function insertSpan(grid: Grid, span: SheetGridSpan) {
  const { tab } = gridTab(grid, span.sheet);
  insertCells(tab, span);
  insertMerges(tab, span);
  eachFormula(grid, (formula, id) => mapCellReferences(formula, (name, points) =>
    sameName(name ?? grid.sheets![id]!.name!, span.sheet) ? insertPoints(points, span) : undefined));
}

/** `saved` is the grid the spans were made against. `features` is off while only replaying a baseline for comparison. */
export function applyGridSpans(grid: Grid, spans: readonly SheetGridSpan[], saved = grid) {
  for (const span of spans) {
    axisPosition(span, span.from);
    axisPosition(span, span.to);
    if (span.from > span.to) throw new OfficeError('invalid-range', 'Choose a valid range of rows or columns.');
    if (span.action === 'delete') deleteGridSpan(grid, saved, span);
    else insertSpan(grid, span);
  }
}

export function moveCharts(charts: SheetChart[], spans: SheetGridSpan[], first: string) {
  for (const span of spans) {
    if (span.action === 'delete') charts = deleteGridCharts(charts, first, span);
    else charts = charts.map(chart => (chart.sheet ?? first) === span.sheet
      ? { ...chart, range: formatPoints(insertPoints(chart.range.split(':').map(parsePoint), span)) } : chart);
  }
  return charts;
}

function tabIds(grid: Grid) {
  return new Map((grid.sheetOrder ?? []).map(id => [grid.sheets![id]!.name!, id]));
}

function movedIfPossible(charts: SheetChart[], span: SheetGridSpan, first: string) {
  try {
    return moveCharts(charts, [span], first);
  } catch (error) {
    if (!(error instanceof OfficeError)) throw error;
    return charts;
  }
}

/**
 * The charts after a full capture. The capture already holds the new cells and formulas, so queued
 * row and column changes only move charts here and never refuse the save. Charts follow a renamed
 * tab by its id and go with a deleted one.
 */
export function capturedCharts(charts: SheetChart[], spans: readonly SheetGridSpan[], previous: SheetDocument, next: SheetDocument) {
  if (!charts.length) return charts;
  const before = tabIds(restoreWorkbook(previous, 'Workbook'));
  const after = tabIds(workbookGrid(next.grid));
  const oldNames = new Map([...before].map(([name, id]) => [id, name]));
  const newNames = new Map([...after].map(([name, id]) => [id, name]));
  let moved = charts;
  for (const span of spans) {
    // A span carries the tab's name at the time of the change, which may be its name after a rename.
    const id = after.get(span.sheet);
    const sheet = id === undefined ? span.sheet : oldNames.get(id);
    if (sheet !== undefined) moved = movedIfPossible(moved, { ...span, sheet }, previous.worksheets[0]!.name);
  }
  return moved.flatMap(chart => {
    if (!chart.sheet || !before.has(chart.sheet)) return [chart];
    const name = newNames.get(before.get(chart.sheet)!) ?? (after.has(chart.sheet) ? chart.sheet : undefined);
    return name === undefined ? [] : [{ ...chart, sheet: name }];
  });
}

function readObject<T extends object>(data: string): T {
  try {
    const decoded: unknown = JSON.parse(data);
    if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) return decoded as T;
  } catch (cause) {
    throw new OfficeError('invalid-data', 'The spreadsheet change contains invalid JSON.', { cause });
  }
  throw new OfficeError('invalid-data', 'The spreadsheet change must contain an object.');
}

function changedCell(previousCell: ICellData | undefined, change: SheetGridChange['cells'][number]) {
  const { s: previousStyle, ...previous } = previousCell ?? {};
  const cell: ICellData = change.value === undefined ? previous : change.value === null ? {} : readObject<ICellData>(change.value);
  const style = change.style === undefined ? previousStyle : change.style === null ? undefined : readObject<IStyleData>(change.style);
  if (style) cell.s = style;
  else delete cell.s;
  return cell;
}

function applyCells(tab: Tab, cells: SheetGridChange['cells']) {
  const data = (tab.cellData ??= {});
  for (const change of cells) {
    checkCoordinates(change.row, change.column);
    const row = (data[change.row] ??= {});
    const cell = changedCell(row[change.column], change);
    if (Object.keys(cell).length) row[change.column] = cell;
    else {
      delete row[change.column];
      if (!Object.keys(row).length) delete data[change.row];
    }
  }
}

function applyAxes(tab: Tab, axes: SheetGridChange['axes']) {
  for (const { axis, index, data } of axes) {
    checkCoordinates(axis === 'row' ? index : 0, axis === 'column' ? index : 0);
    const records = axis === 'row' ? (tab.rowData ??= {}) : (tab.columnData ??= {});
    if (data === null) delete records[index];
    else records[index] = readObject(data);
  }
}

export function gridRangeKey({ startRow, startColumn, endRow, endColumn }: SheetGridRange) {
  return [startRow, startColumn, endRow, endColumn].join(':');
}

function applyMerges(tab: Tab, { add, remove }: NonNullable<SheetGridChange['merges']>) {
  const removed = new Set(remove.map(gridRangeKey));
  const ranges = [...(tab.mergeData ?? []).filter(range => !removed.has(gridRangeKey(range))), ...add];
  if (nonOverlappingMerges(ranges).length !== ranges.length) throw new OfficeError('invalid-range', 'The merged ranges overlap.');
  tab.mergeData = ranges;
}

function applyTab(grid: Grid, change: SheetGridChange) {
  const { tab } = gridTab(grid, change.sheet);
  if (change.dimensions) {
    checkSheetSize(change.dimensions);
    tab.rowCount = change.dimensions.rows;
    tab.columnCount = change.dimensions.columns;
  }
  applyCells(tab, change.cells);
  applyAxes(tab, change.axes);
  if (change.merges) applyMerges(tab, change.merges);
  if (change.freeze === null) delete tab.freeze;
  else if (change.freeze !== undefined) tab.freeze = readObject(change.freeze);
}

export function applyGridChanges(content: WorkbookContent, { spans, tabs }: SheetGridPatch) {
  if (!spans.length && !tabs.length) return content;
  const grid = restoreWorkbook(content.workbook, 'Workbook');
  applyGridSpans(grid, spans, workbookGrid(content.workbook.grid));
  for (const tab of tabs) applyTab(grid, tab);
  const updated = captureWorkbook(JSON.stringify(grid), content.workbook.format);
  for (const sheet of updated.worksheets) {
    const { tab } = gridTab(grid, sheet.name);
    if (tab.mergeData?.length) assertVisible(tab.mergeData, sheet.cells);
  }
  content.charts = moveCharts(content.charts, spans, updated.worksheets[0]!.name);
  content.workbook = updated;
  return content;
}
