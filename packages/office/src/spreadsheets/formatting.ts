import type { IStyleData, IWorkbookData } from '@univerjs/core';
import { columnName } from './merges.js';

type Grid = Partial<IWorkbookData>;
type Area = { start: { row: number; column: number }; end: { row: number; column: number } };

const borderNames = ['none', 'thin', 'hair', 'dotted', 'dashed', 'dash-dot', 'dash-dot-dot', 'double', 'medium', 'medium-dashed',
  'medium-dash-dot', 'medium-dash-dot-dot', 'slant-dash-dot', 'thick'] as const;
const sides = { t: 'top', r: 'right', b: 'bottom', l: 'left' } as const;
const horizontal: readonly (string | undefined)[] = [undefined, 'left', 'center', 'right', 'justify'];
const vertical: readonly (string | undefined)[] = [undefined, 'top', 'middle', 'bottom'];

function borderSummary(borders: IStyleData['bd']) {
  const entries = Object.entries(sides).flatMap(([key, name]) => {
    const side = borders?.[key as keyof typeof sides];
    return side?.s ? [[name, { style: borderNames[side.s], ...(side.cl?.rgb && { color: side.cl.rgb }) }] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function rotationSummary(rotation: IStyleData['tr']) {
  if (rotation?.v) return 'vertical';
  // 0 - x keeps a flat angle from reading as -0.
  return rotation?.a ? 0 - rotation.a : undefined;
}

const readers: Record<string, (style: IStyleData) => unknown> = {
  bold: style => style.bl === 1 || undefined,
  italic: style => style.it === 1 || undefined,
  underline: style => style.ul?.s === 1 || undefined,
  strikethrough: style => style.st?.s === 1 || undefined,
  fontSize: style => style.fs ?? undefined,
  fontFamily: style => style.ff ?? undefined,
  color: style => style.cl?.rgb ?? undefined,
  background: style => style.bg?.rgb ?? undefined,
  align: style => horizontal[style.ht ?? 0],
  verticalAlign: style => vertical[style.vt ?? 0],
  wrap: style => style.tb === 3 || undefined,
  script: style => style.va === 2 ? 'subscript' : style.va === 3 ? 'superscript' : undefined,
  rotation: style => rotationSummary(style.tr),
  numberFormat: style => style.n?.pattern,
  borders: style => borderSummary(style.bd),
};

/** A style in the words a format request uses, or undefined for a plain cell. */
function describeStyle(style: IStyleData) {
  const entries = Object.entries(readers).flatMap(([name, read]) => {
    const value = read(style);
    return value === undefined ? [] : [[name, value] as const];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function cellFormat(grid: Grid, sheetId: string, row: number, column: number) {
  const cell = grid.sheets?.[sheetId]?.cellData?.[row]?.[column];
  const style = typeof cell?.s === 'string' ? grid.styles?.[cell.s] : cell?.s;
  return style ? describeStyle(style) : undefined;
}

/** The formatting of the cells in an area that have any. */
export function describeFormatting(grid: Grid, sheetId: string, { start, end }: Area) {
  const cells: Record<string, unknown>[] = [];
  for (let row = start.row; row <= end.row; row++) {
    for (let column = start.column; column <= end.column; column++) {
      const format = cellFormat(grid, sheetId, row, column);
      if (format) cells.push({ cell: `${columnName(column)}${row + 1}`, ...format });
    }
  }
  return cells;
}

/** Column widths, row heights, hidden lines, merges, frozen panes and tab state. */
export function describeTab(grid: Grid, sheetId: string) {
  const tab = grid.sheets?.[sheetId];
  if (!tab) return undefined;
  const lines = <T>(data: Record<number, T> | undefined, name: (index: number) => string, value: (entry: T) => number | boolean | undefined) =>
    Object.fromEntries(Object.entries(data ?? {}).flatMap(([index, entry]) => {
      const found = value(entry as T);
      return found ? [[name(Number(index)), found]] : [];
    }));
  const columns = tab.columnData as Record<number, { w?: number; hd?: number }> | undefined;
  const rows = tab.rowData as Record<number, { h?: number; hd?: number }> | undefined;
  const found = {
    columnWidths: lines(columns, columnName, entry => entry.w),
    rowHeights: lines(rows, index => String(index + 1), entry => entry.h),
    hiddenColumns: Object.keys(lines(columns, columnName, entry => Boolean(entry.hd))),
    hiddenRows: Object.keys(lines(rows, index => String(index + 1), entry => Boolean(entry.hd))),
    merged: (tab.mergeData ?? []).map(({ startRow, startColumn, endRow, endColumn }) =>
      `${columnName(startColumn)}${startRow + 1}:${columnName(endColumn)}${endRow + 1}`),
    frozen: tab.freeze && (tab.freeze.ySplit || tab.freeze.xSplit) ? { rows: tab.freeze.ySplit, columns: tab.freeze.xSplit } : undefined,
    tabColor: tab.tabColor || undefined,
    hidden: tab.hidden ? true : undefined,
  };
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined
    && !(typeof value === 'object' && !Object.keys(value as object).length)));
}
