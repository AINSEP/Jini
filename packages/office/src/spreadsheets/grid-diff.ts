import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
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
  const { s, ...value } = cell ?? {};
  return Object.keys(value).length ? encoding(value) : null;
}

function cellStyle(grid: Grid, cell?: ICellData) {
  const style = cell?.s;
  return encoding(typeof style === 'string' ? grid.styles?.[style] : style);
}

function changedCells(before: Tab, after: Tab, previousGrid: Grid, newGrid: Grid) {
  const changes: SheetGridCell[] = [];
  const previous = before.cellData ?? {};
  const current = after.cellData ?? {};
  for (const row of unionKeys(previous, current)) {
    const older = previous[Number(row)] ?? {};
    const newer = current[Number(row)] ?? {};
    for (const column of unionKeys(older, newer)) {
      const oldCell = older[Number(column)];
      const nextCell = newer[Number(column)];
      const value = cellValue(nextCell);
      const style = cellStyle(newGrid, nextCell);
      const edited = value !== cellValue(oldCell);
      const formatted = style !== cellStyle(previousGrid, oldCell);
      if (edited || formatted) changes.push({ row: Number(row), column: Number(column),
        ...(edited && { value }), ...(formatted && { style }) });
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

function changedMerges(before: Tab, after: Tab) {
  const oldRanges = new Map((before.mergeData ?? []).map(range => [gridRangeKey(range), range]));
  const newRanges = new Map((after.mergeData ?? []).map(range => [gridRangeKey(range), range]));
  const add = [...newRanges].filter(([key]) => !oldRanges.has(key)).map(([, range]) => range);
  const remove = [...oldRanges].filter(([key]) => !newRanges.has(key)).map(([, range]) => range);
  return add.length || remove.length ? { add, remove } : undefined;
}

function changedDimensions(before: Tab, after: Tab) {
  if (before.rowCount === after.rowCount && before.columnCount === after.columnCount) return undefined;
  return { rows: after.rowCount ?? 0, columns: after.columnCount ?? 0 };
}

function tabMeta(tab: Tab) {
  const { cellData, rowData, columnData, mergeData, rowCount, columnCount, freeze, ...rest } = tab;
  return rest;
}

function gridMeta(grid: Grid) {
  const { styles, rev, sheets, ...rest } = grid;
  return rest;
}

function tabChanges(before: Tab, after: Tab, older: Grid, newer: Grid): SheetGridChange | undefined {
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

export function diffGrid(before: Grid, after: Grid, spans: SheetGridSpan[]): SheetGridPatch | undefined {
  if (encoding(gridMeta(before)) !== encoding(gridMeta(after))) return undefined;
  const base = spans.length ? structuredClone(before) : before;
  applyGridSpans(base, spans, before);
  const tabs: SheetGridChange[] = [];
  for (const id of after.sheetOrder ?? []) {
    const previous = base.sheets?.[id];
    const current = after.sheets?.[id];
    if (!previous || !current?.name) return undefined;
    if (encoding(tabMeta(previous)) !== encoding(tabMeta(current))) return undefined;
    const change = tabChanges(previous, current, base, after);
    if (change) tabs.push(change);
  }
  return { op: 'sheet.grid', spans, tabs };
}
