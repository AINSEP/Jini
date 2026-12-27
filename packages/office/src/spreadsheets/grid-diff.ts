import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { OfficeError } from '../core/errors.js';
import { applyGridSpans, gridRangeKey } from './grid-changes.js';
import type { SheetGridAxis, SheetGridCell, SheetGridChange, SheetGridPatch, SheetGridSpan } from './model.js';

type Tab = Partial<IWorksheetData>;
type Grid = Partial<IWorkbookData>;

function encoding(value: unknown) {
  return value == null ? null : JSON.stringify(value);
}

function unionKeys(before: object, after: object) {
  return new Set([...Object.keys(before), ...Object.keys(after)]);
}

function cellValue(cell?: ICellData) {
  const { s: _style, ...value } = cell ?? {};
  return Object.keys(value).length ? encoding(value) : null;
}

function cellStyle(grid: Grid, cell?: ICellData) {
  const style = cell?.s;
  return encoding(typeof style === 'string' ? grid.styles?.[style] : style);
}

function diffCell(before: ICellData | undefined, after: ICellData | undefined, older: Grid, newer: Grid) {
  const value = cellValue(after);
  const style = cellStyle(newer, after);
  const edited = value !== cellValue(before);
  const formatted = style !== cellStyle(older, before);
  return edited || formatted ? { ...(edited && { value }), ...(formatted && { style }) } : undefined;
}

function changedCells(before: Tab, after: Tab, previousGrid: Grid, newGrid: Grid) {
  const changes: SheetGridCell[] = [];
  const previous = before.cellData ?? {};
  const current = after.cellData ?? {};
  for (const row of unionKeys(previous, current)) {
    const older = previous[Number(row)] ?? {};
    const newer = current[Number(row)] ?? {};
    for (const column of unionKeys(older, newer)) {
      const change = diffCell(older[Number(column)], newer[Number(column)], previousGrid, newGrid);
      if (change) changes.push({ row: Number(row), column: Number(column), ...change });
    }
  }
  return changes;
}

function changedAxis(axis: SheetGridAxis['axis'], before: Record<number, object> = {}, after: Record<number, object> = {}): SheetGridAxis[] {
  return [...unionKeys(before, after)].flatMap(key => {
    const index = Number(key);
    const data = encoding(after[index]);
    return encoding(before[index]) === data ? [] : [{ axis, index, data }];
  });
}

/** The grid adds its own ids to a merged range. A patch carries only the cells the range covers. */
function mergeRanges(tab: Tab) {
  return new Map((tab.mergeData ?? []).map(({ startRow, startColumn, endRow, endColumn }) => {
    const range = { startRow, startColumn, endRow, endColumn };
    return [gridRangeKey(range), range];
  }));
}

function changedMerges(before: Tab, after: Tab) {
  const oldRanges = mergeRanges(before);
  const newRanges = mergeRanges(after);
  const add = [...newRanges].filter(([key]) => !oldRanges.has(key)).map(([, range]) => range);
  const remove = [...oldRanges].filter(([key]) => !newRanges.has(key)).map(([, range]) => range);
  return add.length || remove.length ? { add, remove } : undefined;
}

function changedDimensions(before: Tab, after: Tab) {
  if (before.rowCount === after.rowCount && before.columnCount === after.columnCount) return undefined;
  return { rows: after.rowCount ?? 0, columns: after.columnCount ?? 0 };
}

function tabMeta(tab: Tab) {
  const { cellData: _cells, rowData: _rows, columnData: _columns, mergeData: _merges,
    rowCount: _rowCount, columnCount: _columnCount, freeze: _freeze, ...rest } = tab;
  return rest;
}

function gridMeta(grid: Grid) {
  const { styles: _styles, rev: _revision, sheets: _sheets, ...rest } = grid;
  return rest;
}

export function tabChanges(before: Tab, after: Tab, older: Grid, newer: Grid): SheetGridChange | undefined {
  const cells = changedCells(before, after, older, newer);
  const axes = [...changedAxis('row', before.rowData, after.rowData), ...changedAxis('column', before.columnData, after.columnData)];
  const merges = changedMerges(before, after);
  const dimensions = changedDimensions(before, after);
  const freeze = encoding(after.freeze);
  const frozen = encoding(before.freeze) !== freeze;
  if (cells.length || axes.length || merges || dimensions || frozen) {
    return { sheet: after.name!, cells, axes, merges, dimensions, ...(frozen && { freeze }) };
  }
}

/**
 * The baseline with the queued row and column changes applied, or undefined when it cannot take them:
 * a tab added or renamed since the last save, or a formula whose every reference was deleted. The grid
 * has already made those changes, so the caller saves it whole instead of refusing them.
 */
function replayedBaseline(before: Grid, spans: SheetGridSpan[]): Grid | undefined {
  if (!spans.length) return before;
  const base = structuredClone(before);
  try {
    applyGridSpans(base, spans, before);
  } catch (error) {
    if (!(error instanceof OfficeError)) throw error;
    return undefined;
  }
  return base;
}

export function diffGrid(before: Grid, after: Grid, spans: SheetGridSpan[]): SheetGridPatch | undefined {
  const base = replayedBaseline(before, spans);
  if (!base || encoding(gridMeta(before)) !== encoding(gridMeta(after))) return undefined;
  const tabs = diffTabs(base, after);
  if (tabs) return { op: 'sheet.grid', spans, tabs };
}

function diffTabs(base: Grid, after: Grid) {
  const tabs: SheetGridChange[] = [];
  const previousTabs = base.sheets ?? {};
  const currentTabs = after.sheets ?? {};
  for (const id of after.sheetOrder ?? []) {
    const previous = previousTabs[id];
    const current = currentTabs[id];
    if (!previous || !current?.name) return undefined;
    if (encoding(tabMeta(previous)) !== encoding(tabMeta(current))) return undefined;
    const change = tabChanges(previous, current, base, after);
    if (change) tabs.push(change);
  }
  return tabs;
}
