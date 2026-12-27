import { OfficeError } from '../core/errors.js';
import { columnName } from './column-name.js';
import { checkCoordinates } from './limits.js';
import type { IWorkbookData } from '@univerjs/core';
import type { SheetCell, Worksheet } from './ports.js';
import { workbookGrid } from './workbook.js';

export { columnName };

type MergeRange = { startRow: number; endRow: number; startColumn: number; endColumn: number };

export function mergedRanges(grid: string | undefined, sheet: string): MergeRange[] {
  const tab = Object.values(workbookGrid(grid).sheets ?? {}).find(({ name }) => name === sheet);
  return tab?.mergeData ?? [];
}

const address = (row: number, column: number) => `${columnName(column)}${row + 1}`;

/** Only the top-left cell of a merge shows, and an export fails on content in any other. Clearing such a cell is allowed. */
function hides({ startRow, endRow, startColumn, endColumn }: MergeRange, { row, column, value, formula }: SheetCell) {
  if (value === null && !formula) return false;
  return row >= startRow && row <= endRow && column >= startColumn && column <= endColumn
    && (row !== startRow || column !== startColumn);
}

export function nonOverlappingMerges(ranges: readonly MergeRange[]) {
  const accepted: MergeRange[] = [];
  for (const range of ranges) {
    checkCoordinates(range.startRow, range.startColumn);
    checkCoordinates(range.endRow, range.endColumn);
    if (range.endRow < range.startRow || range.endColumn < range.startColumn) {
      throw new OfficeError('invalid-range', 'The merge has invalid worksheet coordinates.');
    }
    if (!accepted.some(other => range.startRow <= other.endRow && other.startRow <= range.endRow &&
      range.startColumn <= other.endColumn && other.startColumn <= range.endColumn)) accepted.push(range);
  }
  return accepted;
}

export function assertVisible(ranges: MergeRange[], cells: readonly SheetCell[]) {
  for (const cell of cells) {
    const range = ranges.find((merge) => hides(merge, cell));
    if (!range) continue;
    const top = address(range.startRow, range.startColumn);
    throw new OfficeError('invalid-range', `${top}:${address(range.endRow, range.endColumn)} is merged and would hide ${address(cell.row, cell.column)}. Write to ${top}, or unmerge the range first.`);
  }
}

/** A native capture can hold values that the grid no longer shows under a merge. */
export function assertGridVisibility(grid: Partial<IWorkbookData>, worksheets: Worksheet[]) {
  for (const [index, sheet] of worksheets.entries()) {
    const id = grid.sheetOrder?.[index];
    const merges = id === undefined ? undefined : grid.sheets?.[id]?.mergeData;
    if (merges?.length) assertVisible(merges, sheet.cells);
  }
}

/** The first row from `row` on where a block this size meets no merge. */
export function rowPastMerges(ranges: MergeRange[], row: number, { rows, columns }: { rows: number; columns: number }) {
  return [...ranges].sort((first, second) => first.startRow - second.startRow).reduce((start, range) =>
    range.startRow < start + rows && range.endRow >= start && range.startColumn < columns ? range.endRow + 1 : start, row);
}
