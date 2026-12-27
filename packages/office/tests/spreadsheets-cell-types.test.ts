import { describe, expect, it } from 'vitest';
import { captureWorkbook, initialWorkbook, restoreWorkbook, toGridCell } from '../src/spreadsheets/workbook.js';

const cell = (value: string) => toGridCell({ row: 0, column: 0, value });

describe('grid cell types for text', () => {
  it('writes plain text as a string, so the editor shows no apostrophe', () => {
    for (const text of ['Rent', '', '  ', 'a=b', '12 apples', "'quoted"]) expect(cell(text)).toEqual({ v: text, t: 1 });
    const grid = initialWorkbook({ name: 'W', worksheets: [{ name: 'A', rows: 1, columns: 1, cells: [{ row: 0, column: 0, value: 'Rent' }] }] });
    expect(grid.sheets!['sheet-0']!.cellData![0]![0]).toEqual({ v: 'Rent', t: 1 });
  });

  it('forces text that Enter would turn into a formula, number or boolean', () => {
    for (const text of ['=SUM(A1)', '007', ' 1.5 ', '1e3', 'TRUE', 'false']) expect(cell(text)).toEqual({ v: text, t: 4 });
  });

  it('retypes unchanged saved cells and keeps their other properties', () => {
    const grid = JSON.stringify({ sheetOrder: ['sheet-0'], sheets: { 'sheet-0': { name: 'A', cellData: { 0: {
      0: { v: 'Rent', t: 4, s: 'bold' }, 1: { v: '=A1', t: 4 }, 2: { v: '007', t: 4 },
    } } } } });
    const restored = restoreWorkbook(captureWorkbook(grid, 'xlsx'), 'W');
    expect(restored.sheets!['sheet-0']!.cellData![0]).toEqual({
      0: { v: 'Rent', t: 1, s: 'bold' }, 1: { v: '=A1', t: 4 }, 2: { v: '007', t: 4 },
    });
  });
});
