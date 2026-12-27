import type { ICellData, IWorkbookData } from '@univerjs/core';
import { compactGridStyles } from './grid-styles.js';
import { checkLimit, gridSize, type SheetLimits } from './limits.js';
import type { SheetDocument } from './ports.js';
import { workbookGrid } from './workbook.js';

function layoutCell(cell: ICellData) {
  // The worksheet model stores plain values and formulas. Rich text and shared formulas carry extra grid data.
  if (cell.p || cell.si) return cell;
  const { v: _value, f: _formula, t: _type, ...layout } = cell;
  return layout;
}

function keepLayoutRow(cells: Record<number, ICellData>) {
  for (const [column, cell] of Object.entries(cells)) {
    // Grid snapshots can include null placeholders where cells were cleared.
    const layout = cell && layoutCell(cell);
    if (layout && Object.keys(layout).length) cells[Number(column)] = layout;
    else delete cells[Number(column)];
  }
}

function keepLayout(grid: Partial<IWorkbookData>) {
  for (const tab of Object.values(grid.sheets ?? {})) {
    const entries = tab.cellData ?? {};
    for (const [row, cells] of Object.entries(entries)) {
      keepLayoutRow(cells);
      if (!Object.keys(cells).length) delete entries[Number(row)];
    }
  }
  return grid;
}

export function fitEditedGrid(document: SheetDocument, limits: SheetLimits) {
  if (limits.gridBytes === undefined || gridSize(document.grid) <= limits.gridBytes) return document;
  const grid = workbookGrid(document.grid);
  const layout = keepLayout(grid);
  const withoutValues = JSON.stringify(layout);
  if (gridSize(withoutValues) <= limits.gridBytes) return { ...document, grid: withoutValues };
  const compact = JSON.stringify(compactGridStyles(layout));
  checkLimit(limits, 'gridBytes', gridSize(compact));
  return { ...document, grid: compact };
}
