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

it('sizes columns from the longest line of imported values and respects saved widths', () => {
  const cells = ['Quarterly operating expenses', 'a', 'x'.repeat(500)].map((value, column) => ({ row: 0, column, value }));
  cells.push({ row: 1, column: 1, value: 'Quarterly operating expenses\nTotal' });
  const worksheets = [{ name: 'Data', rows: 2, columns: 3, cells }];
  for (const format of ['csv', 'xlsx'] as const) {
    const document = { format, worksheets };
    const sheet = restoreWorkbook(document, 'W').sheets!['sheet-0']!;
    const widths = sheet.columnData;
    expect(widths?.[0]?.w).toBeGreaterThan(180);
    expect(widths?.[1]?.w).toBe(widths?.[0]?.w);
    expect(widths?.[2]?.w).toBe(400);
    const grid = JSON.stringify({ sheetOrder: ['sheet-0'], sheets: { 'sheet-0': { ...sheet, columnData: { 0: { w: 72 } } } } });
    expect(restoreWorkbook({ ...document, grid }, 'W').sheets!['sheet-0']!.columnData).toEqual({ 0: { w: 72 } });
  }
});
